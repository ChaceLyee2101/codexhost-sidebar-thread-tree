import type {
  DesktopExtensionApiV1,
  DesktopExtensionStorageApi,
  DesktopSidebarRow,
  DesktopThreadUnreadSnapshot,
  ThreadTreeNode,
  ThreadTreeSnapshot,
  ThreadTreeStatus,
} from "@codexhost/shared-contracts";
import {
  EMPTY_MERGED_HANDOFFS,
  handedOffLabel,
  handedOffParts,
  handoffChainKey,
  mergeHandoffs,
  sameHandoffs,
  type MergedHandoffSnapshot,
} from "./handoff.js";
import {
  applyThreadLinksSnapshot,
  subscribeThreadLinks,
  type ThreadLinksV1,
} from "./thread-links.js";
import { delegationOrder, delegationTimesOfTree } from "./delegation.js";
import {
  SIDEBAR_TREE_OWNED_SELECTOR,
  canRenderSidebarThreadTree,
  clearSidebarThreadTree,
  clearSidebarThreadTreeRow,
  measureSidebarThreadTreeRows,
  mountSidebarThreadTreePathColors,
  renderSidebarThreadTreeRoot,
  renderSidebarThreadTreeVirtual,
  setSidebarThreadTreePathColor,
  setSidebarThreadTreeRowHidden,
  type SidebarHarnessIcon,
  type SidebarThreadTreeDisplay,
  type SidebarThreadTreeHandlers,
  type SidebarThreadTreeLabels,
  type SidebarThreadTreeSummaryTargets,
  type SidebarThreadTreeView,
} from "./dom.js";
import {
  cancelSidebarThreadTreeMotion,
  captureSidebarThreadTreeMotion,
  playSidebarThreadTreeMotion,
} from "./motion.js";
import { pathColorOf, type PathColor } from "./path-color.js";
import {
  planSidebarThreadTree,
  sidebarThreadTreeBranchesBelow,
  sidebarThreadTreeHandoffChains,
  sidebarThreadTreeWay,
  type SidebarThreadTreeActivity,
  type SidebarThreadTreeHandoffFold,
  type SidebarThreadTreeRoot,
  type SidebarThreadTreeRowInput,
  type SidebarThreadTreeRowPlan,
  type SidebarThreadTreeStatus,
  type SidebarThreadTreeThread,
} from "./tree.js";

/**
 * Shows the Threads a sidebar Thread delegated under it, as the Web sidebar tree does, and keeps
 * Threads that continue one another after a context handoff next to each other, the older ones
 * folded under the newest until the user expands them.
 *
 * The parent relation, context handoffs and Thread states come from `api.threads.watchTree`, and
 * mounted sidebar rows come from `api.sidebar.observeRows`. codexhost before 0.29.0 reports no
 * handoffs, and the tree then shows delegations only. Desktop's unread marks come from
 * `api.threads.watchUnread`; on a host without it the tree shows none. Rows of other Hosts are
 * untouched.
 */

const SIDEBAR_SELECTOR = "[data-app-action-sidebar-scroll]";
const AGENT_ICON_ATTRIBUTE = "data-codexhost-sidebar-agent-icon";
const ACTIVE_ATTRIBUTE = "data-app-action-sidebar-thread-active";
const TITLE_ATTRIBUTE = "data-app-action-sidebar-thread-title";
/** Desktop marks the Composer of the open Thread with its id. */
const COMPOSER_THREAD_ATTRIBUTE = "data-above-composer-conversation-id";
/** Nodes whose arrival or removal changes what the tree shows. */
const WATCHED_SELECTOR = `${SIDEBAR_SELECTOR}, [${COMPOSER_THREAD_ATTRIBUTE}]`;
/**
 * The button in Desktop's header that opens the open Thread's own menu (rename, pin, archive,
 * delete). It is the only menu button of the header toolbar.
 */
const HEADER_MENU_SELECTOR = '[data-app-shell-header-toolbar] button[aria-haspopup="menu"]';
/** How long the main view may take to show a Thread opened for its menu. */
const MENU_WAIT_MS = 5000;
const MENU_POLL_MS = 50;
/** Consecutive checks the Thread must stay alone in the main view before its menu is opened. */
const MENU_SETTLE_CHECKS = 2;
const MAX_REMEMBERED_EXPANDED = 500;
const PLAIN: SidebarThreadTreeRowPlan = { kind: "plain" };
export const SIDEBAR_THREAD_TREE_EXPANDED_KEY = "codexhost.sidebar-thread-tree.expanded.v1";
/** The handoff chains the user expanded, by the Thread each started from. */
export const SIDEBAR_THREAD_TREE_HANDOFF_FOLDS_KEY = "codexhost.sidebar-thread-tree.handoff-folds.v1";
/** At most this many expanded handoff chains are remembered, the latest ones. */
export const SIDEBAR_THREAD_TREE_MAX_HANDOFF_FOLDS = 200;

export type SidebarTreeLocale = "en" | "zh-CN";

/** The wording of the Web sidebar tree. */
export function sidebarThreadTreeLabels(locale: SidebarTreeLocale): SidebarThreadTreeLabels {
  const chinese = locale === "zh-CN";
  return {
    expand: (count) => (chinese ? `展开 ${count} 个子会话` : `Expand ${count} child sessions`),
    collapse: (count) => (chinese ? `收起 ${count} 个子会话` : `Collapse ${count} child sessions`),
    status: (status) =>
      ({
        pending: chinese ? "等待处理" : "Waiting for you",
        running: chinese ? "正在运行" : "Running",
        // Desktop's own word for the mark on its rows.
        unread: chinese ? "未读" : "Unread",
        unknown: chinese ? "状态未知" : "Unknown",
        idle: "",
      })[status],
    children: (count) => (chinese ? `${count} 个子会话` : `${count} child sessions`),
    running: (count) => (chinese ? `${count} 运行中` : `${count} running`),
    // The word of a waiting row's own state: it may wait for an approval or for an answer.
    pending: (count) => (chinese ? `${count} 待处理` : `${count} waiting`),
    unread: (count) => (chinese ? `${count} 未读` : `${count} unread`),
    total: (count) => (chinese ? `共 ${count} 个` : `${count} total`),
    expandSummary: (title, summary) =>
      chinese ? `${title}，${summary}，展开` : `${title}, ${summary}, expand`,
    // Starts with the segment as shown, so it can be named by what it says.
    openFirst: (part, title, count) =>
      chinese
        ? count === 1
          ? `${part}，打开「${title}」`
          : `${part}，打开 ${count} 个中的第一个「${title}」`
        : count === 1
          ? `${part}, open “${title}”`
          : `${part}, open the first of ${count}, “${title}”`,
    // Desktop's own name for the menu it opens.
    actions: chinese ? "聊天操作" : "Chat actions",
    // The same words as on the Web.
    handedOff: (fold) => handedOffParts(fold, chinese),
    handedOffLabel: (title, fold) => handedOffLabel(title, fold, chinese),
  };
}

