// @vitest-environment jsdom
import type { ThreadTreeSnapshot, WebExtensionApi } from "@codexhost/shared-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activateWebRoleRows,
  HIDE_ROLE_AVATARS_MARK,
  hideRoleAvatarsOf,
} from "../src/web/role-web.js";

const MARK_ATTR = `data-cx-ext-sidebar-thread-tree-${HIDE_ROLE_AVATARS_MARK}`;

/**
 * Subset of codexhost Web's Rows.module.css, SessionRoleBadge.module.css and
 * SessionGroupPrefix.module.css with plain class names.
 */
const WEB_CSS = `
.sessionRow { display: flex; flex-direction: column; }
.sessionMain { display: flex; align-items: center; }
.slot { position: relative; display: inline-flex; width: 16px; height: 20px; }
.slot:has([data-role-avatar]) { width: 14px; }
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
.ring { position: absolute; pointer-events: none; }
.roleAvatar { display: inline-flex; width: 22px; height: 22px; }
.roleBadge { margin-inline-start: 10px; }
[data-group-prefix] { margin-inline-start: 9px; }
[data-group-prefix] + .roleBadge { margin-inline-start: 4px; }
.titleGroup { flex: 1; min-width: 0; display: flex; align-items: center; }
.title { flex: 1; min-width: 0; margin: 0 6px 0 4px; }
.sessionRow:has([data-role-badge]) .title { margin-left: 5px; }
.sessionRow:has([data-group-prefix]) .title { margin-left: 4px; }
[data-phone-drawer] .sessionRow:has(> [data-thread-summary]) {
  display: grid;
  grid-template-columns: var(--dsh-thread-icon-size, 16px) minmax(0, 1fr) auto;
  grid-template-rows: 24px 24px;
  column-gap: 8px;
}
[data-phone-drawer] .sessionRow:has(> [data-thread-summary]) .sessionMain { display: contents; }
[data-phone-drawer] .sessionRow:has(> [data-thread-summary]) .slot { grid-column: 1; grid-row: 1; }
[data-phone-drawer] .sessionRow:has(> [data-thread-summary]) .titleGroup { grid-column: 2; grid-row: 1; }
[data-phone-drawer] .sessionRow:has(> [data-thread-summary]) .title { grid-column: 2; grid-row: 1; margin: 0 -4px 0 0; }
[data-phone-drawer] .sessionRow:has(> [data-thread-summary]) .trailing { grid-column: 3; grid-row: 1 / span 2; }
[data-phone-drawer] .sessionRow > [data-thread-summary] { grid-column: 2; grid-row: 2; }
`;

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  document.documentElement.removeAttribute(MARK_ATTR);
  document.body.replaceChildren();
});

async function readWebCss(): Promise<string> {
  const { readFileSync } = await vi.importActual<{
    readFileSync(path: URL, encoding: "utf8"): string;
  }>("node:fs");
  const { URL: NodeURL } = await vi.importActual<{ URL: typeof URL }>("node:url");
  return readFileSync(new NodeURL("../src/web/web.css", import.meta.url), "utf8");
}

let activeStyle: HTMLStyleElement | null = null;

async function useStyles(finePointer = true): Promise<void> {
  activeStyle?.remove();
  const extension = await readWebCss();
  const style = document.createElement("style");
  style.textContent = `${WEB_CSS}\n${extension}`.replaceAll(
    "@media (hover: hover) and (pointer: fine)",
    finePointer ? "@media all" : "@media not all",
  );
  document.head.append(style);
  activeStyle = style;
  cleanups.push(() => {
    style.remove();
    if (activeStyle === style) activeStyle = null;
  });
}

