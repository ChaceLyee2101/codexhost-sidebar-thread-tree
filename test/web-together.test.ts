// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  threadTreeSnapshotSchema,
  type ThreadTreeSnapshot,
  type WebExtensionApi,
} from "@codexhost/shared-contracts";
import { WEB_HANDOFF_FOLDS_KEY } from "../src/web/handoff-web.js";
import { activate } from "../src/web/index.js";

/**
 * The extension's three parts on Web together: handoff groups (handoff-web.ts), the way to the open
 * Thread (path-web.ts) and an expanded parent's agent icon (web.css), on one sidebar.
 */

const ID = "sidebar-thread-tree";
const MARK = `data-cx-ext-${ID}-`;
const MOUNT = "data-cx-web-ext-mount";
const STYLES = ["summary", "ring"] as const;
type TreeStyle = (typeof STYLES)[number];
const cleanups: Array<() => void> = [];

/**
 * codexhost Web's own rules for a row's icon button (Rows.module.css, ThreadTreeRing.module.css),
 * with the build's generated class names spelled plainly, as in test/web-toggle.test.ts.
 */
const WEB_ROW_CSS = `
.identityButton { appearance: none; padding: 0; border: 0; background: transparent; }
.foldChevron { position: absolute; inset: 0; display: none; }
.identityButton[aria-expanded="true"] > :not(.foldChevron) { visibility: hidden; }
.identityButton[aria-expanded="true"] .foldChevron { display: flex; }
@media (hover: hover) and (pointer: fine) {
  .identityButton:hover > :not(.foldChevron),
  .identityButton:focus-visible > :not(.foldChevron) { visibility: hidden; }
  .identityButton:hover .foldChevron,
  .identityButton:focus-visible .foldChevron { display: flex; }
}
.slot { position: relative; display: inline-flex; }
.statusOverlay { display: contents; }
.ring { position: absolute; pointer-events: none; }
`;

const WEB_CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css"),
  "utf8",
);

/** How Web draws a tree guide today, as the computed style of a branch's ::before. */
const GUIDE: Readonly<Record<string, string>> = {
  content: '""',
  "mask-image":
    'linear-gradient(rgba(0, 0, 0, 0) 0px, rgb(0, 0, 0) 0px), url("data:image/svg+xml,<svg/>")',
  "mask-size": "1px calc(100% - 0px), 100% 8px",
};

beforeEach(() => {
  // jsdom computes no pseudo-element styles: the guides are answered as Web draws them.
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    if (pseudo === "::before" && element.matches("[data-thread-guide] > [data-thread-branch]"))
      return { getPropertyValue: (name: string) => GUIDE[name] ?? "" } as CSSStyleDeclaration;
    return computed(element, pseudo);
  });
  const geometry = document.createElement("style");
  geometry.textContent = "[data-thread-branch] { --dsh-thread-icon-center-y: calc(32px / 2); }";
  document.head.append(geometry);
});

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.head.replaceChildren();
  for (const { name } of [...document.documentElement.attributes])
    if (name.startsWith("data-cx-")) document.documentElement.removeAttribute(name);
});

async function settle(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await new Promise((done) => setTimeout(done, 20));
}

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** Web's stylesheet and the extension's, as on a computer with a mouse. */
function useStyles(): void {
  const style = document.createElement("style");
  // jsdom matches no media feature, so the test answers the one both stylesheets ask.
  style.textContent = `${WEB_ROW_CSS}\n${WEB_CSS}`.replaceAll(
    "@media (hover: hover) and (pointer: fine)",
    "@media all",
  );
  document.head.append(style);
}

/**
 * A Thread of Web's sidebar tree: its agent, and its children while it has any. A Role Thread's row
 * shows the Role's round avatar where an agent icon would be, and the Role's label before its
 * title; it has no agent icon.
 */
interface WebThread {
  id: string;
  agent?: string;
  role?: string;
  expanded?: boolean;
  children?: readonly WebThread[];
}

/**
 * A row as Rows.tsx and SessionRowContent.tsx render it. A parent's icon sits in a button that
 * folds the row, with the arrow, an empty decoration, after it; a collapsed parent has a summary
 * line in the summary style, or a ring around its icon in the compact style.
 */
function rowHtml(thread: WebThread, style: TreeStyle): string {
  const parent = (thread.children?.length ?? 0) > 0;
  const expanded = thread.expanded === true;
  const face =
    thread.role === undefined
      ? `<span data-harness-id="${thread.agent ?? "codex"}" role="img" aria-label="${thread.agent ?? "codex"}"><svg></svg></span>`
      : `<span role="img" data-role-avatar aria-label="${thread.role}"><img alt=""></span>`;
  const label =
    thread.role === undefined
      ? ""
      : `<div data-slot="sidebar.session.row.titlePrefix" style="display: contents;"><span data-role-badge>${thread.role}</span></div>`;
  const identity = `<div data-slot="sidebar.session.row.identity" style="display: contents;">${face}</div>${
    parent && !expanded && style === "ring"
      ? '<span class="ring" data-thread-ring="running" aria-hidden="true"><svg></svg></span>'
      : ""
  }<span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span>`;
  const icon = parent
    ? `<button type="button" class="slot identityButton" data-thread-icon-toggle aria-label="Expand" aria-expanded="${String(expanded)}">${identity}<span class="foldChevron" aria-hidden="true"></span></button>`
    : `<span class="slot">${identity}</span>`;
  const summary =
    parent && !expanded && style === "summary"
      ? '<button type="button" data-thread-summary aria-expanded="false" style="padding: 2px 8px;">2 child sessions</button>'
      : "";
  return `<div class="sessionMain">${icon}${label}<span data-session-title="true" class="title"><span class="titleText">Plan ${thread.id}</span></span><span class="trailing"><span class="time">5分钟</span><span class="rowActions"><span><button type="button" aria-label="actions" aria-haspopup="menu" aria-expanded="false"></button></span><span class="quickActions"><button type="button" aria-label="归档会话"></button></span></span></span></div>${summary}`;
}

/**
 * codexhost Web's sidebar list, as ThreadTreeControls.tsx builds it: a branch holds a Thread's
 * row, then, while the Thread is expanded, a group of its children's branches; Web draws the
 * guides of the first three levels. A press on a row opens its Thread; on its icon button or its
 * summary line, it folds the row instead. `open` marks a Thread's rows as Web marks the open one.
 */
