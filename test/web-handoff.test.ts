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
import { activateWebHandoffs, threadIdOfRowKey, webTimeLabel } from "../src/web/handoff-web.js";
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
): ThreadTreeSnapshot {
  return threadTreeSnapshotSchema.parse({
    revision: 1,
    parents: {},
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
  options: { threads?: boolean; session?: string | null } = {},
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
  const stop = activateWebHandoffs(api, { now: () => NOW });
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

describe("context handoffs on Web", () => {
  it("reads Web's row keys and writes Web's relative time", () => {
    expect(threadIdOfRowKey("recent:abc")).toBe("abc");
    expect(threadIdOfRowKey("session:abc")).toBe("abc");
    expect(threadIdOfRowKey("workspace:codex-project:x")).toBeNull();
    expect(webTimeLabel(NOW - 30_000, NOW, true)).toBe("刚刚");
    expect(webTimeLabel(NOW - 2 * 86_400_000, NOW, true)).toBe("2天");
    expect(webTimeLabel(NOW - 3 * 3_600_000, NOW, false)).toBe("3h");
  });

  it("mirrors the older Thread right after the one that received context, and hands it presses", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "评估第三方支付 SDK", "claude-code");
    const other = webRow(list, "other", "整理支付接入文档", "claude-code");
    const codex = webRow(list, "codex", "评估第三方支付 SDK", "codex");
    webApi(tree(SHOWN));
    await settle();

    expect(hidden(codex.branch)).toBe(true);
    expect(hidden(other.branch)).toBe(false);
    const group = claude.branch.querySelector<HTMLElement>(".cxh-handoff");
    expect(group?.getAttribute("data-mode")).toBe("root");
    expect(claude.branch.lastElementChild).toBe(group);
    const unit = group?.querySelector<HTMLElement>(".cxh-handoff-unit");
    expect(unit?.getAttribute("data-handoff")).toBe("last");
    // Web's keyboard and motion code never take the mirror for one of its rows.
    expect(group?.querySelector("[data-row-key]")).toBeNull();
    const mirror = unit?.querySelector<HTMLElement>('[data-cxh-row-key="recent:codex"]');
    expect(mirror?.textContent).toContain("评估第三方支付 SDK");
    expect(mirror?.hasAttribute("draggable")).toBe(false);

    const presses: string[] = [];
    codex.row.addEventListener("click", () => presses.push("row"));
    codex.row.addEventListener("contextmenu", (event) =>
      presses.push(`menu@${String(event.clientX)},${String(event.clientY)}`),
    );
    const archive = codex.row.querySelector<HTMLButtonElement>('[aria-label="归档会话"]');
    archive?.addEventListener("click", () => presses.push("archive"));

    mirror?.querySelector<HTMLElement>(".titleText")?.click();
    mirror?.querySelector<HTMLElement>('[aria-label="归档会话"]')?.click();
    mirror?.querySelector(".titleText")?.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 40,
        clientY: 50,
      }),
    );
    mirror?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.click();
    // The archive button's click bubbles to Web's row, as a press on Web's own button does.
    expect(presses).toEqual(["row", "archive", "row", "menu@40,50", "menu@0,0"]);

    // The mirror follows Web's row.
    const nativeTitle = codex.row.querySelector(".titleText");
    if (nativeTitle) nativeTitle.textContent = "改名后的标题";
    await settle();
    expect(group?.querySelector('[data-cxh-row-key="recent:codex"]')?.textContent).toContain(
      "改名后的标题",
    );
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

    const drawn = claude.branch.querySelector<HTMLElement>('[data-cxh-row-key="handoff:codex"]');
    expect(drawn).not.toBeNull();
    expect(drawn?.querySelector(".titleText")?.textContent).toBe("评估第三方支付 SDK");
    expect(drawn?.querySelector(".time")?.textContent).toBe("1天");
    // The agent icon is copied from a row of the same agent, and Web's row buttons are left out.
    expect(drawn?.querySelector("[data-harness-id]")?.getAttribute("data-harness-id")).toBe(
      "codex",
    );
    expect(drawn?.querySelector(".rowActions")).toBeNull();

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
    const group = codex.branch.querySelector<HTMLElement>(".cxh-handoff");
    expect(group?.getAttribute("data-mode")).toBe("virtual");
    const places = [...(group?.querySelectorAll<HTMLElement>(".cxh-handoff-unit") ?? [])].map(
      (unit) => [
        unit.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key"),
        unit.getAttribute("data-handoff"),
      ],
    );
    expect(places).toEqual([
      ["recent:claude", "first"],
      ["recent:codex", "last"],
    ]);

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

describe("the Web rail's place", () => {
  it("is measured from the rows as laid out, not mid-glide", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    webRow(list, "codex", "Plan the run", "codex");
    const icon = claude.row.querySelector<HTMLElement>("[data-harness-id]");
    // Layout as Web lays it out: the list at y=100, a 32px row, its 14px icon 9px down, the group
    // 2px after the row.
    const layout = (element: HTMLElement) => {
      if (element === list) return { top: 100, left: 12, height: 200, parent: null };
      if (element === claude.branch) return { top: 0, left: 0, height: 68, parent: list };
      if (element === claude.row) return { top: 0, left: 0, height: 32, parent: claude.branch };
      if (element === icon) return { top: 9, left: 8, height: 14, parent: claude.row };
      if (element.classList.contains("cxh-handoff"))
        return { top: 34, left: 0, height: 32, parent: claude.branch };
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
      // Web's row is still gliding from 44px higher: its client rect is not where it lands.
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
        this: Element,
      ) {
        const shift = this === claude.row || this === icon ? -44 : 0;
        const box = this instanceof HTMLElement ? layout(this) : { top: 0, left: 0, height: 0 };
        return new DOMRect(box.left, 100 + box.top + shift, 200, box.height);
      }),
    ];
    try {
      webApi(tree(SHOWN));
      await settle();
      const group = claude.branch.querySelector<HTMLElement>(".cxh-handoff");
      expect(group?.style.getPropertyValue("--cxh-rail-head")).toBe("18px");
      expect(group?.style.getPropertyValue("--cxh-icon-cy")).toBe("16px");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("ends every Thread's segments at its own icon, which Web sets higher beside a summary line", async () => {
    const list = webSidebar();
    const claude = webRow(list, "claude", "Plan the run", "claude-code");
    webRow(list, "codex", "Plan the run", "codex", { summary: true });
    const icon = must(claude.row.querySelector<HTMLElement>("[data-harness-id]"), "icon");
    // Web's phone drawer: 44px rows with the icon in their middle, except a collapsed parent,
    // whose title and summary line take two 24px lines with the icon in the first, 14px down.
    const layout = (element: HTMLElement) => {
      const unit = element.closest<HTMLElement>(".cxh-handoff-unit");
      if (element === list) return { top: 100, left: 12, height: 400, parent: null };
      if (element === claude.branch) return { top: 0, left: 0, height: 98, parent: list };
      if (element === claude.row) return { top: 0, left: 0, height: 44, parent: claude.branch };
      if (element === icon) return { top: 15, left: 8, height: 14, parent: claude.row };
      if (element.classList.contains("cxh-handoff"))
        return { top: 46, left: 0, height: 52, parent: claude.branch };
      if (unit && element === unit)
        return { top: 0, left: 0, height: 52, parent: unit.parentElement };
      if (unit && element.hasAttribute("data-cxh-row-key"))
        return { top: 0, left: 0, height: 52, parent: unit };
      if (unit && element.hasAttribute("data-harness-id"))
        return {
          top: 7,
          left: 8,
          height: 14,
          parent: element.closest<HTMLElement>("[data-cxh-row-key]"),
        };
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
      // The head still starts at Web's own row's icon, 22px down its 44px row.
      expect(group.style.getPropertyValue("--cxh-rail-head")).toBe("24px");
      const unit = must(group.querySelector<HTMLElement>(".cxh-handoff-unit"), "unit");
      expect(unit.querySelector("[data-thread-summary]")).not.toBeNull();
      expect(unit.style.getPropertyValue("--cxh-icon-cy")).toBe("14px");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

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

/** A selector list split at its top-level commas, each part without its pseudo-element. */
function selectorParts(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (const [index, char] of [...selector].entries()) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(selector.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(selector.slice(start));
  return parts.map((part) => part.trim().replace(/::(?:before|after)$/u, ""));
}

/** The layers of a `mask` value, each as its image and the rest of its position and size. */
function maskLayers(body: string): { image: string; place: string[] }[] {
  const value = must(/mask:([\s\S]*?);/u.exec(body)?.[1], "mask").trim();
  const split = (text: string, separator: RegExp) => {
    const parts: string[] = [];
    let depth = 0;
    let quoted = false;
    let start = 0;
    for (const [index, char] of [...text].entries()) {
      if (char === "'") quoted = !quoted;
      else if (!quoted && char === "(") depth += 1;
      else if (!quoted && char === ")") depth -= 1;
      else if (!quoted && depth === 0 && separator.test(char)) {
        parts.push(text.slice(start, index));
        start = index + 1;
      }
    }
    parts.push(text.slice(start));
    return parts.map((part) => part.trim()).filter(Boolean);
  };
  return split(value, /,/u).map((layer) => {
    const [image = "", ...place] = split(layer, /\s/u);
    return { image, place };
  });
}

/**
 * A CSS length of the rail's masks in a unit of Web's: a 32px row whose icon's middle is 16px
 * down, and the 2px gap to the next unit, which the unit's rail box spans.
 */
function length(text: string, box = 34): number {
  const tokens = text
    .replaceAll("calc(", "(")
    .replaceAll("var(--cxh-icon-cy, 16px)", "16")
    .replaceAll("100%", String(box))
    .replaceAll("px", "")
    .match(/\d*\.?\d+|[()+-]/gu);
  let at = 0;
  const term = (): number => {
    const token = tokens?.[at++];
    if (token === "(") {
      const value = sum();
      at += 1;
      return value;
    }
    return Number(token);
  };
  const sum = (): number => {
    let value = term();
    while (tokens?.[at] === "+" || tokens?.[at] === "-")
      value = tokens[at++] === "+" ? value + term() : value - term();
    return value;
  };
  return sum();
}

describe("the Web rail's segments", () => {
  /** `newest` continues `middle`, which continues `oldest`. */
  const CHAIN = {
    newest: { sourceThreadId: "middle", createdAtMs: 20 },
    middle: { sourceThreadId: "oldest", createdAtMs: 10 },
  };
  const CHAIN_NODES = {
    newest: { harnessId: "claude-code" },
    middle: {},
    oldest: { harnessId: "gemini" },
  };

  /** The rules that draw a filled arrowhead on the rail, as selectors without the pseudo-element. */
  function arrowSelectors(): string[] {
    return webCss(
      (selector, body) =>
        /::(?:before|after)/u.test(selector) &&
        body.includes("data:image/svg+xml") &&
        /fill="black"/u.test(body),
    ).flatMap(({ selector, body }) => {
      expect(body).toContain("var(--cxh-rail-arrow)");
      return selectorParts(selector);
    });
  }

  it("points an arrowhead at every Thread that received context, and at none where the chain started", async () => {
    const arrows = arrowSelectors();
    const pointedAt = (element: Element) => arrows.some((part) => element.matches(part));
    // The line keeps the tree guides' color; the arrowhead takes a text color a shade darker.
    const [rail] = webCss((_, body) => body.includes("--cxh-rail-arrow:"));
    expect(must(rail, "rail rule").body).toMatch(
      /--cxh-rail-arrow:\s*var\(\s*--dsw-alias-label-tertiary\b/u,
    );
    expect(rail?.body).toMatch(/--cxh-rail-line:\s*var\(\s*--dsw-alias-border-l2\b/u);

    // The newest Thread's own row comes first: the head of the rail points at its icon.
    const list = webSidebar();
    const newest = webRow(list, "newest", "Plan", "claude-code");
    webRow(list, "middle", "Plan", "codex");
    webRow(list, "oldest", "Plan", "gemini");
    const first = webApi(tree(CHAIN_NODES, CHAIN));
    await settle();
    const group = must(newest.branch.querySelector<HTMLElement>(".cxh-handoff"), "group");
    expect(group.getAttribute("data-mode")).toBe("root");
    const units = [...group.querySelectorAll(".cxh-handoff-unit")];
    expect([group, ...units].map(pointedAt)).toEqual([true, true, false]);
    first.stop();
    document.body.replaceChildren();

    // The whole group drawn where the oldest Thread stands.
    const otherList = webSidebar();
    const oldest = webRow(otherList, "oldest", "Plan", "gemini");
    webRow(otherList, "middle", "Plan", "codex");
    webRow(otherList, "newest", "Plan", "claude-code");
    webApi(tree(CHAIN_NODES, CHAIN));
    await settle();
    const whole = must(oldest.branch.querySelector<HTMLElement>(".cxh-handoff"), "group");
    expect(whole.getAttribute("data-mode")).toBe("virtual");
    expect(pointedAt(whole)).toBe(false);
    expect([...whole.querySelectorAll(".cxh-handoff-unit")].map(pointedAt)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("draws every handoff as a segment of its own, broken at each Thread in the middle", () => {
    const [middle] = webCss(
      (selector) => selector === '.cxh-handoff-unit[data-handoff="middle"]::after',
    );
    const layers = maskLayers(must(middle, "middle rail rule").body);
    // [x, y, "/", width, height]: the vertical extent each layer covers in the unit.
    const extent = ({ place }: { place: string[] }) => {
      const top = length(must(place[1], "y"));
      return [top, top + length(must(place[4], "height"))] as const;
    };
    const lines = layers.filter(({ image }) => image === "linear-gradient(black, black)");
    const ends = layers.filter(({ image }) => image.startsWith("url("));
    // No line runs past the middle Thread's icon.
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const [top, bottom] = extent(line);
      expect(bottom <= 13 || top >= 19, `line from ${String(top)} to ${String(bottom)}`).toBe(true);
    }
    // The segment from below ends with the arrowhead under the icon's middle; the segment above
    // starts over it, and the two do not touch.
    const ending = must(
      ends.find(({ image }) => image.includes('fill="black"')),
      "arrowhead end",
    );
    const starting = must(
      ends.find(({ image }) => !image.includes('fill="black"')),
      "plain start",
    );
    expect(extent(starting)[1]).toBeLessThan(extent(ending)[0]);
    expect(extent(starting)[1]).toBeLessThan(16);
    expect(extent(ending)[0]).toBeGreaterThan(15);
  });

  it("turns every segment level into the icon it points at, its arrowhead inside the rail's box", () => {
    const rules = webCss(
      (selector, body) => selector.includes("cxh-handoff") && /fill="black"/u.test(body),
    );
    expect(rules.length).toBeGreaterThan(0);
    for (const { body } of rules) {
      const heads = maskLayers(body).filter(({ image }) => image.includes('fill="black"'));
      expect(heads.length).toBe(1);
      for (const { image, place } of heads) {
        // The line levels off before the arrowhead.
        const line = must(/<path d="([^"]+)" fill="none"/u.exec(image)?.[1], "line path");
        expect(line).toMatch(/H[\d.]+$/u);
        // The arrowhead points right, its tip level with the middle of its upright base.
        const head = must(/<path d="([^"]+)" fill="black"/u.exec(image)?.[1], "head");
        const points: [number, number][] = [];
        for (const [, command, numbers = ""] of head.matchAll(/([MLV])([\d.\s]+)/gu)) {
          const [one = NaN, two = NaN] = numbers.trim().split(/\s+/u).map(Number);
          // V keeps the previous point's x.
          points.push(command === "V" ? [must(points.at(-1), "point")[0], one] : [one, two]);
        }
        const [tip, ...base] = points;
        const [tipX, tipY] = must(tip, "tip");
        expect(base.length).toBe(2);
        expect(base.every(([x]) => x === base[0]?.[0])).toBe(true);
        expect(tipX).toBeGreaterThan(must(base[0], "base")[0]);
        const ys = base.map(([, y]) => y);
        expect(tipY).toBeCloseTo((Math.min(...ys) + Math.max(...ys)) / 2, 5);
        // All of it inside the image, which the layer fits to the rail's width and its own height.
        const [width, height] = must(/viewBox="0 0 ([\d.]+) ([\d.]+)"/u.exec(image), "viewBox")
          .slice(1)
          .map(Number);
        for (const [x, y] of points) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(must(width, "width"));
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(must(height, "height"));
        }
        const size = place.indexOf("/");
        expect(place.slice(size + 1, size + 3)).toEqual(["100%", `${String(height)}px`]);
      }
    }
  });
});

describe("the older Threads of a Web handoff group", () => {
  /** The rule that sets an older Thread's title back. */
  function olderTitleSelector(): string {
    const rules = webCss((_, body) => body.includes("--dsw-alias-label-secondary"));
    expect(rules).toHaveLength(1);
    const rule = must(rules[0], "older title rule");
    // Only the title's color changes: the icon and the state's mark keep theirs.
    expect(rule.selector).toMatch(/\[data-session-title\]$/u);
    expect(rule.body.trim()).toMatch(/^color:\s*var\(\s*--dsw-alias-label-secondary\b[^;]*;$/u);
    return rule.selector;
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

  /** The title of a Thread's own row in the group, whether Web shows its row or not. */
  function titleIn(scope: Element, threadId: string): Element {
    return must(
      scope.querySelector(
        `:is([data-cxh-row-key="recent:${threadId}"], [data-cxh-row-key="handoff:${threadId}"]) [data-session-title]`,
      ),
      `${threadId} title`,
    );
  }

  it("sets the older Threads' titles back, unless one is running, waiting, unread or open", async () => {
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
    const older = olderTitleSelector();
    // The newest Thread keeps Web's own row, which the extension leaves as it is.
    const title = (id: string) =>
      id === "newest"
        ? must(newest.row.querySelector("[data-session-title]"), "newest title")
        : titleIn(group, id);
    const setBack = () => ids.filter((id) => title(id).matches(older));
    expect(setBack()).toEqual(["idle", "drawnIdle"]);
    expect(group.querySelectorAll("[data-cxh-row-key]")).toHaveLength(ids.length - 1);

    // Keyboard focus on an older Thread's row, its summary line included, brings its title back.
    const summary = must(
      group.querySelector<HTMLElement>('[data-cxh-row-key="recent:idle"] [data-thread-summary]'),
      "summary line",
    );
    summary.focus();
    expect(setBack()).toEqual(["drawnIdle"]);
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
    const older = olderTitleSelector();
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

  it("sets back only the older Thread's own title in a group drawn where it stands", async () => {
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
    const older = olderTitleSelector();
    expect(titleIn(group, "claude").matches(older)).toBe(false);
    expect(titleIn(group, "codex").matches(older)).toBe(true);
    expect(titleIn(group, "child").matches(older)).toBe(false);
  });
});

describe("external handoff links and folded middle pill on Web", () => {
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

    expect(a2.branch.querySelector('[data-cxh-row-key="recent:a1"]')).not.toBeNull();
    expect(b2.branch.querySelector('[data-cxh-row-key="recent:b1"]')).not.toBeNull();

    // Clearing alpha-plugin removes only alpha's link; beta's link stays drawn.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: createEmptyThreadLinks("alpha-plugin") }),
    );
    await settle();
    expect(a2.branch.querySelector(".cxh-handoff")).toBeNull();
    expect(hidden(a1.branch)).toBe(false);
    expect(b2.branch.querySelector('[data-cxh-row-key="recent:b1"]')).not.toBeNull();
    expect(hidden(b1.branch)).toBe(true);
  });

  it("folds middle handoffs only past 2, caps dots at 8 with overflow, supports click/keyboard toggle, auto-expands open middle, and respects reduced motion", async () => {
    document.documentElement.lang = "zh-CN";
    const chainOf = (ids: readonly string[]) =>
      Object.fromEntries(
        ids.slice(0, -1).map((id, index) => [
          id,
          { sourceThreadId: must(ids[index + 1], "source"), createdAtMs: 1000 - index },
        ]),
      );

    // 2 middle Threads (4 total): shown in full, no pill.
    const list4 = webSidebar();
    const fourIds = ["w4", "w3", "w2", "w1"] as const;
    const rows4 = fourIds.map((id) => webRow(list4, id, `Plan ${id}`, "codex"));
    const api4 = webApi(
      tree(
        Object.fromEntries(fourIds.map((id) => [id, { title: `Plan ${id}` }])),
        chainOf(fourIds),
      ),
    );
    await settle();
    expect(rows4[0]?.branch.querySelector("[data-cxh-handoff-fold]")).toBeNull();
    expect(rows4[0]?.branch.querySelectorAll(".cxh-handoff-unit")).toHaveLength(3);
    api4.stop();
    document.body.replaceChildren();

    // 3 middle Threads (5 total): collapsed into a pill with running/waiting/idle dots and tooltip.
    const list5 = webSidebar();
    const fiveIds = ["top", "m1", "m2", "m3", "origin"] as const;
    const rows5 = fiveIds.map((id) =>
      webRow(list5, id, `Plan ${id}`, id === "m2" ? "gemini" : "codex"),
    );
    const api5 = webApi(
      tree(
        {
          top: { title: "Plan top" },
          m1: { title: "Plan m1", status: "running" },
          m2: { title: "Plan m2", status: "waiting", harnessId: "gemini" },
          m3: { title: "Plan m3", status: "idle" },
          origin: { title: "Plan origin" },
        },
        chainOf(fiveIds),
      ),
      { session: "top" },
    );
    await settle();

    const group5 = must(rows5[0]?.branch.querySelector(".cxh-handoff"), "5-item group");
    const pill5 = must(
      group5.querySelector<HTMLButtonElement>("[data-cxh-handoff-fold]"),
      "fold pill",
    );
    const foldWrap5 = must(pill5.closest<HTMLElement>(".cxh-handoff-fold"), "fold wrapper");
    expect(foldWrap5.getAttribute("data-expanded")).toBe("false");
    expect(pill5.getAttribute("aria-expanded")).toBe("false");
    expect(pill5.querySelector(".cxh-handoff-pill-label")?.textContent).toBe("+3 个会话");
    expect(pill5.title).toBe("Plan m1 · Codex\nPlan m2 · Gemini CLI\nPlan m3 · Codex");
    expect(
      [...pill5.querySelectorAll<HTMLElement>(".cxh-handoff-dot")].map((dot) =>
        dot.getAttribute("data-dot-state"),
      ),
    ).toEqual(["running", "waiting", "idle"]);
    expect(pill5.querySelector(".cxh-handoff-dots-more")).toBeNull();
    expect(
      [...group5.querySelectorAll("[data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:origin"]);

    // Click expands all middle Threads and shows "收起" with aria-expanded="true".
    pill5.click();
    const collapseBtn = must(
      group5.querySelector<HTMLButtonElement>("[data-cxh-handoff-fold]"),
      "collapse button",
    );
    expect(foldWrap5.getAttribute("data-expanded")).toBe("true");
    expect(collapseBtn.getAttribute("aria-expanded")).toBe("true");
    expect(collapseBtn.title).toBe("收起 3 个会话");
    expect(collapseBtn.querySelector(".cxh-handoff-pill-label")?.textContent).toBe("收起");
    expect(
      [...group5.querySelectorAll("[data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:m1", "recent:m2", "recent:m3", "recent:origin"]);

    // Keyboard Enter collapses and keeps focus; Space expands again.
    collapseBtn.focus();
    collapseBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(collapseBtn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(collapseBtn);
    collapseBtn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(collapseBtn.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(collapseBtn);

    // Collapse again, then open a middle Thread -> auto-expands.
    collapseBtn.click();
    expect(collapseBtn.getAttribute("aria-expanded")).toBe("false");
    api5.open("m2");
    await settle();
    expect(collapseBtn.getAttribute("aria-expanded")).toBe("true");
    expect(group5.querySelector('[data-cxh-row-key="recent:m2"]')).not.toBeNull();
    api5.stop();
    document.body.replaceChildren();

    // More than 8 middle Threads (10 middle, 12 total) in English: 8 dots + "+2" + "+10 Threads".
    document.documentElement.lang = "en";
    const list12 = webSidebar();
    const twelveIds = Array.from({ length: 12 }, (_, index) => `w${String(index)}`);
    const rows12 = twelveIds.map((id) => webRow(list12, id, `Plan ${id}`, "codex"));
    const api12 = webApi(
      tree(
        Object.fromEntries(
          twelveIds.map((id) => [
            id,
            { title: `Plan ${id}`, status: id === "w10" ? "waiting" : "idle" },
          ]),
        ),
        chainOf(twelveIds),
      ),
    );
    await settle();
    const pill12 = must(
      rows12[0]?.branch.querySelector<HTMLButtonElement>("[data-cxh-handoff-fold]"),
      "10-middle pill",
    );
    expect(pill12.querySelector(".cxh-handoff-pill-label")?.textContent).toBe("+10 Threads");
    expect(pill12.querySelectorAll(".cxh-handoff-dot")).toHaveLength(8);
    expect(pill12.querySelector('.cxh-handoff-dot[data-dot-state="waiting"]')).not.toBeNull();
    expect(pill12.querySelector(".cxh-handoff-dots-more")?.textContent).toBe("+2");
    api12.stop();

    // Styles: running dot uses Web's existing running status color + breathing animation;
    // waiting dot uses warning amber; reduced motion stops animation; collapsed pill draws a
    // middle handoff arrow + break while expanded "Collapse" draws only a plain vertical line.
    const [runningDot] = webCss(
      (selector) => selector === '.cxh-handoff-dot[data-dot-state="running"]',
    );
    const [waitingDot] = webCss(
      (selector) => selector === '.cxh-handoff-dot[data-dot-state="waiting"]',
    );
    const [collapsedRail] = webCss(
      (selector) => selector === '.cxh-handoff-fold[data-expanded="false"]::after',
    );
    const [expandedRail] = webCss(
      (selector) => selector === '.cxh-handoff-fold[data-expanded="true"]::after',
    );
    expect(must(runningDot, "running dot rule").body).toMatch(
      /color-mix\(\s*in srgb,\s*var\(--dsw-alias-state-business-primary,\s*#0285ff\),\s*var\(--dsw-alias-state-success-primary,\s*#00a240\)\s*\)/u,
    );
    expect(runningDot?.body).not.toContain("--cxh-path-color");
    expect(runningDot?.body).toContain("animation: cxh-handoff-dot-breathe");
    expect(must(waitingDot, "waiting dot rule").body).toContain(
      "var(--dsw-alias-state-warning-primary",
    );
    expect(must(collapsedRail, "collapsed pill rail").body).toContain("var(--cxh-rail-arrow)");
    expect(collapsedRail?.body).toContain('fill="black"');
    expect(must(expandedRail, "expanded fold rail").body).toMatch(
      /linear-gradient\(var\(--cxh-rail-line\), var\(--cxh-rail-line\)\)\s+0 0 \/ 1px 100% no-repeat;/u,
    );
    expect(expandedRail?.body).not.toContain("50%");
    const rawWebCss = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css"),
      "utf8",
    );
    expect(rawWebCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.cxh-handoff-dot\[data-dot-state="running"\][\s\S]*?animation:\s*none;/u,
    );
  });

  it("folds long external handoff chains in virtual mode too and resets fold state on reactivation", async () => {
    document.documentElement.lang = "zh-CN";
    const externalSnapshot: ThreadLinksV1 = {
      ...createEmptyThreadLinks("example-plugin"),
      links: [
        { target: "step4", source: "step3", createdAtMs: 400 },
        { target: "step3", source: "step2", createdAtMs: 300 },
        { target: "step2", source: "step1", createdAtMs: 200 },
        { target: "step1", source: "origin", createdAtMs: 100 },
      ],
      endpoints: {
        step4: { harnessId: "claude-code", title: "步骤 4", status: "idle" },
        step3: { harnessId: "codex", title: "步骤 3", status: "running" },
        step2: { harnessId: "gemini", title: "步骤 2", status: "waiting" },
        step1: { harnessId: "codex", title: "步骤 1", status: "idle" },
        origin: { harnessId: "codex", title: "起点", status: "idle" },
      },
    };

    const list1 = webSidebar();
    const origin1 = webRow(list1, "origin", "起点", "codex");
    const api1 = webApi(tree({}, {}));
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: externalSnapshot }));
    await settle();

    const group1 = must(origin1.branch.querySelector(".cxh-handoff"), "virtual external group");
    expect(group1.getAttribute("data-mode")).toBe("virtual");
    expect(
      [...group1.querySelectorAll("[data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["handoff:step4", "recent:origin"]);
    const pill1 = must(
      group1.querySelector<HTMLButtonElement>("[data-cxh-handoff-fold]"),
      "virtual external pill",
    );
    expect(pill1.getAttribute("aria-expanded")).toBe("false");
    pill1.click();
    expect(pill1.getAttribute("aria-expanded")).toBe("true");
    expect(
      [...group1.querySelectorAll("[data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["handoff:step4", "handoff:step3", "handoff:step2", "handoff:step1", "recent:origin"]);
    api1.stop();
    document.body.replaceChildren();

    // Reactivating starts collapsed again (in-memory only).
    const list2 = webSidebar();
    const origin2 = webRow(list2, "origin", "起点", "codex");
    const api2 = webApi(tree({}, {}));
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: externalSnapshot }));
    await settle();
    const pill2 = must(
      origin2.branch.querySelector<HTMLButtonElement>("[data-cxh-handoff-fold]"),
      "fresh virtual pill",
    );
    expect(pill2.getAttribute("aria-expanded")).toBe("false");
    api2.stop();
  });

  it("updates folded pill dots when endpoint statuses change between running, idle, and waiting", async () => {
    const list = webSidebar();
    const top = webRow(list, "step4", "Top", "claude-code");
    webApi(tree({}, {}));
    await settle();

    const snapshotWith = (
      s3: "running" | "waiting" | "idle" | "unknown",
      s2: "running" | "waiting" | "idle" | "unknown",
    ): ThreadLinksV1 => ({
      ...createEmptyThreadLinks("example-plugin"),
      links: [
        { target: "step4", source: "step3", createdAtMs: 400 },
        { target: "step3", source: "step2", createdAtMs: 300 },
        { target: "step2", source: "step1", createdAtMs: 200 },
        { target: "step1", source: "origin", createdAtMs: 100 },
      ],
      endpoints: {
        step4: { harnessId: "claude-code", title: "Top", status: "idle" },
        step3: { harnessId: "codex", title: "Step 3", status: s3 },
        step2: { harnessId: "gemini", title: "Step 2", status: s2 },
        step1: { harnessId: "codex", title: "Step 1", status: "idle" },
        origin: { harnessId: "codex", title: "Origin", status: "idle" },
      },
    });
    const dotStates = () =>
      [...top.branch.querySelectorAll<HTMLElement>(".cxh-handoff-dot")].map((dot) =>
        dot.getAttribute("data-dot-state"),
      );

    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshotWith("running", "idle") }),
    );
    await settle();
    expect(dotStates()).toEqual(["running", "idle", "idle"]);

    // step3 transitions running -> idle and step2 transitions idle -> waiting.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshotWith("idle", "waiting") }),
    );
    await settle();
    expect(dotStates()).toEqual(["idle", "waiting", "idle"]);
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
    expect(first.top.branch.querySelector(".cxh-handoff-pill-label")?.textContent).toBe("+3 Threads");

    // Remount the sidebar (e.g. desktop <-> phone drawer switch).
    first.wrapper.remove();
    const second = buildSidebar();
    shell.prepend(second.wrapper);
    await settle();
    expect(second.top.branch.querySelector(".cxh-handoff-pill-label")?.textContent).toBe("+3 Threads");
    expect(hidden(second.origin.branch)).toBe(true);

    // Changing documentElement.lang updates localized pill labels.
    document.documentElement.lang = "zh-CN";
    await settle();
    expect(second.top.branch.querySelector(".cxh-handoff-pill-label")?.textContent).toBe("+3 个会话");

    // Streaming outside the remounted sidebar still does not query added nodes.
    const msg = document.createElement("article");
    msg.innerHTML = `<p>streamed text</p>`;
    const msgQuerySpy = vi.spyOn(msg, "querySelector");
    conversation.append(msg);
    await settle();
    expect(msgQuerySpy).not.toHaveBeenCalled();
  });
});