function makeRoleRow(
  options: {
    id?: string;
    phone?: boolean;
    parent?: boolean;
    expanded?: boolean;
    style?: "summary" | "ring";
    groupPrefix?: boolean;
    roleBadge?: boolean;
    remote?: boolean;
    ambient?: boolean;
    wrappedTitleGroup?: boolean;
    avatarTitle?: string;
    mountedAgent?: string;
  } = {},
): HTMLElement {
  const {
    id = "role-1",
    phone = false,
    parent = false,
    expanded = false,
    style = "summary",
    groupPrefix = false,
    roleBadge = true,
    remote = false,
    ambient = false,
    wrappedTitleGroup = false,
    avatarTitle = "Lead · Claude Code",
    mountedAgent,
  } = options;

  const container = document.createElement("div");
  container.setAttribute("data-cx-region", "sidebar");
  if (phone) container.setAttribute("data-phone-drawer", "");

  const branch = document.createElement("div");
  branch.setAttribute("data-thread-branch", id);

  const row = document.createElement("div");
  row.className = "sessionRow";
  row.setAttribute("role", "treeitem");
  row.setAttribute("data-row-key", `session:${id}`);
  if (parent) row.setAttribute("aria-expanded", String(expanded));

  const identity =
    `<div data-slot="sidebar.session.row.identity" style="display: contents;">` +
    `<span data-role-avatar="" class="roleAvatar" title="${avatarTitle}"><img src="/avatar.png" alt=""></span>` +
    `</div>` +
    (parent && !expanded && style === "ring"
      ? `<span class="ring" data-thread-ring="running" aria-hidden="true"><svg></svg></span>`
      : "") +
    (remote ? `<span data-color="blue" data-state="connected" aria-hidden="true"><svg></svg></span>` : "") +
    `<span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;">${
      ambient ? `<span class="clock"><svg></svg></span>` : ""
    }</div></span>`;

  const mountedHtml = mountedAgent
    ? `<div data-cx-web-ext-mount="sidebar-thread-tree" data-cxh-role-agent="${mountedAgent}"><span aria-hidden="true"><svg></svg></span></div>`
    : "";

  const slotHtml = parent
    ? `<button type="button" class="slot identityButton" data-thread-icon-toggle aria-expanded="${String(expanded)}">${identity}<span class="foldChevron" aria-hidden="true"></span>${mountedHtml}</button>`
    : `<span class="slot">${identity}</span>`;

  const prefixHtml = `<div data-slot="sidebar.session.row.titlePrefix" style="display: contents;">${
    groupPrefix ? `<span data-group-prefix="">Dev Team /</span>` : ""
  }${roleBadge ? `<span data-role-badge="" class="roleBadge">Lead</span>` : ""}</div>`;

  const titleHtml = `<span data-session-title="" class="title"><span class="titleText">Fix layout</span></span>`;
  const titleSection = wrappedTitleGroup
    ? `<span class="titleGroup">${prefixHtml}${titleHtml}</span>`
    : `${prefixHtml}${titleHtml}`;

  row.innerHTML =
    `<div class="sessionMain">${slotHtml}${titleSection}<span class="trailing"><span class="time">1m</span></span></div>` +
    (parent && !expanded && style === "summary"
      ? `<button type="button" data-thread-summary="" aria-expanded="false">4 child sessions</button>`
      : "");

  branch.append(row);
  container.append(branch);
  document.body.append(container);
  return row;
}

function makeFakeApi(
  options: {
    storage?: {
      get?: () => Promise<Record<string, unknown>>;
      onChange?: (listener: (values: Record<string, unknown>) => void) => () => void;
    };
    watchTree?: (cb: (tree: ThreadTreeSnapshot) => void) => () => void;
    describe?: (id: string) => { name: string; icon?: string } | undefined;
  } = {},
) {
  const controller = new AbortController();
  const tracked: Array<() => void> = [];
  const api = {
    id: "sidebar-thread-tree",
    signal: controller.signal,
    track(fn: () => void) {
      tracked.push(fn);
    },
    dom: {
      mark(el: Element, name: string) {
        el.setAttribute(`data-cx-ext-sidebar-thread-tree-${name}`, "");
      },
      unmark(el: Element, name: string) {
        el.removeAttribute(`data-cx-ext-sidebar-thread-tree-${name}`);
      },
      mount(target: HTMLElement | string, position: "append" | "prepend" = "append") {
        const parent =
          typeof target === "string"
            ? document.querySelector<HTMLElement>(`[data-cx-region="${target}"]`)
            : target;
        if (!parent) return undefined;
        const container = document.createElement("div");
        container.setAttribute("data-cx-web-ext-mount", "sidebar-thread-tree");
        if (position === "prepend") parent.prepend(container);
        else parent.append(container);
        return {
          container,
          dispose() {
            container.remove();
          },
        };
      },
    },
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.watchTree ? { threads: { watchTree: options.watchTree } } : {}),
    ...(options.describe ? { harnesses: { describe: options.describe } } : {}),
  } as unknown as WebExtensionApi;
  return { api, controller, tracked };
}