function webSidebar(trees: readonly WebThread[], style: TreeStyle = "summary") {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const list = document.createElement("div");
  list.setAttribute("role", "group");
  region.append(list);
  document.body.append(region);
  const presses: string[] = [];

  const build = (thread: WebThread, depth: number): HTMLElement => {
    const branch = document.createElement("div");
    branch.className = "branch";
    branch.setAttribute("data-thread-branch", thread.id);
    const hover = document.createElement("span");
    hover.className = "hover-card";
    const row = document.createElement("div");
    row.className = "sessionRow";
    row.setAttribute("role", "treeitem");
    row.setAttribute("data-row-key", `recent:${thread.id}`);
    row.setAttribute("data-thread-depth", String(depth));
    row.setAttribute("aria-selected", "false");
    row.setAttribute("tabindex", "-1");
    row.setAttribute("draggable", "true");
    if ((thread.children?.length ?? 0) > 0)
      row.setAttribute("aria-expanded", String(thread.expanded === true));
    row.innerHTML = rowHtml(thread, style);
    row.addEventListener("click", (event) => {
      const fold = (event.target as Element).closest(
        "[data-thread-icon-toggle], [data-thread-summary]",
      );
      presses.push(`${fold ? "fold" : "open"} ${thread.id}`);
    });
    hover.append(row);
    branch.append(hover);
    if (thread.expanded && thread.children) {
      const group = document.createElement("div");
      group.className = "children";
      group.setAttribute("role", "group");
      if (depth < 3) group.setAttribute("data-thread-guide", "");
      group.append(...thread.children.map((child) => build(child, depth + 1)));
      branch.append(group);
    }
    return branch;
  };
  list.append(...trees.map((thread) => build(thread, 0)));

  /** Web's own elements, not the extension's copies of them. */
  const own = (selector: string): HTMLElement[] =>
    [...list.querySelectorAll<HTMLElement>(selector)].filter(
      (element) => !element.closest(`[${MOUNT}]`),
    );
  return {
    list,
    presses,
    branch: (threadId: string) =>
      must(own(`[data-thread-branch="${threadId}"]`)[0], `${threadId}'s branch`),
    row: (threadId: string) =>
      must(own(`[data-row-key="recent:${threadId}"]`)[0], `${threadId}'s row`),
    /** Web shows `threadId` in its main view and marks its rows; null shows none. */
    open(threadId: string | null) {
      for (const row of own("[data-row-key]")) {
        const open = row.getAttribute("data-row-key") === `recent:${threadId ?? ""}`;
        row.setAttribute("aria-selected", String(open));
        if (open) row.setAttribute("aria-current", "page");
        else row.removeAttribute("aria-current");
      }
    },
  };
}

/** A Thread tree as codexhost sends it, checked against its contract. */
function tree(
  threads: readonly string[],
  handoffs: Record<string, { sourceThreadId: string; createdAtMs: number }>,
  parents: Record<string, string> = {},
): ThreadTreeSnapshot {
  return threadTreeSnapshotSchema.parse({
    revision: 1,
    parents,
    handoffs,
    nodes: Object.fromEntries(
      threads.map((threadId) => [
        threadId,
        { harnessId: "codex", title: `Plan ${threadId}`, status: "idle", archived: false },
      ]),
    ),
    truncated: false,
  });
}

/**
 * codexhost Web's extension API with everything the extension uses: the Thread tree, the main
 * view's open Thread (`session`), the extension's settings (`storage`), navigation and the DOM
 * helpers. The extension is activated as codexhost Web activates it, through `activate`.
 */
function webApi(
  initial: ThreadTreeSnapshot,
  options: { open?: string | null; settings?: Record<string, unknown> } = {},
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  const treeListeners = new Set<(tree: ThreadTreeSnapshot) => void>();
  const sessionListeners = new Set<(session: { id: string } | null) => void>();
  const settingsListeners = new Set<(values: Record<string, unknown>) => void>();
  let active = options.open ?? null;
  const openThread = vi.fn(async (_threadId: string): Promise<void> => undefined);
  const api = {
    id: ID,
    apiVersion: 1,
    signal: abort.signal,
    dom: {
      mount(target: HTMLElement | string, position: "append" | "prepend" = "append") {
        if (typeof target === "string") return undefined;
        const container = document.createElement("div");
        container.setAttribute(MOUNT, ID);
        target[position](container);
        return { container, dispose: () => container.remove() };
      },
      mark: (target: Element, name: string) => target.setAttribute(`${MARK}${name}`, ""),
      unmark: (target: Element, name: string) => target.removeAttribute(`${MARK}${name}`),
    },
    track: (dispose: () => void) => {
      disposers.push(dispose);
    },
    threads: {
      watchTree(callback: (tree: ThreadTreeSnapshot) => void) {
        treeListeners.add(callback);
        setTimeout(() => callback(initial), 0);
        return () => treeListeners.delete(callback);
      },
    },
    navigate: { openThread },
    harnesses: { describe: () => undefined },
    session: {
      getActive: () => (active === null ? null : { id: active, title: "", running: false }),
      onChange(listener: (session: { id: string } | null) => void) {
        sessionListeners.add(listener);
        return () => sessionListeners.delete(listener);
      },
    },
    ...(options.settings
      ? {
          storage: {
            get: async () => ({ ...options.settings }),
            set: async (values: Record<string, unknown>) => values,
            onChange(listener: (values: Record<string, unknown>) => void) {
              settingsListeners.add(listener);
              return () => settingsListeners.delete(listener);
            },
          },
        }
      : {}),
  } as unknown as WebExtensionApi;
  const stop = activate(api);
  cleanups.push(() => {
    stop();
    abort.abort();
    for (const dispose of disposers) dispose();
  });
  return {
    api,
    stop,
    openThread,
    listeners: () => treeListeners.size + sessionListeners.size + settingsListeners.size,
    /** Web shows another Thread in its main view. */
    open(threadId: string | null) {
      active = threadId;
      for (const listener of [...sessionListeners])
        listener(threadId === null ? null : { id: threadId });
    },
  };
}

/** Where an element is on the way: a host mark on Web's own elements, an attribute on copies. */
function placeOf(element: Element): string | null {
  const places = [
    element.hasAttribute(`${MARK}path`) && "group",
    element.hasAttribute(`${MARK}path-pass`) && "pass",
    element.hasAttribute(`${MARK}path-turn`) && "turn",
  ].filter(Boolean);
  const copied = element.getAttribute("data-cxh-path");
  if (copied !== null) places.push(`mirror ${copied}`);
  return places.length > 0 ? places.join("+") : null;
}

/** Every element on the way in `scope`, in document order: a group by its parent's Thread. */
function way(scope: ParentNode = document): string[] {
  const found: string[] = [];
  for (const element of scope.querySelectorAll("*")) {
    const place = placeOf(element);
    if (place === null) continue;
    const threadId =
      element.getAttribute("data-thread-branch") ??
      `${element.parentElement?.getAttribute("data-thread-branch") ?? "?"}'s children`;
    found.push(`${place} ${threadId}`);
  }
  return found;
}

/**
 * The tone of every group of `scope` that has one, by the Thread whose children it holds: a host
 * mark on Web's own groups, an attribute on copies.
 */
function tones(scope: ParentNode = document): string[] {
  const found: string[] = [];
  for (const element of scope.querySelectorAll("*")) {
    const own = element.hasAttribute(`${MARK}tone-dim`)
      ? "dim"
      : element.hasAttribute(`${MARK}tone-full`)
        ? "full"
        : null;
    const copied = element.getAttribute("data-cxh-tone");
    if (own === null && copied === null) continue;
    const owner = element.parentElement?.getAttribute("data-thread-branch") ?? "?";
    found.push(`${copied === null ? own : `mirror ${copied}`} ${owner}'s children`);
  }
  return found;
}

