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

/** A Thread of Web's sidebar tree: its agent, and its children while it has any. */
interface WebThread {
  id: string;
  agent?: string;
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
  const identity = `<div data-slot="sidebar.session.row.identity" style="display: contents;"><span data-harness-id="${thread.agent ?? "codex"}" role="img" aria-label="${thread.agent ?? "codex"}"><svg></svg></span></div>${
    parent && !expanded && style === "ring"
      ? '<span class="ring" data-thread-ring="running" aria-hidden="true"><svg></svg></span>'
      : ""
  }<span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span>`;
  const icon = parent
    ? `<button type="button" class="slot identityButton" data-thread-icon-toggle aria-label="Expand" aria-expanded="${String(expanded)}">${identity}<span class="foldChevron" aria-hidden="true"></span></button>`
    : `<span class="slot">${identity}</span>`;
  const summary =
    parent && !expanded && style === "summary"
      ? '<button type="button" data-thread-summary aria-expanded="false">2 child sessions</button>'
      : "";
  return `<div class="sessionMain">${icon}<span data-session-title="true" class="title"><span class="titleText">Plan ${thread.id}</span></span><span class="trailing"><span class="time">5分钟</span><span class="rowActions"><span><button type="button" aria-label="actions" aria-haspopup="menu" aria-expanded="false"></button></span><span class="quickActions"><button type="button" aria-label="归档会话"></button></span></span></span></div>${summary}`;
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

/** The handoff group's rail: its mode, each unit's place on it, and the places measured. */
function rail(scope: ParentNode): string[] {
  return [...scope.querySelectorAll<HTMLElement>(".cxh-handoff, .cxh-handoff-unit")].map(
    (element) =>
      [
        element.className,
        element.getAttribute("data-mode") ?? element.getAttribute("data-handoff"),
        element.getAttribute("style") ?? "",
      ].join(" | "),
  );
}

interface Box {
  top: number;
  left: number;
  height: number;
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
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(([, , body = ""]) =>
    body.includes("--dsw-alias-label-secondary"),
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
  it("marks the way on the mirrored tree where the group shows it, and leaves the rail as it is", async () => {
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
          rail: rail(group),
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
      const closed = await run(null);
      const opened = await run("b2");
      expect(opened.mirrored, style).toEqual(WAY_TO_B2.map((place) => `mirror ${place}`));
      // Web's own row of the older Thread, hidden next to the group, carries the way too.
      expect(opened.hidden, style).toBe(true);
      expect(opened.own, style).toEqual(WAY_TO_B2);
      // The rail, its arrowheads and the places measured for them are those of no open Thread.
      expect(closed.mirrored, style).toEqual([]);
      expect(opened.rail, style).toEqual(closed.rail);
      expect(opened.rail.join("\n"), style).toMatch(
        /cxh-handoff-unit \| last \| --cxh-icon-cy: 16px/u,
      );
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
      expect(
        units.map((unit) => unit.getAttribute("data-handoff")),
        style,
      ).toEqual(["first", "last"]);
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

  it("draws the older Thread's tree where the group shows it, and leaves the newest one's tree and the rail as they are", async () => {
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
          rail: rail(group),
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
      expect(opened.rail, style).toEqual(closed.rail);
      expect(closed.mirrored, style).toEqual([]);

      // The newest Thread open: all of its own tree, and nothing of the older one's.
      const newest = await run("newest");
      expect(newest.newestGroup, style).toEqual([`${MARK}tone-full`]);
      expect(newest.mirrored, style).toEqual([]);
      expect(newest.older, style).toEqual([]);
      expect(newest.rail, style).toEqual(closed.rail);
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

  it("keeps a drawn older Thread's title while it is open, and draws its way in Web's own tree", async () => {
    for (const style of STYLES) {
      // The older Thread is a delegated Thread: Web shows it only in its parent's tree, so the
      // group draws a row for it from the Thread tree.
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
      const group = must(web.branch("newest").querySelector(".cxh-handoff"), "group");
      const drawn = memberRow(group, "c1");
      expect(drawn.getAttribute("data-cxh-row-key"), style).toBe("handoff:c1");
      expect(drawn.getAttribute("aria-current"), style).toBe("page");
      const title = must(drawn.querySelector("[data-session-title]"), "c1's title");
      expect(title.matches(olderTitleSelector()), style).toBe(false);
      // The way runs in Web's own tree, where Web shows the Thread, as without the group.
      expect(way(web.branch("q")), style).toEqual(["group q's children", "pass c0", "turn c1"]);
      expect(way(group), style).toEqual([]);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });
});

describe("an expanded parent's agent icon inside a Web handoff group", () => {
  it("shows the mirrored parent's icon at rest and the arrow under the pointer; its button folds, the rest opens", async () => {
    for (const style of STYLES) {
      useStyles();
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

describe("the handoff rail's ends at an expanded parent on Web", () => {
  it("ends the arrow at the agent icon an expanded parent shows at rest, and starts each segment there", async () => {
    for (const style of STYLES) {
      useStyles();
      // A chain of three: `newest` continues `middle`, which continues `older`. The newest is
      // Web's own row, the other two are mirrored; all three are expanded parents.
      const middle: WebThread = { id: "middle", expanded: true, children: [{ id: "m1" }] };
      const newest: WebThread = {
        id: "newest",
        agent: "claude-code",
        expanded: true,
        children: [{ id: "n1" }],
      };
      const web = webSidebar([newest, { id: "other" }, middle, OLDER], style);
      layOut(web.list);
      webApi(
        tree(
          ["newest", "n1", "other", "middle", "m1", ...OLDER_THREADS],
          {
            newest: { sourceThreadId: "middle", createdAtMs: 20 },
            middle: { sourceThreadId: "older", createdAtMs: 10 },
          },
          { n1: "newest", m1: "middle", ...OLDER_PARENTS },
        ),
      );
      await settle();
      const group = must(web.branch("newest").querySelector<HTMLElement>(".cxh-handoff"), "group");
      const units = [...group.querySelectorAll<HTMLElement>(".cxh-handoff-unit")];
      expect(
        units.map((unit) => unit.getAttribute("data-handoff")),
        style,
      ).toEqual(["middle", "last"]);
      // Every end is the middle of the Thread's own agent icon: 9px down its 32px row plus 7px.
      expect(group.style.getPropertyValue("--cxh-icon-cy"), style).toBe("16px");
      for (const unit of units)
        expect(unit.style.getPropertyValue("--cxh-icon-cy"), style).toBe("16px");
      // The arrow into the newest Thread runs up from the group, 34px down, to its icon's middle.
      expect(group.style.getPropertyValue("--cxh-rail-head"), style).toBe("18px");
      // The rail ends 6px before the icons, as the tree guides' elbows do.
      const x = Number.parseFloat(group.style.getPropertyValue("--cxh-rail-x"));
      const width = Number.parseFloat(group.style.getPropertyValue("--cxh-rail-w"));
      expect(x + width, style).toBe(30 - 6);
      // At rest, what stands at those ends is each Thread's agent icon, not the arrow.
      expect(shown(web.row("newest")), style).toBe("icon");
      expect(shown(memberRow(group, "middle")), style).toBe("icon");
      expect(shown(memberRow(group, "older")), style).toBe("icon");
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
      document.head
        .querySelectorAll("style:not(:first-child)")
        .forEach((element) => element.remove());
    }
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
