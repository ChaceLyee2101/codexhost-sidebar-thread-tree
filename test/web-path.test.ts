// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebExtensionApi } from "@codexhost/shared-contracts";
import { PATH_COLOR_VALUES, PATH_DIM_SHARE } from "../src/path-color.js";
import { activateWebPath } from "../src/web/path-web.js";
import { normalized, usePseudoPaint } from "./pseudo-paint.js";

const ID = "sidebar-thread-tree";
const MARK = `data-cx-ext-${ID}-`;
const MOUNT = "data-cx-web-ext-mount";
const cleanups: Array<() => void> = [];

/**
 * How Web draws a branch's guide, as the computed style of the branch's ::before. Today: a mask of
 * a one-pixel stem gradient and the elbow image over a plain color (ThreadTreeControls.module.css).
 * Then the ways a later Web might draw it instead. jsdom computes no pseudo-element styles, so the
 * tests hand them in.
 */
const DRAWINGS = {
  masked: {
    content: '""',
    "mask-image":
      'linear-gradient(rgba(0, 0, 0, 0) 0px, rgb(0, 0, 0) 0px), url("data:image/svg+xml,<svg/>")',
    "mask-size": "1px calc(100% - 0px), 100% 8px",
    "background-image": "none",
  },
  borders: { content: '""', "mask-image": "none", "mask-size": "auto", "background-image": "none" },
  image: {
    content: '""',
    "mask-image": "none",
    "mask-size": "auto",
    "background-image": 'url("data:image/svg+xml,<svg/>")',
  },
  "wide stem": {
    content: '""',
    "mask-image": 'linear-gradient(black, black), url("data:image/svg+xml,<svg/>")',
    "mask-size": "2px 100%, 100% 8px",
    "background-image": "none",
  },
  absent: { content: "none", "mask-image": "none", "mask-size": "auto", "background-image": "none" },
} as const satisfies Record<string, Record<string, string>>;
let drawing: keyof typeof DRAWINGS = "masked";

beforeEach(() => {
  drawing = "masked";
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    if (pseudo === "::before" && element.matches("[data-thread-guide] > [data-thread-branch]")) {
      const values: Readonly<Record<string, string>> = DRAWINGS[drawing];
      // On a branch the extension marked, web.css's repaint is what the browser reports.
      const repainted = [...element.attributes].some(
        ({ name }) => name.startsWith(`${MARK}path`) || name === "data-cxh-path",
      );
      return {
        getPropertyValue: (name: string) =>
          repainted && name === "background-image"
            ? "linear-gradient(rgb(179, 119, 248), rgb(179, 119, 248))"
            : (values[name] ?? ""),
      } as CSSStyleDeclaration;
    }
    return computed(element, pseudo);
  });
  // Web gives every branch the middle of its icon, where the elbow leaves the stem.
  const style = document.createElement("style");
  style.id = "web-guide-geometry";
  style.textContent = "[data-thread-branch] { --dsh-thread-icon-center-y: calc(32px / 2); }";
  document.head.append(style);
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

/** A Thread and, when it is expanded, its children. */
type Tree = readonly [threadId: string, children?: readonly Tree[]];

/**
 * A branch of codexhost Web's sidebar tree, as ThreadTreeControls.tsx renders it: the Thread's
 * row, then, when the Thread is expanded, a group of its children's branches. Web draws guides
 * for the groups of the first three levels only.
 */
function branch([threadId, children]: Tree, depth = 0): HTMLElement {
  const element = document.createElement("div");
  element.className = "branch";
  element.setAttribute("data-thread-branch", threadId);
  const row = document.createElement("div");
  row.setAttribute("data-row-key", `recent:${threadId}`);
  row.setAttribute("data-thread-depth", String(depth));
  row.setAttribute("role", "treeitem");
  element.append(row);
  if (children) {
    const group = document.createElement("div");
    group.className = "children";
    group.setAttribute("role", "group");
    if (depth < 3) group.setAttribute("data-thread-guide", "");
    group.append(...children.map((child) => branch(child, depth + 1)));
    element.append(group);
  }
  return element;
}

/** Web's sidebar, with a list of top-level branches for every list given. */
function webSidebar(...lists: readonly (readonly Tree[])[]): HTMLElement {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  for (const trees of lists) {
    const list = document.createElement("div");
    list.setAttribute("role", "group");
    list.append(...trees.map((tree) => branch(tree)));
    region.append(list);
  }
  document.body.append(region);
  return region;
}

/** A root with three children; the middle one is expanded and has three children of its own. */
const BUSY: Tree = ["p1", [["a1"], ["a2", [["b1"], ["b2"], ["b3"]]], ["a3"]]];

/** Where an element is on the way: a host mark on Web's own elements, an attribute on mirrors. */
function placeOf(element: Element): string | null {
  const places = [
    element.hasAttribute(`${MARK}path`) && "group",
    element.hasAttribute(`${MARK}path-pass`) && "pass",
    element.hasAttribute(`${MARK}path-turn`) && "turn",
  ].filter(Boolean);
  const mirrored = element.getAttribute("data-cxh-path");
  if (mirrored !== null) places.push(`mirror ${mirrored}`);
  return places.length > 0 ? places.join("+") : null;
}