/** The Threads a handoff group shows, by their rows' keys. */
function unitsIn(scope: ParentNode): (string | null | undefined)[] {
  return [...scope.querySelectorAll<HTMLElement>(".cxh-handoff-unit")].map((unit) =>
    unit.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key"),
  );
}

/** Remembers the chain that started from `chainKey` as expanded, as a press on its line does. */
function rememberExpanded(...chainKeys: string[]): void {
  localStorage.setItem(WEB_HANDOFF_FOLDS_KEY, JSON.stringify(chainKeys));
}

interface Box {
  top: number;
  left: number;
  height: number;
  /** Nothing is wide unless placed so. */
  width?: number;
  parent: HTMLElement | null;
}

/**
 * Lays the sidebar out for the extension's measuring, which reads layout offsets: the list 100px
 * down, rows 32px high, a 14px agent icon 9px down and 30px in, a handoff group 34px down its
 * branch, each of its units 34px below the one before; everything else adds nothing.
 */
function layOut(
  list: HTMLElement,
  place: (element: HTMLElement) => Box | undefined = () => undefined,
) {
  const box = (element: HTMLElement): Box => {
    const placed = place(element);
    if (placed) return placed;
    const parent = element.parentElement;
    if (element === list) return { top: 100, left: 12, height: 800, parent: null };
    if (!list.contains(element)) return { top: 0, left: 0, height: 0, parent: null };
    if (element.classList.contains("cxh-handoff"))
      return { top: 34, left: 0, height: 34 * element.children.length, parent };
    if (element.classList.contains("cxh-handoff-unit")) {
      const index = parent ? [...parent.children].indexOf(element) : 0;
      return { top: 34 * index, left: 0, height: 32, parent };
    }
    if (element.getAttribute("role") === "treeitem") return { top: 0, left: 0, height: 32, parent };
    if (element.hasAttribute("data-harness-id")) return { top: 9, left: 30, height: 14, parent };
    return { top: 0, left: 0, height: 0, parent };
  };
  const spies = [
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return box(this).top;
    }),
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return box(this).left;
    }),
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return box(this).height;
    }),
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return box(this).width ?? 0;
    }),
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return box(this).parent;
    }),
  ];
  cleanups.push(() => {
    for (const spy of spies) spy.mockRestore();
  });
}

/** What a row's icon place shows: its agent icon or the arrow, one at a time. */
function shown(row: Element): "icon" | "arrow" {
  const icon = must(row.querySelector("[data-harness-id]"), "agent icon");
  const arrow = row.querySelector(".foldChevron");
  const arrowShown = arrow !== null && getComputedStyle(arrow).display !== "none";
  expect(getComputedStyle(icon).visibility === "hidden", "the icon hides for the arrow").toBe(
    arrowShown,
  );
  return arrowShown ? "arrow" : "icon";
}

/** Whether the compact style's ring around a collapsed parent's icon shows. */
function ringShown(row: Element): boolean {
  const ring = must(row.querySelector("[data-thread-ring]"), "ring");
  return (
    getComputedStyle(ring).visibility !== "hidden" && getComputedStyle(ring).display !== "none"
  );
}

/** jsdom matches :hover from the latest mouse event, and keeps styles until the DOM changes. */
function pointAt(target: Element, type: "mouseover" | "mouseout" = "mouseover"): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  document.body.toggleAttribute("data-pointer-moved");
}

/** The selector of web.css's rule that sets an older Thread's title back. */
function olderTitleSelector(): string {
  const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(
    ([, selector = "", body = ""]) =>
      selector.includes("[data-cxh-handed-off]") && body.includes("--dsw-alias-label-tertiary"),
  );
  expect(rules).toHaveLength(1);
  return must(rules[0]?.[1], "older title rule").replace(/\s+/gu, " ").trim();
}

/** A Thread's own row in a handoff group, mirrored from Web's or drawn from the Thread tree. */
function memberRow(scope: Element, threadId: string): HTMLElement {
  return must(
    scope.querySelector<HTMLElement>(
      `:is([data-cxh-row-key="recent:${threadId}"], [data-cxh-row-key="handoff:${threadId}"])`,
    ),
    `${threadId}'s row in the group`,
  );
}

/** An older Thread with a tree of its own: a1, a2 with b1 b2 b3 below it, and a3. */
const OLDER: WebThread = {
  id: "older",
  expanded: true,
  children: [
    { id: "a1" },
    { id: "a2", expanded: true, children: [{ id: "b1" }, { id: "b2" }, { id: "b3" }] },
    { id: "a3" },
  ],
};
const OLDER_THREADS = ["older", "a1", "a2", "a3", "b1", "b2", "b3"];
const OLDER_PARENTS = { a1: "older", a2: "older", a3: "older", b1: "a2", b2: "a2", b3: "a2" };
/** `newest` continues `older`. */
const NEWEST_CONTINUES_OLDER = { newest: { sourceThreadId: "older", createdAtMs: 20 } };
const WAY_TO_B2 = [
  "group older's children",
  "pass a1",
  "turn a2",
  "group a2's children",
  "pass b1",
  "turn b2",
];