export interface ExpandedStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SidebarThreadTreeOptions {
  /** Whether Desktop lays out a row's list; a collapsed project keeps its rows mounted. */
  isRowListVisible?(row: HTMLElement): boolean;
  storage?: ExpandedStorage | null;
  root?: Document;
}

/** The Thread ids saved under `key`. */
function readIds(storage: ExpandedStorage | null, key: string): Set<string> {
  try {
    const value: unknown = JSON.parse(storage?.getItem(key) ?? "[]");
    if (Array.isArray(value))
      return new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0));
  } catch {
    // An unreadable preference starts collapsed.
  }
  return new Set();
}

function detectLocale(doc: Document): SidebarTreeLocale {
  const lang = doc.documentElement.lang.trim() || doc.defaultView?.navigator.language || "";
  return /^zh\b/iu.test(lang) ? "zh-CN" : "en";
}

/**
 * Whether a Thread in the tree no longer exists. The Host keeps the delegation of a deleted
 * Thread and still lists it, but cannot read it: its status is unknown, it has no title, and
 * Desktop has no row for it. Such a row could not be opened or acted on, so it is left out.
 * A Thread the Host has not read yet looks the same but usually has a Desktop row; it shows once
 * the Host reads it.
 */
function isDeleted(
  threadId: string,
  node: ThreadTreeNode,
  rows: ReadonlyMap<string, readonly HTMLElement[]>,
): boolean {
  return node.status === "unknown" && !node.title?.trim() && !rows.has(threadId);
}

function mapTreeStatus(status: ThreadTreeStatus): SidebarThreadTreeStatus {
  if (status === "waiting") return "pending";
  if (status === "running") return "running";
  if (status === "unknown") return "unknown";
  return "idle";
}

function defaultIsListVisible(list: HTMLElement): boolean {
  if (list.getClientRects().length > 0) return true;
  // In non-layout environments (e.g. jsdom), no element reports client rects unless mocked.
  const doc = list.ownerDocument;
  return (doc.body ?? doc.documentElement).getClientRects().length === 0;
}

function collectSampledIcons(rows: readonly DesktopSidebarRow[]): Map<string, Element> {
  const icons = new Map<string, Element>();
  for (const row of rows) {
    if (!row.isConnected()) continue;
    const host = row.element.querySelector<HTMLElement>(`[${AGENT_ICON_ATTRIBUTE}]`);
    if (!host) continue;
    const harnessId = host.getAttribute(AGENT_ICON_ATTRIBUTE);
    if (!harnessId || icons.has(harnessId)) continue;
    const graphic = host.querySelector(":scope > img, :scope > svg");
    if (graphic) icons.set(harnessId, graphic);
  }
  return icons;
}

function iconSignature(sampled: Element | undefined, iconUrl: string | undefined): string {
  if (sampled) {
    const tag = sampled.tagName.toLowerCase();
    if (tag === "img") {
      const img = sampled as HTMLImageElement;
      return `img:${img.getAttribute("src") ?? ""}:${img.style.borderRadius}:${img.style.background}:${img.style.padding}`;
    }
    if (tag === "svg") return `svg:${sampled.innerHTML}`;
  }
  if (iconUrl) return `url:${iconUrl}`;
  return "fallback";
}

/** A local Thread row Desktop has mounted. */
interface MountedRow {
  element: HTMLElement;
  threadId: string;
}

/** One `api.threads.watchUnread` subscription. */
interface UnreadWatch {
  stop: () => void;
}

function sameUnread(left: ReadonlyMap<string, boolean>, right: ReadonlyMap<string, boolean>) {
  if (left.size !== right.size) return false;
  for (const [threadId, unread] of left) if (right.get(threadId) !== unread) return false;
  return true;
}

/** A recent child can serve as a virtual parent only when the project is not already showing that tree. */
function preferProjectTree(
  rows: readonly (MountedRow & SidebarThreadTreeRowInput & { renderable: boolean })[],
  plans: Map<string, SidebarThreadTreeRowPlan>,
  nodes: Readonly<Record<string, ThreadTreeNode>>,
  focus: Element | null,
): void {
  const projectChildren = new Map<string, Set<string>>();
  for (const row of rows) {
    const plan = plans.get(row.key);
    if (
      plan?.kind !== "root" ||
      plan.handoff?.length ||
      !row.renderable ||
      !row.element.closest("[data-app-action-sidebar-project-list-id]") ||
      row.element.closest('[hidden],[inert],[aria-hidden="true"]')
    )
      continue;
    let children = projectChildren.get(plan.tree.threadId);
    if (!children) projectChildren.set(plan.tree.threadId, (children = new Set()));
    for (const node of plan.tree.nodes) children.add(node.threadId);
  }
  if (!projectChildren.size) return;
  const duplicates = new Map<string, Set<string>>();
  for (const row of rows) {
    const plan = plans.get(row.key);
    if (
      plan?.kind !== "virtual" ||
      plan.handoff?.length ||
      row.element.closest("[data-app-action-sidebar-project-list-id]") ||
      row.element
        .closest("[data-sidebar-project-container-id]")
        ?.getAttribute("data-sidebar-project-container-id") !== "chats"
    )
      continue;
    const drawn = projectChildren.get(plan.tree.threadId);
    if (drawn) duplicates.set(row.list + ":" + plan.tree.threadId, drawn);
  }
  if (!duplicates.size) return;
  for (const row of rows) {
    const plan = plans.get(row.key);
    if (plan?.kind !== "virtual" && plan?.kind !== "hidden") continue;
    const rootId = plan.kind === "virtual" ? plan.tree.threadId : plan.rootId;
    const drawn = duplicates.get(row.list + ":" + rootId);
    if (!drawn) continue;
    const hide =
      row.renderable &&
      drawn.has(row.threadId) &&
      nodes[row.threadId]?.status === "idle" &&
      !row.element.contains(focus) &&
      !row.element.matches(
        '[aria-busy="true"],[data-app-action-sidebar-thread-active="true"],[data-app-action-sidebar-thread-selected="true"],[data-app-action-sidebar-thread-pinned="true"]',
      ) &&
      !row.element.querySelector('[aria-busy="true"],[role="progressbar"]');
    plans.set(row.key, hide ? { kind: "hidden", rootId } : PLAIN);
  }
}