/** Every element on the way in document order: a branch by its Thread, a group by its parent's. */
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

/** The color the document gives the way, without spaces. */
const pathColor = () =>
  getComputedStyle(document.documentElement)
    .getPropertyValue("--cxh-path-color")
    .replace(/\s+/gu, "");

/** The marks on the document that pick the way's color. */
const colorMarks = () =>
  [...document.documentElement.attributes]
    .map(({ name }) => name)
    .filter((name) => name.startsWith(`${MARK}path-`));

interface ActiveSession {
  readonly id: string;
}

/** The extension's settings as codexhost keeps them, saved from its settings form. */
function settings(initial: Record<string, unknown>) {
  const listeners = new Set<(values: Record<string, unknown>) => void>();
  let values = { ...initial };
  return {
    listeners,
    storage: {
      get: async () => ({ ...values }),
      set: async (next: Record<string, unknown>) => {
        values = { ...next };
        return { ...values };
      },
      onChange(listener: (values: Record<string, unknown>) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    save(next: Record<string, unknown>) {
      values = { ...next };
      for (const listener of [...listeners]) listener({ ...values });
    },
  };
}

/**
 * codexhost Web's extension API (packages/shared-contracts/src/web-native-extensions.ts):
 * `session` reports the Thread the main view shows, `storage` the extension's settings. Hosts
 * before them hand neither.
 */
function webApi(
  options: {
    open?: string | null;
    session?: boolean;
    storage?: ReturnType<typeof settings>["storage"] | Record<string, unknown>;
    /** The parents codexhost's Thread tree reports (`api.threads`); hosts before it hand none. */
    parents?: Record<string, string>;
  } = {},
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  const sessionListeners = new Set<(session: ActiveSession | null) => void>();
  let active: ActiveSession | null = options.open ? { id: options.open } : null;
  const mounts = new Set<HTMLElement>();
  const api = {
    id: ID,
    apiVersion: 1,
    signal: abort.signal,
    dom: {
      mount(target: HTMLElement | string, position: "append" | "prepend" = "append") {
        const parent =
          typeof target === "string"
            ? document.querySelector<HTMLElement>(`[data-cx-region="${target}"]`)
            : target;
        if (!parent) return undefined;
        const container = document.createElement("div");
        container.setAttribute(MOUNT, ID);
        parent[position](container);
        mounts.add(container);
        return {
          container,
          dispose: () => {
            mounts.delete(container);
            container.remove();
          },
        };
      },
      mark: (target: Element, name: string) => target.setAttribute(`${MARK}${name}`, ""),
      unmark: (target: Element, name: string) => target.removeAttribute(`${MARK}${name}`),
    },
    track: (dispose: () => void) => {
      disposers.push(dispose);
    },
    ...(options.session === false
      ? {}
      : {
          session: {
            getActive: () => (active ? { ...active, title: "", running: false } : null),
            onChange(listener: (session: ActiveSession | null) => void) {
              sessionListeners.add(listener);
              return () => sessionListeners.delete(listener);
            },
          },
        }),
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.parents
      ? {
          threads: {
            watchTree(callback: (tree: { parents: Record<string, string> }) => void) {
              const parents = options.parents ?? {};
              setTimeout(() => callback({ parents }), 0);
              return () => undefined;
            },
          },
        }
      : {}),
  } as unknown as WebExtensionApi;
  const stop = activateWebPath(api);
  cleanups.push(() => {
    stop();
    abort.abort();
    for (const dispose of disposers) dispose();
    for (const mount of mounts) mount.remove();
  });
  return {
    api,
    stop,
    mounts,
    sessionListeners,
    /** Web shows another Thread in its main view, or none. */
    open(threadId: string | null) {
      active = threadId ? { id: threadId } : null;
      for (const listener of [...sessionListeners]) listener(active);
    },
  };
}

describe("the way to the open Thread on Web", () => {
  it("marks Web's guides on the way from the open Thread up to its tree's root, and only those", async () => {
    webSidebar([BUSY]);
    webApi({ open: "b2" });
    await settle();
    // In each group on the way: the group, the branches above the one it turns into, and that one.
    // a3 below a2, b3 below b2 and the guides of other trees stay as Web draws them.
    expect(way()).toEqual([
      "group p1's children",
      "pass a1",
      "turn a2",
      "group a2's children",
      "pass b1",
      "turn b2",
    ]);
  });

  it("stops at the open Thread's own level, whatever hangs below it", async () => {
    webSidebar([BUSY]);
    webApi({ open: "a2" });
    await settle();
    expect(way()).toEqual(["group p1's children", "pass a1", "turn a2"]);
  });

  it("marks nothing for a tree's root, a Thread in no tree, a Thread Web does not show, or none", async () => {
    webSidebar([BUSY, ["loose"]]);
    const web = webApi({ open: "p1" });
    await settle();
    expect(way()).toEqual([]);
    for (const threadId of ["loose", "unknown", null]) {
      web.open(threadId);
      await settle();
      expect(way(), String(threadId)).toEqual([]);
    }
  });

  it("follows the Thread Web opens", async () => {
    webSidebar([BUSY]);
    const web = webApi({ open: "b2" });
    await settle();
    web.open("a3");
    await settle();
    expect(way()).toEqual(["group p1's children", "pass a1", "pass a2", "turn a3"]);
    web.open("b3");
    await settle();
    expect(way()).toEqual([
      "group p1's children",
      "pass a1",
      "turn a2",
      "group a2's children",
      "pass b1",
      "pass b2",
      "turn b3",
    ]);
  });

  it("marks the way again on rows Web draws anew, and leaves Web's replaced rows unmarked", async () => {
    const sidebar = webSidebar([BUSY]);
    webApi({ open: "b2" });
    await settle();
    // Web collapses a2 and expands it again: its group is a new element.
    const a2 = sidebar.querySelector('[data-thread-branch="a2"]');
    const oldGroup = a2?.querySelector(':scope > [role="group"]');
    const oldB2 = oldGroup?.querySelector('[data-thread-branch="b2"]');
    oldGroup?.remove();
    await settle();
    // While a2 is collapsed, Web shows no row of the open Thread, and there is no way to draw.
    expect(way()).toEqual([]);
    a2?.append(must(branch(["a2", [["b1"], ["b2"], ["b3"]]], 1).lastElementChild, "group"));
    await settle();
    expect(way()).toEqual([
      "group p1's children",
      "pass a1",
      "turn a2",
      "group a2's children",
      "pass b1",
      "turn b2",
    ]);
    expect(oldB2 && placeOf(oldB2)).toBeNull();
  });

  it("marks the way in every list that shows the tree", async () => {
    const sidebar = webSidebar([BUSY], [["other"], BUSY]);
    webApi({ open: "b1" });
    await settle();
    const [pinned, project] = [...sidebar.children];
    expect(way(must(pinned, "pinned list"))).toEqual([
      "group p1's children",
      "pass a1",
      "turn a2",
      "group a2's children",
      "turn b1",
    ]);
    expect(way(must(project, "project list"))).toEqual(way(must(pinned, "pinned list")));
  });

  it("skips levels Web draws without guides, and marks the levels above them", async () => {
    webSidebar([["p1", [["a1", [["b1", [["c1", [["d1"]]]]]]]]]]);
    webApi({ open: "d1" });
    await settle();
    // c1's children are on the fourth level: Web draws no guides there.
    expect(way()).toEqual([
      "group p1's children",
      "turn a1",
      "group a1's children",
      "turn b1",
      "group b1's children",
      "turn c1",
    ]);
  });

  it("marks the way inside rows mirrored next to a handoff with an attribute of its own", async () => {
    const sidebar = webSidebar([["newer"], ["older-hidden"]]);
    // The handoff group: a mount in the newer Thread's branch holds a copy of the older one's.
    const mount = document.createElement("div");
    mount.setAttribute(MOUNT, ID);
    const unit = document.createElement("div");
    unit.className = "cxh-handoff-unit";
    unit.append(branch(BUSY));
    mount.append(unit);
    sidebar.querySelector('[data-thread-branch="newer"]')?.append(mount);
    webApi({ open: "b2" });
    await settle();
    expect(way()).toEqual([
      "mirror group p1's children",
      "mirror pass a1",
      "mirror turn a2",
      "mirror group a2's children",
      "mirror pass b1",
      "mirror turn b2",
    ]);
    // The mirror is drawn again whenever Web changes the row it copies.
    unit.replaceChildren(branch(BUSY));
    await settle();
    expect(way()).toHaveLength(6);
  });

  it("leaves rows another extension shows to that extension", async () => {
    const sidebar = webSidebar([["host"]]);
    const foreign = document.createElement("div");
    foreign.setAttribute(MOUNT, "another-extension");
    foreign.append(branch(BUSY));
    sidebar.querySelector('[data-thread-branch="host"]')?.append(foreign);
    webApi({ open: "b2" });
    await settle();
    expect(way()).toEqual([]);
  });

  it("leaves Web's tree as it was when turned off", async () => {
    webSidebar([BUSY]);
    const picked = settings({ pathColor: "purple" });
    const web = webApi({ open: "b2", storage: picked.storage });
    await settle();
    expect(way()).not.toEqual([]);
    expect(colorMarks()).toEqual([`${MARK}path-purple`]);
    expect(document.head.querySelector(`[${MOUNT}] style`)).not.toBeNull();

    web.stop();
    expect(way()).toEqual([]);
    expect(colorMarks()).toEqual([]);
    expect(document.head.querySelector(`[${MOUNT}]`)).toBeNull();
    expect(web.sessionListeners.size).toBe(0);
    expect(picked.listeners.size).toBe(0);
    // Nothing comes back afterwards.
    web.open("b1");
    picked.save({ pathColor: "rose" });
    await settle();
    expect(way()).toEqual([]);
    expect(colorMarks()).toEqual([]);
  });

  it("marks nothing where Web no longer draws its guides the way web.css repaints them", async () => {
    // Repainting a guide drawn with borders or an image, or one with a wider stem, could fill
    // or misplace a whole box: the way is left out, and Web's guides stay as Web draws them.
    webSidebar([BUSY]);
    for (const changed of ["borders", "image", "wide stem", "absent"] as const) {
      drawing = changed;
      const web = webApi({ open: "b2" });
      await settle();
      expect(way(), changed).toEqual([]);
      web.stop();
    }
  });

  it("marks nothing where Web no longer says where the elbow leaves the stem", async () => {
    document.getElementById("web-guide-geometry")?.remove();
    webSidebar([BUSY]);
    webApi({ open: "b2" });
    await settle();
    expect(way()).toEqual([]);
  });

  it("keeps the way through every pass, its own repainting of the guides included", async () => {
    const sidebar = webSidebar([BUSY]);
    webApi({ open: "b2" });
    await settle();
    for (let pass = 0; pass < 3; pass += 1) {
      sidebar.querySelector('[data-thread-branch="a3"]')?.append(document.createElement("span"));
      await settle();
      expect(way(), `pass ${String(pass)}`).toHaveLength(6);
    }
  });

  it("takes the way away when Web's guides change, and draws it again when they are back", async () => {
    const sidebar = webSidebar([BUSY]);
    webApi({ open: "b2" });
    await settle();
    expect(way()).toHaveLength(6);
    const redraw = () =>
      sidebar.querySelector('[data-thread-branch="a3"]')?.append(document.createElement("span"));
    drawing = "borders";
    redraw();
    await settle();
    expect(way()).toEqual([]);
    drawing = "masked";
    redraw();
    await settle();
    expect(way()).toHaveLength(6);
  });

  it("leaves Web's tree alone, without failing, on a host that does not report the open Thread", async () => {
    webSidebar([BUSY]);
    webApi({ session: false });
    await settle();
    expect(way()).toEqual([]);
  });
});

describe("the color of the way on Web", () => {
  it("draws the way in the color the extension's settings pick, and follows later changes", async () => {
    webSidebar([BUSY]);
    const picked = settings({ pathColor: "purple" });
    webApi({ open: "b2", storage: picked.storage });
    await settle();
    expect(colorMarks()).toEqual([`${MARK}path-purple`]);
    // The color is the one Desktop draws, for light and dark themes.
    const [light, dark] = PATH_COLOR_VALUES.purple;
    expect(pathColor()).toBe(`light-dark(${light},${dark})`);

    picked.save({ pathColor: "rose" });
    expect(colorMarks()).toEqual([`${MARK}path-rose`]);
    picked.save({ pathColor: "accent" });
    expect(colorMarks()).toEqual([`${MARK}path-accent`]);
    // The default, or a value this version does not know, keeps the default color.
    picked.save({ pathColor: "neutral" });
    expect(colorMarks()).toEqual([]);
    picked.save({ pathColor: "magenta" });
    expect(colorMarks()).toEqual([]);
  });

  it("takes Web's own accent color for the theme accent", async () => {
    webApi({ storage: settings({}).storage });
    await settle();
    const style = document.head.querySelector(`[${MOUNT}] style`)?.textContent ?? "";
    expect(style).toContain(
      `[${MARK}path-accent] {\n  --cxh-path-color: var(--dsw-alias-state-business-primary, #0285ff);\n}`,
    );
  });

  it("keeps a change saved while the settings are still being read", async () => {
    let answer: (values: Record<string, unknown>) => void = () => undefined;
    const picked = settings({});
    webApi({
      storage: { ...picked.storage, get: () => new Promise((resolve) => (answer = resolve)) },
    });
    picked.save({ pathColor: "green" });
    answer({ pathColor: "purple" });
    await settle();
    expect(colorMarks()).toEqual([`${MARK}path-green`]);
  });

  it("keeps the default color, without failing, when the host cannot give the settings", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    webSidebar([BUSY]);
    // codexhost Web before extensions had settings.
    webApi({ open: "b2" });
    await settle();
    expect(colorMarks()).toEqual([]);
    expect(way()).not.toEqual([]);

    webApi({
      storage: {
        get: async () => {
          throw new Error("settings unavailable");
        },
        onChange() {
          throw new Error("settings unavailable");
        },
      },
    });
    await settle();
    expect(colorMarks()).toEqual([]);
    warn.mockRestore();
  });
});

