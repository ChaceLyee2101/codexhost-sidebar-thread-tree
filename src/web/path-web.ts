import type { WebExtensionApi, WebExtensionMount } from "@codexhost/shared-contracts";
import {
  pathColorOf,
  pathColorStyle,
  type MarkedPathColor,
  type PathColor,
} from "../path-color.js";
import { createSidebarObserver } from "./sidebar-observer.js";

/**
 * The tree of the open Thread in codexhost Web's sidebar, in the color the extension's settings
 * pick, as on Desktop: at full strength along the way from the tree's root down to the open Thread
 * and below the open Thread, dimmed in the rest of the tree. Other trees keep Web's guides.
 *
 * Web draws the tree and its guides itself (ThreadTreeControls.tsx): a branch holds a Thread's
 * row and, while the Thread is expanded, a group of its children's branches; the group and every
 * branch in it draw their part of the guides. Every group of the open Thread's tree is marked
 * with its tone (`tone-full` below the open Thread, `tone-dim` elsewhere), and in every group on
 * the way, the group (`path`), the branches above the one the way turns into (`path-pass`) and
 * that branch (`path-turn`); web.css repaints the marked guides. Rows mirrored next to a handoff
 * (handoff-web.ts) are the extension's own copies; they carry the same tones in data-cxh-tone and
 * places in data-cxh-path. Nothing of Web's is moved, wrapped or copied for this.
 *
 * Copies of children that continue one another stand among their siblings, right after the host's
 * own content, in the host's branch; Web's own branches of them are hidden. The way to such a copy
 * runs as to a child there: it passes the branches above the host and the host, runs down the
 * stem the group draws beside its line (`pass` on the group's container) and turns into the copy
 * (`turn` on its unit). A child Web shows that the way reaches after the host passes the host's
 * stem and the copies too.
 *
 * Where Web shows the open Thread, its own tree says where the Thread hangs. While a Thread above
 * it is collapsed, Web shows none of the Threads below, and codexhost's Thread tree
 * (`api.threads`) says which collapsed row holds it: the way then ends at that row.
 *
 * The open Thread comes from `api.session`, the color from `api.storage`, the extension's
 * settings. On a host without them, nothing is drawn, or the tree is drawn in the default color.
 */

const BRANCH_ATTRIBUTE = "data-thread-branch";
const GUIDE_ATTRIBUTE = "data-thread-guide";
const GUIDE_GROUP_SELECTOR = `[role="group"][${GUIDE_ATTRIBUTE}]`;
const MOUNT_ATTRIBUTE = "data-cx-web-ext-mount";
const MOUNT_SELECTOR = `[${MOUNT_ATTRIBUTE}]`;
const SIDEBAR_REGION_SELECTOR = '[data-cx-region="sidebar"]';
/** The container of a chain among the children of one parent (handoff-web.ts). */
const SIBLINGS_SELECTOR = '[data-cxh-level="child"]';
/** On each unit of such a chain: the newest Thread's copy (`head`) or an older one's (`older`). */
const SIBLING_ATTRIBUTE = "data-cxh-sibling";
/** Where an element of a mirrored row is on the way. */
const MIRROR_PLACE_ATTRIBUTE = "data-cxh-path";
/** The tone of a group of a mirrored row. */
const MIRROR_TONE_ATTRIBUTE = "data-cxh-tone";
/** Web's own accent color: the one codexhost gives extension pages as `--cx-page-accent`. */
const WEB_ACCENT = "var(--dsw-alias-state-business-primary, #0285ff)";
/** Ancestry longer than this is not followed, as on Desktop. */
const MAX_ANCESTRY = 64;

/** A group on the way, a branch it passes on its way down, and the branch it turns into. */
export type WayPlace = "group" | "pass" | "turn";
const PLACE_MARKS = { group: "path", pass: "path-pass", turn: "path-turn" } as const;

/** How the guides of a group in the open Thread's tree are drawn. */
export type Tone = "dim" | "full";
const TONE_MARKS = { dim: "tone-dim", full: "tone-full" } as const;

/** What codexhost Web tells an extension about the Thread its main view shows. */
interface ActiveSession {
  readonly id: string;
}

