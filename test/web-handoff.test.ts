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