describe("the way's look on Web", () => {
  /** web.css's rules, each on one line, without comments. */
  async function webCssRules(): Promise<{ selectors: string[]; body: string }[]> {
    // This file runs in jsdom, whose URL Node's fs does not take, so both come from Node.
    const { readFileSync } = await vi.importActual<{
      readFileSync(path: URL, encoding: "utf8"): string;
    }>("node:fs");
    const { URL: NodeURL } = await vi.importActual<{ URL: typeof URL }>("node:url");
    const css = readFileSync(new NodeURL("../src/web/web.css", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\//gu,
      "",
    );
    const oneLine = (text: string) =>
      text.replace(/\s+/gu, " ").replace(/\( /gu, "(").replace(/ \)/gu, ")").trim();
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(([, selector = "", body = ""]) => ({
      // Commas inside :is() do not separate selectors.
      selectors: oneLine(selector)
        .split(/,(?![^()]*\))/u)
        .map((part) => part.trim()),
      body: oneLine(body),
    }));
  }

  /** What web.css declares for the guide `element` draws as its ::before, rule by rule. */
  function guideRules(rules: Awaited<ReturnType<typeof webCssRules>>, element: Element) {
    return rules.filter(({ selectors }) =>
      selectors.some(
        (selector) =>
          selector.endsWith("::before") && element.matches(selector.slice(0, -"::before".length)),
      ),
    );
  }

  const background = (body: string) => /(?:^|; )background: ([^;]+);/u.exec(body)?.[1] ?? null;

  it("repaints the guides of the open Thread's tree in its tones, the way on top, and nothing else", async () => {
    const rules = await webCssRules();
    const sidebar = webSidebar([BUSY, ["q1", [["r1"]]]]);
    webApi({ open: "b2" });
    await settle();
    const at = (selector: string) => must(sidebar.querySelector(selector), selector);
    const groupOf = (threadId: string) =>
      at(`[data-thread-branch="${threadId}"] > [role="group"]`);
    const backgrounds = (element: Element) =>
      guideRules(rules, element)
        .map(({ body }) => background(body))
        .filter(Boolean);

    const PATH = "var(--cxh-path)";
    const TONE = "var(--cxh-tone)";
    // Every guide of the tree takes its group's tone; the way's parts are painted over it, by the
    // rules that come after. A group on the way: its stem from the parent to its first branch.
    for (const group of [groupOf("p1"), groupOf("a2")])
      expect(backgrounds(group)).toEqual([TONE, PATH]);
    // A branch's stem is its guide's first pixel column, its elbow the rest. The parts never
    // overlap, and no color fills behind them, so a translucent color is painted once.
    const fill = (color: string, where: string) =>
      `linear-gradient(${color}, ${color}) ${where} no-repeat`;
    // A branch the way passes: its whole stem; its elbow keeps the tone.
    for (const threadId of ["a1", "b1"])
      expect(backgrounds(at(`[data-thread-branch="${threadId}"]`)), threadId).toEqual([
        TONE,
        [fill(PATH, "0 0 / 1px 100%"), fill(TONE, "1px 0 / 100% 100%")].join(", "),
      ]);
    // The branch the way turns into: its stem down to the elbow and the elbow; below, the tone.
    for (const threadId of ["a2", "b2"]) {
      const element = at(`[data-thread-branch="${threadId}"]`);
      expect(backgrounds(element), threadId).toEqual([
        TONE,
        [
          fill(PATH, "0 0 / 1px var(--cxh-path-end)"),
          fill(TONE, "0 var(--cxh-path-end) / 1px 100%"),
          fill(PATH, "1px 0 / 100% 100%"),
        ].join(", "),
      ]);
      // The way leaves the stem with Web's elbow, which starts 8px above the icon's middle.
      expect(guideRules(rules, element).map(({ body }) => body).join(" ")).toContain(
        "--cxh-path-end: calc(var(--dsh-thread-icon-center-y, 16px) - 5px);",
      );
    }
    // The rest of the tree takes its tone; another tree's guides keep Web's own look.
    for (const threadId of ["a3", "b3"])
      expect(backgrounds(at(`[data-thread-branch="${threadId}"]`)), threadId).toEqual([TONE]);
    for (const element of [
      at('[data-thread-branch="p1"]'),
      groupOf("q1"),
      at('[data-thread-branch="r1"]'),
    ])
      expect(backgrounds(element)).toEqual([]);
  });

  it("paints the whole guide of the last branch, which has no stem below its elbow", async () => {
    const rules = await webCssRules();
    const sidebar = webSidebar([BUSY]);
    webApi({ open: "b3" });
    await settle();
    const b3 = must(sidebar.querySelector('[data-thread-branch="b3"]'), "b3");
    // The rule for the last branch comes last of those that match, and wins on specificity too.
    expect(guideRules(rules, b3).map(({ body }) => background(body)).at(-1)).toBe(
      "var(--cxh-path)",
    );
  });

  it("draws the tree in Web's tertiary label color unless the settings pick a color", async () => {
    const rules = await webCssRules();
    const sidebar = webSidebar([BUSY]);
    webApi({ open: "a2" });
    await settle();
    /** What web.css declares on `element`, one of the tree's groups, itself, rule by rule. */
    const declaredOn = (element: Element) =>
      rules
        .filter(({ selectors }) =>
          selectors.some(
            (selector) =>
              selector.startsWith('[role="group"]') &&
              !selector.includes("::") &&
              element.matches(selector),
          ),
        )
        .map(({ body }) => body)
        .join(" ");
    const groups = [...sidebar.querySelectorAll('[role="group"][data-thread-guide]')];
    expect(groups).toHaveLength(2);
    for (const group of groups) {
      // Every group of the tree takes the color, and the share of it for its dimmed guides.
      expect(declaredOn(group)).toContain(
        "--cxh-path: var(--cxh-path-color, var(--dsw-alias-label-tertiary, color-mix(in srgb, currentColor 50%, transparent)));",
      );
      expect(declaredOn(group)).toContain(
        "--cxh-tone: color-mix(in srgb, var(--cxh-path) var(--cxh-path-dim-share), transparent);",
      );
    }
    // Below the open Thread, the tone is the color itself.
    const below = must(groups[1], "a2's children");
    expect(declaredOn(below)).toMatch(/--cxh-tone: var\(--cxh-path\);$/u);
    expect(declaredOn(must(groups[0], "p1's children"))).not.toContain(
      "--cxh-tone: var(--cxh-path);",
    );
  });

  it("finds Web's guides by the tree's data attributes and its own marks, never by class names", async () => {
    const rules = await webCssRules();
    const pathSelectors = rules
      .flatMap(({ selectors }) => selectors)
      .filter((selector) => selector.includes("path"));
    expect(pathSelectors.length).toBeGreaterThan(0);
    for (const selector of pathSelectors) expect(selector, selector).not.toMatch(/\.[a-zA-Z_]/u);
  });
});

