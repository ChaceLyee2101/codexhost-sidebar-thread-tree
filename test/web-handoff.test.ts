// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  threadTreeSnapshotSchema,
  type ThreadTreeSnapshot,
  type WebExtensionApi,
} from "@codexhost/shared-contracts";
import {
  WEB_HANDOFF_FOLDS_KEY,
  activateWebHandoffs,
  threadIdOfRowKey,
  webTimeLabel,
} from "../src/web/handoff-web.js";
import {
  THREAD_LINKS_EVENT,
  createEmptyThreadLinks,
  type ThreadLinksV1,
} from "../src/thread-links.js";

const ID = "sidebar-thread-tree";
const NOW = Date.UTC(2026, 10, 28, 8, 0, 0);
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  document.body.replaceChildren();
  document.documentElement.lang = "";
  localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);
});

async function settle(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await new Promise((done) => setTimeout(done, 20));
}

/** A Web sidebar list, built like codexhost Web's (`Rows.tsx`, `ThreadTreeControls.tsx`). */
function webSidebar(): HTMLElement {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const list = document.createElement("div");
  list.setAttribute("role", "group");
  region.append(list);
  document.body.append(region);
  return list;
}

/** How Web shows a row: its state's mark at the end of the row, open, or with a summary line. */
interface RowState {
  /** `data-session-status` of Web's time cell: running, waiting for the user, or unread. */
  status?: "ongoing" | "warning" | "done";
  current?: boolean;
  summary?: boolean;
}

function webRow(
  list: HTMLElement,
  threadId: string,
  title: string,
  agent: string,
  state: RowState = {},
) {
  const branch = document.createElement("div");
  branch.className = "branch";
  branch.setAttribute("data-thread-branch", "true");
  const hover = document.createElement("span");
  hover.className = "hover-card";
  const row = document.createElement("div");
  row.setAttribute("data-row-key", `recent:${threadId}`);
  row.setAttribute("data-thread-depth", "0");
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-selected", "false");
  row.setAttribute("tabindex", "-1");
  row.setAttribute("draggable", "true");
  row.className = "sessionRow";
  row.innerHTML = `<div class="sessionMain"><span class="slot"><div data-slot="sidebar.session.row.identity" style="display: contents;"><span data-harness-id="${agent}" role="img" aria-label="${agent}"><svg></svg></span></div><span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span></span><span data-session-title="true" class="title"><span class="titleText">${title}</span></span><span class="trailing"><span class="time">5分钟</span><span class="rowActions"><span><button type="button" aria-label="actions" aria-haspopup="menu" aria-expanded="false"></button></span><span class="quickActions"><button type="button" aria-label="归档会话"></button></span></span></span></div>`;
  if (state.status) row.querySelector(".time")?.setAttribute("data-session-status", state.status);
  if (state.current) {
    row.setAttribute("aria-selected", "true");
    row.setAttribute("aria-current", "page");
  }
  if (state.summary) {
    const summary = document.createElement("button");
    summary.type = "button";
    summary.setAttribute("data-thread-summary", "");
    summary.textContent = "2 个子会话";
    row.append(summary);
  }
  hover.append(row);
  branch.append(hover);
  list.append(branch);
  return { branch, row };
}

type TreeNodeInput = {
  harnessId?: string;
  title?: string;
  status?: "running" | "waiting" | "idle" | "unknown";
  archived?: boolean;
  updatedAtMs?: number;
};

/** A Thread tree as codexhost 0.29.0 and later send it, checked against their contract. */
function tree(
  nodes: Record<string, TreeNodeInput>,
  handoffs: Record<string, { sourceThreadId: string; createdAtMs: number }> = {
    claude: { sourceThreadId: "codex", createdAtMs: 5 },
  },
  parents: Record<string, string> = {},
): ThreadTreeSnapshot {
  return threadTreeSnapshotSchema.parse({
    revision: 1,
    parents,
    handoffs,
    nodes: Object.fromEntries(
      Object.entries(nodes).map(([threadId, node]) => [
        threadId,
        { harnessId: "codex", status: "idle", archived: false, ...node },
      ]),
    ),
    truncated: false,
  });
}

/** `claude` continues `codex`, and Web shows both. */
const SHOWN = { claude: { harnessId: "claude-code" }, codex: {} };

/**
 * codexhost Web's extension API: `threads.watchTree` answers after a moment and then whenever a
 * test pushes a tree. Without `threads`, it is codexhost before 0.29.0. With `session`, it also has
 * the main view's open Thread (`session`, codexhost 0.29.0 and later), which a test can change.
 */
function webApi(
  initial: ThreadTreeSnapshot | null,
  options: {
    threads?: boolean;
    session?: string | null;
    onClaims?: (threadIds: ReadonlySet<string>) => void;
  } = {},
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  const listeners = new Set<(tree: ThreadTreeSnapshot) => void>();
  const openThread = vi.fn(async (_threadId: string): Promise<void> => undefined);
  const describe = vi.fn((harnessId: string) =>
    harnessId === "gemini"
      ? { name: "Gemini CLI", icon: "http://localhost/base/harness-icons/gemini" }
      : undefined,
  );
  const api: WebExtensionApi = {
    id: ID,
    apiVersion: 1,
    signal: abort.signal,
    dom: {
      mount(target, position = "append") {
        if (typeof target === "string") return undefined;
        const container = document.createElement("div");
        container.setAttribute("data-cx-web-ext-mount", ID);
        target[position](container);
        return { container, dispose: () => container.remove() };
      },
      mark: (target, name) => target.setAttribute(`data-cx-ext-${ID}-${name}`, ""),
      unmark: (target, name) => target.removeAttribute(`data-cx-ext-${ID}-${name}`),
    },
    track: (dispose) => {
      disposers.push(() => void dispose());
    },
    ...(options.threads === false
      ? {}
      : {
          threads: {
            watchTree(callback: (tree: ThreadTreeSnapshot) => void) {
              listeners.add(callback);
              if (initial) setTimeout(() => callback(initial), 0);
              return () => {
                listeners.delete(callback);
              };
            },
          },
          navigate: { openThread },
          harnesses: { describe },
        }),
  };
  let active = options.session ?? null;
  const sessionListeners = new Set<(session: { id: string } | null) => void>();
  if (options.session !== undefined)
    Object.assign(api, {
      session: {
        getActive: () => (active === null ? null : { id: active, title: "", running: false }),
        onChange(listener: (session: { id: string } | null) => void) {
          sessionListeners.add(listener);
          return () => {
            sessionListeners.delete(listener);
          };
        },
      },
    });
  const stop = activateWebHandoffs(api, {
    now: () => NOW,
    ...(options.onClaims ? { onClaims: options.onClaims } : {}),
  });
  cleanups.push(() => {
    stop();
    abort.abort();
    for (const dispose of disposers) dispose();
  });
  return {
    api,
    stop,
    openThread,
    describe,
    listeners,
    push: (next: ThreadTreeSnapshot) => {
      for (const listener of [...listeners]) listener(next);
    },
    sessionListeners,
    open: (threadId: string | null) => {
      active = threadId;
      for (const listener of [...sessionListeners])
        listener(threadId === null ? null : { id: threadId });
    },
  };
}