export function activate(
  api: DesktopExtensionApiV1,
  options: SidebarThreadTreeOptions = {},
): () => void {
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const storage =
    options.storage !== undefined
      ? options.storage
      : (() => {
          try {
            return view.localStorage;
          } catch {
            return null;
          }
        })();

  let disposed = false;
  let observedRows: readonly DesktopSidebarRow[] = [];
  let snapshot: ThreadTreeSnapshot | undefined;
  /** External Thread link snapshots from page events, keyed by provider ID. */
  const externalLinks = new Map<string, ThreadLinksV1>();
  /** Merged context handoffs of the latest tree and external links. */
  let handoffs: MergedHandoffSnapshot = EMPTY_MERGED_HANDOFFS;
  /** The handoff chains the user expanded, remembered when Desktop opens again. */
  const rememberedFolds = readIds(storage, SIDEBAR_THREAD_TREE_HANDOFF_FOLDS_KEY);
  /**
   * The handoff chains expanded only to show the open Thread, for this window: it is one of their
   * older Threads, or in the tree of one.
   */
  const revealedFolds = new Set<string>();
  /** The open Thread each chain was last expanded for, so the user can fold it again meanwhile. */
  const foldsRevealedFor = new Map<string, string>();
  const isFoldExpanded = (chainKey: string): boolean =>
    rememberedFolds.has(chainKey) || revealedFolds.has(chainKey);
  /** Delegation times of the latest snapshot, by child Thread; none before codexhost reports them. */
  let delegationTimes: ReadonlyMap<string, number> = new Map();
  /** The Threads the user expanded, remembered when Desktop opens again. */
  const remembered = readIds(storage, SIDEBAR_THREAD_TREE_EXPANDED_KEY);
  /**
   * The Threads expanded only to show the open Thread. They hold for this window and are never
   * saved, so the sidebar does not stay expanded wherever the user has looked.
   */
  const revealed = new Set<string>();
  const isExpanded = (threadId: string): boolean =>
    remembered.has(threadId) || revealed.has(threadId);
  /** The open Thread whose ancestors were already expanded for it. */
  let expandedForThreadId: string | null = null;
  /** The Threads of the latest pass, as the tree was laid out from them. */
  let laidOut: ReadonlyMap<string, SidebarThreadTreeThread> = new Map();
  let applyScheduled = false;
  let rafId: number | undefined;
  const listIds = new WeakMap<Element, string>();
  let nextListId = 0;
  let lastTouchedRows = new Set<HTMLElement>();
  /** Desktop's unread marks of the tree's Threads; a Thread whose state is unknown is absent. */
  let unread: ReadonlyMap<string, boolean> = new Map();
  /** The Threads the newest watch covers, sorted and joined. */
  let unreadKey = "";
  /** The newest watch, and the one whose marks are shown. They differ while a new watch starts. */
  let currentWatch: UnreadWatch | null = null;
  let reportingWatch: UnreadWatch | null = null;
  /** The color the way to the open Thread is drawn in, from the extension's settings. */
  let pathColor: PathColor = "neutral";
  let stopSettings: (() => void) | null = null;
  let stopThreadLinks: (() => void) | null = null;

  const saveExpanded = (): void => {
    try {
      storage?.setItem(
        SIDEBAR_THREAD_TREE_EXPANDED_KEY,
        JSON.stringify([...remembered].slice(-MAX_REMEMBERED_EXPANDED)),
      );
    } catch {
      // The choice still holds for this window.
    }
  };

  const saveFolds = (): void => {
    try {
      storage?.setItem(
        SIDEBAR_THREAD_TREE_HANDOFF_FOLDS_KEY,
        JSON.stringify([...rememberedFolds].slice(-SIDEBAR_THREAD_TREE_MAX_HANDOFF_FOLDS)),
      );
    } catch {
      // The choice still holds for this window.
    }
  };

  const localMountedRows = (): {
    mounted: MountedRow[];
    sharedItems: Set<HTMLElement>;
  } => {
    const itemCounts = new Map<HTMLElement, number>();
    for (const row of observedRows) {
      if (!row.isConnected()) continue;
      const item = row.element.closest<HTMLElement>('[role="listitem"]');
      if (item) itemCounts.set(item, (itemCounts.get(item) ?? 0) + 1);
    }
    const sharedItems = new Set<HTMLElement>();
    for (const [item, count] of itemCounts) {
      if (count !== 1) sharedItems.add(item);
    }
    const mounted: MountedRow[] = [];
    for (const row of observedRows) {
      if (!row.isLocal || !row.threadId || !row.isConnected()) continue;
      mounted.push({ element: row.element, threadId: row.threadId });
    }
    return { mounted, sharedItems };
  };

  const byThread = (rows: readonly MountedRow[]): Map<string, HTMLElement[]> => {
    const map = new Map<string, HTMLElement[]>();
    for (const { element, threadId } of rows) {
      const list = map.get(threadId);
      if (list) list.push(element);
      else map.set(threadId, [element]);
    }
    return map;
  };

  /** The sidebar list a row belongs to; each list shows a tree once. */
  const listOf = (row: HTMLElement): string => {
    const list = row.closest('[role="listitem"]')?.parentElement ?? row;
    let id = listIds.get(list);
    if (id === undefined) listIds.set(list, (id = String((nextListId += 1))));
    return id;
  };

  const navigate = (threadId: string): void => {
    void api.navigate.openThread(threadId).catch((error: unknown) => {
      if (!api.signal.aborted) console.warn("codexhost could not open the delegated Thread", error);
    });
  };

  /** The Threads whose Composer the main view shows; Desktop shows one at a time. */
  const composerThreadIds = (): Set<string> => {
    const shown = new Set<string>();
    const all = new Set<string>();
    for (const portal of root.querySelectorAll(`[${COMPOSER_THREAD_ATTRIBUTE}]`)) {
      const threadId = portal.getAttribute(COMPOSER_THREAD_ATTRIBUTE);
      if (!threadId) continue;
      all.add(threadId);
      // Desktop hides the portal itself while nothing sits above the Composer, and hides the
      // Composers of earlier views further up, so a shown Composer has the portal's place laid out.
      if (
        portal.getClientRects().length > 0 ||
        (portal.parentElement?.getClientRects().length ?? 0) > 0
      )
        shown.add(threadId);
    }
    // A hidden Composer of an earlier view may still name its own Thread.
    return shown.size > 0 ? shown : all;
  };

  /** The open Thread: the Composer names it even when it has no sidebar row. */
  const openThreadId = (rows: ReadonlyMap<string, HTMLElement[]>): string | null => {
    const composers = composerThreadIds();
    if (composers.size === 1) return [...composers][0] ?? null;
    for (const [threadId, list] of rows) {
      if (list.some((row) => row.getAttribute(ACTIVE_ATTRIBUTE) === "true")) return threadId;
    }
    return null;
  };

  const cancelScheduledApply = (): void => {
    if (!applyScheduled) return;
    applyScheduled = false;
    if (rafId !== undefined && typeof view.cancelAnimationFrame === "function") {
      view.cancelAnimationFrame(rafId);
      rafId = undefined;
    }
  };

  const toggle = (threadId: string, source: Element, wholeTree = false): void => {
    if (disposed || api.signal.aborted) return;
    // The whole tree is the one the user sees: every Thread below with Threads of its own
    // follows `threadId`, so collapsing it all and expanding it again shows one level.
    const changed = [threadId];
    if (wholeTree && snapshot) {
      const shown = { parents: snapshot.parents, threads: laidOut };
      changed.push(...sidebarThreadTreeBranchesBelow(shown, threadId));
    }
    const item = source.closest<HTMLElement>('[role="listitem"]');
    // Every level that changes turns its arrow, one drawn only once expanded included.
    const motion = item
      ? captureSidebarThreadTreeMotion(item, new Map(changed.map((id) => [id, isExpanded(id)])))
      : null;
    // What the user expands is remembered, a revealed Thread included once it is collapsed and
    // expanded again by hand; what the user collapses is no longer expanded either way.
    const expand = !isExpanded(threadId);
    for (const id of changed) {
      if (expand) {
        remembered.add(id);
      } else {
        remembered.delete(id);
        revealed.delete(id);
      }
    }
    saveExpanded();
    // Laid out now, so the motion can start from the positions just recorded.
    apply();
    if (motion) {
      playSidebarThreadTreeMotion(motion, (overlay, viewport) =>
        api.dom.mount(overlay, viewport, "append"),
      );
    }
  };

  /** Each Thread's mounted Desktop rows, as of the latest pass. */
  let nativeRows = new Map<string, HTMLElement[]>();
  const nativeRow = (threadId: string): HTMLElement | null =>
    nativeRows.get(threadId)?.find((element) => element.isConnected) ?? null;

  /** Desktop's menu button for `threadId`, once the main view shows that Thread alone. */
  const headerMenuOf = (threadId: string): HTMLElement | null => {
    const composers = composerThreadIds();
    if (composers.size !== 1 || !composers.has(threadId)) return null;
    const triggers = [...root.querySelectorAll<HTMLElement>(HEADER_MENU_SELECTOR)];
    const shown = triggers.filter((trigger) => trigger.getClientRects().length > 0);
    const candidates = shown.length > 0 ? shown : triggers;
    const trigger = candidates.length === 1 ? candidates[0] : undefined;
    if (!trigger || trigger.matches(":disabled") || trigger.getAttribute("aria-disabled") === "true")
      return null;
    return trigger;
  };

  let menuRequest = 0;
  /**
   * Opens Desktop's own menu of a Thread that has no Desktop row. Desktop offers such a Thread's
   * actions only in its header, so the Thread is opened first; once the main view has shown it
   * alone for a moment, Desktop's header menu opens. If the Thread does not show in time, or the
   * user asks for another menu meanwhile, nothing opens, so the menu never acts on another Thread.
   */
  const openMenu = (threadId: string): void => {
    if (disposed || api.signal.aborted) return;
    const request = (menuRequest += 1);
    const current = (): boolean => !disposed && !api.signal.aborted && request === menuRequest;
    void (async () => {
      const composers = composerThreadIds();
      if (composers.size !== 1 || !composers.has(threadId)) await api.navigate.openThread(threadId);
      const deadline = Date.now() + MENU_WAIT_MS;
      let trigger: HTMLElement | null = null;
      let settled = 0;
      while (current() && settled < MENU_SETTLE_CHECKS && Date.now() < deadline) {
        await new Promise((resolve) => view.setTimeout(resolve, MENU_POLL_MS));
        const found = headerMenuOf(threadId);
        settled = found !== null && found === trigger ? settled + 1 : found ? 1 : 0;
        trigger = found;
      }
      if (!current() || !trigger || settled < MENU_SETTLE_CHECKS || !trigger.isConnected) return;
      if (trigger.getAttribute("aria-expanded") === "true") return;
      trigger.focus({ preventScroll: true });
      // Desktop opens the menu from the keyboard as from a press, with focus on its first item.
      trigger.dispatchEvent(
        new view.KeyboardEvent("keydown", {
          key: "ArrowDown",
          code: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      );
    })().catch((error: unknown) => {
      if (!api.signal.aborted) console.warn("codexhost could not open the Thread's menu", error);
    });
  };

  /**
   * Folds or unfolds the older Threads of a handoff chain. What the user expands is remembered, a
   * chain expanded for the open Thread included once it is folded and expanded again by hand; what
   * the user folds is no longer expanded either way.
   */
  const toggleHandoff = (chainKey: string, source: Element): void => {
    if (disposed || api.signal.aborted) return;
    const item = source.closest<HTMLElement>('[role="listitem"]');
    const motion = item ? captureSidebarThreadTreeMotion(item) : null;
    if (isFoldExpanded(chainKey)) {
      rememberedFolds.delete(chainKey);
      revealedFolds.delete(chainKey);
    } else {
      // Added last, so the latest choices are the ones remembered.
      rememberedFolds.add(chainKey);
    }
    saveFolds();
    apply();
    if (motion) {
      playSidebarThreadTreeMotion(motion, (overlay, viewport) =>
        api.dom.mount(overlay, viewport, "append"),
      );
    }
  };

  // A row press only opens: on the Web it also folds the open Thread, but on Desktop the first
  // press of a double-click on the open row's title is the start of a rename.
  const handlers: SidebarThreadTreeHandlers = {
    toggle,
    open: navigate,
    native: nativeRow,
    menu: openMenu,
    toggleHandoff,
  };

  const stopWatch = (watch: UnreadWatch | null): void => {
    try {
      watch?.stop();
    } catch {
      // The host is unloading the extension and reclaims the watch itself.
    }
  };

  const setUnread = (next: ReadonlyMap<string, boolean>): void => {
    if (sameUnread(next, unread)) return;
    unread = next;
    scheduleApply();
  };

  /**
   * Watches Desktop's unread marks of `threadIds`. codexhost reports every Thread as unknown when
   * a watch starts, so the previous watch keeps the marks until the new one knows something.
   */
  const watchUnread = (threadIds: readonly string[]): void => {
    const threads = api.threads;
    if (!threads.watchUnread || disposed || api.signal.aborted) return;
    const ids = [...new Set(threadIds)].sort();
    const key = ids.join("\n");
    if (key === unreadKey) return;
    unreadKey = key;
    // A watch that never reported is replaced outright.
    if (currentWatch !== reportingWatch) stopWatch(currentWatch);
    currentWatch = null;
    if (ids.length === 0) {
      stopWatch(reportingWatch);
      reportingWatch = null;
      setUnread(new Map());
      return;
    }
    const entry: UnreadWatch = { stop: () => undefined };
    currentWatch = entry;
    const receive = (snapshot: DesktopThreadUnreadSnapshot): void => {
      if (disposed || (entry !== currentWatch && entry !== reportingWatch)) return;
      const known = new Map<string, boolean>();
      for (const [threadId, value] of Object.entries(snapshot)) {
        // Null means Desktop's state is not known; it is not a read mark.
        if (typeof value === "boolean") known.set(threadId, value);
      }
      if (entry !== reportingWatch) {
        if (known.size === 0) return;
        const previous = reportingWatch;
        reportingWatch = entry;
        if (previous !== null && previous !== entry) stopWatch(previous);
      }
      setUnread(known);
    };
    try {
      entry.stop = threads.watchUnread(ids, receive);
    } catch (error) {
      // The host refused the watch, or is unloading the extension: no marks from it.
      if (currentWatch === entry) currentWatch = null;
      if (!api.signal.aborted) console.warn("codexhost could not watch unread Threads", error);
    }
  };

  const apply = (): void => {
    cancelScheduledApply();
    if (disposed || api.signal.aborted || !snapshot) return;

    const parents: Readonly<Record<string, string>> = snapshot.parents;
    const nodes: Readonly<Record<string, ThreadTreeNode>> = snapshot.nodes;
    const { mounted, sharedItems } = localMountedRows();
    const visibilityByList = new Map<HTMLElement, boolean>();
    const isRowListVisible = (row: HTMLElement): boolean => {
      if (options.isRowListVisible) return options.isRowListVisible(row);
      const list = row.closest('[role="listitem"]')?.parentElement;
      if (!list) return false;
      let visible = visibilityByList.get(list);
      if (visible === undefined) {
        visible = defaultIsListVisible(list);
        visibilityByList.set(list, visible);
      }
      return visible;
    };
    const rows = byThread(mounted);
    nativeRows = rows;
    const sampledIcons = collectSampledIcons(observedRows);

    const current = openThreadId(rows);
    // Opening a Thread expands its ancestors once; they can be collapsed again afterwards.
    // They are expanded for this window only and not remembered: only what the user expands is.
    // They stay expanded after another Thread is opened, so rows never move under the pointer.
    // The Thread stays pending until the tree places it: it may be open before the tree is read.
    if (current === null || !Object.hasOwn(parents, current)) expandedForThreadId = null;
    else if (current !== expandedForThreadId) {
      expandedForThreadId = current;
      const seen = new Set<string>([current]);
      for (
        let parentId: string | undefined = parents[current];
        parentId !== undefined && !seen.has(parentId);
        parentId = Object.hasOwn(parents, parentId) ? parents[parentId] : undefined
      ) {
        seen.add(parentId);
        if (!isExpanded(parentId)) revealed.add(parentId);
      }
    }

    // Rows of collapsed lists are left to Desktop until they are shown again.
    const planned: (MountedRow & SidebarThreadTreeRowInput & { renderable: boolean })[] = [];
    for (const row of mounted) {
      if (!isRowListVisible(row.element)) continue;
      const item = row.element.closest<HTMLElement>('[role="listitem"]');
      const renderable =
        item !== null &&
        item !== row.element &&
        item.parentElement !== null &&
        !sharedItems.has(item) &&
        canRenderSidebarThreadTree(row.element);
      planned.push({
        ...row,
        key: String(planned.length),
        list: listOf(row.element),
        renderable,
      });
    }

    const corroborated = new Set(handoffs.corroborated);
    const threads = new Map<string, SidebarThreadTreeThread>();
    for (const [threadId, node] of Object.entries(nodes)) {
      threads.set(threadId, {
        status: mapTreeStatus(node.status),
        archived: node.archived,
        deleted: corroborated.has(threadId) ? false : isDeleted(threadId, node, rows),
        // The newest delegation first; Threads without a delegation time keep their id order.
        order: delegationOrder(delegationTimes, threadId),
        unread: unread.get(threadId) === true,
      });
    }
    for (const [threadId, status] of Object.entries(handoffs.statuses)) {
      if (threads.has(threadId)) continue;
      threads.set(threadId, {
        status: mapTreeStatus(status),
        archived: false,
        deleted: false,
        order: delegationOrder(delegationTimes, threadId),
        unread: unread.get(threadId) === true,
      });
    }
    laidOut = threads;
    // The open Thread's tree is drawn in the path color, at full strength along this way.
    const way = new Set(
      current === null ? [] : sidebarThreadTreeWay({ parents, threads }, current),
    );
    // Opening an older Thread of a handoff chain, or a Thread in its tree, expands the chain for
    // this window, once: the user can fold it again while that Thread stays open, and it stays
    // expanded after another Thread opens, so rows never move under the pointer.
    for (const chain of sidebarThreadTreeHandoffChains({
      parents,
      threads,
      handoffs: handoffs.links,
    })) {
      const chainKey = handoffChainKey(chain);
      if (current === null || !chain.slice(1).some((threadId) => way.has(threadId))) {
        foldsRevealedFor.delete(chainKey);
        continue;
      }
      if (foldsRevealedFor.get(chainKey) === current) continue;
      foldsRevealedFor.set(chainKey, current);
      if (!isFoldExpanded(chainKey)) revealedFolds.add(chainKey);
    }
    const plans = planSidebarThreadTree({
      parents,
      threads,
      rows: planned,
      expanded: isExpanded,
      handoffs: handoffs.links,
      handoffExpanded: isFoldExpanded,
    });
    // A tree whose place is a row it cannot be attached to shows nothing in that list, so
    // nothing may be hidden for it there.
    const broken = new Set<string>();
    for (const row of planned) {
      const plan = plans.get(row.key);
      if (!row.renderable && (plan?.kind === "root" || plan?.kind === "virtual"))
        broken.add(`${row.list}\u0000${plan.tree.threadId}`);
    }

    const harnessInfo = (harnessId: string): SidebarHarnessIcon => {
      const described = api.harnesses.describe(harnessId);
      const name = described?.name ?? (harnessId === "codex" ? "Codex" : harnessId);
      const sampled = sampledIcons.get(harnessId);
      const iconUrl = described?.icon;
      return {
        name,
        ...(iconUrl ? { iconUrl } : {}),
        ...(sampled ? { sampled } : {}),
        signature: `${harnessId}|${name}|${iconSignature(sampled, iconUrl)}`,
      };
    };

    const nativeTitle = (threadId: string): string | undefined =>
      rows.get(threadId)?.[0]?.getAttribute(TITLE_ATTRIBUTE)?.trim() || undefined;
    /** The agent codexhost marks on a Thread's Desktop row. */
    const nativeAgent = (threadId: string): string | undefined =>
      rows
        .get(threadId)?.[0]
        ?.querySelector(`[${AGENT_ICON_ATTRIBUTE}]`)
        ?.getAttribute(AGENT_ICON_ATTRIBUTE)
        ?.trim() || undefined;
    const display = (threadId: string): SidebarThreadTreeDisplay => {
      const node = Object.hasOwn(nodes, threadId) ? nodes[threadId] : undefined;
      const fallback =
        !node && Object.hasOwn(handoffs.threads, threadId) ? handoffs.threads[threadId] : undefined;
      const harnessId = node?.harnessId ?? fallback?.agent ?? nativeAgent(threadId) ?? "codex";
      const harness = harnessInfo(harnessId);
      const describedTitle = node
        ? node.title?.trim() || undefined
        : fallback?.title?.trim() || undefined;
      return {
        title: nativeTitle(threadId) ?? describedTitle ?? harness.name,
        agent: harnessId,
        harness,
        current: threadId === current,
        way: way.has(threadId),
      };
    };
    /** What a collapsed summary's waiting and unread segments open, with their rows' titles. */
    const opensOf = (activity: SidebarThreadTreeActivity): SidebarThreadTreeSummaryTargets => {
      const { firstPending, firstUnread } = activity;
      return {
        ...(firstPending === undefined
          ? {}
          : { pending: { threadId: firstPending, title: display(firstPending).title } }),
        ...(firstUnread === undefined
          ? {}
          : { unread: { threadId: firstUnread, title: display(firstUnread).title } }),
      };
    };
    const viewOf = (
      tree: SidebarThreadTreeRoot,
      handoff: readonly SidebarThreadTreeRoot[] = [],
      handoffFold?: SidebarThreadTreeHandoffFold,
    ): SidebarThreadTreeView => ({
      ...tree,
      nodes: tree.nodes.map((node) => ({
        ...node,
        ...display(node.threadId),
        opens: opensOf(node.activity),
      })),
      root: display(tree.threadId),
      opens: opensOf(tree.activity),
      ...(handoff.length > 0 ? { handoff: handoff.map((unit) => viewOf(unit)) } : {}),
      ...(handoff.length > 0 && handoffFold ? { handoffFold } : {}),
    });
    const locale = detectLocale(root);
    const labels = sidebarThreadTreeLabels(locale);

    preferProjectTree(planned, plans, nodes, root.activeElement);
    const resolved = planned.map((row) => {
      const plan = plans.get(row.key) ?? PLAIN;
      return !row.renderable ||
        (plan.kind === "hidden" && broken.has(`${row.list}\u0000${plan.rootId}`))
        ? { row, plan: PLAIN }
        : { row, plan };
    });
    // Every list that shows a tree is measured before anything is written.
    measureSidebarThreadTreeRows(
      api.id,
      resolved
        .filter(({ plan }) => plan.kind === "root" || plan.kind === "virtual")
        .map(({ row }) => row.element),
    );

    const touched = new Set<HTMLElement>();
    for (const { row, plan } of resolved) {
      touched.add(row.element);
      if (plan.kind === "root" || plan.kind === "virtual") {
        setSidebarThreadTreeRowHidden(api, row.element, false);
        const render =
          plan.kind === "root" ? renderSidebarThreadTreeRoot : renderSidebarThreadTreeVirtual;
        render(
          api,
          row.element,
          viewOf(plan.tree, plan.handoff, plan.handoffFold),
          labels,
          handlers,
          locale,
        );
        continue;
      }
      clearSidebarThreadTreeRow(api, row.element);
      setSidebarThreadTreeRowHidden(api, row.element, plan.kind === "hidden");
    }
    for (const { element } of mounted) {
      if (touched.has(element)) continue;
      clearSidebarThreadTreeRow(api, element);
      setSidebarThreadTreeRowHidden(api, element, false);
    }
    for (const previous of lastTouchedRows) {
      if (touched.has(previous) || !previous.isConnected) continue;
      clearSidebarThreadTreeRow(api, previous);
      setSidebarThreadTreeRowHidden(api, previous, false);
    }
    lastTouchedRows = touched;
    syncObserverScope();
  };

  const scheduleApply = (): void => {
    if (disposed || api.signal.aborted || applyScheduled) return;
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

  const SIDEBAR_ATTRIBUTE_FILTER = [
    ACTIVE_ATTRIBUTE,
    TITLE_ATTRIBUTE,
    AGENT_ICON_ATTRIBUTE,
    "data-app-action-sidebar-project-collapsed",
    "data-app-action-sidebar-section-collapsed",
  ];
  const FALLBACK_ATTRIBUTE_FILTER = [...SIDEBAR_ATTRIBUTE_FILTER, COMPOSER_THREAD_ATTRIBUTE];

  const isSidebarMutationRelevant = (mutation: MutationRecord, attached: boolean): boolean => {
    const target =
      mutation.target instanceof view.Element ? mutation.target : mutation.target.parentElement;
    if (!target) return false;
    // The module's own nodes must not start another pass.
    if (target.closest(SIDEBAR_TREE_OWNED_SELECTOR)) return false;
    if (!attached) {
      if (mutation.attributeName === COMPOSER_THREAD_ATTRIBUTE) return true;
      const touchesSidebar =
        target.closest(SIDEBAR_SELECTOR) !== null ||
        target.closest('[role="listitem"]') !== null ||
        [...mutation.addedNodes, ...mutation.removedNodes].some(
          (node) =>
            node instanceof view.Element &&
            !node.matches(SIDEBAR_TREE_OWNED_SELECTOR) &&
            (node.matches(WATCHED_SELECTOR) || node.querySelector(WATCHED_SELECTOR) !== null),
        );
      if (!touchesSidebar) return false;
    }
    if (
      mutation.type === "childList" &&
      [...mutation.addedNodes, ...mutation.removedNodes].every(
        (node) => node instanceof view.Element && node.matches(SIDEBAR_TREE_OWNED_SELECTOR),
      )
    )
      return false;
    return true;
  };

  const ObserverCtor = view.MutationObserver ?? globalThis.MutationObserver;
  let observedSidebar: Element | null = null;
  let observedSidebarParent: Element | null = null;
  let trackedComposers: Element[] = [];
  let composerAncestors = new Set<Element>();

  const collectAncestors = (element: Element, into: Set<Element>): void => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement)
      into.add(parent);
  };

  const sidebarObserver = ObserverCtor
    ? new ObserverCtor((mutations) => {
        if (disposed || api.signal.aborted) return;
        if (observedSidebar === null) {
          if (root.querySelector(SIDEBAR_SELECTOR)) {
            bindObservers();
            scheduleApply();
            return;
          }
          if (mutations.some((m) => isSidebarMutationRelevant(m, false))) scheduleApply();
          return;
        }
        if (mutations.some((m) => isSidebarMutationRelevant(m, true))) scheduleApply();
      })
    : null;

  // Watches only `[data-above-composer-conversation-id]` attribute changes (no childList), so
  // streaming DOM mutations in the conversation pane never invoke this observer.
  const composerAttrObserver = ObserverCtor
    ? new ObserverCtor(() => {
        if (disposed || api.signal.aborted) return;
        if (observedSidebar) bindLifecycle();
        scheduleApply();
      })
    : null;

  // Non-subtree (`subtree: false`) lifecycle observer on ancestors of the sidebar scroll container
  // and any mounted composer portals: catches sidebar or composer unmount/remount without ever
  // firing on conversation transcript streaming.
  const lifecycleObserver = ObserverCtor
    ? new ObserverCtor((mutations) => {
        if (disposed || api.signal.aborted) return;
        if (
          !observedSidebar ||
          !observedSidebar.isConnected ||
          !observedSidebar.matches(SIDEBAR_SELECTOR) ||
          observedSidebar.parentElement !== observedSidebarParent
        ) {
          bindObservers();
          scheduleApply();
          return;
        }
        const composerDisconnected = trackedComposers.some(
          (portal) => !portal.isConnected || !portal.hasAttribute(COMPOSER_THREAD_ATTRIBUTE),
        );
        const composerAddedOrViewChanged = mutations.some((mutation) => {
          if (mutation.type !== "childList") return false;
          for (const node of mutation.addedNodes) {
            if (node instanceof view.Element && node.hasAttribute(COMPOSER_THREAD_ATTRIBUTE))
              return true;
          }
          return (
            mutation.target instanceof view.Element &&
            mutation.target !== root.body &&
            mutation.target !== root.documentElement &&
            composerAncestors.has(mutation.target)
          );
        });
        if (composerDisconnected || composerAddedOrViewChanged) {
          bindLifecycle();
          scheduleApply();
        }
      })
    : null;

  const bindLifecycle = (): void => {
    lifecycleObserver?.disconnect();
    trackedComposers = [];
    composerAncestors = new Set<Element>();
    if (!lifecycleObserver || !observedSidebar) return;

    const watched = new Set<Element>();
    collectAncestors(observedSidebar, watched);
    trackedComposers = [...root.querySelectorAll(`[${COMPOSER_THREAD_ATTRIBUTE}]`)];
    for (const portal of trackedComposers) {
      collectAncestors(portal, composerAncestors);
      for (const ancestor of composerAncestors) watched.add(ancestor);
    }
    lifecycleObserver.observe(observedSidebar, {
      attributes: true,
      attributeFilter: ["data-app-action-sidebar-scroll"],
      subtree: false,
    });
    for (const ancestor of watched) {
      lifecycleObserver.observe(ancestor, { childList: true, subtree: false });
    }
  };

  const bindObservers = (): void => {
    sidebarObserver?.disconnect();
    composerAttrObserver?.disconnect();
    lifecycleObserver?.disconnect();
    trackedComposers = [];
    composerAncestors = new Set<Element>();
    if (!sidebarObserver) return;

    const sidebar = root.querySelector(SIDEBAR_SELECTOR);
    if (sidebar) {
      observedSidebar = sidebar;
      observedSidebarParent = sidebar.parentElement;
      sidebarObserver.observe(sidebar, {
        attributes: true,
        attributeFilter: SIDEBAR_ATTRIBUTE_FILTER,
        childList: true,
        subtree: true,
      });
      composerAttrObserver?.observe(root.documentElement, {
        attributes: true,
        attributeFilter: [COMPOSER_THREAD_ATTRIBUTE],
        subtree: true,
      });
      bindLifecycle();
    } else {
      observedSidebar = null;
      observedSidebarParent = null;
      sidebarObserver.observe(root.documentElement, {
        attributes: true,
        attributeFilter: FALLBACK_ATTRIBUTE_FILTER,
        childList: true,
        subtree: true,
      });
    }
  };

  const syncObserverScope = (): void => {
    if (disposed || api.signal.aborted || !sidebarObserver) return;
    if (observedSidebar === null) {
      if (root.querySelector(SIDEBAR_SELECTOR)) bindObservers();
      return;
    }
    if (
      !observedSidebar.isConnected ||
      !observedSidebar.matches(SIDEBAR_SELECTOR) ||
      observedSidebar.parentElement !== observedSidebarParent
    ) {
      bindObservers();
      return;
    }
    const portals = [...root.querySelectorAll(`[${COMPOSER_THREAD_ATTRIBUTE}]`)];
    if (
      portals.length !== trackedComposers.length ||
      portals.some((portal, index) => portal !== trackedComposers[index])
    ) {
      bindLifecycle();
    }
  };

  const disconnectObservers = (): void => {
    sidebarObserver?.disconnect();
    composerAttrObserver?.disconnect();
    lifecycleObserver?.disconnect();
    observedSidebar = null;
    observedSidebarParent = null;
    trackedComposers = [];
    composerAncestors = new Set<Element>();
  };

  bindObservers();

  const stopUnreadWatches = (): void => {
    stopWatch(currentWatch);
    if (reportingWatch !== currentWatch) stopWatch(reportingWatch);
    currentWatch = null;
    reportingWatch = null;
  };

  const showPathColor = (color: PathColor): void => {
    if (disposed || api.signal.aborted || color === pathColor) return;
    pathColor = color;
    setSidebarThreadTreePathColor(api, root, color);
  };

  /**
   * Draws the way to the open Thread in the color the extension's settings pick. Desktop hands
   * its scripts those settings next to this API and reports what its settings form saves. On a
   * host without them, or when they cannot be read, the way keeps the guides' own color.
   */
  const watchSettings = (): void => {
    const storage = (api as { readonly storage?: Partial<DesktopExtensionStorageApi> }).storage;
    if (typeof storage?.get !== "function" || typeof storage.onChange !== "function") return;
    // A save reported while the settings are still being read is newer than what they return.
    let saved = false;
    try {
      stopSettings = storage.onChange((values) => {
        saved = true;
        showPathColor(pathColorOf(values));
      });
    } catch (error) {
      if (!api.signal.aborted) console.warn("codexhost could not watch the extension's settings", error);
    }
    let reading: Promise<Record<string, unknown>>;
    try {
      reading = storage.get();
    } catch (error) {
      reading = Promise.reject(error);
    }
    reading.then(
      (values) => {
        if (!saved) showPathColor(pathColorOf(values));
      },
      (error: unknown) => {
        if (!api.signal.aborted) console.warn("codexhost could not read the extension's settings", error);
      },
    );
  };

  const stopSettingsWatch = (): void => {
    try {
      stopSettings?.();
    } catch {
      // The host is unloading the extension and reclaims the subscription itself.
    }
    stopSettings = null;
  };

  const stopThreadLinksWatch = (): void => {
    try {
      stopThreadLinks?.();
    } catch {
      // The host is unloading the extension.
    }
    stopThreadLinks = null;
  };

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    cancelScheduledApply();
    stopUnreadWatches();
    stopSettingsWatch();
    stopThreadLinksWatch();
    disconnectObservers();
    clearSidebarThreadTree(api, root);
    lastTouchedRows.clear();
  };

  api.track(() => {
    cancelScheduledApply();
    stopUnreadWatches();
    stopSettingsWatch();
    stopThreadLinksWatch();
    disconnectObservers();
    cancelSidebarThreadTreeMotion();
  });

  mountSidebarThreadTreePathColors(api, root);
  watchSettings();
  if (!disposed && !api.signal.aborted) {
    stopThreadLinks = subscribeThreadLinks(root, (next) => {
      if (disposed || api.signal.aborted) return;
      if (!applyThreadLinksSnapshot(externalLinks, next)) return;
      const nextHandoffs = mergeHandoffs(snapshot, externalLinks.values());
      if (sameHandoffs(nextHandoffs, handoffs)) return;
      handoffs = nextHandoffs;
      if (!snapshot) return;
      watchUnread([...Object.keys(snapshot.nodes), ...Object.keys(handoffs.threads)]);
      scheduleApply();
    });
  }

  api.sidebar.observeRows((current) => {
    observedRows = current;
    apply();
  });
  api.threads.watchTree((current) => {
    snapshot = current;
    handoffs = mergeHandoffs(current, externalLinks.values());
    delegationTimes = delegationTimesOfTree(current);
    watchUnread([...Object.keys(current.nodes), ...Object.keys(handoffs.threads)]);
    apply();
  });

  return cleanup;
}