/** Web's sidebar tree with a second tree beside the busy one, and a Thread in no tree. */
const OTHER: Tree = ["q1", [["r1"]]];
const PARENTS = { a1: "p1", a2: "p1", a3: "p1", b1: "a2", b2: "a2", b3: "a2", r1: "q1" };

/**
 * The tone of every group of `scope` that has one, by the Thread whose children it holds: a host
 * mark on Web's own groups, an attribute on mirrors.
 */
function tones(scope: ParentNode = document): string[] {
  const found: string[] = [];
  for (const element of scope.querySelectorAll("*")) {
    const own = element.hasAttribute(`${MARK}tone-dim`)
      ? "dim"
      : element.hasAttribute(`${MARK}tone-full`)
        ? "full"
        : null;
    const mirrored = element.getAttribute("data-cxh-tone");
    if (own === null && mirrored === null) continue;
    const owner = element.parentElement?.getAttribute("data-thread-branch") ?? "?";
    found.push(`${mirrored === null ? own : `mirror ${mirrored}`} ${owner}'s children`);
  }
  return found;
}

/** Web folds `threadId`: its group stays, hidden and empty, and draws no guides. */
function collapse(scope: ParentNode, threadId: string): void {
  const group = must(
    scope.querySelector<HTMLElement>(`[data-thread-branch="${threadId}"] > [role="group"]`),
    `${threadId}'s children`,
  );
  group.replaceChildren();
  group.hidden = true;
  group.removeAttribute("data-thread-guide");
}