const hidden = (element: Element) => element.hasAttribute(`data-cx-ext-${ID}-hidden`);

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** The line that folds a chain's older Threads, by the Thread the chain started from. */
function foldIn(scope: Element, chainKey: string): HTMLButtonElement {
  return must(
    scope.querySelector<HTMLButtonElement>(`[data-handoff-fold="${chainKey}"]`),
    `the line of the chain that started from ${chainKey}`,
  );
}

/** What a handoff group shows, in order: each Thread's row by its key, and the line. */
function shownIn(group: Element): (string | null | undefined)[] {
  return [...group.children].map((child) =>
    child.classList.contains("cxh-handoff-unit")
      ? child.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key")
      : child.className,
  );
}

describe("context handoffs on Web", () => {
  it("reads Web's row keys and writes Web's relative time", () => {
    expect(threadIdOfRowKey("recent:abc")).toBe("abc");
    expect(threadIdOfRowKey("session:abc")).toBe("abc");
    expect(threadIdOfRowKey("workspace:codex-project:x")).toBeNull();
    expect(webTimeLabel(NOW - 30_000, NOW, true)).toBe("刚刚");
    expect(webTimeLabel(NOW - 2 * 86_400_000, NOW, true)).toBe("2天");
    expect(webTimeLabel(NOW - 3 * 3_600_000, NOW, false)).toBe("3h");
  });

  it("folds the older Thread under a line after the one that received context, and hands its copy presses", async () => {
    document.documentElement.lang = "zh-CN";
    const list = webSidebar();
    const claude = webRow(list, "claude", "评估第三方支付 SDK", "claude-code");
    const other = webRow(list, "other", "整理支付接入文档", "claude-code");
    const codex = webRow(list, "codex", "评估第三方支付 SDK", "codex");
    webApi(tree(SHOWN));
    await settle();

    expect(hidden(codex.branch)).toBe(true);
    expect(hidden(other.branch)).toBe(false);
    const group = must(claude.branch.querySelector<HTMLElement>(".cxh-handoff"), "group");
    expect(group.getAttribute("data-mode")).toBe("root");
    expect(claude.branch.lastElementChild).toBe(group);
    // Folded at first: the line says how many older Threads the chain has; none is copied.
    expect(foldIn(group, "codex").textContent).toBe("1 个已转接会话");
    expect(foldIn(group, "codex").getAttribute("aria-expanded")).toBe("false");
    expect(foldIn(group, "codex").getAttribute("aria-label")).toBe(
      "评估第三方支付 SDK，1 个已转接会话，展开",
    );
    expect(shownIn(group)).toEqual(["cxh-handoff-fold"]);

    // Expanded, the older Thread's copy follows the line.
    foldIn(group, "codex").click();
    expect(foldIn(group, "codex").textContent).toBe("收起已转接会话");
    expect(foldIn(group, "codex").getAttribute("aria-expanded")).toBe("true");
    expect(foldIn(group, "codex").getAttribute("aria-label")).toBe(
      "评估第三方支付 SDK，1 个已转接会话，收起",
    );
    expect(shownIn(group)).toEqual(["cxh-handoff-fold", "recent:codex"]);
    // Web's keyboard and motion code never take the mirror for one of its rows.
    expect(group.querySelector("[data-row-key]")).toBeNull();
    const mirror = must(
      group.querySelector<HTMLElement>('[data-cxh-row-key="recent:codex"]'),
      "older Thread's copy",
    );
    expect(mirror.textContent).toContain("评估第三方支付 SDK");
    expect(mirror.hasAttribute("draggable")).toBe(false);
    expect(mirror.hasAttribute("data-cxh-handed-off")).toBe(true);

    const presses: string[] = [];
    codex.row.addEventListener("click", () => presses.push("row"));
    codex.row.addEventListener("contextmenu", (event) =>
      presses.push(`menu@${String(event.clientX)},${String(event.clientY)}`),
    );
    const archive = codex.row.querySelector<HTMLButtonElement>('[aria-label="归档会话"]');
    archive?.addEventListener("click", () => presses.push("archive"));

    mirror.querySelector<HTMLElement>(".titleText")?.click();
    mirror.querySelector<HTMLElement>('[aria-label="归档会话"]')?.click();
    mirror.querySelector(".titleText")?.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 40,
        clientY: 50,
      }),
    );
    mirror.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.click();
    // The archive button's click bubbles to Web's row, as a press on Web's own button does.
    expect(presses).toEqual(["row", "archive", "row", "menu@40,50", "menu@0,0"]);

    // The mirror follows Web's row.
    const nativeTitle = codex.row.querySelector(".titleText");
    if (nativeTitle) nativeTitle.textContent = "改名后的标题";
    await settle();
    expect(group.querySelector('[data-cxh-row-key="recent:codex"]')?.textContent).toContain(
      "改名后的标题",
    );

    // Folded again, the copy goes.
    foldIn(group, "codex").click();
    expect(shownIn(group)).toEqual(["cxh-handoff-fold"]);
  });

  it("tells which Threads its groups hold, so a group chat leaves them to their handoff", async () => {
    const list = webSidebar();
    webRow(list, "claude", "评估第三方支付 SDK", "claude-code");
    webRow(list, "other", "整理支付接入文档", "claude-code");
    webRow(list, "codex", "评估第三方支付 SDK", "codex");
    const told: string[][] = [];
    const { stop } = webApi(tree(SHOWN), {
      onClaims: (threadIds) => told.push([...threadIds].sort()),
    });
    await settle();
    expect(told).toEqual([["claude", "codex"]]);
    stop();
    expect(told).toEqual([["claude", "codex"], []]);
  });

  it("draws a Thread Web shows nowhere from what the Thread tree says, and opens it when selected", async () => {
    document.documentElement.lang = "zh-CN";
    const list = webSidebar();
    const claude = webRow(list, "claude", "评估第三方支付 SDK", "claude-code");
    webRow(list, "other", "别的会话", "codex");
    const { openThread } = webApi(
      tree({
        claude: { harnessId: "claude-code", title: "评估第三方支付 SDK" },
        codex: { title: "评估第三方支付 SDK", updatedAtMs: NOW - 86_400_000 },
      }),
    );
    await settle();
    foldIn(claude.branch, "codex").click();

    const drawn = claude.branch.querySelector<HTMLElement>('[data-cxh-row-key="handoff:codex"]');
    expect(drawn).not.toBeNull();
    expect(drawn?.querySelector(".titleText")?.textContent).toBe("评估第三方支付 SDK");
    expect(drawn?.querySelector(".time")?.textContent).toBe("1天");
    // The agent icon is copied from a row of the same agent, and Web's row buttons are left out.
    expect(drawn?.querySelector("[data-harness-id]")?.getAttribute("data-harness-id")).toBe(
      "codex",
    );
    expect(drawn?.querySelector(".rowActions")).toBeNull();
    expect(drawn?.hasAttribute("data-cxh-handed-off")).toBe(true);

    drawn?.click();
    expect(openThread).toHaveBeenCalledWith("codex");
  });

  it("names an agent no row shows from codexhost's description of it", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Review", "claude-code");
    webApi(
      tree({ claude: { harnessId: "claude-code" }, codex: { harnessId: "gemini", title: "Plan" } }),
    );
    await settle();
    foldIn(claude.branch, "codex").click();

    const icon = claude.branch.querySelector<HTMLElement>(
      '[data-cxh-row-key="handoff:codex"] [data-harness-id]',
    );
    expect(icon?.getAttribute("data-harness-id")).toBe("gemini");
    expect(icon?.getAttribute("aria-label")).toBe("Gemini CLI");
    expect(icon?.querySelector("img")?.getAttribute("src")).toBe(
      "http://localhost/base/harness-icons/gemini",
    );
  });

  it("leaves out an archived Thread Web shows nowhere", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Review", "claude-code");
    webApi(
      tree({ claude: { harnessId: "claude-code" }, codex: { title: "Plan", archived: true } }),
    );
    await settle();

    expect(claude.branch.querySelector(".cxh-handoff")).toBeNull();
  });

  it("shows the whole group where the older Thread stands when it sorts first, and cleans up", async () => {
    const list = webSidebar();
    const codex = webRow(list, "codex", "Plan the run", "codex");
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    const { stop, listeners } = webApi(tree(SHOWN));
    await settle();

    expect(codex.branch.hasAttribute(`data-cx-ext-${ID}-anchor`)).toBe(true);
    expect(hidden(claude.branch)).toBe(true);
    const group = must(codex.branch.querySelector<HTMLElement>(".cxh-handoff"), "group");
    expect(group.getAttribute("data-mode")).toBe("virtual");
    // The newest Thread's copy first, then the line; the older Thread folded.
    expect(shownIn(group)).toEqual(["recent:claude", "cxh-handoff-fold"]);
    foldIn(group, "codex").click();
    expect(shownIn(group)).toEqual(["recent:claude", "cxh-handoff-fold", "recent:codex"]);
    const newest = must(group.querySelector('[data-cxh-row-key="recent:claude"]'), "newest");
    expect(newest.hasAttribute("data-cxh-handed-off")).toBe(false);

    stop();
    expect(listeners.size).toBe(0);
    expect(codex.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(codex.branch.hasAttribute(`data-cx-ext-${ID}-anchor`)).toBe(false);
    expect(hidden(claude.branch)).toBe(false);
  });

  it("follows the trees codexhost pushes", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    const codex = webRow(list, "codex", "Plan the run", "codex");
    const { push } = webApi(tree(SHOWN, {}));
    await settle();
    expect(claude.branch.querySelector(".cxh-handoff")).toBeNull();

    // A handoff starts the Thread that received context.
    push(tree(SHOWN));
    await settle();
    expect(claude.branch.querySelector(".cxh-handoff")).not.toBeNull();
    expect(hidden(codex.branch)).toBe(true);

    // A Thread whose row Web still shows keeps its place in the group, archived or not.
    push(tree({ ...SHOWN, codex: { archived: true } }));
    await settle();
    expect(claude.branch.querySelector(".cxh-handoff")).not.toBeNull();
  });

  it("leaves Web's sidebar alone on codexhost before 0.29.0", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    const codex = webRow(list, "codex", "Plan the run", "codex");
    webApi(null, { threads: false });
    await settle();

    expect(claude.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(hidden(codex.branch)).toBe(false);
  });
});