async function flushFrames(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  await new Promise((resolve) => setTimeout(resolve, 20));
}

function pointAt(target: Element, type: "mouseover" | "mouseout" = "mouseover"): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  document.body.toggleAttribute("data-pointer-moved");
}

describe("hideRoleAvatarsOf", () => {
  it("defaults to false (matching manifest.json) and turns on only when explicitly true", async () => {
    const { readFileSync } = await vi.importActual<{
      readFileSync(path: URL, encoding: "utf8"): string;
    }>("node:fs");
    const { URL: NodeURL } = await vi.importActual<{ URL: typeof URL }>("node:url");
    const manifest = JSON.parse(
      readFileSync(new NodeURL("../manifest.json", import.meta.url), "utf8"),
    ) as { settingsSchema?: Array<{ key?: string; default?: unknown }> };
    const field = manifest.settingsSchema?.find((item) => item.key === "hideRoleAvatars");
    expect(field?.default).toBe(false);

    expect(hideRoleAvatarsOf(undefined)).toBe(false);
    expect(hideRoleAvatarsOf(null)).toBe(false);
    expect(hideRoleAvatarsOf({})).toBe(false);
    expect(hideRoleAvatarsOf({ hideRoleAvatars: false })).toBe(false);
    expect(hideRoleAvatarsOf({ hideRoleAvatars: "true" })).toBe(false);
    expect(hideRoleAvatarsOf({ hideRoleAvatars: true })).toBe(true);
  });
});