describe("the open Thread's tree on Web", () => {
  it("draws the whole tree at full strength while its root is open, and leaves other trees as they are", async () => {
    webSidebar([BUSY, OTHER, ["loose"]]);
    webApi({ open: "p1" });
    await settle();
    expect(tones()).toEqual(["full p1's children", "full a2's children"]);
    expect(way()).toEqual([]);
  });

  it("draws the way down to an open child or grandchild, and dims the rest of its tree", async () => {
    webSidebar([BUSY, OTHER]);
    const web = webApi({ open: "a1" });
    await settle();
    // The first child: the way only turns into it; a2's children are the rest of the tree.
    expect(tones()).toEqual(["dim p1's children", "dim a2's children"]);
    expect(way()).toEqual(["group p1's children", "turn a1"]);
    web.open("b2");
    await settle();
    expect(tones()).toEqual(["dim p1's children", "dim a2's children"]);
    expect(way()).toEqual([
      "group p1's children",
      "pass a1",
      "turn a2",
      "group a2's children",
      "pass b1",
      "turn b2",
    ]);
  });

  it("draws everything below an open Thread at full strength, as the way to it", async () => {
    webSidebar([BUSY, OTHER]);
    webApi({ open: "a2" });
    await settle();
    expect(tones()).toEqual(["dim p1's children", "full a2's children"]);
    expect(way()).toEqual(["group p1's children", "pass a1", "turn a2"]);
  });

  it("draws the way as far as Web shows it while a Thread above the open one is collapsed", async () => {
    const sidebar = webSidebar([BUSY, OTHER]);
    collapse(sidebar, "a2");
    webApi({ open: "b2", parents: PARENTS });
    await settle();
    // Web shows no row of b2: the way turns into a2, which holds it, and the rest is dimmed.
    expect(tones()).toEqual(["dim p1's children"]);
    expect(way()).toEqual(["group p1's children", "pass a1", "turn a2"]);
  });

  it("goes by Web's own tree wherever Web shows the open Thread", async () => {
    const sidebar = webSidebar([BUSY, OTHER]);
    collapse(sidebar, "q1");
    // An outdated Thread tree puts b2 under q1; Web shows it under a2.
    webApi({ open: "b2", parents: { ...PARENTS, b2: "q1" } });
    await settle();
    expect(tones()).toEqual(["dim p1's children", "dim a2's children"]);
    expect(way()).toContain("turn b2");
  });

  it("follows the Thread Web opens, and leaves every tree as it is while that one is in none", async () => {
    const sidebar = webSidebar([BUSY, OTHER, ["loose"]]);
    const web = webApi({ open: "b2", parents: PARENTS });
    await settle();
    web.open("r1");
    await settle();
    expect(tones()).toEqual(["dim q1's children"]);
    expect(way()).toEqual(["group q1's children", "turn r1"]);
    for (const threadId of ["loose", "unknown", null]) {
      web.open(threadId);
      await settle();
      expect(tones(), String(threadId)).toEqual([]);
      expect(way(), String(threadId)).toEqual([]);
    }
    // Web draws a2's children anew while p1 is open: the new group takes the tone.
    web.open("p1");
    await settle();
    collapse(sidebar, "a2");
    await settle();
    expect(tones()).toEqual(["full p1's children"]);
    const a2 = must(sidebar.querySelector('[data-thread-branch="a2"]'), "a2");
    a2.querySelector(':scope > [role="group"]')?.remove();
    a2.append(must(branch(["a2", [["b1"], ["b2"], ["b3"]]], 1).lastElementChild, "group"));
    await settle();
    expect(tones()).toEqual(["full p1's children", "full a2's children"]);
  });

  it("marks the tree only where Web draws its guides the way web.css repaints them", async () => {
    webSidebar([BUSY]);
    for (const drawn of ["masked", "borders", "image", "wide stem", "absent"] as const) {
      drawing = drawn;
      const web = webApi({ open: "p1" });
      await settle();
      expect(tones(), drawn).toEqual(
        drawn === "masked" ? ["full p1's children", "full a2's children"] : [],
      );
      web.stop();
    }
  });

  it("takes all of it away when turned off", async () => {
    webSidebar([BUSY]);
    const web = webApi({ open: "a2", storage: settings({ pathColor: "purple" }).storage });
    await settle();
    expect(tones()).not.toEqual([]);
    web.stop();
    expect(tones()).toEqual([]);
    expect(way()).toEqual([]);
    expect(document.head.querySelector(`[${MOUNT}]`)).toBeNull();
  });
});