describe("the way to the open Thread inside a Web handoff group", () => {
  it("marks the way on the mirrored tree where the group shows it", async () => {
    for (const style of STYLES) {
      const run = async (open: string | null) => {
        const web = webSidebar(
          [{ id: "newest", agent: "claude-code" }, { id: "other" }, OLDER],
          style,
        );
        layOut(web.list);
        web.open(open);
        webApi(tree(["newest", "other", ...OLDER_THREADS], NEWEST_CONTINUES_OLDER, OLDER_PARENTS), {
          open,
        });
        await settle();
        const group = must(web.branch("newest").querySelector(".cxh-handoff"), "group");
        const result = {
          mirrored: way(group),
          own: way(web.branch("older")),
          hidden: web.branch("older").hasAttribute(`${MARK}hidden`),
          copy: group.querySelector('[data-cxh-row-key="recent:older"]'),
        };
        // The marks never make the group draw its copy again.
        await settle();
        expect(group.querySelector('[data-cxh-row-key="recent:older"]'), style).toBe(result.copy);
        for (const stop of cleanups.splice(0)) stop();
        document.body.replaceChildren();
        return result;
      };
      // Folded while nothing in the older Thread's tree is open.
      const closed = await run(null);
      expect(closed.copy, style).toBeNull();
      expect(closed.mirrored, style).toEqual([]);
      // A Thread in the older Thread's tree is open: its chain expands, the way runs in the copy.
      const opened = await run("b2");
      expect(opened.copy, style).not.toBeNull();
      expect(opened.mirrored, style).toEqual(WAY_TO_B2.map((place) => `mirror ${place}`));
      // Web's own row of the older Thread, hidden next to the group, carries the way too.
      expect(opened.hidden, style).toBe(true);
      expect(opened.own, style).toEqual(WAY_TO_B2);
    }
  });

  it("marks the way on the group drawn where the older Thread stands, its copy included", async () => {
    for (const style of STYLES) {
      // The older Thread sorts first: its branch shows the whole group instead of its own row.
      const web = webSidebar(
        [OLDER, { id: "other" }, { id: "newest", agent: "claude-code" }],
        style,
      );
      web.open("b2");
      webApi(tree(["newest", "other", ...OLDER_THREADS], NEWEST_CONTINUES_OLDER, OLDER_PARENTS), {
        open: "b2",
      });
      await settle();
      const anchor = web.branch("older");
      expect(anchor.hasAttribute(`${MARK}anchor`), style).toBe(true);
      const group = must(anchor.querySelector(".cxh-handoff"), "group");
      expect(group.getAttribute("data-mode"), style).toBe("virtual");
      const units = [...group.querySelectorAll(".cxh-handoff-unit")];
      expect(unitsIn(group), style).toEqual(["recent:newest", "recent:older"]);
      expect(way(must(units[1], "older's unit")), style).toEqual(
        WAY_TO_B2.map((place) => `mirror ${place}`),
      );
      expect(way(must(units[0], "newest's unit")), style).toEqual([]);
      // Web's own content of the branch, which the group stands in for, carries the way as well.
      const own = [...anchor.children].filter((child) => !child.hasAttribute(MOUNT));
      expect(
        own.flatMap((child) => way(child)),
        style,
      ).toEqual(WAY_TO_B2.slice(1));
      expect(placeOf(anchor), style).toBeNull();
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });
});

describe("the open Thread's tree inside a Web handoff group", () => {
  /** The newest Thread delegated a Thread of its own. */
  const NEWEST: WebThread = {
    id: "newest",
    agent: "claude-code",
    expanded: true,
    children: [{ id: "n1" }],
  };
  const THREADS = ["newest", "n1", "other", ...OLDER_THREADS];
  const PARENTS = { n1: "newest", ...OLDER_PARENTS };

  it("draws the older Thread's tree where the group shows it, and leaves the newest one's tree as it is", async () => {
    for (const style of STYLES) {
      const run = async (open: string | null) => {
        const web = webSidebar([NEWEST, { id: "other" }, OLDER], style);
        layOut(web.list);
        web.open(open);
        webApi(tree(THREADS, NEWEST_CONTINUES_OLDER, PARENTS), { open });
        await settle();
        const group = must(web.branch("newest").querySelector(".cxh-handoff"), "group");
        const newestOwn = must(
          web.branch("newest").querySelector(':scope > [role="group"]'),
          "newest's children",
        );
        const result = {
          mirrored: tones(group),
          older: tones(web.branch("older")),
          // The newest Thread's own group of children, whose tone is a mark on the group itself.
          newestGroup: [...newestOwn.getAttributeNames()].filter(
            (name) => name.startsWith(MARK) || name === "data-cxh-tone",
          ),
        };
        for (const stop of cleanups.splice(0)) stop();
        document.body.replaceChildren();
        return result;
      };
      const closed = await run(null);
      const opened = await run("b2");
      // The copy of the older Thread's tree in the group, and Web's own row of it, hidden.
      expect(opened.mirrored, style).toEqual([
        "mirror dim older's children",
        "mirror dim a2's children",
      ]);
      expect(opened.older, style).toEqual(["dim older's children", "dim a2's children"]);
      // The newest Thread's own tree is another tree: Web's guides as they are.
      expect(opened.newestGroup, style).toEqual([]);
      expect(closed.mirrored, style).toEqual([]);

      // The newest Thread open: all of its own tree, and nothing of the older one's.
      const newest = await run("newest");
      expect(newest.newestGroup, style).toEqual([`${MARK}tone-full`]);
      expect(newest.mirrored, style).toEqual([]);
      expect(newest.older, style).toEqual([]);
    }
  });

  it("draws the older Thread's tree in the group drawn where it stands, its copy included", async () => {
    for (const style of STYLES) {
      const web = webSidebar([OLDER, { id: "other" }, NEWEST], style);
      web.open("a2");
      webApi(tree(THREADS, NEWEST_CONTINUES_OLDER, PARENTS), { open: "a2" });
      await settle();
      const anchor = web.branch("older");
      const group = must(anchor.querySelector(".cxh-handoff"), "group");
      const [first, second] = [...group.querySelectorAll(".cxh-handoff-unit")];
      expect(tones(must(second, "older's unit")), style).toEqual([
        "mirror dim older's children",
        "mirror full a2's children",
      ]);
      expect(tones(must(first, "newest's unit")), style).toEqual([]);
      // Web's own content of the branch, which the group stands in for, carries the tone too.
      const own = [...anchor.children].filter((child) => !child.hasAttribute(MOUNT));
      expect(
        own.flatMap((child) => tones(child)),
        style,
      ).toEqual(["full a2's children"]);
      expect(tones(web.branch("newest")), style).toEqual([]);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });
});

describe("an open older Thread of a Web handoff group", () => {
  it("keeps its title as it is while it is open, and draws no way for a tree's root", async () => {
    for (const style of STYLES) {
      const web = webSidebar(
        [{ id: "newest", agent: "claude-code" }, { id: "other" }, OLDER],
        style,
      );
      web.open("older");
      const host = webApi(
        tree(["newest", "other", ...OLDER_THREADS], NEWEST_CONTINUES_OLDER, OLDER_PARENTS),
        { open: "older" },
      );
      await settle();
      const group = must(web.branch("newest").querySelector(".cxh-handoff"), "group");
      const older = olderTitleSelector();
      const title = () =>
        must(memberRow(group, "older").querySelector("[data-session-title]"), "older's title");
      expect(memberRow(group, "older").getAttribute("aria-current"), style).toBe("page");
      expect(title().matches(older), style).toBe(false);
      // A tree's root has no way up: nothing is marked, in the group or in Web's own tree.
      expect(way(), style).toEqual([]);

      // Web opens the newest Thread: the older one's title goes back, its tree still unmarked.
      web.open("newest");
      host.open("newest");
      await settle();
      expect(title().matches(older), style).toBe(true);
      expect(way(), style).toEqual([]);
      // Opening a Thread in the older one's tree draws its way, and leaves the title set back.
      web.open("a3");
      host.open("a3");
      await settle();
      expect(title().matches(older), style).toBe(true);
      expect(way(group), style).toEqual([
        "mirror group older's children",
        "mirror pass a1",
        "mirror pass a2",
        "mirror turn a3",
      ]);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });

  it("leaves out a handoff between a delegated Thread and a top-level one, which keeps its place and its way in Web's own tree", async () => {
    for (const style of STYLES) {
      // codexhost says the top-level `newest` continues c1, a Thread q delegated. The two stand at
      // different levels, so they are not shown together: c1 stays in q's tree.
      const web = webSidebar(
        [
          { id: "newest", agent: "claude-code" },
          { id: "other" },
          { id: "q", expanded: true, children: [{ id: "c0" }, { id: "c1" }, { id: "c2" }] },
        ],
        style,
      );
      web.open("c1");
      webApi(
        tree(
          ["newest", "other", "q", "c0", "c1", "c2"],
          { newest: { sourceThreadId: "c1", createdAtMs: 20 } },
          { c0: "q", c1: "q", c2: "q" },
        ),
        { open: "c1" },
      );
      await settle();
      expect(web.branch("newest").querySelector(".cxh-handoff"), style).toBeNull();
      expect(document.querySelector(`[${MOUNT}] [data-cxh-row-key]`), style).toBeNull();
      expect(web.branch("c1").hasAttribute(`${MARK}hidden`), style).toBe(false);
      // The way runs in Web's own tree, where Web shows the Thread.
      expect(way(web.branch("q")), style).toEqual(["group q's children", "pass c0", "turn c1"]);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });
});

describe("an expanded parent's agent icon inside a Web handoff group", () => {
  it("shows the mirrored parent's icon at rest and the arrow under the pointer; its button folds, the rest opens", async () => {
    for (const style of STYLES) {
      useStyles();
      rememberExpanded("older");
      const web = webSidebar(
        [{ id: "newest", agent: "claude-code" }, { id: "other" }, OLDER],
        style,
      );
      webApi(tree(["newest", "other", ...OLDER_THREADS], NEWEST_CONTINUES_OLDER, OLDER_PARENTS));
      await settle();
      const group = must(web.branch("newest").querySelector(".cxh-handoff"), "group");
      const row = memberRow(group, "older");
      expect(row.getAttribute("aria-expanded"), style).toBe("true");
      expect(shown(row), style).toBe("icon");
      const toggle = must(row.querySelector<HTMLElement>("[data-thread-icon-toggle]"), "button");
      const title = must(row.querySelector<HTMLElement>(".titleText"), "title");
      for (const target of [title, toggle]) {
        pointAt(target);
        expect(shown(row), style).toBe("arrow");
        pointAt(document.body, "mouseout");
        expect(shown(row), style).toBe("icon");
      }
      // A nested parent in the copy behaves the same.
      const nested = memberRow(group, "a2");
      expect(shown(nested), style).toBe("icon");
      pointAt(must(nested.querySelector(".titleText"), "a2's title"));
      expect(shown(nested), style).toBe("arrow");
      expect(shown(row), style).toBe("icon");
      pointAt(document.body, "mouseout");

      // Presses go to Web's own row: the button folds it, the rest of the row opens it.
      must(toggle.querySelector<HTMLElement>("[data-harness-id]"), "icon").click();
      toggle.click();
      title.click();
      expect(web.presses, style).toEqual(["fold older", "fold older", "open older"]);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
      document.head
        .querySelectorAll("style:not(:first-child)")
        .forEach((element) => element.remove());
    }
  });

  it("keeps a mirrored collapsed parent's ring around the arrow in the compact style", async () => {
    useStyles();
    rememberExpanded("older");
    const collapsed: WebThread = { ...OLDER, expanded: false };
    const web = webSidebar(
      [{ id: "newest", agent: "claude-code" }, { id: "other" }, collapsed],
      "ring",
    );
    webApi(tree(["newest", "other", ...OLDER_THREADS], NEWEST_CONTINUES_OLDER, OLDER_PARENTS));
    await settle();
    const row = memberRow(
      must(web.branch("newest").querySelector(".cxh-handoff"), "group"),
      "older",
    );
    expect(shown(row)).toBe("icon");
    expect(ringShown(row)).toBe(true);
    pointAt(must(row.querySelector(".titleText"), "title"));
    expect(shown(row)).toBe("arrow");
    expect(ringShown(row)).toBe(true);
  });
});

describe("handoffs between children of one parent on Web", () => {
  /**
   * p delegated a2, a3 and a1, which Web lists in that order under it, p expanded; a2 continues
   * a1. `order` lists p's children otherwise.
   */
  const CHILDREN: Record<string, WebThread> = {
    a1: { id: "a1" },
    a2: { id: "a2", agent: "claude-code" },
    a3: { id: "a3" },
  };
  const P_PARENTS = { a1: "p", a2: "p", a3: "p" };
  const A2_CONTINUES_A1 = { a2: { sourceThreadId: "a1", createdAtMs: 20 } };

  async function siblings(
    options: { order?: readonly string[]; open?: string | null; style?: TreeStyle } = {},
  ) {
    const order = options.order ?? ["a2", "a3", "a1"];
    const p: WebThread = {
      id: "p",
      expanded: true,
      children: order.map((id) => must(CHILDREN[id], id)),
    };
    const web = webSidebar([p, { id: "other" }], options.style ?? "summary");
    if (options.open !== undefined) web.open(options.open);
    const host = webApi(tree(["p", "a1", "a2", "a3", "other"], A2_CONTINUES_A1, P_PARENTS), {
      open: options.open ?? null,
    });
    await settle();
    return {
      web,
      host,
      group: (threadId = "a2") =>
        must(web.branch(threadId).querySelector<HTMLElement>(":scope > .cxh-handoff"), "group"),
      fold: () =>
        must(document.querySelector<HTMLElement>('[data-handoff-fold="a1"]'), "the line"),
      ended: () =>
        ["a1", "a2", "a3"].filter((id) => web.branch(id).hasAttribute(`${MARK}guide-end`)),
    };
  }

  /**
   * Where the way runs in p's tree, in document order: Web's own groups and branches by their
   * marks, the line drawn beside a host's copies and the copies by their tags.
   */
  function wayInP(scope: ParentNode): string[] {
    const found: string[] = [];
    for (const element of scope.querySelectorAll<HTMLElement>("*")) {
      const own = [
        element.hasAttribute(`${MARK}path`) && "group",
        element.hasAttribute(`${MARK}path-pass`) && "pass",
        element.hasAttribute(`${MARK}path-turn`) && "turn",
      ].filter(Boolean);
      if (own.length > 0) {
        const name =
          element.getAttribute("data-thread-branch") ??
          `${element.parentElement?.getAttribute("data-thread-branch") ?? "?"}'s children`;
        found.push(`${own.join("+")} ${name}`);
      }
      const tagged = element.getAttribute("data-cxh-path");
      if (tagged === null) continue;
      if (element.classList.contains("cxh-handoff"))
        found.push(`${tagged} the line beside ${element.parentElement?.getAttribute("data-thread-branch") ?? "?"}`);
      else if (element.classList.contains("cxh-handoff-unit"))
        found.push(
          `${tagged} copy of ${element.querySelector("[data-thread-branch]")?.getAttribute("data-thread-branch") ?? "?"}`,
        );
    }
    return found;
  }

  it("keeps a handoff between two children next to each other under their parent, the older one folded", async () => {
    for (const style of STYLES) {
      const tree3 = await siblings({ style });
      const group = tree3.group();
      expect(group.getAttribute("data-cxh-level"), style).toBe("child");
      expect(group.getAttribute("data-mode"), style).toBe("root");
      // Web's own branch of the older child is hidden; the other child stays where Web shows it.
      expect(tree3.web.branch("a1").hasAttribute(`${MARK}hidden`), style).toBe(true);
      expect(tree3.web.branch("a3").hasAttribute(`${MARK}hidden`), style).toBe(false);
      expect(tree3.fold().textContent, style).toBe("1 handed-off session");
      expect(tree3.fold().getAttribute("aria-label"), style).toBe(
        "Plan a2, 1 handed-off session, expand",
      );
      expect(unitsIn(group), style).toEqual([]);

      // Expanded, a copy of a1's branch follows the line, at a1's own level, set behind.
      tree3.fold().click();
      expect(unitsIn(group), style).toEqual(["recent:a1"]);
      const copy = must(group.querySelector('[data-cxh-row-key="recent:a1"]'), "a1's copy");
      expect(copy.getAttribute("data-thread-depth"), style).toBe("1");
      expect(copy.hasAttribute("data-cxh-handed-off"), style).toBe(true);
      expect(
        must(copy.closest(".cxh-handoff-unit"), "unit").getAttribute("data-cxh-sibling"),
        style,
      ).toBe("older");
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
      localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);
    }
  });

  it("adds what waits or runs below a folded child to the line", async () => {
    // a1, folded under a2's line, delegated a1x, which waits, and a1y, which runs; Web shows a1
    // without them, and the Thread tree tells of them.
    const web = webSidebar([
      { id: "p", expanded: true, children: ["a2", "a3", "a1"].map((id) => must(CHILDREN[id], id)) },
      { id: "other" },
    ]);
    expect(web.list.querySelector('[data-row-key="recent:a1x"]')).toBeNull();
    const statuses: Record<string, string> = { a1x: "waiting", a1y: "running" };
    const ids = ["p", "a1", "a2", "a3", "a1x", "a1y", "other"];
    webApi(
      threadTreeSnapshotSchema.parse({
        revision: 1,
        parents: { ...P_PARENTS, a1x: "a1", a1y: "a1" },
        handoffs: A2_CONTINUES_A1,
        nodes: Object.fromEntries(
          ids.map((id) => [
            id,
            { harnessId: "codex", title: `Plan ${id}`, status: statuses[id] ?? "idle", archived: false },
          ]),
        ),
        truncated: false,
      }),
    );
    await settle();
    const line = must(document.querySelector<HTMLElement>('[data-handoff-fold="a1"]'), "the line");
    expect(line.textContent).toBe("1 handed-off session · children: 1 waiting · 1 running");
    line.click();
    expect(line.textContent).toBe("Collapse handed-off sessions");
  });

  it("shows the chain where an older child stands when Web lists that one first", async () => {
    const tree3 = await siblings({ order: ["a1", "a3", "a2"] });
    const anchor = tree3.web.branch("a1");
    expect(anchor.hasAttribute(`${MARK}anchor`)).toBe(true);
    expect(tree3.web.branch("a2").hasAttribute(`${MARK}hidden`)).toBe(true);
    const group = tree3.group("a1");
    expect(group.getAttribute("data-mode")).toBe("virtual");
    expect(unitsIn(group)).toEqual(["recent:a2"]);
    tree3.fold().click();
    expect(unitsIn(group)).toEqual(["recent:a2", "recent:a1"]);
    expect(
      [...group.querySelectorAll(".cxh-handoff-unit")].map((unit) =>
        unit.getAttribute("data-cxh-sibling"),
      ),
    ).toEqual(["head", "older"]);
  });

  it("ends the parent's guide at the last child shown, never past it", async () => {
    // a1 is Web's last child, and hidden: a3, the last one shown, ends the guide at its elbow, as
    // Web ends its last child's. The host's own guide ends at its elbow too; the line beside the
    // copies runs on from there.
    const between = await siblings();
    expect(between.ended()).toEqual(["a2", "a3"]);
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // Web lists the host last but for the hidden child.
    const last = await siblings({ order: ["a3", "a2", "a1"] });
    expect(last.ended()).toEqual(["a2"]);
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // Web's last child is shown: Web ends the guide there itself.
    const lastShown = await siblings({ order: ["a2", "a1", "a3"] });
    expect(lastShown.ended()).toEqual(["a2"]);
  });

  /**
   * Web's layout: rows 32px high, the list 12px in; p's icon 8px into its row, its children's icons
   * a level further in, 32px; each 14px icon 9px down its row. A Role Thread's 22px round avatar
   * stands over the same place, 4px down and 28px in at a child's level, its 70px label after it.
   * A title starts 54px into a child's row, or after a Role's label, 130px in. Web's summary line
   * of a collapsed child sits under its row, 46px in with 8px of padding, so its words start where
   * its title does, or with a Role, under the label, 54px in. The group of p's children 34px down
   * p's branch; in a host's branch, the line 34px down, 24px high, and each copy 34px below the
   * one before, after a 2px gap.
   */
  const placeIn = (list: HTMLElement) => (element: HTMLElement): Box | undefined => {
    if (element === list) return undefined;
    const branch = element.getAttribute("data-thread-branch");
    const row = element.closest<HTMLElement>("[data-row-key], [data-cxh-row-key]");
    const depth = row?.getAttribute("data-thread-depth") === "0" ? 0 : 1;
    if (element.hasAttribute("data-harness-id"))
      return { top: 9, left: depth === 0 ? 8 : 32, height: 14, width: 14, parent: row };
    if (element.hasAttribute("data-role-avatar"))
      return { top: 4, left: depth === 0 ? 4 : 28, height: 22, width: 22, parent: row };
    if (element.hasAttribute("data-role-badge"))
      return { top: 8, left: depth === 0 ? 30 : 54, height: 16, width: 70, parent: row };
    const role = row?.querySelector("[data-role-badge]") != null;
    if (element.hasAttribute("data-session-title"))
      return { top: 6, left: (depth === 0 ? 30 : 54) + (role ? 76 : 0), height: 20, width: 100, parent: row };
    if (element.hasAttribute("data-thread-summary"))
      return { top: 32, left: (depth === 0 ? 22 : 46), height: 22, width: 160, parent: row };
    if (element.getAttribute("role") === "treeitem")
      return { top: 0, left: 0, height: 32, parent: element.closest<HTMLElement>("[data-thread-branch]") };
    if (element.classList.contains("cxh-handoff")) {
      const units = element.querySelectorAll(".cxh-handoff-unit").length;
      return { top: 34, left: 0, height: 24 + 34 * units, parent: element.parentElement };
    }
    if (element.classList.contains("cxh-handoff-fold"))
      return { top: 0, left: 0, height: 24, parent: element.parentElement };
    if (element.classList.contains("cxh-handoff-unit")) {
      const index = [...(element.parentElement?.querySelectorAll(".cxh-handoff-unit") ?? [])].indexOf(element);
      return { top: 26 + 34 * index, left: 0, height: 32, parent: element.parentElement };
    }
    if (branch !== null || element.getAttribute("role") === "group")
      return { top: 0, left: 0, height: 0, parent: element.parentElement };
    return undefined;
  };

  /** p's children as Role Threads: each row shows its Role's avatar and label, no agent icon. */
  const roleChildren = (order: readonly string[]) =>
    order.map((id) => ({ ...must(CHILDREN[id], id), role: `Role ${id}` }));

  /** The rule that sets an older Thread's icon back, as web.css writes it. */
  function fadeSelector(): string {
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
    const fades = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(
      ([, selector = "", body = ""]) =>
        selector.includes("[data-cxh-handed-off]") && /opacity:\s*0\.45/u.test(body),
    );
    expect(fades).toHaveLength(1);
    return must(fades[0]?.[1], "fade rule").replace(/\s+/gu, " ").trim();
  }

  it("runs the parent's guide beside the line and the copies, measured from the rows as laid out", async () => {
    for (const [order, followed] of [
      [["a2", "a3", "a1"], true],
      [["a3", "a2", "a1"], false],
    ] as const) {
      const web = webSidebar([
        { id: "p", expanded: true, children: order.map((id) => must(CHILDREN[id], id)) },
        { id: "other" },
      ]);
      layOut(web.list, placeIn(web.list));
      webApi(tree(["p", "a1", "a2", "a3", "other"], A2_CONTINUES_A1, P_PARENTS));
      await settle();
      const group = must(web.branch("a2").querySelector<HTMLElement>(":scope > .cxh-handoff"), "group");
      const value = (name: string, element: HTMLElement = group) =>
        element.style.getPropertyValue(name);
      // The stem of p's guide, where Web's leaves p's icon, and the elbows as wide as Web's.
      expect(value("--cxh-guide-x"), order.join()).toBe("15.5px");
      expect(value("--cxh-elbow-w"), order.join()).toBe("10.5px");
      // Folded: the line runs on from where the host's elbow leaves the stem, 5px above its icon's
      // middle, to the next child Web shows, past the gap; nowhere when none follows.
      expect(group.hasAttribute("data-cxh-lead"), order.join()).toBe(followed);
      expect(value("--cxh-lead-top"), order.join()).toBe(followed ? "-23px" : "");
      expect(value("--cxh-lead-h"), order.join()).toBe(followed ? "49px" : "");

      // Expanded: down to the copy of a1, whose own guide turns into its icon.
      must(document.querySelector<HTMLElement>('[data-handoff-fold="a1"]'), "line").click();
      await settle();
      expect(group.hasAttribute("data-cxh-lead"), order.join()).toBe(true);
      expect(value("--cxh-lead-top"), order.join()).toBe("-23px");
      expect(value("--cxh-lead-h"), order.join()).toBe("49px");
      const unit = must(group.querySelector<HTMLElement>(".cxh-handoff-unit"), "a1's unit");
      expect(value("--cxh-icon-cy", unit), order.join()).toBe("16px");
      // The last copy ends the guide at its elbow when no child Web shows follows.
      expect(unit.getAttribute("data-cxh-guide"), order.join()).toBe(followed ? null : "end");
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
      localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);
    }
  });

  it("runs the guide beside Role children from their avatars, where Web shows no agent icon", async () => {
    // a2 continues a1, both Role Threads, as is a3 after them: no row has an agent icon, and each
    // avatar's middle is 15px down its row, a pixel above where an agent icon's is.
    const web = webSidebar([{ id: "p", expanded: true, children: roleChildren(["a2", "a3", "a1"]) }, { id: "other" }]);
    expect(web.row("p").querySelector("[data-harness-id]")).not.toBeNull();
    expect(web.row("a2").querySelector("[data-harness-id]")).toBeNull();
    layOut(web.list, placeIn(web.list));
    webApi(tree(["p", "a1", "a2", "a3", "other"], A2_CONTINUES_A1, P_PARENTS));
    await settle();
    const group = must(web.branch("a2").querySelector<HTMLElement>(":scope > .cxh-handoff"), "group");
    const value = (name: string, element: HTMLElement = group) => element.style.getPropertyValue(name);
    // Folded: the stem runs on beside the line from where a2's elbow leaves it, 5px above its
    // avatar's middle, to a3's branch past the gap.
    expect(group.hasAttribute("data-cxh-lead")).toBe(true);
    expect(value("--cxh-lead-top")).toBe("-24px");
    expect(value("--cxh-lead-h")).toBe("50px");

    // Expanded: on down to the copy of a1, whose own guide turns into its avatar's middle.
    must(document.querySelector<HTMLElement>('[data-handoff-fold="a1"]'), "line").click();
    await settle();
    expect(group.hasAttribute("data-cxh-lead")).toBe(true);
    expect(value("--cxh-lead-top")).toBe("-24px");
    expect(value("--cxh-lead-h")).toBe("50px");
    const unit = must(group.querySelector<HTMLElement>(".cxh-handoff-unit"), "a1's unit");
    expect(value("--cxh-icon-cy", unit)).toBe("15px");
  });

  it("sets an older Role child's avatar back as an agent icon, but not while it is open or under the pointer", async () => {
    const fade = fadeSelector();
    const shownChildren = async (open: string | null) => {
      const web = webSidebar([{ id: "p", expanded: true, children: roleChildren(["a2", "a3", "a1"]) }, { id: "other" }]);
      web.open(open);
      layOut(web.list, placeIn(web.list));
      webApi(tree(["p", "a1", "a2", "a3", "other"], A2_CONTINUES_A1, P_PARENTS), { open });
      await settle();
      const line = must(document.querySelector<HTMLElement>('[data-handoff-fold="a1"]'), "line");
      if (line.getAttribute("aria-expanded") !== "true") line.click();
      await settle();
      const copy = must(document.querySelector<HTMLElement>('[data-cxh-row-key="recent:a1"]'), "a1's copy");
      return { web, copy, avatar: must(copy.querySelector("[data-role-avatar]"), "a1's avatar") };
    };

    const { web, copy, avatar } = await shownChildren(null);
    // The avatar stands for the agent icon a Role row has not got, and fades as one would; the
    // Role's label keeps its look, as do the rows Web shows itself.
    expect(avatar.matches(fade)).toBe(true);
    expect(must(copy.querySelector("[data-role-badge]"), "a1's label").matches(fade)).toBe(false);
    expect(must(web.row("a2").querySelector("[data-role-avatar]"), "a2's avatar").matches(fade)).toBe(false);
    expect(must(web.row("a3").querySelector("[data-role-avatar]"), "a3's avatar").matches(fade)).toBe(false);
    // Under the pointer it comes forward, as the title does.
    pointAt(must(copy.querySelector("[data-session-title]"), "a1's title"));
    expect(avatar.matches(fade)).toBe(false);
    pointAt(must(copy.querySelector("[data-session-title]"), "a1's title"), "mouseout");
    pointAt(document.body);
    expect(avatar.matches(fade)).toBe(true);
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
    localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);

    // Open, it keeps its look.
    const open = await shownChildren("a1");
    expect(open.copy.getAttribute("aria-current")).toBe("page");
    expect(open.avatar.matches(fade)).toBe(false);
  });

  it("starts the line where Web starts a summary line: at a Role's label, else at the title", async () => {
    for (const [children, start] of [
      [roleChildren(["a2", "a3", "a1"]), "54px"],
      [["a2", "a3", "a1"].map((id) => must(CHILDREN[id], id)), "54px"],
    ] as const) {
      const web = webSidebar([{ id: "p", expanded: true, children }, { id: "other" }]);
      layOut(web.list, placeIn(web.list));
      webApi(tree(["p", "a1", "a2", "a3", "other"], A2_CONTINUES_A1, P_PARENTS));
      await settle();
      const group = must(web.branch("a2").querySelector<HTMLElement>(":scope > .cxh-handoff"), "group");
      // A Role child's title starts after its label, 130px in; Web starts a summary line under the
      // label, 54px in, and under the title where there is no label.
      const role = web.row("a2").querySelector("[data-role-badge]") !== null;
      expect(group.style.getPropertyValue("--cxh-title-x"), role ? "Role" : "plain").toBe(start);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
      localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);
    }
  });

  it("lines the line up with Web's own summary line where the newest Thread shows one", async () => {
    // a2, a collapsed Role parent, shows Web's summary line in the summary style, its words 12px
    // into it here, 58px into the row; in the compact style it shows none.
    for (const [style, start] of [
      ["summary", "58px"],
      ["ring", "54px"],
    ] as const) {
      const a2: WebThread = { id: "a2", role: "Role a2", children: [{ id: "a2c" }] };
      const web = webSidebar(
        [{ id: "p", expanded: true, children: [a2, ...roleChildren(["a3", "a1"])] }, { id: "other" }],
        style,
      );
      const summary = web.row("a2").querySelector<HTMLElement>("[data-thread-summary]");
      expect(summary !== null, style).toBe(style === "summary");
      summary?.style.setProperty("padding-left", "12px");
      layOut(web.list, placeIn(web.list));
      webApi(tree(["p", "a1", "a2", "a3", "a2c", "other"], A2_CONTINUES_A1, { ...P_PARENTS, a2c: "a2" }));
      await settle();
      const group = must(web.branch("a2").querySelector<HTMLElement>(":scope > .cxh-handoff"), "group");
      expect(group.style.getPropertyValue("--cxh-title-x"), style).toBe(start);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
      localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);
    }
  });

  it("draws the way to an open older child through the guides shown, and expands its chain", async () => {
    // The older child open: its chain expands, the way passes the host and runs down the line
    // into the copy; a3 below it and Web's own hidden branch of a1 stay off the way.
    const older = await siblings({ open: "a1" });
    expect(unitsIn(older.group())).toEqual(["recent:a1"]);
    expect(wayInP(document)).toEqual([
      "group p's children",
      "pass a2",
      "pass the line beside a2",
      "turn copy of a1",
    ]);
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
    localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);

    // A child Web shows after the host: the way passes the host, the line and the copies.
    rememberExpanded("a1");
    const after = await siblings({ open: "a3" });
    expect(wayInP(document)).toEqual([
      "group p's children",
      "pass a2",
      "pass the line beside a2",
      "pass copy of a1",
      "turn a3",
    ]);
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
    localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);

    // The newest child: the way turns into the host; the line and the copies are off it.
    rememberExpanded("a1");
    const newest = await siblings({ open: "a2" });
    expect(wayInP(document)).toEqual(["group p's children", "turn a2"]);
  });

  it("paints the line and the copies' guides in the tree's tone, and the way in the path color", () => {
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(([, selector = "", body = ""]) => ({
      selector: selector.replace(/\s+/gu, " ").trim(),
      body,
    }));
    const find = (pick: (selector: string) => boolean) =>
      rules.filter(({ selector }) => pick(selector)).map(({ body }) => body.replace(/\s+/gu, " "));
    // Web's own branch marked to end its guide: as Web ends its last child's.
    const [end] = find(
      (selector) => selector.includes(`${MARK}guide-end`) && selector.endsWith("::before"),
    );
    expect(must(end, "guide end rule")).toContain(
      "bottom: calc(100% - var(--dsh-thread-icon-center-y, 16px));",
    );
    expect(end).toContain("mask-size: 1px calc(100% - 8px), 100% 8px;");
    // The line and the copies' guides take the tree's tone, or Web's guide color.
    const lead = find((selector) =>
      selector
        .split(",")
        .some((part) => part.trim() === '[data-cxh-level="child"][data-cxh-lead]::before'),
    ).join(" ");
    expect(lead).toMatch(/background: var\(--cxh-tone, var\(--dsw-alias-border-l2/u);
    expect(find((selector) => selector.includes('[data-cxh-path="pass"]') && selector.includes("data-cxh-lead")).join()).toContain(
      "background: var(--cxh-path)",
    );
    expect(
      find((selector) => selector.includes('[data-cxh-sibling="older"]') && selector.includes('[data-cxh-path="turn"]')).join(),
    ).toContain("var(--cxh-path)");
  });

  it("leaves Web's tree exactly as it was when turned off", async () => {
    const web = webSidebar([
      { id: "p", expanded: true, children: ["a2", "a3", "a1"].map((id) => must(CHILDREN[id], id)) },
      { id: "other" },
    ]);
    web.open("a1");
    const before = document.body.innerHTML;
    const host = webApi(tree(["p", "a1", "a2", "a3", "other"], A2_CONTINUES_A1, P_PARENTS), {
      open: "a1",
    });
    await settle();
    expect(document.querySelector(".cxh-handoff")).not.toBeNull();
    host.stop();
    expect(document.body.innerHTML).toBe(before);
  });
});