describe("activateWebRoleRows", () => {
  it("marks the document from saved settings, mounts the parent's agent icon, and cleans up on off/dispose", async () => {
    let listener: ((values: Record<string, unknown>) => void) | undefined;
    let treeListener: ((tree: ThreadTreeSnapshot) => void) | undefined;
    const unsubSettings = vi.fn();
    const unsubTree = vi.fn();

    const row = makeRoleRow({ id: "parent-1", parent: true, expanded: false });
    // Add a sibling native Claude Code icon in the same sidebar to sample from.
    const sampleHolder = document.createElement("div");
    sampleHolder.innerHTML = `<span data-harness-id="claude-code" title="Claude Code"><svg data-sample="claude"></svg></span>`;
    row.closest('[data-cx-region="sidebar"]')!.append(sampleHolder);

    const { api } = makeFakeApi({
      storage: {
        get: () => Promise.resolve({ hideRoleAvatars: true }),
        onChange: (cb) => {
          listener = cb;
          return unsubSettings;
        },
      },
      watchTree: (cb) => {
        treeListener = cb;
        return unsubTree;
      },
    });

    const stop = activateWebRoleRows(api);
    cleanups.push(stop);
    treeListener?.({
      revision: 1,
      parents: { "child-1": "parent-1" },
      nodes: {
        "parent-1": { harnessId: "claude-code", status: "idle", archived: false },
        "child-1": { harnessId: "codex", status: "idle", archived: false },
      },
      truncated: false,
    } as unknown as ThreadTreeSnapshot);
    await flushFrames();

    expect(document.documentElement.hasAttribute(MARK_ATTR)).toBe(true);
    const mount = row.querySelector<HTMLElement>("[data-cxh-role-agent]");
    expect(mount?.getAttribute("data-cxh-role-agent")).toBe("claude-code");
    expect(mount?.querySelector('svg[data-sample="claude"]')).not.toBeNull();
    // Cloned artwork strips data-harness-id so it never collides with Web selectors.
    expect(mount?.querySelector("[data-harness-id]")).toBeNull();
    // Appended after Web's foldChevron so mirror child indices stay stable.
    expect(mount?.previousElementSibling?.classList.contains("foldChevron")).toBe(true);

    listener?.({ hideRoleAvatars: false });
    expect(document.documentElement.hasAttribute(MARK_ATTR)).toBe(false);
    expect(row.querySelector("[data-cxh-role-agent]")).toBeNull();

    listener?.({ hideRoleAvatars: true });
    await flushFrames();
    expect(document.documentElement.hasAttribute(MARK_ATTR)).toBe(true);
    expect(row.querySelector("[data-cxh-role-agent]")?.getAttribute("data-cxh-role-agent")).toBe(
      "claude-code",
    );

    stop();
    expect(unsubSettings).toHaveBeenCalledOnce();
    expect(unsubTree).toHaveBeenCalledOnce();
    expect(document.documentElement.hasAttribute(MARK_ATTR)).toBe(false);
    expect(row.querySelector("[data-cxh-role-agent]")).toBeNull();
  });

  it("falls back to harnesses.describe when no native icon is sampled, and upgrades once one appears", async () => {
    const row = makeRoleRow({ id: "parent-2", parent: true, expanded: false });
    let treeListener: ((tree: ThreadTreeSnapshot) => void) | undefined;
    const { api } = makeFakeApi({
      storage: {
        get: () => Promise.resolve({ hideRoleAvatars: true }),
        onChange: () => () => {},
      },
      watchTree: (cb) => {
        treeListener = cb;
        return () => {};
      },
      describe: (id) => (id === "pi" ? { name: "Pi", icon: "data:image/png;base64,abc" } : undefined),
    });

    const stop = activateWebRoleRows(api);
    cleanups.push(stop);
    treeListener?.({
      revision: 1,
      parents: { "child-2": "parent-2" },
      nodes: {
        "parent-2": { harnessId: "pi", status: "idle", archived: false },
        "child-2": { harnessId: "pi", status: "idle", archived: false },
      },
      truncated: false,
    } as unknown as ThreadTreeSnapshot);
    await flushFrames();

    const img = row.querySelector<HTMLImageElement>("[data-cxh-role-agent='pi'] img");
    expect(img?.src).toBe("data:image/png;base64,abc");

    // Once Web renders a native Pi icon, upgrade cleanly to the cloned native SVG.
    const nativePi = document.createElement("span");
    nativePi.setAttribute("data-harness-id", "pi");
    nativePi.innerHTML = `<svg data-native-pi="true"></svg>`;
    row.closest('[data-cx-region="sidebar"]')!.append(nativePi);
    await flushFrames();
    expect(row.querySelector('[data-cxh-role-agent="pi"] svg[data-native-pi="true"]')).not.toBeNull();
  });

  it("can resolve the harness from RoleAvatar's tooltip when watchTree omits a row", async () => {
    const row = makeRoleRow({
      id: "remote-parent",
      parent: true,
      expanded: false,
      avatarTitle: "Lead · Codex",
    });
    const sampleHolder = document.createElement("div");
    sampleHolder.innerHTML = `<span data-harness-id="codex" title="Codex"><img src="/harness-icons/codex" alt=""></span>`;
    row.closest('[data-cx-region="sidebar"]')!.append(sampleHolder);

    const { api } = makeFakeApi({
      storage: {
        get: () => Promise.resolve({ hideRoleAvatars: true }),
        onChange: () => () => {},
      },
    });
    const stop = activateWebRoleRows(api);
    cleanups.push(stop);
    await flushFrames();

    expect(row.querySelector("[data-cxh-role-agent]")?.getAttribute("data-cxh-role-agent")).toBe(
      "codex",
    );
  });

  it("does not let an earlier storage.get overwrite a newer storage.onChange", async () => {
    let resolveGet!: (values: Record<string, unknown>) => void;
    let listener: ((values: Record<string, unknown>) => void) | undefined;
    const { api } = makeFakeApi({
      storage: {
        get: () => new Promise((resolve) => (resolveGet = resolve)),
        onChange: (cb) => {
          listener = cb;
          return () => {};
        },
      },
    });
    const stop = activateWebRoleRows(api);
    cleanups.push(stop);

    listener?.({ hideRoleAvatars: true });
    expect(document.documentElement.hasAttribute(MARK_ATTR)).toBe(true);

    resolveGet({ hideRoleAvatars: false });
    await flushFrames();
    expect(document.documentElement.hasAttribute(MARK_ATTR)).toBe(true);
  });

  it("stays off when storage is absent or fails to read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());

    const noStorage = makeFakeApi();
    const stop1 = activateWebRoleRows(noStorage.api);
    expect(document.documentElement.hasAttribute(MARK_ATTR)).toBe(false);
    stop1();

    const failing = makeFakeApi({
      storage: {
        get: () => Promise.reject(new Error("boom")),
        onChange: () => () => {},
      },
    });
    const stop2 = activateWebRoleRows(failing.api);
    cleanups.push(stop2);
    await flushFrames();
    expect(document.documentElement.hasAttribute(MARK_ATTR)).toBe(false);
  });

  it("ignores conversation-area streaming outside the sidebar without rescanning", async () => {
    let treeListener: ((tree: ThreadTreeSnapshot) => void) | undefined;
    const row = makeRoleRow({ id: "parent-stream", parent: true, expanded: false });
    const sidebar = row.closest<HTMLElement>('[data-cx-region="sidebar"]')!;
    const sampleHolder = document.createElement("div");
    sampleHolder.innerHTML = `<span data-harness-id="claude-code" title="Claude Code"><svg data-sample="claude"></svg></span>`;
    sidebar.append(sampleHolder);

    const conversation = document.createElement("main");
    conversation.setAttribute("data-cx-region", "conversation");
    document.body.append(conversation);

    const { api } = makeFakeApi({
      storage: {
        get: () => Promise.resolve({ hideRoleAvatars: true }),
        onChange: () => () => {},
      },
      watchTree: (cb) => {
        treeListener = cb;
        return () => {};
      },
    });
    cleanups.push(activateWebRoleRows(api));
    treeListener?.({
      revision: 1,
      parents: { "child-stream": "parent-stream" },
      nodes: {
        "parent-stream": { harnessId: "claude-code", status: "idle", archived: false },
        "child-stream": { harnessId: "codex", status: "idle", archived: false },
      },
      truncated: false,
    } as unknown as ThreadTreeSnapshot);
    await flushFrames();
    expect(row.querySelector('[data-cxh-role-agent="claude-code"]')).not.toBeNull();

    const scanSpy = vi.spyOn(sidebar, "querySelectorAll");
    const chunk = document.createElement("div");
    chunk.innerHTML = `<pre><code>const x = 1;</code></pre><span title="Streaming">token</span>`;
    const span = chunk.querySelector("span")!;
    const chunkQuerySpy = vi.spyOn(chunk, "querySelector");
    conversation.append(chunk);
    span.setAttribute("title", "Updated token");
    chunk.remove();
    await flushFrames();

    expect(scanSpy).not.toHaveBeenCalled();
    expect(chunkQuerySpy).not.toHaveBeenCalled();
  });

  it("attaches when the sidebar mounts late and rebinds when the sidebar is remounted", async () => {
    let treeListener: ((tree: ThreadTreeSnapshot) => void) | undefined;
    const shell = document.createElement("div");
    shell.setAttribute("data-cx-region", "app");
    const conversation = document.createElement("main");
    conversation.setAttribute("data-cx-region", "conversation");
    shell.append(conversation);
    document.body.append(shell);

    const { api } = makeFakeApi({
      storage: {
        get: () => Promise.resolve({ hideRoleAvatars: true }),
        onChange: () => () => {},
      },
      watchTree: (cb) => {
        treeListener = cb;
        return () => {};
      },
    });
    cleanups.push(activateWebRoleRows(api));
    treeListener?.({
      revision: 1,
      parents: { "child-late": "parent-late" },
      nodes: {
        "parent-late": { harnessId: "claude-code", status: "idle", archived: false },
        "child-late": { harnessId: "codex", status: "idle", archived: false },
      },
      truncated: false,
    } as unknown as ThreadTreeSnapshot);
    await flushFrames();

    const buildSidebar = (wrapperClass: string) => {
      const wrapper = document.createElement("div");
      wrapper.className = wrapperClass;
      const sidebar = document.createElement("div");
      sidebar.setAttribute("data-cx-region", "sidebar");
      const branch = document.createElement("div");
      branch.setAttribute("data-thread-branch", "parent-late");
      const row = document.createElement("div");
      row.setAttribute("role", "treeitem");
      row.setAttribute("data-row-key", "recent:parent-late");
      row.setAttribute("aria-expanded", "false");
      row.innerHTML = `<span data-thread-icon-toggle="true"><span data-role-avatar="" title="Lead · Claude Code"></span><span class="foldChevron"></span></span><span data-role-badge="">[Lead]</span>`;
      branch.append(row);
      const sample = document.createElement("span");
      sample.setAttribute("data-harness-id", "claude-code");
      sample.innerHTML = `<svg data-sample="claude"></svg>`;
      sidebar.append(branch, sample);
      wrapper.append(sidebar);
      return { wrapper, sidebar, row };
    };

    // Late initial mount.
    const desktop = buildSidebar("desktop-col");
    shell.prepend(desktop.wrapper);
    await flushFrames();
    expect(desktop.row.querySelector('[data-cxh-role-agent="claude-code"]')).not.toBeNull();

    // Remount into a phone drawer wrapper (desktop <-> phone switch).
    desktop.wrapper.remove();
    const phone = buildSidebar("phone-drawer");
    shell.prepend(phone.wrapper);
    await flushFrames();
    expect(phone.row.querySelector('[data-cxh-role-agent="claude-code"]')).not.toBeNull();

    // After remounting, conversation streaming still does not rescan the new sidebar.
    const scanSpy = vi.spyOn(phone.sidebar, "querySelectorAll");
    const msg = document.createElement("p");
    msg.textContent = "streaming chunk";
    conversation.append(msg);
    await flushFrames();
    expect(scanSpy).not.toHaveBeenCalled();
  });

  it("disconnects DOM observation while hideRoleAvatars is off (including by default)", async () => {
    let listener: ((values: Record<string, unknown>) => void) | undefined;
    const row = makeRoleRow({ id: "parent-off", parent: true, expanded: false });
    const sidebar = row.closest<HTMLElement>('[data-cx-region="sidebar"]')!;
    const observeSpy = vi.spyOn(MutationObserver.prototype, "observe");
    cleanups.push(() => observeSpy.mockRestore());

    const { api } = makeFakeApi({
      storage: {
        get: () => Promise.resolve({}),
        onChange: (cb) => {
          listener = cb;
          return () => {};
        },
      },
    });
    cleanups.push(activateWebRoleRows(api));
    await flushFrames();

    expect(observeSpy).not.toHaveBeenCalled();

    // Turning the setting on attaches observation scoped to the sidebar and mounts icons.
    const sample = document.createElement("span");
    sample.setAttribute("data-harness-id", "claude-code");
    sample.setAttribute("title", "Claude Code");
    sample.innerHTML = `<svg></svg>`;
    sidebar.append(sample);
    listener?.({ hideRoleAvatars: true });
    await flushFrames();
    expect(observeSpy).toHaveBeenCalled();
    expect(row.querySelector('[data-cxh-role-agent="claude-code"]')).not.toBeNull();

    // Turning it back off disconnects observation again.
    const scanSpy = vi.spyOn(sidebar, "querySelectorAll");
    listener?.({ hideRoleAvatars: false });
    expect(row.querySelector("[data-cxh-role-agent]")).toBeNull();
    const extra = document.createElement("div");
    sidebar.append(extra);
    await flushFrames();
    expect(scanSpy).not.toHaveBeenCalled();
  });
});

