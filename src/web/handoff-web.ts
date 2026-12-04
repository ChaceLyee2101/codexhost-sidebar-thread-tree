import type {
  ThreadTreeSnapshot,
  WebExtensionApi,
  WebExtensionMount,
} from "@codexhost/shared-contracts";
import {
  EMPTY_MERGED_HANDOFFS,
  HANDED_OFF_SEPARATOR,
  handedOffLabel,
  handedOffParts,
  handoffChainKey,
  handoffChains,
  mergeHandoffs,
  sameHandoffs,
  type HandedOffCounts,
  type HandoffThreadInfo,
  type MergedHandoffSnapshot,
} from "../handoff.js";
import {
  applyThreadLinksSnapshot,
  subscribeThreadLinks,
  type ThreadLinksV1,
} from "../thread-links.js";
import {
  MIRROR_KEY_ATTRIBUTE,
  MOUNT_SELECTOR,
  closestElement,
  forwardMenu,
  forwardPress,
  mirrorOf,
  watchMirrors,
} from "./mirror.js";
import { repaintsGuide } from "./path-web.js";
import { createSidebarObserver } from "./sidebar-observer.js";

/**
 * Context handoffs in codexhost Web's sidebar.
 *
 * Web draws the delegation tree itself. This keeps Threads that continue one another after a
 * context handoff next to each other in each sidebar list, as on Desktop: where the topmost of
 * them stands, the Thread that received context most recently first, every one at its own level.
 * After the newest Thread's own row (and its children, while Web shows them), a line in the look
 * of Web's summary line says how many older Threads the chain has; they start folded, and a press
 * on the line shows them after it. Chains the user expands are remembered in this browser; opening
 * an older Thread, or a Thread in its tree, expands its chain for this window only.
 *
 * Web's rows are never moved. When the first Thread's own row is the topmost, it stays where it
 * is and the others follow inside its branch; otherwise the topmost branch shows the whole group
 * instead of its own content. A Thread whose row Web shows elsewhere in the list is hidden there
 * and mirrored in the group: the mirror is rebuilt whenever Web changes the row, and a press, a
 * secondary press or a press on one of its buttons goes to Web's own row. A Thread Web shows
 * nowhere in the list (for example beyond "Show more") gets a row drawn after Web's rows from
 * what codexhost's Thread tree says of it; selecting it opens that Thread.
 *
 * The Threads the newest one continues stand behind it: web.css sets their own rows' titles in
 * Web's tertiary label color and fades their agent icons, or on a row without one, as a Role
 * Thread's, what shows in its place, except where one needs the user or is open. A mirror shows
 * that as Web's own row does; a drawn row is marked from the Thread tree's state and from the
 * Thread open in Web's main view.
 *
 * The handoffs come from `api.threads.watchTree`, which codexhost Web offers from 0.29.0 on;
 * before that, the extension leaves Web's sidebar as it is.
 */

const BRANCH_SELECTOR = "[data-thread-branch]";
const ROW_SELECTOR = "[data-row-key]";
const ICON_SELECTOR = "[data-harness-id]";
/**
 * What shows a row's agent where Web draws no agent icon, as on a Role Thread's row, in the order
 * to try: its icon button, its Role's round avatar, its group's prefix, its Role's label.
 */
const ICON_STAND_INS = [
  "[data-thread-icon-toggle]",
  "[data-role-avatar]",
  "[data-group-prefix]",
  "[data-role-badge]",
] as const;
/** Marks the stand-in of an older Thread's copy that fades as an agent icon would (web.css). */
const ICON_MARK_ATTRIBUTE = "data-cxh-icon";
/**
 * What Web sets before a title, where a summary line under the row starts: a group's name, a Role's
 * label.
 */
const TITLE_PREFIXES = ["[data-group-prefix]", "[data-role-badge]"] as const;
const TITLE_SELECTOR = "[data-session-title]";
const SUMMARY_SELECTOR = "[data-thread-summary]";
const LEADING_SLOT_SELECTOR = '[data-slot="sidebar.session.row.leading"]';
const SIDEBAR_REGION_SELECTOR = '[data-cx-region="sidebar"]';
const GROUP_CLASS = "cxh-handoff";
const UNIT_CLASS = "cxh-handoff-unit";
/** The line under the newest Thread of a chain, and its button. */
const FOLD_CLASS = "cxh-handoff-fold";
const SUMMARY_CLASS = "cxh-handoff-summary";
/** On the line's button: the Thread the chain started from. */
const FOLD_ATTRIBUTE = "data-handoff-fold";
/** On the own row of an older Thread's copy, which web.css sets behind. */
const HANDED_OFF_ATTRIBUTE = "data-cxh-handed-off";
/**
 * On the container of a chain among the children of one parent (`child`): its copies stand among
 * those children. path-web.ts finds the way to them by it.
 */
const LEVEL_ATTRIBUTE = "data-cxh-level";
/** On each unit of such a chain: the newest Thread's copy (`head`) or an older one's (`older`). */
const SIBLING_ATTRIBUTE = "data-cxh-sibling";
/** On such a container while it draws the parent's guide beside its line and copies. */
const GUIDES_ATTRIBUTE = "data-cxh-guides";
/** On such a container while its line runs on below the host's elbow. */
const LEAD_ATTRIBUTE = "data-cxh-lead";
/** On an older Thread's unit whose elbow ends the parent's guide. */
const GUIDE_END_ATTRIBUTE = "data-cxh-guide";
const GUIDE_SELECTOR = '[role="group"][data-thread-guide]';
/** Where the elbow leaves the stem above an icon's middle, as Web draws it. */
const ELBOW_LEAVES_PX = 5;
/** On a drawn row: the Thread tree says its Thread is running or waiting for the user. */
const DRAWN_STATE_ATTRIBUTE = "data-cxh-thread-status";
const ROW_GAP_PX = 2;
/** Web's sidebar agent icons (`SessionHarnessIcon`). */
const ICON_PX = 14;
const MAX_ANCESTRY = 64;
/** The chains the user expanded, by the Thread each started from, in this browser. */
export const WEB_HANDOFF_FOLDS_KEY = "codexhost.sidebar-thread-tree.web-handoff-folds.v1";
const MAX_REMEMBERED_FOLDS = 200;

type Mark = "hidden" | "anchor";

/** What the Thread tree says of a Thread that needs the user's attention. */
type BusyState = "running" | "waiting";

/**
 * The main view's open Thread, which codexhost Web offers from 0.29.0 on, as it does
 * `threads.watchTree`; the shared contracts leave it out.
 */
interface WebActiveSessionApi {
  session?: {
    getActive(): { readonly id: string } | null;
    onChange(listener: (session: { readonly id: string } | null) => void): () => void;
  };
}