/**
 * `api.session` and `api.storage` of codexhost Web's extension API
 * (`packages/shared-contracts/src/web-native-extensions.ts`), which contracts/shared-contracts.ts
 * does not copy. Older hosts hand neither.
 */
interface PathApi {
  readonly session?: Partial<{
    getActive(): ActiveSession | null;
    onChange(listener: (session: ActiveSession | null) => void): () => void;
  }>;
  readonly storage?: Partial<{
    get(): Promise<Record<string, unknown>>;
    onChange(listener: (values: Record<string, unknown>) => void): () => void;
  }>;
}

/** The unit of a copy that stands among its siblings, when `branch` is such a copy. */
function siblingUnitOf(branch: Element): Element | null {
  const unit = branch.parentElement;
  return unit?.hasAttribute(SIBLING_ATTRIBUTE) && unit.parentElement?.matches(SIBLINGS_SELECTOR)
    ? unit
    : null;
}

/** The branch whose group holds `branch`, when it hangs in one; a copy's is its host's. */
function parentBranch(branch: Element): Element | null {
  const host = siblingUnitOf(branch)?.parentElement?.parentElement;
  if (host) return parentBranch(host);
  const group = branch.parentElement;
  const parent = group?.parentElement;
  if (!group || !parent || group.getAttribute("role") !== "group") return null;
  return parent.hasAttribute(BRANCH_ATTRIBUTE) ? parent : null;
}

/** Marks a branch the way passes, and the copies of its siblings in it with the stem beside them. */
function pass(way: Map<Element, WayPlace>, branch: Element): void {
  way.set(branch, "pass");
  const siblings = branch.querySelector(`:scope > ${SIBLINGS_SELECTOR}`);
  if (!siblings) return;
  way.set(siblings, "pass");
  for (const unit of siblings.children)
    if (unit.getAttribute(SIBLING_ATTRIBUTE) === "older") way.set(unit, "pass");
}

/**
 * The groups and branches on the way from `branch` up to its tree's root, by their place. Web
 * draws no guides from the fourth level on; the way goes up through such levels unmarked. A copy
 * that stands among its siblings takes the place of its host's content.
 */
export function wayFrom(branch: Element): Map<Element, WayPlace> {
  const way = new Map<Element, WayPlace>();
  for (let current = branch, parent = parentBranch(current); parent; ) {
    const unit = siblingUnitOf(current);
    const siblings = unit?.parentElement ?? null;
    const host = siblings?.parentElement ?? null;
    const anchor = unit && host ? host : current;
    const group = anchor.parentElement;
    if (group?.hasAttribute(GUIDE_ATTRIBUTE)) {
      way.set(group, "group");
      for (let above = anchor.previousElementSibling; above; above = above.previousElementSibling)
        if (above.hasAttribute(BRANCH_ATTRIBUTE)) pass(way, above);
      if (!unit || !siblings || unit.getAttribute(SIBLING_ATTRIBUTE) !== "older") {
        // The newest Thread's copy stands where the host's own row stood.
        way.set(anchor, "turn");
      } else {
        way.set(anchor, "pass");
        way.set(siblings, "pass");
        for (let before = unit.previousElementSibling; before; before = before.previousElementSibling)
          if (before.getAttribute(SIBLING_ATTRIBUTE) === "older") way.set(before, "pass");
        way.set(unit, "turn");
      }
    }
    current = parent;
    parent = parentBranch(current);
  }
  return way;
}

/**
 * Whether Web still draws a branch's guide the way web.css repaints it: as the branch's ::before,
 * shaped by a mask whose first layer is the one-pixel stem and whose next is the elbow's image,
 * with the elbow placed at --dsh-thread-icon-center-y. web.css changes only the background under
 * that mask, so the shape is Web's; without the mask, repainting could fill the guide's whole box
 * or color the wrong part, so the tree is then not marked at all and Web's guides stay as Web draws
 * them. Only what web.css never changes is read: on a marked branch the background is its own.
 */