describe("the open Thread's tree as drawn by web.css", () => {
  /**
   * Web's own guides (ThreadTreeControls.module.css), with the build's class names spelled
   * plainly, and the colors Web gives its tokens, made out for reading.
   */
  const WEB_GUIDE_CSS = `
:root { --dsw-alias-border-l2: rgb(1, 1, 1); --dsw-alias-label-tertiary: rgb(2, 2, 2); }
.children[data-thread-guide]::before { content: ""; background: var(--dsw-alias-border-l2); }
.children[data-thread-guide] > .branch::before {
  content: "";
  background: var(--dsw-alias-border-l2);
}
`;

  async function webCss(): Promise<string> {
    // This file runs in jsdom, whose URL Node's fs does not take, so both come from Node.
    const { readFileSync } = await vi.importActual<{
      readFileSync(path: URL, encoding: "utf8"): string;
    }>("node:fs");
    const { URL: NodeURL } = await vi.importActual<{ URL: typeof URL }>("node:url");
    return readFileSync(new NodeURL("../src/web/web.css", import.meta.url), "utf8");
  }

  /**
   * What every guide of the sidebar is painted with, by the Thread it belongs to: each group's
   * stem from its parent's icon (`<parent>'s children`) and each branch's guide. `full` is the
   * picked color, `dim` the same color at the shared share, `guide` Web's own guide color; a
   * branch on the way is painted in layers, its stem first.
   */
  async function paints(full: string): Promise<Record<string, string>> {
    const pseudo = usePseudoPaint(`${WEB_GUIDE_CSS}\n${await webCss()}`);
    cleanups.push(() => pseudo.remove());
    const names: Record<string, string> = {
      [normalized(full)]: "full",
      [normalized(`color-mix(in srgb, ${full} ${String(PATH_DIM_SHARE)}%, transparent)`)]: "dim",
      [normalized("rgb(1, 1, 1)")]: "guide",
      none: "-",
    };
    const name = (value: string): string =>
      names[value] ??
      value
        .split(/,(?![^(]*\))(?=linear-gradient)/u)
        .map((layer) => {
          const color = /^linear-gradient\((.+?),\1\)/u.exec(layer)?.[1] ?? layer;
          return names[color] ?? color;
        })
        .join("+");
    const painted: Record<string, string> = {};
    for (const group of document.querySelectorAll<HTMLElement>("[data-thread-guide]")) {
      painted[`${group.parentElement?.getAttribute("data-thread-branch") ?? "?"}'s children`] =
        name(pseudo.paint(group, "before"));
      for (const child of group.querySelectorAll<HTMLElement>(":scope > [data-thread-branch]"))
        painted[child.getAttribute("data-thread-branch") ?? "?"] = name(
          pseudo.paint(child, "before"),
        );
    }
    pseudo.remove();
    return painted;
  }

  const [light, dark] = PATH_COLOR_VALUES.purple;
  const PURPLE = `light-dark(${light}, ${dark})`;
  /** Web's tertiary label color, which the way takes unless the settings pick a color. */
  const NEUTRAL = "rgb(2, 2, 2)";
  const OTHER_TREE = { "q1's children": "guide", r1: "guide" };

  it("paints the open Thread's tree in the picked color: full on the way and below it, dimmed by the shared share elsewhere", async () => {
    for (const [values, full] of [
      [{ pathColor: "purple" }, PURPLE],
      [{}, NEUTRAL],
    ] as const) {
      const label = JSON.stringify(values);
      webSidebar([BUSY, OTHER, ["loose"]]);
      const web = webApi({ open: "p1", storage: settings(values).storage });
      await settle();
      // The root: all of its tree at full strength.
      expect(await paints(full), label).toEqual({
        "p1's children": "full",
        a1: "full",
        a2: "full",
        "a2's children": "full",
        b1: "full",
        b2: "full",
        b3: "full",
        a3: "full",
        ...OTHER_TREE,
      });
      // A grandchild: the way at full strength; the rest of each guide on it is dimmed. A branch
      // passed has its stem on the way and its elbow off it; the branch turned into has its stem
      // down to the elbow and the elbow on the way, its stem below off it.
      web.open("b2");
      await settle();
      expect(await paints(full), label).toEqual({
        "p1's children": "full",
        a1: "full+dim",
        a2: "full+dim+full",
        "a2's children": "full",
        b1: "full+dim",
        b2: "full+dim+full",
        b3: "dim",
        a3: "dim",
        ...OTHER_TREE,
      });
      // A parent of an expanded group: the way to it, and all below it.
      web.open("a2");
      await settle();
      expect(await paints(full), label).toEqual({
        "p1's children": "full",
        a1: "full+dim",
        a2: "full+dim+full",
        "a2's children": "full",
        b1: "full",
        b2: "full",
        b3: "full",
        a3: "dim",
        ...OTHER_TREE,
      });
      // The first child: the way turns into it; every other guide of the tree is dimmed.
      web.open("a1");
      await settle();
      expect(await paints(full), label).toEqual({
        "p1's children": "full",
        a1: "full+dim+full",
        a2: "dim",
        "a2's children": "dim",
        b1: "dim",
        b2: "dim",
        b3: "dim",
        a3: "dim",
        ...OTHER_TREE,
      });
      // The last child: all of its guide is on the way.
      web.open("a3");
      await settle();
      expect((await paints(full)).a3, label).toBe("full");
      // A Thread in no tree: every guide is Web's own.
      web.open("loose");
      await settle();
      expect(new Set(Object.values(await paints(full))), label).toEqual(new Set(["guide"]));
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });

  it("ignores conversation-area streaming without querying added nodes or rescheduling", async () => {
    const sidebar = webSidebar([BUSY, OTHER]);
    const conversation = document.createElement("main");
    conversation.setAttribute("data-cx-region", "conversation");
    document.body.append(conversation);

    webApi({ open: "b2", parents: PARENTS });
    await settle();
    expect(way()).toContain("turn b2");

    const sidebarScanSpy = vi.spyOn(sidebar, "querySelectorAll");
    const msg = document.createElement("div");
    msg.innerHTML = `<pre><code>streaming markdown</code></pre>`;
    const msgQuerySpy = vi.spyOn(msg, "querySelector");
    conversation.append(msg);
    msg.remove();
    await settle();

    expect(msgQuerySpy).not.toHaveBeenCalled();
    expect(sidebarScanSpy).not.toHaveBeenCalled();
  });

  it("rebinds when the sidebar mounts late or is replaced", async () => {
    const shell = document.createElement("div");
    shell.setAttribute("data-cx-region", "app");
    const conversation = document.createElement("main");
    conversation.setAttribute("data-cx-region", "conversation");
    shell.append(conversation);
    document.body.append(shell);

    webApi({ open: "b2", parents: PARENTS });
    await settle();
    expect(way()).toEqual([]);

    const mountSidebar = () => {
      const wrapper = document.createElement("div");
      const region = document.createElement("div");
      region.setAttribute("data-cx-region", "sidebar");
      const list = document.createElement("div");
      list.setAttribute("role", "group");
      list.append(branch(BUSY));
      region.append(list);
      wrapper.append(region);
      shell.prepend(wrapper);
      return { wrapper, region };
    };

    const first = mountSidebar();
    await settle();
    expect(way()).toContain("turn b2");

    first.wrapper.remove();
    const second = mountSidebar();
    await settle();
    expect(way()).toContain("turn b2");

    const sidebarScanSpy = vi.spyOn(second.region, "querySelectorAll");
    const msg = document.createElement("div");
    msg.innerHTML = `<p>streamed chunk</p>`;
    const msgQuerySpy = vi.spyOn(msg, "querySelector");
    conversation.append(msg);
    await settle();
    expect(msgQuerySpy).not.toHaveBeenCalled();
    expect(sidebarScanSpy).not.toHaveBeenCalled();
  });
});

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${label}`);
  return value;
}