describe("turning the extension off on Web", () => {
  it("leaves Web's tree exactly as it was: no marks, mounts, copies or styles stay behind", async () => {
    for (const style of STYLES) {
      const web = webSidebar(
        [{ id: "newest", agent: "claude-code" }, { id: "other" }, OLDER],
        style,
      );
      web.open("b2");
      const before = {
        body: document.body.innerHTML,
        head: document.head.innerHTML,
        root: document.documentElement.getAttributeNames().sort(),
      };
      const host = webApi(
        tree(["newest", "other", ...OLDER_THREADS], NEWEST_CONTINUES_OLDER, OLDER_PARENTS),
        { open: "b2", settings: { pathColor: "purple" } },
      );
      await settle();
      // Everything is drawn: the group, the way and the tone on both copies, the color and its
      // stylesheet.
      expect(web.branch("newest").querySelector(".cxh-handoff"), style).not.toBeNull();
      expect(way(), style).toHaveLength(12);
      expect(tones(), style).toHaveLength(4);
      expect(document.documentElement.hasAttribute(`${MARK}path-purple`), style).toBe(true);
      expect(document.head.querySelector(`[${MOUNT}] style`), style).not.toBeNull();

      host.stop();
      expect(document.body.innerHTML, style).toBe(before.body);
      expect(document.head.innerHTML, style).toBe(before.head);
      expect(document.documentElement.getAttributeNames().sort(), style).toEqual(before.root);
      expect(host.listeners(), style).toBe(0);
      // Nothing comes back afterwards.
      host.open("a1");
      web.open("a1");
      await settle();
      expect(way(), style).toEqual([]);
      expect(
        document.querySelector(`[${MOUNT}], [data-cxh-path], [data-cxh-tone], .cxh-handoff`),
        style,
      ).toBeNull();
      expect(tones(), style).toEqual([]);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });
});