export function repaintsGuide(branch: Element, view: Window): boolean {
  const guide = view.getComputedStyle(branch, "::before");
  const read = (name: string): string =>
    (guide.getPropertyValue(name) || guide.getPropertyValue(`-webkit-${name}`)).trim();
  const content = guide.getPropertyValue("content").trim();
  const mask = read("mask-image");
  return (
    content !== "" &&
    content !== "none" &&
    content !== "normal" &&
    /^linear-gradient\(/u.test(mask) &&
    /\burl\(/u.test(mask) &&
    /^1px\b/u.test(read("mask-size")) &&
    view.getComputedStyle(branch).getPropertyValue("--dsh-thread-icon-center-y").trim() !== ""
  );
}

const elementOf = (node: Node | null): Element | null =>
  node?.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);

/**
 * One kind of mark: on Web's own elements through the host (`api.dom.mark`), and on rows the
 * extension mirrors, which are its own, as an attribute.
 */
function marking<T extends string>(
  api: WebExtensionApi,
  names: Readonly<Record<T, string>>,
  mirrorAttribute: string,
) {
  /** Web's own elements, marked through the host. */
  const marked = new Map<Element, T>();
  /** Elements of mirrored rows, which carry their value themselves. */
  const tagged = new Map<Element, T>();

  const mark = (element: Element, value: T | null): void => {
    const current = marked.get(element);
    if (current === value) return;
    if (current) api.dom.unmark(element, names[current]);
    if (value) {
      api.dom.mark(element, names[value]);
      marked.set(element, value);
    } else {
      marked.delete(element);
    }
  };

  const tag = (element: Element, value: T | null): void => {
    if (value) {
      if (element.getAttribute(mirrorAttribute) !== value)
        element.setAttribute(mirrorAttribute, value);
      tagged.set(element, value);
    } else {
      element.removeAttribute(mirrorAttribute);
      tagged.delete(element);
    }
  };

  return {
    /** Gives every element of `next` its value, and takes it away from every other one. */
    show(next: ReadonlyMap<Element, T>): void {
      for (const element of [...marked.keys()]) if (!next.has(element)) mark(element, null);
      for (const element of [...tagged.keys()]) if (!next.has(element)) tag(element, null);
      for (const [element, value] of next) {
        if (element.closest(MOUNT_SELECTOR)) tag(element, value);
        else mark(element, value);
      }
    },
    /** Takes every mark away; after an abort, the host has taken its own away itself. */
    clear(aborted: boolean): void {
      if (!aborted) for (const element of [...marked.keys()]) mark(element, null);
      marked.clear();
      for (const element of [...tagged.keys()]) tag(element, null);
    },
  };
}

export function activateWebPath(
  api: WebExtensionApi,
  options: { root?: Document } = {},
): () => void {
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const { session, storage } = api as WebExtensionApi & PathApi;
  let disposed = false;
  let openThreadId: string | null = null;
  /** Each Thread's parent, as codexhost's Thread tree reports it; empty without one. */
  let parents: Readonly<Record<string, unknown>> = {};
  let color: PathColor = "neutral";
  let scheduled = false;
  let rafId: number | undefined;
  let palette: WebExtensionMount | undefined;
  const places = marking(api, PLACE_MARKS, MIRROR_PLACE_ATTRIBUTE);
  const tones = marking(api, TONE_MARKS, MIRROR_TONE_ATTRIBUTE);
  const stops: Array<() => void> = [];

  const warn = (message: string, error: unknown): void => {
    if (!disposed && !api.signal.aborted) console.warn(message, error);
  };

  /** The Thread of a branch, and the branch it hangs in, up to its tree's root. */
  const lineage = (branch: Element): string[] => {
    const ids: string[] = [];
    for (let current: Element | null = branch; current; current = parentBranch(current))
      ids.push(current.getAttribute(BRANCH_ATTRIBUTE) ?? "");
    return ids;
  };

  /** A Thread's parent as codexhost's Thread tree reports it. */
  const parentOf = (threadId: string): string | undefined => {
    const parent = Object.hasOwn(parents, threadId) ? parents[threadId] : undefined;
    return typeof parent === "string" ? parent : undefined;
  };

  /** The way up from the open Thread as codexhost's Thread tree reports it, without loops. */
  const reportedWay = (threadId: string): string[] => {
    const way = [threadId];
    for (
      let parent = parentOf(threadId);
      parent !== undefined && !way.includes(parent) && way.length <= MAX_ANCESTRY;
      parent = parentOf(parent)
    )
      way.push(parent);
    return way;
  };

  /**
   * Whether the way ends at `branch` in its tree: the branch is the open Thread's, or Web shows
   * none of the Threads below it and it is the Thread on the way (`way`) that holds the open one,
   * hanging where the way says. The open Thread's branch is the end wherever Web shows it.
   */
  const endsAt = (branch: Element, way: readonly string[]): boolean => {
    const threadId = branch.getAttribute(BRANCH_ATTRIBUTE);
    if (threadId === openThreadId) return true;
    const at = threadId === null ? -1 : way.indexOf(threadId);
    if (at <= 0 || branch.querySelector(`:scope > [role="group"] > [${BRANCH_ATTRIBUTE}]`))
      return false;
    return lineage(branch).every((id, index) => way[at + index] === id);
  };

  /**
   * The groups that draw guides in the tree of `top`, a tree's root, and not in another's copy:
   * the copies of its children that stand among their siblings are of its tree.
   */
  const guidesOf = (top: Element): Element[] => {
    const mount = top.closest(MOUNT_SELECTOR);
    return [...top.querySelectorAll(GUIDE_GROUP_SELECTOR)].filter((group) => {
      const own = group.closest(MOUNT_SELECTOR);
      return own === mount || (own !== null && own.matches(SIBLINGS_SELECTOR) && top !== own);
    });
  };

  /** Marks the open Thread's tree in every list that shows it, and unmarks the rest. */
  const apply = (): void => {
    scheduled = false;
    rafId = undefined;
    if (disposed || api.signal.aborted) return;
    const way = new Map<Element, WayPlace>();
    const toned = new Map<Element, Tone>();
    // Without the share of the dimmed color the extension gives the document, a dimmed guide would
    // not be drawn at all: the tree is then left as Web draws it.
    if (openThreadId !== null && palette) {
      const scope = root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root;
      // Rows another extension shows are its own. A child Web shows only as a copy among its
      // siblings is on the way there, not in its hidden branch.
      const hidden = `[data-cx-ext-${api.id}-hidden]`;
      const branches = [...scope.querySelectorAll(`[${BRANCH_ATTRIBUTE}]`)].filter((branch) => {
        const mount = branch.closest(MOUNT_SELECTOR);
        if (mount && mount.getAttribute(MOUNT_ATTRIBUTE) !== api.id) return false;
        const hiddenBranch = branch.closest(hidden);
        return !hiddenBranch || parentBranch(hiddenBranch) === null;
      });
      // Where Web shows the open Thread, its own tree says where the Thread hangs: in every list
      // alike, as Web builds one tree for all of them.
      const shown = branches
        .filter((branch) => branch.getAttribute(BRANCH_ATTRIBUTE) === openThreadId)
        .map(lineage)
        .reduce<string[]>((deepest, ids) => (ids.length > deepest.length ? ids : deepest), []);
      const up = shown.length > 0 ? shown : reportedWay(openThreadId);
      for (const branch of branches) {
        if (!endsAt(branch, up)) continue;
        for (const [element, place] of wayFrom(branch)) way.set(element, place);
        let top = branch;
        for (let parent = parentBranch(top); parent; parent = parentBranch(top)) top = parent;
        const open = branch.getAttribute(BRANCH_ATTRIBUTE) === openThreadId;
        for (const group of guidesOf(top))
          toned.set(group, open && branch.contains(group) ? "full" : "dim");
      }
      // All of Web's guides are drawn alike; one branch shows how.
      const sample = [...toned.keys()]
        .map((group) => group.querySelector(`:scope > [${BRANCH_ATTRIBUTE}]`))
        .find((branch) => branch !== null);
      if (sample && !repaintsGuide(sample, view)) {
        way.clear();
        toned.clear();
      }
    }
    places.show(way);
    tones.show(toned);
  };

  const schedule = (): void => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function")
      rafId = view.requestAnimationFrame(apply);
    else queueMicrotask(apply);
  };

  /** Fallback relevance check used only before `[data-cx-region="sidebar"]` mounts. */
  const touchesTreeFallback = (mutation: MutationRecord): boolean => {
    if (mutation.type === "attributes") return mutation.attributeName !== "data-cx-region";
    if (elementOf(mutation.target)?.closest(SIDEBAR_REGION_SELECTOR)) return true;
    return [...mutation.addedNodes, ...mutation.removedNodes].some(
      (node) =>
        node.nodeType === 1 &&
        ((node as Element).matches(`[${BRANCH_ATTRIBUTE}], ${SIDEBAR_REGION_SELECTOR}`) ||
          (node as Element).querySelector(`[${BRANCH_ATTRIBUTE}]`) !== null),
    );
  };

  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: [BRANCH_ATTRIBUTE, GUIDE_ATTRIBUTE],
    onMutations(mutations, attached) {
      if (disposed) return;
      if (attached ? mutations.length > 0 : mutations.some(touchesTreeFallback)) schedule();
    },
    onSidebarChange() {
      if (!disposed) schedule();
    },
  });

  const showThread = (threadId: string | null): void => {
    if (threadId === openThreadId) return;
    openThreadId = threadId;
    schedule();
  };

  const showColor = (next: PathColor): void => {
    if (disposed || api.signal.aborted || next === color) return;
    const previous = color;
    color = next;
    if (previous !== "neutral") api.dom.unmark(root.documentElement, `path-${previous}`);
    if (next !== "neutral") api.dom.mark(root.documentElement, `path-${next}`);
  };

  /**
   * Puts the stylesheet that gives each color mark its color, and the document the share of the
   * dimmed color, in the document.
   */
  const mountPalette = (): void => {
    try {
      palette = api.dom.mount(root.head ?? root.documentElement);
    } catch (error) {
      warn("codexhost could not add the extension's path colors", error);
    }
    if (!palette) return;
    const style = root.createElement("style");
    // The attribute codexhost Web writes for the mark `path-<color>` (`dom.mark`).
    style.textContent = pathColorStyle(
      (picked: MarkedPathColor) => `data-cx-ext-${api.id}-path-${picked}`,
      WEB_ACCENT,
    );
    palette.container.append(style);
  };
  mountPalette();

  // The open Thread. Web reports later changes only, so the current one is read after subscribing.
  if (typeof session?.getActive === "function" && typeof session.onChange === "function") {
    try {
      stops.push(session.onChange((active) => showThread(active?.id ?? null)));
      showThread(session.getActive()?.id ?? null);
    } catch (error) {
      warn("codexhost could not report the open Thread", error);
    }
  }

  // Where the open Thread hangs while Web shows none of the Threads above it expanded.
  if (typeof api.threads?.watchTree === "function") {
    try {
      stops.push(
        api.threads.watchTree((tree) => {
          const reported: unknown = (tree as { parents?: unknown } | null)?.parents;
          parents =
            typeof reported === "object" && reported !== null
              ? (reported as Record<string, unknown>)
              : {};
          schedule();
        }),
      );
    } catch (error) {
      warn("codexhost could not report the Thread tree", error);
    }
  }

  // The color. Web reports what its settings form saves; the saved values are read once.
  if (typeof storage?.get === "function" && typeof storage.onChange === "function") {
    // A save reported while the settings are still being read is newer than what they return.
    let saved = false;
    try {
      stops.push(
        storage.onChange((values) => {
          saved = true;
          showColor(pathColorOf(values));
        }),
      );
    } catch (error) {
      warn("codexhost could not watch the extension's settings", error);
    }
    const read = storage.get;
    new Promise<Record<string, unknown>>((resolve) => resolve(read.call(storage))).then(
      (values) => {
        if (!saved) showColor(pathColorOf(values));
      },
      (error: unknown) => warn("codexhost could not read the extension's settings", error),
    );
  }

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    sidebarObserver.stop();
    if (rafId !== undefined) view.cancelAnimationFrame?.(rafId);
    for (const stop of stops.splice(0)) {
      try {
        stop();
      } catch {
        // The host is unloading the extension and reclaims the subscription itself.
      }
    }
    // After an abort, the host takes its marks away itself.
    places.clear(api.signal.aborted);
    tones.clear(api.signal.aborted);
    if (!api.signal.aborted && color !== "neutral")
      api.dom.unmark(root.documentElement, `path-${color}`);
    color = "neutral";
    palette?.dispose();
  };
  api.track(dispose);
  return dispose;
}