interface Unit {
  threadId: string;
  /** Web's branch of this Thread in the list; none when Web does not show it there. */
  native: HTMLElement | null;
  /** An older Thread of the chain, set behind the newest one. */
  older: boolean;
}

/** The line under the newest Thread of a chain: what it counts, and the title it reads out. */
interface GroupFold extends HandedOffCounts {
  chainKey: string;
  expanded: boolean;
  title: string;
}

interface Group {
  key: string;
  host: HTMLElement;
  mode: "root" | "virtual";
  /** At the top of a list, or among the children of one parent. */
  level: "top" | "child";
  /** Among children: Web draws the parent's guides, and so the group draws its part of them. */
  guides: boolean;
  /** Among children: a child Web shows follows the host, so the parent's guide runs on. */
  followed: boolean;
  mount: WebExtensionMount;
  /** The rendered wrapper of each unit, by its Thread. */
  wrappers: Map<string, HTMLElement>;
  /** The Threads shown in the group: the newest one in virtual mode, the older ones expanded. */
  units: Unit[];
  /** The line that folds the older Threads. */
  foldLine: HTMLElement | null;
  fold: GroupFold;
}

export interface WebHandoffOptions {
  root?: Document;
  now?: () => number;
  /**
   * Told the Threads the handoff groups hold whenever they change, so another part of the extension
   * leaves them to their handoff (group-web.ts).
   */
  onClaims?: (threadIds: ReadonlySet<string>) => void;
}

/** The Thread of a Web row key such as `recent:<id>` or `session:<id>`. */
export function threadIdOfRowKey(key: string | null): string | null {
  if (!key) return null;
  const colon = key.indexOf(":");
  if (colon <= 0) return null;
  const kind = key.slice(0, colon);
  if (kind === "workspace" || kind === "section" || kind === "host") return null;
  const id = key.slice(colon + 1);
  return id.trim() ? id : null;
}

/** Web's own relative time: "刚刚", "5分钟", "3小时"… or "now", "5min", "3h"… */
export function webTimeLabel(at: number, now: number, chinese: boolean): string {
  const MIN = 60_000;
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  const diff = Math.max(0, now - at);
  const unit = (n: number, zh: string, en: string) =>
    chinese ? `${String(n)}${zh}` : `${String(n)}${en}`;
  if (diff < MIN) return chinese ? "刚刚" : "now";
  if (diff < HOUR) return unit(Math.floor(diff / MIN), "分钟", "min");
  if (diff < DAY) return unit(Math.floor(diff / HOUR), "小时", "h");
  if (diff < 30 * DAY) return unit(Math.floor(diff / DAY), "天", "d");
  if (diff < 365 * DAY) return unit(Math.floor(diff / (30 * DAY)), "个月", "mo");
  return unit(Math.floor(diff / (365 * DAY)), "年", "y");
}

/**
 * Where `element`'s box sits as laid out, from its offsets: unlike its client rect, this leaves
 * out transforms, such as the ones Web glides moved rows with.
 */
export function layoutOffset(element: HTMLElement): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (
    let node: HTMLElement | null = element;
    node;
    node = node.offsetParent as HTMLElement | null
  ) {
    x += node.offsetLeft;
    y += node.offsetTop;
  }
  return { x, y };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The Threads of `handoffs` that are running or waiting, in a fixed order. */
function busyThreads(handoffs: MergedHandoffSnapshot): Map<string, BusyState> {
  const busy = new Map<string, BusyState>();
  for (const [threadId, status] of Object.entries(handoffs.statuses)) {
    if (status === "running" || status === "waiting") busy.set(threadId, status);
  }
  return busy;
}