describe("Web sidebar Role rows CSS", () => {
  it("shows the mounted agent icon at rest on Role parents and swaps to the fold arrow on hover or touch expansion", async () => {
    // Desktop (fine pointer): agent icon shows at rest for both collapsed and expanded; arrow shows on hover.
    await useStyles(true);
    document.documentElement.setAttribute(MARK_ATTR, "");

    for (const expanded of [false, true]) {
      const row = makeRoleRow({ parent: true, expanded, mountedAgent: "claude-code" });
      const avatar = row.querySelector<HTMLElement>("[data-role-avatar]")!;
      const agent = row.querySelector<HTMLElement>("[data-cxh-role-agent]")!;
      const chevron = row.querySelector<HTMLElement>(".foldChevron")!;
      expect(getComputedStyle(avatar).display).toBe("none");
      expect(getComputedStyle(agent).visibility).not.toBe("hidden");
      expect(getComputedStyle(chevron).display).toBe("none");

      pointAt(row.querySelector("[data-session-title]")!);
      expect(getComputedStyle(agent).visibility).toBe("hidden");
      expect(getComputedStyle(chevron).display).toBe("flex");
      pointAt(document.body, "mouseout");
      expect(getComputedStyle(agent).visibility).not.toBe("hidden");
      expect(getComputedStyle(chevron).display).toBe("none");
      document.body.replaceChildren();
    }

    // Phone (coarse pointer): collapsed shows agent icon; expanded shows Web's downward arrow.
    await useStyles(false);
    const collapsed = makeRoleRow({
      phone: true,
      parent: true,
      expanded: false,
      mountedAgent: "claude-code",
    });
    expect(getComputedStyle(collapsed.querySelector("[data-cxh-role-agent]")!).visibility).not.toBe(
      "hidden",
    );
    expect(getComputedStyle(collapsed.querySelector(".foldChevron")!).display).toBe("none");

    const expanded = makeRoleRow({
      phone: true,
      parent: true,
      expanded: true,
      mountedAgent: "claude-code",
    });
    expect(getComputedStyle(expanded.querySelector("[data-cxh-role-agent]")!).visibility).toBe(
      "hidden",
    );
    expect(getComputedStyle(expanded.querySelector(".foldChevron")!).display).toBe("flex");
  });

  it("falls back to showing the fold arrow on Role parents when no agent icon is mounted", async () => {
    for (const finePointer of [true, false]) {
      await useStyles(finePointer);
      document.documentElement.setAttribute(MARK_ATTR, "");

      for (const expanded of [false, true]) {
        const row = makeRoleRow({ parent: true, expanded, phone: !finePointer });
        expect(getComputedStyle(row.querySelector("[data-role-avatar]")!).display).toBe("none");
        expect(getComputedStyle(row.querySelector(".foldChevron")!).display).toBe("flex");
        expect(getComputedStyle(row.querySelector("[data-role-badge]")!).marginInlineStart).toBe(
          "8px",
        );
      }

      const ringRow = makeRoleRow({ parent: true, expanded: false, style: "ring" });
      expect(getComputedStyle(ringRow.querySelector("[data-thread-ring]")!).visibility).not.toBe(
        "hidden",
      );
      expect(getComputedStyle(ringRow.querySelector(".foldChevron")!).display).toBe("flex");
      document.body.replaceChildren();
    }
  });

  it("collapses the empty avatar slot on non-parent Role rows and aligns the Role badge to the start", async () => {
    await useStyles(false);
    document.documentElement.setAttribute(MARK_ATTR, "");

    const child = makeRoleRow({ phone: true, parent: false });
    expect(getComputedStyle(child.querySelector(".slot")!).display).toBe("none");
    expect(getComputedStyle(child.querySelector("[data-role-badge]")!).marginInlineStart).toBe(
      "0px",
    );

    const groupedChild = makeRoleRow({ phone: true, parent: false, groupPrefix: true });
    expect(getComputedStyle(groupedChild.querySelector(".slot")!).display).toBe("none");
    expect(
      getComputedStyle(groupedChild.querySelector("[data-group-prefix]")!).marginInlineStart,
    ).toBe("0px");
    expect(
      getComputedStyle(groupedChild.querySelector("[data-role-badge]")!).marginInlineStart,
    ).toBe("4px");

    const remoteChild = makeRoleRow({ phone: true, parent: false, remote: true });
    expect(getComputedStyle(remoteChild.querySelector(".slot")!).display).not.toBe("none");
    expect(getComputedStyle(remoteChild.querySelector("[data-role-avatar]")!).display).toBe("none");
    expect(
      getComputedStyle(remoteChild.querySelector("[data-role-badge]")!).marginInlineStart,
    ).toBe("8px");

    const ambientChild = makeRoleRow({ phone: true, parent: false, ambient: true });
    expect(getComputedStyle(ambientChild.querySelector(".slot")!).display).not.toBe("none");
    expect(getComputedStyle(ambientChild.querySelector("[data-role-avatar]")!).display).toBe(
      "none",
    );
  });

  it("leaves Group Chat row avatars untouched", async () => {
    await useStyles(false);
    document.documentElement.setAttribute(MARK_ATTR, "");

    const groupRow = document.createElement("div");
    groupRow.setAttribute("role", "treeitem");
    groupRow.setAttribute("data-row-key", "group:team-1");
    groupRow.setAttribute("data-group-room-id", "team-1");
    groupRow.innerHTML = `<span class="avatarSlot"><span data-role-avatar="" class="roleAvatar"></span></span><span>Dev Team</span>`;
    document.body.append(groupRow);

    expect(getComputedStyle(groupRow.querySelector("[data-role-avatar]")!).display).toBe(
      "inline-flex",
    );
  });

  it("fixes the collapsed phone drawer grid for direct-child Role badges even when hideRoleAvatars is off", async () => {
    await useStyles(false);

    const row = makeRoleRow({ phone: true, parent: true, expanded: false });
    const badge = row.querySelector<HTMLElement>("[data-role-badge]")!;
    const title = row.querySelector<HTMLElement>("[data-session-title]")!;
    const summary = row.querySelector<HTMLElement>("[data-thread-summary]")!;
    const trailing = row.querySelector<HTMLElement>(".trailing")!;

    expect(getComputedStyle(row).columnGap).toBe("0px");
    expect(getComputedStyle(badge).gridColumn).toBe("2");
    expect(getComputedStyle(badge).gridRow).toBe("1");
    expect(getComputedStyle(title).gridColumn).toBe("-3 / -2");
    expect(getComputedStyle(title).gridRow).toBe("1");
    expect(getComputedStyle(summary).gridColumn).toBe("2 / -2");
    expect(getComputedStyle(summary).gridRow).toBe("2");
    expect(getComputedStyle(trailing).gridColumn).toBe("-2 / -1");
    expect(getComputedStyle(trailing).gridRow).toBe("1 / span 2");

    const both = makeRoleRow({ phone: true, parent: true, expanded: false, groupPrefix: true });
    expect(getComputedStyle(both.querySelector("[data-group-prefix]")!).gridColumn).toBe("2");
    expect(getComputedStyle(both.querySelector("[data-role-badge]")!).gridColumn).toBe("3");
    expect(getComputedStyle(both.querySelector("[data-role-badge]")!).marginInlineStart).toBe(
      "4px",
    );
  });

  it("steps aside when Web wraps titlePrefix in a titleGroup and avoids double leading margin", async () => {
    await useStyles(false);
    document.documentElement.setAttribute(MARK_ATTR, "");

    const row = makeRoleRow({
      phone: true,
      parent: true,
      expanded: false,
      wrappedTitleGroup: true,
    });
    expect(getComputedStyle(row).columnGap).toBe("8px");
    expect(getComputedStyle(row.querySelector("[data-role-badge]")!).marginInlineStart).toBe("0px");
  });

  it("never nests :has() inside :has() and uses no Web CSS class names for Role rules", async () => {
    const css = (await readWebCss()).replace(/\/\*[\s\S]*?\*\//gu, "");
    for (let index = css.indexOf(":has("); index !== -1; index = css.indexOf(":has(", index + 5)) {
      let depth = 0;
      let end = index + 4;
      for (; end < css.length; end++) {
        if (css[end] === "(") depth++;
        else if (css[end] === ")") {
          depth--;
          if (depth === 0) break;
        }
      }
      const inside = css.slice(index + 5, end);
      expect(inside, `nested :has() inside ${css.slice(index, end + 1)}`).not.toContain(":has(");
    }

    const roleSelectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/gu)]
      .map(([, selector = ""]) => selector.trim())
      .filter((selector) =>
        /data-role-(?:avatar|badge)|data-phone-drawer|data-cxh-role-agent/u.test(selector),
      );
    expect(roleSelectors.length).toBeGreaterThan(0);
    for (const selector of roleSelectors) {
      expect(selector, selector).not.toMatch(/\.[a-zA-Z_]/u);
    }
  });
});