/** The rules of web.css `pick` chooses, with each selector on one line. */
function webCss(pick: (selector: string, body: string) => boolean) {
  // jsdom's URL would resolve the file against its page, so the path is joined by hand.
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css"),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//gu, "");
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
    .map(([, selector = "", body = ""]) => ({
      selector: selector.replace(/\s+/gu, " ").trim(),
      body,
    }))
    .filter(({ selector, body }) => pick(selector, body));
}

/** Each Thread continues the one after it, so the chain reads in this order. */
function chainOf(ids: readonly string[]) {
  return Object.fromEntries(
    ids.slice(0, -1).map((id, index) => [
      id,
      { sourceThreadId: must(ids[index + 1], "source"), createdAtMs: 100 - index },
    ]),
  );
}

describe("the line that folds a Web handoff group's older Threads", () => {
  /** A chain whose Threads Web lists in the order given, newest first, each with `states`. */
  async function chain(
    ids: readonly string[],
    states: Record<string, RowState> = {},
    nodes: Record<string, TreeNodeInput> = {},
    session?: string,
    /** Threads below the chain's, by their parent; their nodes come from `nodes`. */
    parents: Record<string, string> = {},
  ) {
    const list = webSidebar();
    const rows = ids.map((id) => webRow(list, id, `Plan ${id}`, "codex", states[id] ?? {}));
    const api = webApi(
      tree(
        Object.fromEntries(
          [...ids, ...Object.keys(parents)].map((id) => [id, { title: `Plan ${id}`, ...nodes[id] }]),
        ),
        chainOf(ids),
        parents,
      ),
      session === undefined ? {} : { session },
    );
    await settle();
    const branch = must(rows[0], "newest row").branch;
    const chainKey = must(ids.at(-1), "where the chain started");
    return {
      ...api,
      rows,
      group: () => must(branch.querySelector<HTMLElement>(".cxh-handoff"), "group"),
      fold: () => foldIn(branch, chainKey),
      shown: () => shownIn(must(branch.querySelector<HTMLElement>(".cxh-handoff"), "group")),
    };
  }

  it("says how many older Threads it folds, then the running, waiting and unread ones, in either language", async () => {
    const ids = ["top", "m1", "m2", "m3", "m4", "origin"];
    // m1 runs as the Thread tree says, m2 waits and m3 is unread as Web marks their rows.
    const states: Record<string, RowState> = { m2: { status: "warning" }, m3: { status: "done" } };
    const nodes: Record<string, TreeNodeInput> = {
      m1: { status: "running" },
      origin: { status: "running" },
    };
    const parts = (fold: HTMLElement) =>
      [...fold.querySelectorAll<HTMLElement>("[data-cxh-activity]")].map((part) => [
        part.getAttribute("data-cxh-activity"),
        part.textContent,
      ]);

    document.documentElement.lang = "zh-CN";
    const zh = await chain(ids, states, nodes);
    expect(zh.fold().textContent).toBe("5 个已转接会话 · 2 运行中 · 1 待处理 · 1 未读");
    // As on Web's own summary line, a count that needs the user is colored with what leads it.
    expect(parts(zh.fold())).toEqual([
      ["running", " · 2 运行中"],
      ["pending", " · 1 待处理"],
      ["unread", " · 1 未读"],
    ]);
    expect(zh.fold().getAttribute("aria-label")).toBe(
      "Plan top，5 个已转接会话 · 2 运行中 · 1 待处理 · 1 未读，展开",
    );
    zh.fold().click();
    expect(zh.fold().textContent).toBe("收起已转接会话");
    expect(zh.fold().getAttribute("aria-label")).toBe("Plan top，5 个已转接会话，收起");
    zh.stop();
    document.body.replaceChildren();
    localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);

    document.documentElement.lang = "en";
    const en = await chain(ids, states, nodes);
    expect(en.fold().textContent).toBe("5 handed-off sessions · 2 running · 1 waiting · 1 unread");
    expect(en.fold().getAttribute("aria-label")).toBe(
      "Plan top, 5 handed-off sessions · 2 running · 1 waiting · 1 unread, expand",
    );
    en.fold().click();
    expect(en.fold().textContent).toBe("Collapse handed-off sessions");
    en.stop();
    document.body.replaceChildren();

    const one = await chain(["next", "first"]);
    expect(one.fold().textContent).toBe("1 handed-off session");
  });

  it("adds what waits or runs below the folded Threads, as the Thread tree says, in either language", async () => {
    // b handed to c, a to b. Web shows none of the Threads below: the Thread tree tells of them.
    const below = { a1: "a", a1x: "a1", b1: "b", b2: "b", b3: "b" };
    const nodes: Record<string, TreeNodeInput> = {
      // a's grandchild waits.
      a1x: { status: "waiting" },
      // b's child runs; its archived children count for nothing.
      b1: { status: "running" },
      b2: { status: "waiting", archived: true },
      b3: { status: "running", archived: true },
    };
    const lead = (fold: HTMLElement) =>
      [...fold.childNodes].map((node) =>
        node instanceof HTMLElement
          ? [node.getAttribute("data-cxh-activity") ?? "", node.textContent]
          : ["", node.textContent],
      );
    const reset = (api: { stop(): void }) => {
      api.stop();
      document.body.replaceChildren();
      localStorage.removeItem(WEB_HANDOFF_FOLDS_KEY);
    };

    document.documentElement.lang = "zh-CN";
    const zh = await chain(["c", "b", "a"], {}, nodes, undefined, below);
    expect(zh.fold().textContent).toBe("2 个已转接会话 · 子会话 1 待处理 · 1 运行中");
    // The word before the counts keeps the line's color; each count takes its state's, with what
    // leads it, as on Web's own summary line.
    expect(lead(zh.fold())).toEqual([
      ["", "2 个已转接会话"],
      ["", " · 子会话 "],
      ["pending", "1 待处理"],
      ["running", " · 1 运行中"],
    ]);
    expect(zh.fold().getAttribute("aria-label")).toBe(
      "Plan c，2 个已转接会话 · 子会话 1 待处理 · 1 运行中，展开",
    );
    zh.fold().click();
    expect(zh.fold().textContent).toBe("收起已转接会话");
    reset(zh);

    document.documentElement.lang = "en";
    const en = await chain(["c", "b", "a"], {}, nodes, undefined, below);
    expect(en.fold().textContent).toBe("2 handed-off sessions · children: 1 waiting · 1 running");
    reset(en);

    // An older Thread's own state comes first; nothing below that is quiet adds a word.
    const own = await chain(["c", "b", "a"], {}, { a: { status: "running" } }, undefined, { a1: "a" });
    expect(own.fold().textContent).toBe("2 handed-off sessions · 1 running");
  });

  it("counts again when only a Thread below the folded ones starts or stops", async () => {
    document.documentElement.lang = "en";
    const below = { b1: "b" };
    const line = await chain(["c", "b"], {}, {}, undefined, below);
    expect(line.fold().textContent).toBe("1 handed-off session");
    // codexhost sends a new tree when b's child starts or stops; the handoffs stay as they were.
    const withChild = (status: "running" | "idle") =>
      tree(
        { c: { title: "Plan c" }, b: { title: "Plan b" }, b1: { title: "Plan b1", status } },
        chainOf(["c", "b"]),
        below,
      );
    line.push(withChild("running"));
    await settle();
    expect(line.fold().textContent).toBe("1 handed-off session · children: 1 running");
    line.push(withChild("idle"));
    await settle();
    expect(line.fold().textContent).toBe("1 handed-off session");
  });

  it("expands and collapses with a press, Enter or Space, keeping focus on the line", async () => {
    const tree3 = await chain(["c", "b", "a"]);
    const press = (key: string, repeat = false) =>
      tree3
        .fold()
        .dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }));
    tree3.fold().focus();
    press("Enter");
    expect(tree3.shown()).toEqual(["cxh-handoff-fold", "recent:b", "recent:a"]);
    expect(tree3.fold().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(tree3.fold());
    press(" ");
    expect(tree3.shown()).toEqual(["cxh-handoff-fold"]);
    expect(document.activeElement).toBe(tree3.fold());
    // A key held down does not toggle it again and again.
    press("Enter", true);
    expect(tree3.shown()).toEqual(["cxh-handoff-fold"]);
  });

  it("remembers in this browser the chains expanded by hand, by the Thread each started from", async () => {
    const saved = () => JSON.parse(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY) ?? "[]") as unknown;
    const first = await chain(["c", "b", "a"]);
    expect(saved()).toEqual([]);
    first.fold().click();
    expect(saved()).toEqual(["a"]);
    first.stop();
    document.body.replaceChildren();

    // The page opens again: the chain is expanded as it was left.
    const again = await chain(["c", "b", "a"]);
    expect(again.fold().getAttribute("aria-expanded")).toBe("true");
    expect(again.shown()).toEqual(["cxh-handoff-fold", "recent:b", "recent:a"]);
    again.fold().click();
    expect(saved()).toEqual([]);
    again.stop();
    document.body.replaceChildren();

    // Only the latest ones, up to a limit.
    localStorage.setItem(
      WEB_HANDOFF_FOLDS_KEY,
      JSON.stringify(Array.from({ length: 200 }, (_, index) => `k${String(index)}`)),
    );
    const full = await chain(["c", "b", "a"]);
    full.fold().click();
    const latest = saved() as string[];
    expect(latest).toHaveLength(200);
    expect(latest.at(-1)).toBe("a");
    expect(latest).not.toContain("k0");
  });

  it("expands the chain of an older Thread that is open, for this window only", async () => {
    const tree3 = await chain(["c", "b", "a"], {}, {}, "b");
    expect(tree3.shown()).toEqual(["cxh-handoff-fold", "recent:b", "recent:a"]);
    expect(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY)).toBeNull();

    // Collapsed by hand, it stays collapsed while that Thread is open, and when another opens.
    tree3.fold().click();
    expect(tree3.shown()).toEqual(["cxh-handoff-fold"]);
    tree3.open("c");
    await settle();
    expect(tree3.shown()).toEqual(["cxh-handoff-fold"]);
    // An older Thread opened again expands its chain again; nothing is remembered for it.
    tree3.open("a");
    await settle();
    expect(tree3.shown()).toEqual(["cxh-handoff-fold", "recent:b", "recent:a"]);
    expect(JSON.parse(localStorage.getItem(WEB_HANDOFF_FOLDS_KEY) ?? "[]")).toEqual([]);
  });

  it("follows the older Threads' states", async () => {
    const tree3 = await chain(["c", "b", "a"]);
    expect(tree3.fold().textContent).toBe("2 handed-off sessions");
    tree3.push(
      tree(
        { c: { title: "Plan c" }, b: { title: "Plan b", status: "running" }, a: { title: "Plan a" } },
        chainOf(["c", "b", "a"]),
      ),
    );
    await settle();
    expect(tree3.fold().textContent).toBe("2 handed-off sessions · 1 running");
    // Web marks a's row unread.
    must(tree3.rows[2], "a's row").row.querySelector(".time")?.setAttribute("data-session-status", "done");
    await settle();
    expect(tree3.fold().textContent).toBe("2 handed-off sessions · 1 running · 1 unread");
  });

  it("starts under the newest Thread's title, measured from the rows as laid out", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    webRow(list, "codex", "Plan the run", "codex");
    const title = must(claude.row.querySelector<HTMLElement>("[data-session-title]"), "title");
    // Web's layout: the list at x=12, the title 30px into the row; the group after the row.
    const layout = (element: HTMLElement) => {
      if (element === list) return { top: 100, left: 12, height: 200, parent: null };
      if (element === claude.branch) return { top: 0, left: 0, height: 68, parent: list };
      if (element === claude.row) return { top: 0, left: 0, height: 32, parent: claude.branch };
      if (element === title) return { top: 6, left: 30, height: 20, parent: claude.row };
      if (element.classList.contains("cxh-handoff"))
        return { top: 34, left: 0, height: 24, parent: claude.branch };
      return { top: 0, left: 0, height: 0, parent: null };
    };
    const spies = [
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return layout(this).top;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return layout(this).left;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return layout(this).height;
      }),
      vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return layout(this).parent;
      }),
    ];
    try {
      webApi(tree(SHOWN));
      await settle();
      const group = must(claude.branch.querySelector<HTMLElement>(".cxh-handoff"), "group");
      expect(group.style.getPropertyValue("--cxh-title-x")).toBe("30px");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("reads as Web's own summary line, and draws no line, arrowhead or mark beside the group", async () => {
    const [line] = webCss((selector) => selector === ".cxh-handoff-summary");
    const body = must(line, "the line's rule").body;
    for (const declaration of [
      "font-size: 11px;",
      "line-height: 18px;",
      "padding: 2px 8px;",
      "border-radius: 6px;",
    ])
      expect(body).toContain(declaration);
    expect(body).toMatch(/color:\s*var\(\s*--dsw-alias-label-tertiary\b/u);
    expect(body).toMatch(/margin-inline-start:\s*calc\(var\(--cxh-title-x/u);

    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css"),
      "utf8",
    );
    for (const gone of [
      "data-handoff=",
      "--cxh-rail",
      "cxh-handoff-pill",
      "cxh-handoff-dot",
      'viewBox="0 0 11 10"',
    ])
      expect(css, gone).not.toContain(gone);

    const tree3 = await chain(["c", "b", "a"]);
    tree3.fold().click();
    expect(document.querySelector("[data-handoff]")).toBeNull();
    expect(document.querySelector('[style*="--cxh-rail"]')).toBeNull();
  });
});

describe("the older Threads of a Web handoff group", () => {
  /**
   * The rules that set an older Thread back: its own row's title in Web's tertiary label color,
   * and its agent icon at 0.45.
   */
  function olderSelectors(): { title: string; icon: string } {
    const title = webCss(
      (selector, body) =>
        selector.includes("[data-cxh-handed-off]") && body.includes("--dsw-alias-label-tertiary"),
    );
    const icon = webCss(
      (selector, body) => selector.includes("[data-cxh-handed-off]") && /opacity:\s*0\.45/u.test(body),
    );
    expect(title).toHaveLength(1);
    expect(icon).toHaveLength(1);
    const titleRule = must(title[0], "older title rule");
    // Only the title's color and the icon's opacity change; the state's mark keeps its own.
    expect(titleRule.selector).toMatch(/\[data-session-title\]$/u);
    expect(titleRule.body.trim()).toMatch(/^color:\s*var\(\s*--dsw-alias-label-tertiary\b[^;]*;$/u);
    const iconRule = must(icon[0], "older icon rule");
    // The agent icon, or on a row without one, the stand-in the extension marks in its place.
    expect(iconRule.selector).toMatch(/:is\(\[data-cxh-icon\], \[data-harness-id\]\)$/u);
    return { title: titleRule.selector, icon: iconRule.selector };
  }

  /** The title of a Thread's own row in the group, whether Web shows its row or not. */
  function rowIn(scope: Element, threadId: string): Element {
    return must(
      scope.querySelector(
        `:is([data-cxh-row-key="recent:${threadId}"], [data-cxh-row-key="handoff:${threadId}"])`,
      ),
      `${threadId} row`,
    );
  }
  const titleIn = (scope: Element, threadId: string) =>
    must(rowIn(scope, threadId).querySelector("[data-session-title]"), `${threadId} title`);

  it("sets the older Threads back, unless one is running, waiting, unread or open", async () => {
    const ids = [
      "newest",
      "idle",
      "run",
      "wait",
      "unread",
      "open",
      "drawnIdle",
      "drawnRun",
      "drawnWait",
    ] as const;
    const list = webSidebar();
    const newest = webRow(list, "newest", "Plan newest", "claude-code");
    webRow(list, "idle", "Plan idle", "codex", { summary: true });
    webRow(list, "run", "Plan run", "codex", { status: "ongoing" });
    webRow(list, "wait", "Plan wait", "codex", { status: "warning" });
    webRow(list, "unread", "Plan unread", "codex", { status: "done" });
    webRow(list, "open", "Plan open", "codex", { current: true });
    // Web shows the last three nowhere: they are drawn from what the Thread tree says.
    const nodes: Record<string, TreeNodeInput> = Object.fromEntries(
      ids.map((id) => [id, { title: `Plan ${id}` }]),
    );
    nodes.drawnRun = { title: "Plan drawnRun", status: "running" };
    nodes.drawnWait = { title: "Plan drawnWait", status: "waiting" };
    webApi(tree(nodes, chainOf(ids)), { session: "open" });
    await settle();

    const group = must(newest.branch.querySelector(".cxh-handoff"), "group");
    // The open Thread is an older one, so the chain shows expanded.
    expect(foldIn(group, "drawnWait").getAttribute("aria-expanded")).toBe("true");
    const { title: older, icon } = olderSelectors();
    // The newest Thread keeps Web's own row, which the extension leaves as it is.
    const title = (id: string) =>
      id === "newest"
        ? must(newest.row.querySelector("[data-session-title]"), "newest title")
        : titleIn(group, id);
    const iconOf = (id: string) =>
      must(rowIn(group, id).querySelector("[data-harness-id]"), `${id} icon`);
    const setBack = () => ids.filter((id) => title(id).matches(older));
    expect(setBack()).toEqual(["idle", "drawnIdle"]);
    expect(ids.slice(1).filter((id) => iconOf(id).matches(icon))).toEqual(["idle", "drawnIdle"]);
    expect(group.querySelectorAll("[data-cxh-row-key]")).toHaveLength(ids.length - 1);

    // Keyboard focus on an older Thread's row, its summary line included, brings it forward.
    const summary = must(
      group.querySelector<HTMLElement>('[data-cxh-row-key="recent:idle"] [data-thread-summary]'),
      "summary line",
    );
    summary.focus();
    expect(setBack()).toEqual(["drawnIdle"]);
    expect(iconOf("idle").matches(icon)).toBe(false);
    summary.blur();
    expect(setBack()).toEqual(["idle", "drawnIdle"]);

    // So does the pointer: jsdom matches :hover from the latest mouse event.
    titleIn(group, "drawnIdle").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(setBack()).toEqual(["idle"]);
  });

  it("keeps an older Thread Web shows nowhere as it is while it is open, running or waiting", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    const nodes = { claude: { harnessId: "claude-code" }, codex: { title: "Plan the run" } };
    const { open, push } = webApi(tree(nodes), { session: "codex" });
    await settle();
    const { title: older } = olderSelectors();
    const setBack = () => titleIn(claude.branch, "codex").matches(older);
    expect(setBack()).toBe(false);

    open("claude");
    await settle();
    expect(setBack()).toBe(true);

    push(tree({ ...nodes, codex: { ...nodes.codex, status: "running" } }));
    await settle();
    expect(setBack()).toBe(false);
    push(tree({ ...nodes, codex: { ...nodes.codex, status: "waiting" } }));
    await settle();
    expect(setBack()).toBe(false);
    push(tree({ ...nodes, codex: { ...nodes.codex, status: "idle" } }));
    await settle();
    expect(setBack()).toBe(true);
  });

  it("sets back only the older Thread's own row in a group drawn where it stands", async () => {
    const list = webSidebar();
    const codex = webRow(list, "codex", "Plan the run", "codex", { summary: true });
    // A delegated Thread of the older one, in Web's group of its children.
    const children = document.createElement("div");
    children.setAttribute("role", "group");
    codex.branch.append(children);
    const child = webRow(children, "child", "Check the inputs", "codex");
    child.row.setAttribute("data-thread-depth", "1");
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    webApi(tree(SHOWN));
    await settle();

    const group = must(codex.branch.querySelector(".cxh-handoff"), "group");
    expect(group.getAttribute("data-mode")).toBe("virtual");
    expect(hidden(claude.branch)).toBe(true);
    foldIn(group, "codex").click();
    const { title: older, icon } = olderSelectors();
    expect(titleIn(group, "claude").matches(older)).toBe(false);
    expect(titleIn(group, "codex").matches(older)).toBe(true);
    expect(titleIn(group, "child").matches(older)).toBe(false);
    expect(must(rowIn(group, "child").querySelector("[data-harness-id]"), "icon").matches(icon)).toBe(
      false,
    );
  });
});

describe("external handoff links on Web", () => {
  it("draws external handoff links on codexhost:thread-links, honors host precedence and corroboration, and clears on empty snapshot", async () => {
    document.documentElement.lang = "zh-CN";
    const list = webSidebar();
    const successor = webRow(list, "ext-next", "续接新会话", "claude-code");
    const origin = webRow(list, "ext-origin", "原始对话", "codex");
    const { stop } = webApi(
      tree(
        {
          // Host node with unknown status and no title (normally excluded when no native row).
          "host-backed": { harnessId: "gemini", status: "unknown" },
        },
        {},
      ),
    );
    await settle();
    expect(successor.branch.querySelector(".cxh-handoff")).toBeNull();

    const snapshot: ThreadLinksV1 = {
      ...createEmptyThreadLinks("example-plugin"),
      links: [
        { target: "ext-next", source: "ext-origin", createdAtMs: 200 },
        { target: "ext-origin", source: "host-backed", createdAtMs: 100 },
        // Unanchored pair: neither endpoint has a visible native row.
        { target: "ghost-next", source: "ghost-origin", createdAtMs: 300 },
      ],
      endpoints: {
        "ext-next": { harnessId: "claude-code", title: "续接新会话", status: "running" },
        "ext-origin": { harnessId: "codex", title: "原始对话", status: "idle" },
        "host-backed": { harnessId: "codex", title: "External Title", status: "waiting" },
        "ghost-next": { status: "unknown" },
        "ghost-origin": { status: "unknown" },
      },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshot }));
    await settle();

    const group = must(successor.branch.querySelector(".cxh-handoff"), "external handoff group");
    expect(hidden(origin.branch)).toBe(true);
    // host-backed takes codexhost's state, unknown, not the link's: nothing on the line for it.
    expect(foldIn(group, "host-backed").textContent).toBe("2 个已转接会话");
    foldIn(group, "host-backed").click();
    expect(group.querySelector('[data-cxh-row-key="recent:ext-origin"]')).not.toBeNull();
    // Corroborated titleless unknown-status endpoint without a native row is drawn using host's fields (`gemini`, not `waiting`).
    const drawnBacked = must(
      group.querySelector<HTMLElement>('[data-cxh-row-key="handoff:host-backed"]'),
      "drawn host-backed row",
    );
    expect(drawnBacked.querySelector("[data-harness-id]")?.getAttribute("data-harness-id")).toBe(
      "gemini",
    );
    expect(drawnBacked.querySelector(".titleText")?.textContent).toBe("Gemini CLI");
    expect(drawnBacked.getAttribute("data-cxh-thread-status")).toBeNull();
    // Unanchored external link without any visible native row is not drawn.
    expect(document.querySelector('[data-cxh-row-key="handoff:ghost-next"]')).toBeNull();
    expect(document.querySelector('[data-handoff-fold="ghost-origin"]')).toBeNull();

    // Valid empty snapshot clears that provider's links.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: createEmptyThreadLinks("example-plugin") }),
    );
    await settle();
    expect(successor.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(hidden(origin.branch)).toBe(false);

    // After dispose, subsequent link events are ignored.
    stop();
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshot }));
    await settle();
    expect(successor.branch.querySelector(".cxh-handoff")).toBeNull();
  });

  it("draws links from two providers together and clears only the provider that sends an empty snapshot", async () => {
    const list = webSidebar();
    const a2 = webRow(list, "a2", "Alpha Next", "claude-code");
    const a1 = webRow(list, "a1", "Alpha Start", "codex");
    const b2 = webRow(list, "b2", "Beta Next", "claude-code");
    const b1 = webRow(list, "b1", "Beta Start", "codex");
    webApi(tree({}, {}));
    await settle();

    const alpha: ThreadLinksV1 = {
      ...createEmptyThreadLinks("alpha-plugin"),
      links: [{ target: "a2", source: "a1", createdAtMs: 100 }],
      endpoints: {
        a2: { harnessId: "claude-code", title: "Alpha Next", status: "idle" },
        a1: { harnessId: "codex", title: "Alpha Start", status: "idle" },
      },
    };
    const beta: ThreadLinksV1 = {
      ...createEmptyThreadLinks("beta-plugin"),
      links: [{ target: "b2", source: "b1", createdAtMs: 200 }],
      endpoints: {
        b2: { harnessId: "claude-code", title: "Beta Next", status: "idle" },
        b1: { harnessId: "codex", title: "Beta Start", status: "idle" },
      },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: alpha }));
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: beta }));
    await settle();

    expect(a2.branch.querySelector('[data-handoff-fold="a1"]')).not.toBeNull();
    expect(b2.branch.querySelector('[data-handoff-fold="b1"]')).not.toBeNull();

    // Clearing alpha-plugin removes only alpha's link; beta's link stays drawn.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: createEmptyThreadLinks("alpha-plugin") }),
    );
    await settle();
    expect(a2.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(hidden(a1.branch)).toBe(false);
    expect(b2.branch.querySelector('[data-handoff-fold="b1"]')).not.toBeNull();
    expect(hidden(b1.branch)).toBe(true);
  });

  it("leaves the sidebar unchanged when a link snapshot arrives after unload", async () => {
    const list = webSidebar();
    const successor = webRow(list, "ext-next", "Next", "claude-code");
    const origin = webRow(list, "ext-origin", "Origin", "codex");
    const { stop } = webApi(tree({}, {}));
    await settle();

    stop();
    const beforeHtml = list.innerHTML;
    const snapshot: ThreadLinksV1 = {
      ...createEmptyThreadLinks("example-plugin"),
      links: [{ target: "ext-next", source: "ext-origin", createdAtMs: 500 }],
      endpoints: {
        "ext-next": { harnessId: "claude-code", title: "Next", status: "running" },
        "ext-origin": { harnessId: "codex", title: "Origin", status: "idle" },
      },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshot }));
    await settle();

    expect(list.innerHTML).toBe(beforeHtml);
    expect(successor.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(hidden(origin.branch)).toBe(false);
  });

  it("ignores conversation-area streaming without querying added nodes or rescheduling", async () => {
    const list = webSidebar();
    const sidebar = must(list.closest<HTMLElement>('[data-cx-region="sidebar"]'), "sidebar");
    const next = webRow(list, "next", "Next", "claude-code");
    const prev = webRow(list, "prev", "Prev", "codex");
    webApi(
      tree(
        {
          next: { harnessId: "claude-code", title: "Next", status: "idle" },
          prev: { harnessId: "codex", title: "Prev", status: "idle" },
        },
        { next: { sourceThreadId: "prev", createdAtMs: 5 } },
      ),
    );
    await settle();
    expect(next.branch.querySelector(".cxh-handoff")).not.toBeNull();
    expect(hidden(prev.branch)).toBe(true);

    const conversation = document.createElement("main");
    conversation.setAttribute("data-cx-region", "conversation");
    document.body.append(conversation);
    await settle();

    const sidebarScanSpy = vi.spyOn(sidebar, "querySelectorAll");
    const msg = document.createElement("div");
    msg.innerHTML = `<pre><code>streaming code block</code></pre>`;
    const msgQuerySpy = vi.spyOn(msg, "querySelector");
    conversation.append(msg);
    msg.remove();
    await settle();

    expect(msgQuerySpy).not.toHaveBeenCalled();
    expect(sidebarScanSpy).not.toHaveBeenCalled();
  });

  it("rebinds when the sidebar is replaced and still reacts to document lang changes", async () => {
    document.documentElement.lang = "en";
    const shell = document.createElement("div");
    shell.setAttribute("data-cx-region", "app");
    const conversation = document.createElement("main");
    conversation.setAttribute("data-cx-region", "conversation");
    shell.append(conversation);
    document.body.append(shell);

    const buildSidebar = () => {
      const wrapper = document.createElement("div");
      const region = document.createElement("div");
      region.setAttribute("data-cx-region", "sidebar");
      const list = document.createElement("div");
      list.setAttribute("role", "group");
      region.append(list);
      wrapper.append(region);
      const top = webRow(list, "step4", "Top", "claude-code");
      const origin = webRow(list, "origin", "Origin", "codex");
      return { wrapper, region, top, origin };
    };

    const first = buildSidebar();
    shell.prepend(first.wrapper);
    webApi(
      tree(
        {
          step4: { harnessId: "claude-code", title: "Top", status: "idle" },
          step3: { harnessId: "codex", title: "Step 3", status: "idle" },
          step2: { harnessId: "codex", title: "Step 2", status: "idle" },
          step1: { harnessId: "codex", title: "Step 1", status: "idle" },
          origin: { harnessId: "codex", title: "Origin", status: "idle" },
        },
        {
          step4: { sourceThreadId: "step3", createdAtMs: 400 },
          step3: { sourceThreadId: "step2", createdAtMs: 300 },
          step2: { sourceThreadId: "step1", createdAtMs: 200 },
          step1: { sourceThreadId: "origin", createdAtMs: 100 },
        },
      ),
    );
    await settle();
    const line = (branch: Element) => branch.querySelector('[data-handoff-fold="origin"]')?.textContent;
    expect(line(first.top.branch)).toBe("4 handed-off sessions");

    // Remount the sidebar (e.g. desktop <-> phone drawer switch).
    first.wrapper.remove();
    const second = buildSidebar();
    shell.prepend(second.wrapper);
    await settle();
    expect(line(second.top.branch)).toBe("4 handed-off sessions");
    expect(hidden(second.origin.branch)).toBe(true);

    // Changing documentElement.lang updates the localized line.
    document.documentElement.lang = "zh-CN";
    await settle();
    expect(line(second.top.branch)).toBe("4 个已转接会话");

    // Streaming outside the remounted sidebar still does not query added nodes.
    const msg = document.createElement("article");
    msg.innerHTML = `<p>streamed text</p>`;
    const msgQuerySpy = vi.spyOn(msg, "querySelector");
    conversation.append(msg);
    await settle();
    expect(msgQuerySpy).not.toHaveBeenCalled();
  });
});