function setAttribute(element: Element, name: string, value: string | null): void {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

export function activateWebHandoffs(
  api: WebExtensionApi,
  options: WebHandoffOptions = {},
): () => void {
  const threads = api.threads;
  if (!threads) return () => undefined;
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const now = options.now ?? Date.now;
  let disposed = false;
  let applyScheduled = false;
  let rafId: number | undefined;
  const groups = new Map<string, Group>();
  /** Rebuilds a mirror whenever Web changes the row it copies. */
  const mirrors = watchMirrors(view, () => {
    scheduleApply();
  });
  const marks = new Map<Element, Mark>();
  const resizeObserver =
    typeof view.ResizeObserver === "function"
      ? new view.ResizeObserver(() => {
          scheduleApply();
        })
      : null;
  const observedHosts = new Set<HTMLElement>();

  /** Web's branches whose guide ends at their elbow, as Web's last child's does. */
  const guideEnds = new Set<Element>();
  const setGuideEnds = (next: ReadonlySet<Element>): void => {
    for (const element of [...guideEnds]) {
      if (next.has(element)) continue;
      api.dom.unmark(element, "guide-end");
      guideEnds.delete(element);
    }
    for (const element of next) {
      if (guideEnds.has(element)) continue;
      api.dom.mark(element, "guide-end");
      guideEnds.add(element);
    }
  };

  const setMark = (element: Element, mark: Mark | null): void => {
    const current = marks.get(element);
    if (current === mark) return;
    if (current) api.dom.unmark(element, current);
    if (mark) {
      api.dom.mark(element, mark);
      marks.set(element, mark);
    } else {
      marks.delete(element);
    }
  };

  /** Latest Thread tree from codexhost. */
  let latestTree: ThreadTreeSnapshot | undefined;
  /** A Thread's parent in the latest Thread tree; none at the top level. */
  const parentOf = (threadId: string): string | undefined => {
    const parents: unknown = latestTree?.parents;
    if (!isRecord(parents) || !Object.hasOwn(parents, threadId)) return undefined;
    const parent = parents[threadId];
    return typeof parent === "string" && parent.trim() ? parent : undefined;
  };
  /**
   * Each Thread's children in the latest Thread tree that a tree shows: described, and not
   * archived. An archived or deleted Thread is left out with everything below it, as a summary
   * line leaves it out. Worked out again whenever codexhost sends a new tree.
   */
  let treeChildren: { tree: ThreadTreeSnapshot | undefined; of: Map<string, string[]> } | undefined;
  const treeChildrenOf = (threadId: string): readonly string[] => {
    let index = treeChildren;
    if (!index || index.tree !== latestTree) {
      const of = new Map<string, string[]>();
      const nodes: unknown = latestTree?.nodes;
      const parents: unknown = latestTree?.parents;
      if (isRecord(nodes) && isRecord(parents))
        for (const [childId, parentId] of Object.entries(parents)) {
          const node = Object.hasOwn(nodes, childId) ? nodes[childId] : undefined;
          if (typeof parentId !== "string" || !isRecord(node) || node.archived === true) continue;
          let siblings = of.get(parentId);
          if (!siblings) of.set(parentId, (siblings = []));
          siblings.push(childId);
        }
      index = treeChildren = { tree: latestTree, of };
    }
    return index.of.get(threadId) ?? [];
  };
  /**
   * How many Threads below `threadIds` wait for the user or run, as the Thread tree says: the
   * Threads below a folded chain's older ones, which Web shows nowhere while they are folded.
   */
  const busyBelow = (threadIds: readonly string[]): { pending: number; running: number } => {
    const counts = { pending: 0, running: 0 };
    const nodes: unknown = latestTree?.nodes;
    if (!isRecord(nodes)) return counts;
    const seen = new Set(threadIds);
    const queue = threadIds.flatMap(treeChildrenOf);
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      if (seen.has(next)) continue;
      seen.add(next);
      const node = nodes[next];
      const status = isRecord(node) ? node.status : undefined;
      if (status === "waiting") counts.pending += 1;
      else if (status === "running") counts.running += 1;
      queue.push(...treeChildrenOf(next));
    }
    return counts;
  };
  /** Latest validated external link snapshots from page events, keyed by provider ID. */
  const externalLinks = new Map<string, ThreadLinksV1>();
  /** Merged handoffs of the latest Thread tree and external links. */
  let handoffs: MergedHandoffSnapshot = EMPTY_MERGED_HANDOFFS;
  /** Their Threads that are running or waiting for the user. */
  let busy = new Map<string, BusyState>();
  /** The Thread open in Web's main view, when codexhost tells. */
  let activeThreadId: string | null = null;
  const local = (() => {
    try {
      return view.localStorage;
    } catch {
      return null;
    }
  })();
  /** The chains the user expanded, remembered in this browser. */
  const rememberedFolds = (() => {
    try {
      const saved: unknown = JSON.parse(local?.getItem(WEB_HANDOFF_FOLDS_KEY) ?? "[]");
      if (Array.isArray(saved))
        return new Set(saved.filter((id): id is string => typeof id === "string" && id !== ""));
    } catch {
      // An unreadable entry starts every chain folded.
    }
    return new Set<string>();
  })();
  /**
   * The chains expanded only to show the open Thread, for this window: it is one of their older
   * Threads, or in the tree of one.
   */
  const revealedFolds = new Set<string>();
  /** The open Thread each chain was last expanded for, so the user can fold it again meanwhile. */
  const foldsRevealedFor = new Map<string, string>();
  const isFoldExpanded = (chainKey: string): boolean =>
    rememberedFolds.has(chainKey) || revealedFolds.has(chainKey);
  const saveFolds = (): void => {
    try {
      local?.setItem(
        WEB_HANDOFF_FOLDS_KEY,
        JSON.stringify([...rememberedFolds].slice(-MAX_REMEMBERED_FOLDS)),
      );
    } catch {
      // A full or blocked storage keeps the choice for this window only.
    }
  };
  /** The Threads the handoff groups hold, as last told to `onClaims`. */
  let claimed: ReadonlySet<string> = new Set();
  const tellClaims = (next: ReadonlySet<string>): void => {
    if (next.size === claimed.size && [...next].every((threadId) => claimed.has(threadId))) return;
    claimed = next;
    options.onClaims?.(new Set(next));
  };

  const openThread = (threadId: string): void => {
    void api.navigate?.openThread(threadId).catch((error: unknown) => {
      if (!api.signal.aborted) console.warn("codexhost could not open the Thread", error);
    });
  };

  /** The Thread of a branch of Web's: its row's key, or the branch's own attribute. */
  const threadOfBranch = (branch: Element): string | null =>
    threadIdOfRowKey(branch.querySelector(ROW_SELECTOR)?.getAttribute("data-row-key") ?? null) ??
    (branch.getAttribute("data-thread-branch") || null);

  /** Sidebar rows Web shows: each top-level branch with its Thread, by list, in order. */
  const nativeBranches = (): Map<Element, { branch: HTMLElement; threadId: string }[]> => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root;
    const lists = new Map<Element, { branch: HTMLElement; threadId: string }[]>();
    for (const branch of scope.querySelectorAll<HTMLElement>(BRANCH_SELECTOR)) {
      if (branch.closest(MOUNT_SELECTOR)) continue;
      const list = branch.parentElement;
      if (!list || list.closest(BRANCH_SELECTOR)) continue;
      const row = branch.querySelector<HTMLElement>(ROW_SELECTOR);
      const threadId = threadIdOfRowKey(row?.getAttribute("data-row-key") ?? null);
      if (!row || !threadId) continue;
      let entries = lists.get(list);
      if (!entries) lists.set(list, (entries = []));
      entries.push({ branch, threadId });
    }
    return lists;
  };

  const chineseLocale = (): boolean =>
    /^zh\b/iu.test(root.documentElement.lang || view.navigator.language || "");

  /** An icon Web draws for `agent` elsewhere in the sidebar. */
  const sampledIcon = (agent: string | undefined): Element | null => {
    if (!agent) return null;
    for (const icon of root.querySelectorAll(ICON_SELECTOR)) {
      if (icon.getAttribute("data-harness-id") === agent && !icon.closest(MOUNT_SELECTOR))
        return icon;
    }
    return null;
  };

  /** A plain top-level row of Web's to copy the look of a row from. */
  const templateRow = (): HTMLElement | null => {
    let fallback: HTMLElement | null = null;
    for (const row of root.querySelectorAll<HTMLElement>(
      `${ROW_SELECTOR}[data-thread-depth="0"]`,
    )) {
      if (row.closest(MOUNT_SELECTOR) || !row.closest(BRANCH_SELECTOR)) continue;
      fallback ??= row;
      if (row.getAttribute("aria-selected") !== "true" && !row.hasAttribute("aria-expanded"))
        return row;
    }
    return fallback;
  };

  /** A row for a Thread Web shows nowhere in the list, in the look of Web's rows. */
  const drawnBranch = (threadId: string, info: HandoffThreadInfo): HTMLElement | null => {
    const template = templateRow();
    const templateBranch = template?.closest<HTMLElement>(BRANCH_SELECTOR);
    if (!template || !templateBranch) return null;
    const branch = templateBranch.cloneNode(false) as HTMLElement;
    let holder: HTMLElement = branch;
    // Keep the wrappers between the branch and its row (Web's hover card).
    const chain: HTMLElement[] = [];
    for (
      let node = template.parentElement;
      node && node !== templateBranch;
      node = node.parentElement
    )
      chain.unshift(node);
    for (const wrapper of chain) {
      const copy = wrapper.cloneNode(false) as HTMLElement;
      holder.append(copy);
      holder = copy;
    }
    holder.append(template.cloneNode(true));
    const mirror = mirrorOf(branch);
    const row = mirror.querySelector<HTMLElement>(`[${MIRROR_KEY_ATTRIBUTE}]`);
    if (!row) return null;
    row.setAttribute(MIRROR_KEY_ATTRIBUTE, `handoff:${threadId}`);
    row.setAttribute("aria-selected", "false");
    row.removeAttribute("aria-current");
    row.removeAttribute("aria-expanded");
    for (const element of row.querySelectorAll(SUMMARY_SELECTOR)) element.remove();
    for (const element of row.querySelectorAll(LEADING_SLOT_SELECTOR)) element.replaceChildren();
    const icon = row.querySelector(ICON_SELECTOR);
    const sample = sampledIcon(info.agent);
    const agent = info.agent ?? "codex";
    let describedHarness: { name: string; icon?: string } | undefined;
    const describeAgent = () => (describedHarness ??= api.harnesses?.describe(agent));
    if (icon) {
      if (sample) icon.replaceWith(sample.cloneNode(true));
      else {
        // The icon Web serves for the agent (`/harness-icons/<id>`), without its framing.
        const described = describeAgent();
        const name = described?.name ?? agent;
        icon.setAttribute("data-harness-id", agent);
        icon.setAttribute("aria-label", name);
        icon.setAttribute("title", name);
        const image = root.createElement("img");
        image.src =
          described?.icon ??
          new URL(`harness-icons/${encodeURIComponent(agent)}`, root.baseURI).href;
        image.width = ICON_PX;
        image.height = ICON_PX;
        image.alt = "";
        image.draggable = false;
        icon.replaceChildren(image);
      }
    }
    const title = row.querySelector<HTMLElement>(TITLE_SELECTOR);
    const titleText = title?.firstElementChild ?? title;
    if (titleText) {
      const fallbackTitle =
        info.title ?? describeAgent()?.name ?? (agent === "codex" ? "Codex" : agent);
      titleText.textContent = fallbackTitle;
    }
    // The trailing cell: the time first, then Web's row buttons, which act on Web's own row.
    const trailing = title?.nextElementSibling;
    const time = trailing?.firstElementChild;
    if (trailing && time) {
      for (const sibling of [...trailing.children]) if (sibling !== time) sibling.remove();
      time.removeAttribute("data-session-status");
      time.textContent =
        info.updatedAt === undefined ? "" : webTimeLabel(info.updatedAt, now(), chineseLocale());
    }
    return mirror;
  };

  const unitOf = (group: Group, wrapper: HTMLElement): Unit | undefined =>
    group.units.find((unit) => group.wrappers.get(unit.threadId) === wrapper);

  const groupOf = (container: HTMLElement): Group | undefined => {
    for (const group of groups.values()) if (group.mount.container === container) return group;
    return undefined;
  };

  /**
   * Folds or unfolds a chain's older Threads. What the user expands is remembered, a chain expanded
   * for the open Thread included once it is folded and expanded again by hand; what the user folds
   * is no longer expanded either way.
   */
  const toggleHandoff = (chainKey: string, container: HTMLElement): void => {
    if (disposed || api.signal.aborted) return;
    const focused =
      root.activeElement !== null &&
      container.contains(root.activeElement) &&
      closestElement(root.activeElement, `[${FOLD_ATTRIBUTE}]`) !== null;
    if (isFoldExpanded(chainKey)) {
      rememberedFolds.delete(chainKey);
      revealedFolds.delete(chainKey);
    } else {
      rememberedFolds.add(chainKey);
    }
    saveFolds();
    apply();
    if (focused) {
      const button = container.querySelector<HTMLElement>(`[${FOLD_ATTRIBUTE}="${chainKey}"]`);
      button?.focus({ preventScroll: true });
    }
  };

  const wire = (container: HTMLElement): void => {
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"]) {
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    }
    container.addEventListener(
      "click",
      (event) => {
        const fold = closestElement(event.target, `[${FOLD_ATTRIBUTE}]`);
        if (fold && container.contains(fold)) {
          event.preventDefault();
          event.stopPropagation();
          const chainKey = fold.getAttribute(FOLD_ATTRIBUTE);
          if (chainKey) toggleHandoff(chainKey, container);
          return;
        }
        const wrapper = closestElement(event.target, `.${UNIT_CLASS}`);
        const group = groupOf(container);
        const unit = wrapper && group ? unitOf(group, wrapper) : undefined;
        if (!wrapper || !unit) return;
        event.preventDefault();
        event.stopPropagation();
        if (!unit.native) {
          openThread(unit.threadId);
          return;
        }
        forwardPress(
          view,
          wrapper,
          wrapper.firstElementChild,
          unit.native,
          event.target as Element,
        );
      },
      { signal },
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const fold = closestElement(event.target, `[${FOLD_ATTRIBUTE}]`);
        if (!fold || !container.contains(fold)) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
        const chainKey = fold.getAttribute(FOLD_ATTRIBUTE);
        if (chainKey) toggleHandoff(chainKey, container);
      },
      { signal },
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const wrapper = closestElement(event.target, `.${UNIT_CLASS}`);
        const group = groupOf(container);
        const unit = wrapper && group ? unitOf(group, wrapper) : undefined;
        if (!wrapper || !unit) return;
        event.preventDefault();
        event.stopPropagation();
        if (!unit.native) return;
        forwardMenu(
          view,
          wrapper.firstElementChild,
          unit.native,
          event.target as Element,
          event.clientX,
          event.clientY,
        );
      },
      { signal },
    );
  };

  const disposeGroup = (key: string): void => {
    const group = groups.get(key);
    if (!group) return;
    groups.delete(key);
    group.mount.dispose();
  };

  /** Whether an element takes up room on the page and is not hidden. */
  const shows = (element: HTMLElement): boolean =>
    element.offsetWidth > 0 &&
    element.offsetHeight > 0 &&
    view.getComputedStyle(element).visibility !== "hidden";

  /**
   * Web's agent icon of a row; on a row without one, as a Role Thread's, the first stand-in for it
   * that shows, in the order of ICON_STAND_INS; else none.
   */
  const agentIconOf = (row: Element): HTMLElement | null => {
    const icon = row.querySelector<HTMLElement>(ICON_SELECTOR);
    if (icon) return icon;
    for (const selector of ICON_STAND_INS)
      for (const candidate of row.querySelectorAll<HTMLElement>(selector))
        if (shows(candidate)) return candidate;
    return null;
  };

  /**
   * Where the words of a summary line under a row start, as Web lays its own out: those of the
   * row's own summary line while it shows one; else at what Web sets before the title, a group's
   * name or a Role's label, that shows; else at the title.
   */
  const summaryStartOf = (row: Element): number | null => {
    const summary = row.querySelector<HTMLElement>(SUMMARY_SELECTOR);
    if (summary && shows(summary)) {
      // Offsets here run left to right, as the sidebar does.
      const padding = Number.parseFloat(view.getComputedStyle(summary).paddingLeft);
      return layoutOffset(summary).x + (Number.isFinite(padding) ? padding : 0);
    }
    for (const selector of TITLE_PREFIXES)
      for (const prefix of row.querySelectorAll<HTMLElement>(selector))
        if (shows(prefix)) return layoutOffset(prefix).x;
    const title = row.querySelector<HTMLElement>(TITLE_SELECTOR);
    return title ? layoutOffset(title).x : null;
  };

  /**
   * On the copy of an older Thread's row without an agent icon, marks the stand-in that shows in
   * its place, so it fades as an agent icon does. A row with none of them fades no more than its
   * title: the state's mark and the time keep their look.
   */
  const markStandIns = (group: Group): void => {
    for (const wrapper of group.wrappers.values()) {
      const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (!row) continue;
      const standIn =
        row.hasAttribute(HANDED_OFF_ATTRIBUTE) && !row.querySelector(ICON_SELECTOR)
          ? agentIconOf(row)
          : null;
      for (const marked of row.querySelectorAll(`[${ICON_MARK_ATTRIBUTE}]`))
        if (marked !== standIn) marked.removeAttribute(ICON_MARK_ATTRIBUTE);
      if (standIn && !standIn.hasAttribute(ICON_MARK_ATTRIBUTE))
        standIn.setAttribute(ICON_MARK_ATTRIBUTE, "");
    }
  };

  /**
   * Starts the line where Web would start a summary line under the newest Thread's row (see
   * summaryStartOf), from the rows as laid out; it does not change their layout. Positions come
   * from layout offsets, which leave out the transforms Web glides moved rows with. Among
   * children, it also places the parent's guide beside the line and the copies: where Web's stem
   * of the parent runs and how wide its elbows are, as Web draws them for the host, else from the
   * icons; from where the host's elbow leaves the stem down to the first copy, or on to the next
   * child Web shows; and where each copy's elbow meets its icon. A row without an agent icon is
   * measured from its stand-in, else from the row itself.
   */
  const measure = (group: Group): void => {
    const container = group.mount.container;
    if (container.offsetHeight === 0) return;
    markStandIns(group);
    const iconOrRow = (row: HTMLElement): HTMLElement => agentIconOf(row) ?? row;
    const px = (value: number) => `${String(Math.round(value * 2) / 2)}px`;
    const set = (element: HTMLElement, name: string, value: string | null) => {
      if (value === null) element.style.removeProperty(name);
      else if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
    };
    const box = layoutOffset(container);
    const headRow =
      group.mode === "root"
        ? group.host.querySelector<HTMLElement>(ROW_SELECTOR)
        : container.querySelector<HTMLElement>(`.${UNIT_CLASS} [${MIRROR_KEY_ATTRIBUTE}]`);
    const start = headRow ? summaryStartOf(headRow) : null;
    if (start !== null) set(container, "--cxh-title-x", px(start - box.x));
    setAttribute(container, GUIDES_ATTRIBUTE, group.level === "child" && group.guides ? "" : null);
    const headIcon = headRow ? iconOrRow(headRow) : null;
    if (group.level !== "child" || !group.guides || !headRow || !headIcon) {
      setAttribute(container, LEAD_ATTRIBUTE, null);
      return;
    }
    const iconMiddle = (icon: HTMLElement) =>
      layoutOffset(icon).y + (icon.offsetHeight || ICON_PX) / 2;
    const drawn = view.getComputedStyle(group.host, "::before");
    let guideX = Number.parseFloat(drawn.getPropertyValue("left"));
    let elbow = Number.parseFloat(drawn.getPropertyValue("width"));
    if (Number.isFinite(guideX)) guideX += layoutOffset(group.host).x - box.x;
    if (!Number.isFinite(guideX) || !Number.isFinite(elbow) || elbow <= 0) {
      // Web's stem runs down from the middle of the parent's icon; its elbow ends 6px before a
      // child's icon. A whole row tells neither, so this needs the icons or their stand-ins.
      const parentRow = group.host.parentElement?.parentElement?.querySelector(ROW_SELECTOR);
      const parentIcon = parentRow ? agentIconOf(parentRow) : null;
      const ownIcon = agentIconOf(headRow);
      if (!parentIcon || !ownIcon) return;
      guideX =
        layoutOffset(parentIcon).x + (parentIcon.offsetWidth || ICON_PX) / 2 + 0.5 - box.x;
      elbow = layoutOffset(ownIcon).x - box.x - guideX - 6;
    }
    set(container, "--cxh-guide-x", px(guideX));
    set(container, "--cxh-elbow-w", px(Math.max(4, elbow)));
    const leadTop = iconMiddle(headIcon) - box.y - ELBOW_LEAVES_PX;
    const olderUnits = [...container.children].filter(
      (child): child is HTMLElement =>
        child instanceof view.HTMLElement && child.getAttribute(SIBLING_ATTRIBUTE) === "older",
    );
    const first = olderUnits[0];
    const leadEnd = first
      ? layoutOffset(first).y - box.y
      : group.followed
        ? container.offsetHeight + ROW_GAP_PX
        : null;
    setAttribute(container, LEAD_ATTRIBUTE, leadEnd === null ? null : "");
    set(container, "--cxh-lead-top", leadEnd === null ? null : px(leadTop));
    set(container, "--cxh-lead-h", leadEnd === null ? null : px(leadEnd - leadTop));
    olderUnits.forEach((unit, index) => {
      const row = unit.querySelector<HTMLElement>(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (row) set(unit, "--cxh-icon-cy", px(iconMiddle(iconOrRow(row)) - layoutOffset(unit).y));
      const last = index === olderUnits.length - 1 && !group.followed;
      setAttribute(unit, GUIDE_END_ATTRIBUTE, last ? "end" : null);
    });
  };

  const listIds = new WeakMap<Element, string>();
  let nextListId = 0;
  const listKey = (list: Element): string => {
    let id = listIds.get(list);
    if (id === undefined) listIds.set(list, (id = String((nextListId += 1))));
    return id;
  };

  /** The line under the newest Thread, which folds or unfolds the chain's older Threads. */
  const renderFold = (group: Group): HTMLElement => {
    const { fold } = group;
    const chinese = chineseLocale();
    let line = group.foldLine;
    if (!line) {
      line = root.createElement("div");
      line.className = FOLD_CLASS;
      const button = root.createElement("button");
      button.type = "button";
      button.className = SUMMARY_CLASS;
      line.append(button);
      group.foldLine = line;
    }
    const signature = JSON.stringify([chinese, fold]);
    const button = line.firstElementChild;
    if (line.dataset.signature !== signature && button) {
      button.setAttribute(FOLD_ATTRIBUTE, fold.chainKey);
      button.setAttribute("aria-expanded", String(fold.expanded));
      button.setAttribute("aria-label", handedOffLabel(fold.title, fold, chinese));
      // As Web's summary line, a count that needs the user is colored with what leads it; the
      // word that leads the Threads below keeps the line's color, so only their counts take one.
      button.replaceChildren(
        ...handedOffParts(fold, chinese).flatMap((part, index): Node[] => {
          const before = `${index > 0 ? HANDED_OFF_SEPARATOR : ""}${part.lead ?? ""}`;
          if (!part.activity) return [root.createTextNode(`${before}${part.text}`)];
          const span = root.createElement("span");
          span.setAttribute("data-cxh-activity", part.activity);
          span.textContent = part.lead ? part.text : `${before}${part.text}`;
          return part.lead ? [root.createTextNode(before), span] : [span];
        }),
      );
      line.dataset.signature = signature;
    }
    return line;
  };

  const renderUnits = (
    group: Group,
    info: (threadId: string) => HandoffThreadInfo | undefined,
    mirrored: Set<HTMLElement>,
  ): void => {
    const container = group.mount.container;
    const wrappers: HTMLElement[] = [];
    const next = new Map<string, HTMLElement>();
    group.units.forEach((unit) => {
      let wrapper = group.wrappers.get(unit.threadId);
      if (!wrapper) {
        wrapper = root.createElement("div");
        wrapper.className = UNIT_CLASS;
      }
      let signature: string;
      if (unit.native) {
        mirrored.add(unit.native);
        signature = `mirror:${mirrors.signature(unit.native)}`;
        if (wrapper.dataset.signature !== signature || wrapper.dataset.native !== "1") {
          wrapper.replaceChildren(mirrorOf(unit.native));
          wrapper.dataset.native = "1";
        }
      } else {
        const described = info(unit.threadId) ?? {};
        signature = `drawn:${JSON.stringify(described)}:${chineseLocale() ? "zh" : "en"}:${String(
          Math.floor(now() / 60_000),
        )}`;
        if (wrapper.dataset.signature !== signature || wrapper.dataset.native !== "0") {
          const drawn = drawnBranch(unit.threadId, described);
          wrapper.replaceChildren(...(drawn ? [drawn] : []));
          wrapper.dataset.native = "0";
        }
        // Open, running or waiting, as Web would mark the row if it showed one.
        const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        if (row) {
          const open = unit.threadId === activeThreadId;
          setAttribute(row, "aria-selected", String(open));
          setAttribute(row, "aria-current", open ? "page" : null);
          setAttribute(row, DRAWN_STATE_ATTRIBUTE, busy.get(unit.threadId) ?? null);
        }
      }
      wrapper.dataset.signature = signature;
      // The copy's own row of an older Thread stands behind; the rows of its tree do not.
      const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (row) setAttribute(row, HANDED_OFF_ATTRIBUTE, unit.older ? "" : null);
      setAttribute(
        wrapper,
        SIBLING_ATTRIBUTE,
        group.level === "child" ? (unit.older ? "older" : "head") : null,
      );
      wrappers.push(wrapper);
      next.set(unit.threadId, wrapper);
    });
    group.wrappers = next;
    const line = renderFold(group);
    // The newest Thread's own row first, its copy in virtual mode; then the line.
    const [head, ...rest] = wrappers;
    const children: HTMLElement[] =
      group.mode === "virtual" && head ? [head, line, ...rest] : [line, ...wrappers];
    const current = [...container.children];
    if (
      current.length !== children.length ||
      children.some((child, index) => current[index] !== child)
    )
      container.replaceChildren(...children);
    const gap = `${String(ROW_GAP_PX)}px`;
    if (container.style.getPropertyValue("--cxh-gap") !== gap)
      container.style.setProperty("--cxh-gap", gap);
  };

  /**
   * What a Thread's row says that needs the user: running or waiting, as the Thread tree says, or as
   * Web marks its own row, which also says when it is unread.
   */
  const stateOf = (
    threadId: string,
    native: HTMLElement | null,
  ): "running" | "pending" | "unread" | null => {
    const state = busy.get(threadId);
    if (state === "running") return "running";
    if (state === "waiting") return "pending";
    const status = native
      ?.querySelector(ROW_SELECTOR)
      ?.querySelector("[data-session-status]")
      ?.getAttribute("data-session-status");
    if (status === "ongoing") return "running";
    if (status === "warning") return "pending";
    return status === "done" ? "unread" : null;
  };

  /** A Thread's title as its row shows it, or as the Thread tree says. */
  const titleOf = (
    threadId: string,
    native: HTMLElement | null,
    info: (id: string) => HandoffThreadInfo | undefined,
  ): string => {
    const described = info(threadId);
    const agentId =
      native?.querySelector(ICON_SELECTOR)?.getAttribute("data-harness-id")?.trim() ||
      described?.agent ||
      "codex";
    return (
      native?.querySelector(ROW_SELECTOR)?.querySelector(TITLE_SELECTOR)?.textContent?.trim() ||
      described?.title?.trim() ||
      api.harnesses?.describe(agentId)?.name ||
      (agentId === "codex" ? "Codex" : agentId)
    );
  };

  /** The open Thread and every Thread it is shown under, as the Thread tree says. */
  const wayUpFrom = (threadId: string | null): Set<string> => {
    const way = new Set<string>();
    for (
      let current: string | undefined = threadId ?? undefined;
      current !== undefined && !way.has(current) && way.size <= MAX_ANCESTRY;
      current = parentOf(current)
    )
      way.add(current);
    return way;
  };

  /** The Thread Web marks open in its sidebar, for a host that does not tell it. */
  const openOnPage = (): string | null => {
    for (const row of root.querySelectorAll('[data-row-key][aria-current="page"]'))
      if (!row.closest(MOUNT_SELECTOR)) return threadIdOfRowKey(row.getAttribute("data-row-key"));
    return null;
  };

  const apply = (): void => {
    applyScheduled = false;
    if (rafId !== undefined) {
      view.cancelAnimationFrame?.(rafId);
      rafId = undefined;
    }
    if (disposed || api.signal.aborted) return;

    const lists = nativeBranches();
    // Threads Web shows in no list are drawn from what the Thread tree or link snapshot says of them.
    const info = (threadId: string): HandoffThreadInfo | undefined =>
      Object.hasOwn(handoffs.threads, threadId) ? handoffs.threads[threadId] : undefined;
    const corroborated = new Set(handoffs.corroborated);
    // The open Thread and the Threads it is shown under, which expand the chains they are older in.
    const opened = activeThreadId ?? openOnPage();
    const openWay = wayUpFrom(opened);
    /** Expands a chain once for the open Thread, when it is one of `older` or in one's tree. */
    const reveal = (chainKey: string, older: readonly string[]): void => {
      if (opened === null || !older.some((threadId) => openWay.has(threadId))) {
        foldsRevealedFor.delete(chainKey);
        return;
      }
      if (foldsRevealedFor.get(chainKey) === opened) return;
      foldsRevealedFor.set(chainKey, opened);
      if (!isFoldExpanded(chainKey)) revealedFolds.add(chainKey);
    };

    // Chains at the top level of a list, and chains among the children of one parent.
    const allChains = handoffChains(handoffs.links, () => true, parentOf);
    const chains = allChains.filter(([newest]) => newest !== undefined && parentOf(newest) === undefined);
    const childChains = allChains.filter(
      ([newest]) => newest !== undefined && parentOf(newest) !== undefined,
    );
    const nextMarks = new Map<Element, Mark>();
    const liveGroups = new Set<string>();
    const mirrored = new Set<HTMLElement>();
    const hosts = new Set<HTMLElement>();
    const holding = new Set<string>();

    /**
     * Shows a chain where its topmost member stands among `branchOf`'s branches: in the newest
     * Thread's own branch when that is the topmost, otherwise in place of the topmost one's.
     * `drawable` are the chain's Threads to show, newest first.
     */
    const placeChain = (
      key: string,
      level: "top" | "child",
      drawable: readonly string[],
      branchOf: ReadonlyMap<string, HTMLElement>,
      position: ReadonlyMap<string, number>,
    ): Group | undefined => {
      const present = drawable.filter((threadId) => branchOf.has(threadId));
      const [head] = drawable;
      if (present.length === 0 || drawable.length < 2 || head === undefined) return undefined;
      const topmost = present.reduce((best, threadId) =>
        (position.get(threadId) ?? 0) < (position.get(best) ?? 0) ? threadId : best,
      );
      const mode = topmost === head ? "root" : "virtual";
      const host = branchOf.get(topmost);
      if (!host) return undefined;
      const groupKey = `${key}\u0000${head}`;
      liveGroups.add(groupKey);
      hosts.add(host);

      // The chain is named by where it started, as the sidebar shows it.
      const chainKey = handoffChainKey(drawable);
      const older = drawable.slice(1);
      reveal(chainKey, older);
      const counts = { running: 0, pending: 0, unread: 0 };
      for (const threadId of older) {
        const state = stateOf(threadId, branchOf.get(threadId) ?? null);
        if (state) counts[state] += 1;
      }
      const fold: GroupFold = {
        chainKey,
        expanded: isFoldExpanded(chainKey),
        count: older.length,
        ...counts,
        children: busyBelow(older),
        title: titleOf(head, branchOf.get(head) ?? null, info),
      };
      // Virtual mode shows the newest Thread too; the older ones show while expanded.
      const units: Unit[] = [
        ...(mode === "virtual" ? [head] : []),
        ...(fold.expanded ? older : []),
      ].map((threadId) => ({
        threadId,
        native: branchOf.get(threadId) ?? null,
        older: threadId !== head,
      }));
      for (const threadId of present) {
        const branch = branchOf.get(threadId);
        if (!branch) continue;
        if (branch === host) {
          if (mode === "virtual") nextMarks.set(branch, "anchor");
        } else {
          nextMarks.set(branch, "hidden");
        }
      }
      let group = groups.get(groupKey);
      if (
        group &&
        (group.host !== host || group.mode !== mode || !group.mount.container.isConnected)
      ) {
        disposeGroup(groupKey);
        group = undefined;
      }
      if (!group) {
        const mount = api.dom.mount(host, "append");
        if (!mount) return undefined;
        mount.container.classList.add(GROUP_CLASS);
        mount.container.setAttribute("role", "group");
        mount.container.setAttribute("data-mode", mode);
        if (level === "child") mount.container.setAttribute(LEVEL_ATTRIBUTE, "child");
        wire(mount.container);
        group = {
          key: groupKey,
          host,
          mode,
          level,
          guides: false,
          followed: false,
          mount,
          wrappers: new Map(),
          units,
          foldLine: null,
          fold,
        };
        groups.set(groupKey, group);
      }
      group.units = units;
      group.fold = fold;
      for (const threadId of drawable) holding.add(threadId);
      renderUnits(group, info, mirrored);
      // Web may add its own children after the group; the group stays last in the branch.
      if (host.lastElementChild !== group.mount.container) host.append(group.mount.container);
      return group;
    };

    for (const [list, entries] of lists) {
      const position = new Map<string, number>();
      const branchOf = new Map<string, HTMLElement>();
      entries.forEach(({ branch, threadId }, index) => {
        if (branchOf.has(threadId)) return;
        branchOf.set(threadId, branch);
        position.set(threadId, index);
      });
      for (const chain of chains) {
        if (!chain.some((threadId) => branchOf.has(threadId))) continue;
        // A Thread Web shows nowhere in the list is drawn from what the Thread tree says of it.
        const drawable = chain.filter((threadId) => {
          if (branchOf.has(threadId)) return true;
          const described = info(threadId);
          return (
            described?.archived !== true &&
            (Boolean(described?.title) || corroborated.has(threadId))
          );
        });
        placeChain(listKey(list), "top", drawable, branchOf, position);
      }
    }

    // Chains among the children of one parent, in every group of children Web shows for it. Web
    // lists every child of an expanded parent, so only the Threads it shows there take part.
    const nextGuideEnds = new Set<Element>();
    const branchesOf = new Map<string, HTMLElement[]>();
    for (const branch of (root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root).querySelectorAll<HTMLElement>(
      BRANCH_SELECTOR,
    )) {
      if (branch.closest(MOUNT_SELECTOR)) continue;
      const threadId = threadOfBranch(branch);
      if (threadId === null) continue;
      let list = branchesOf.get(threadId);
      if (!list) branchesOf.set(threadId, (list = []));
      list.push(branch);
    }
    /** Each group of children the chains below stand in, with the groups standing in it. */
    const childGroups = new Map<HTMLElement, Group[]>();
    for (const chain of childChains) {
      const parentId = parentOf(chain[0] ?? "");
      if (parentId === undefined) continue;
      for (const parentBranch of branchesOf.get(parentId) ?? []) {
        const children = parentBranch.querySelector<HTMLElement>(':scope > [role="group"]');
        if (!children) continue;
        const position = new Map<string, number>();
        const branchOf = new Map<string, HTMLElement>();
        [...children.children].forEach((child, index) => {
          if (!(child instanceof view.HTMLElement) || !child.hasAttribute("data-thread-branch")) return;
          const threadId = threadOfBranch(child);
          if (threadId === null || branchOf.has(threadId)) return;
          branchOf.set(threadId, child);
          position.set(threadId, index);
        });
        const drawable = chain.filter((threadId) => branchOf.has(threadId));
        const group = placeChain(`child\u0000${listKey(children)}`, "child", drawable, branchOf, position);
        if (!group) continue;
        let placed = childGroups.get(children);
        if (!placed) childGroups.set(children, (placed = []));
        placed.push(group);
      }
    }
    // Where Web draws the parent's guides as web.css knows them, the guide ends at the last child
    // shown: at the host's elbow, the group drawing the rest beside its line and copies, and at the
    // last of Web's own children shown when hidden ones follow it.
    for (const [children, placed] of childGroups) {
      const shown = [...children.children].filter(
        (child): child is HTMLElement =>
          child instanceof view.HTMLElement &&
          child.hasAttribute("data-thread-branch") &&
          nextMarks.get(child) !== "hidden",
      );
      const sample = shown[0];
      const guides =
        children.matches(GUIDE_SELECTOR) && sample !== undefined && repaintsGuide(sample, view);
      const last = shown.at(-1);
      if (guides && last && last !== children.lastElementChild) nextGuideEnds.add(last);
      for (const group of placed) {
        group.guides = guides;
        group.followed = shown.indexOf(group.host) < shown.length - 1;
        if (guides) nextGuideEnds.add(group.host);
      }
    }

    for (const key of [...groups.keys()]) if (!liveGroups.has(key)) disposeGroup(key);
    for (const [element, mark] of nextMarks) setMark(element, mark);
    for (const element of [...marks.keys()]) if (!nextMarks.has(element)) setMark(element, null);
    setGuideEnds(nextGuideEnds);
    mirrors.release(mirrored);
    for (const host of observedHosts) {
      if (hosts.has(host)) continue;
      resizeObserver?.unobserve(host);
      observedHosts.delete(host);
    }
    for (const host of hosts) {
      if (observedHosts.has(host)) continue;
      resizeObserver?.observe(host);
      observedHosts.add(host);
    }
    for (const group of groups.values()) measure(group);
    tellClaims(holding);
  };

  const scheduleApply = (): void => {
    if (disposed || applyScheduled) return;
    applyScheduled = true;
    if (typeof view.requestAnimationFrame === "function") {
      rafId = view.requestAnimationFrame(() => {
        rafId = undefined;
        apply();
      });
    } else {
      queueMicrotask(apply);
    }
  };

  /** Fallback relevance check used only before `[data-cx-region="sidebar"]` mounts. */
  const touchesSidebarFallback = (mutation: MutationRecord, target: Element): boolean =>
    target.closest(SIDEBAR_REGION_SELECTOR) !== null ||
    [...mutation.addedNodes, ...mutation.removedNodes].some(
      (node) =>
        node.nodeType === 1 &&
        ((node as Element).matches(SIDEBAR_REGION_SELECTOR) ||
          (node as Element).querySelector(`${SIDEBAR_REGION_SELECTOR}, ${BRANCH_SELECTOR}`) !==
            null),
    );

  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: [
      "data-row-key",
      "data-thread-branch",
      "data-session-status",
      "aria-selected",
      "aria-current",
    ],
    onMutations(mutations, attached) {
      if (disposed) return;
      for (const mutation of mutations) {
        const target =
          mutation.target.nodeType === 1
            ? (mutation.target as Element)
            : mutation.target.parentElement;
        if (!target || target.closest(MOUNT_SELECTOR)) continue;
        if (!attached && !touchesSidebarFallback(mutation, target)) continue;
        if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
          continue;
        if (
          mutation.type === "childList" &&
          [...mutation.addedNodes, ...mutation.removedNodes].every(
            (node) => node.nodeType === 1 && (node as Element).matches(MOUNT_SELECTOR),
          )
        )
          continue;
        scheduleApply();
        return;
      }
    },
    onSidebarChange() {
      if (!disposed) scheduleApply();
    },
  });

  // Watch `<html lang>` directly (non-subtree) so locale switches update localized fold/time labels
  // without observing the rest of the document tree.
  const langObserver = new view.MutationObserver(() => {
    if (!disposed) scheduleApply();
  });
  langObserver.observe(root.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
    subtree: false,
  });

  /** What waits or runs below each handoff Thread, as the lines last counted it. */
  let below = "[]";
  const syncHandoffs = (): void => {
    if (disposed) return;
    const next = mergeHandoffs(latestTree, externalLinks.values());
    const nextBusy = busyThreads(next);
    // A line counts what waits or runs below the Threads it folds, which a new tree can change
    // while the handoffs and their own Threads stay as they were.
    const nextBelow = JSON.stringify(
      [...new Set(next.links.flatMap(({ target, source }) => [target, source]))].map((threadId) =>
        busyBelow([threadId]),
      ),
    );
    if (
      sameHandoffs(
        { links: next.links, threads: next.threads },
        { links: handoffs.links, threads: handoffs.threads },
      ) &&
      JSON.stringify(next.corroborated) === JSON.stringify(handoffs.corroborated) &&
      JSON.stringify([...nextBusy]) === JSON.stringify([...busy]) &&
      nextBelow === below
    )
      return;
    handoffs = next;
    busy = nextBusy;
    below = nextBelow;
    scheduleApply();
  };

  // codexhost pushes a new tree when a handoff starts a Thread, and whenever a Thread's title,
  // state or archiving changes; most of those leave the handoffs as they were.
  const stopWatching = threads.watchTree((tree) => {
    if (disposed) return;
    latestTree = tree;
    syncHandoffs();
  });
  const stopThreadLinks = api.signal.aborted
    ? () => undefined
    : subscribeThreadLinks(root, (next) => {
        if (disposed) return;
        if (!applyThreadLinksSnapshot(externalLinks, next)) return;
        syncHandoffs();
      });
  // A drawn row of the open Thread shows it open, as Web's own row of it would.
  let stopSession: (() => void) | undefined;
  const session = (api as WebExtensionApi & WebActiveSessionApi).session;
  if (typeof session?.getActive === "function" && typeof session.onChange === "function") {
    try {
      activeThreadId = session.getActive()?.id ?? null;
      stopSession = session.onChange((active) => {
        const threadId = active?.id ?? null;
        if (disposed || threadId === activeThreadId) return;
        activeThreadId = threadId;
        scheduleApply();
      });
    } catch (error) {
      if (!api.signal.aborted) console.warn("codexhost did not tell the open Thread", error);
    }
  }
  // Drawn rows show a relative time; a pass a minute keeps it current.
  const timer = view.setInterval(scheduleApply, 60_000);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    stopWatching();
    stopThreadLinks();
    stopSession?.();
    view.clearInterval(timer);
    if (rafId !== undefined) view.cancelAnimationFrame?.(rafId);
    sidebarObserver.stop();
    langObserver.disconnect();
    resizeObserver?.disconnect();
    mirrors.dispose();
    for (const key of [...groups.keys()]) disposeGroup(key);
    if (!api.signal.aborted) {
      for (const element of [...marks.keys()]) setMark(element, null);
      setGuideEnds(new Set());
    }
    marks.clear();
    guideEnds.clear();
    tellClaims(new Set());
  };
  api.track(dispose);
  return dispose;
}
