// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  desktopExtensionSettingFieldSchema,
  threadTreeSnapshotSchema,
  type ThreadTreeSnapshot,
  type WebExtensionApi,
} from "@codexhost/shared-contracts";
import {
  FOLD_GROUP_MEMBERS_SETTING,
  GROUP_FOLDS_KEY,
  activateWebGroups,
  foldGroupMembersOf,
  type WebGroupOptions,
} from "../src/web/group-web.js";
import { activate } from "../src/web/index.js";

/**
 * Group chats in codexhost Web's sidebar (group-web.ts): the member Threads of a group fold under
 * the group's row in Recent. The sidebar is built as codexhost 0.33.0 renders it
 * (WorkspaceBrowser.tsx, GroupSidebarRow.tsx, SessionGroupPrefix.tsx, Rows.tsx), with the build's
 * generated class names spelled plainly.
 */

const ID = "sidebar-thread-tree";
const MARK = `data-cx-ext-${ID}-`;
const MOUNT = "data-cx-web-ext-mount";
const cleanups: Array<() => void> = [];
const WEB_CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../src/web/web.css"),
  "utf8",
);
const FINE_POINTER = "@media (hover: hover) and (pointer: fine)";
const NO_FINE_POINTER = "@media not ((hover: hover) and (pointer: fine))";

/**
 * codexhost Web's own rules for a group's row (GroupSidebar.module.css) and the extension's, as on
 * a computer with a mouse or on a touch screen: jsdom matches no media feature, so the test answers
 * the ones the stylesheets ask.
 */
function useStyles(finePointer = true): void {
  const style = document.createElement("style");
  style.textContent = `
.groupRow { position: relative; display: flex; align-items: center; }
.avatarSlot { display: inline-flex; }
.stack { display: inline-flex; }
${WEB_CSS}`
    .replaceAll(NO_FINE_POINTER, finePointer ? "@media not all" : "@media all")
    .replaceAll(FINE_POINTER, finePointer ? "@media all" : "@media not all");
  document.head.append(style);
}

/** jsdom matches :hover from the latest mouse event, and keeps styles until the DOM changes. */
function pointAt(target: Element, type: "mouseover" | "mouseout" = "mouseover"): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  document.body.toggleAttribute("data-pointer-moved");
}

/** Focus as Tab moves it, which shows as :focus-visible. */
function tabTo(target: HTMLElement): void {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  target.focus();
  document.body.toggleAttribute("data-focus-moved");
}

function press(target: Element, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  document.documentElement.lang = "zh-CN";
});

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.head.replaceChildren();
  document.documentElement.lang = "";
  localStorage.clear();
});

async function settle(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await new Promise((done) => setTimeout(done, 20));
}

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** A Thread row of Web's: a group chat's member when `group` names the group. */
interface Thread {
  id: string;
  title?: string;
  group?: string;
  role?: string;
  /** `data-session-status` of the row's time cell: running, waiting for the user, or unread. */
  status?: "ongoing" | "warning" | "done";
  current?: boolean;
  /** A collapsed parent: its summary line (Detailed style) or the ring round its icon (Compact). */
  collapsed?: "summary" | "ring";
  /** From codexhost 0.34.0 on, the prefix also carries its group's id. */
  groupId?: string;
}

/** A group chat's row. */
interface Room {
  id: string;
  name: string;
  /** What the row's name carries as its title; a remote group's adds its Host. */
  title?: string;
}

/** A group's row in the Group chats or Pinned section: its member count, or a status mark. */
interface CountedRoom extends Room {
  count?: string;
  status?: { state: "ongoing" | "warning" | "done"; label: string };
}

type Entry = { thread: Thread } | { room: Room };

function element(html: string): HTMLElement {
  const template = document.createElement("template");
  template.innerHTML = html.trim();
  return template.content.firstElementChild as HTMLElement;
}

/** GroupSidebarRow.tsx: the avatars, the name, then the trailing cell and the menu button. */
function groupItem(key: string, room: Room, meta: string): HTMLElement {
  return element(`<div>
    <div data-slot="sidebar.workspaces.groups.row" style="display: contents;">
      <div role="treeitem" tabindex="-1" data-row-key="${key}:${room.id}" data-group-room-id="${room.id}" aria-selected="false" class="groupRow">
        <span class="avatarSlot"><span aria-hidden="true" class="stack"><span style="z-index: 2;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="20" height="20"></span></span><span style="z-index: 1;"><span aria-hidden="true" data-role-avatar=""><img alt="" width="20" height="20"></span></span></span></span>
        <span class="groupTitle" title="${room.title ?? room.name}">${room.name}</span>
        <span class="trailing">${meta}<span><button type="button" class="menuTrigger" aria-label="群聊「${room.name}」的更多操作" aria-expanded="false"><svg></svg></button></span></span>
      </div>
    </div>
  </div>`);
}

function countMeta(room: CountedRoom): string {
  if (room.status)
    return `<span class="metaCluster statusCluster" data-group-status="${room.status.state}" title="${room.status.label}" aria-label="${room.status.label}"><span data-state="${room.status.state}"><svg></svg></span></span>`;
  return `<span class="metaCluster"><span class="memberCount">${room.count ?? ""}</span></span>`;
}

/**
 * Rows.tsx: a branch holds the row, inside Web's hover card; members carry the group prefix. A
 * pinned Thread is listed in Pinned, under a `session:` row key (WorkspaceBrowser.tsx).
 */
function threadBranch(thread: Thread, section: "recent" | "pinned" = "recent"): HTMLElement {
  const key = section === "pinned" ? "session" : "recent";
  const title = thread.title ?? thread.role ?? `Thread ${thread.id}`;
  const icon = thread.role
    ? `<span title="${thread.role} · Pi" role="img" aria-label="${thread.role} · Pi" data-role-avatar="" style="width: 22px; height: 22px;"><img alt=""></span>`
    : `<span data-harness-id="codex" role="img" aria-label="Codex"><svg></svg></span>`;
  const ring =
    thread.collapsed === "ring"
      ? '<span class="ring" data-thread-ring="idle" aria-hidden="true"><svg></svg></span>'
      : "";
  const prefix = thread.group
    ? `<span data-group-prefix=""${thread.groupId ? ` data-group-room-id="${thread.groupId}"` : ""} title="${thread.group}" class="prefix"><span class="prefixName">${thread.group}</span><span aria-hidden="true">/</span></span>`
    : "";
  const badge = thread.role
    ? `<span data-role-badge="" title="${thread.role}" class="roleBadge">${thread.role}</span>`
    : "";
  const summary =
    thread.collapsed === "summary"
      ? '<button type="button" data-thread-summary aria-expanded="false">2 个子会话</button>'
      : "";
  return element(`<div class="branch" data-thread-branch="${thread.id}">
    <span class="hoverCard">
      <div data-row-key="${key}:${thread.id}" data-thread-depth="0" data-thread-sortable="false" data-thread-pinned="${String(section === "pinned")}" role="treeitem" aria-selected="${String(thread.current === true)}"${thread.current ? ' aria-current="page"' : ""} aria-level="1"${thread.collapsed ? ' aria-expanded="false"' : ""} tabindex="-1" draggable="true" style="--dsh-thread-indent: 0px;" class="sessionRow">
        <div class="sessionMain"><span class="slot"><div data-slot="sidebar.session.row.identity" style="display: contents;">${icon}</div>${ring}<span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span></span><div data-slot="sidebar.session.row.titlePrefix" style="display: contents;">${prefix}${badge}</div><span data-session-title="true" class="title"><span class="titleText">${title}</span></span><span class="trailing"><span class="time"${thread.status ? ` data-session-status="${thread.status}"` : ""}>5分钟</span><span data-row-actions="" class="rowActions"><span><button type="button" aria-label="会话“${title}”的操作" aria-haspopup="menu" aria-expanded="false"><svg></svg></button></span><span class="quickActions"><div data-slot="sidebar.workspaces.session.row.action" style="display: contents;"><button type="button" aria-label="归档会话"><svg></svg></button><button type="button" aria-label="置顶会话"><svg></svg></button></div></span></span></span></div>${summary}
      </div>
    </span>
  </div>`);
}

/**
 * codexhost Web's sidebar: Pinned and Group chats show each group's row with its member count;
 * Recent (WorkspaceBrowser.tsx) interleaves the group rows with the Threads, members included.
 */
function webSidebar(options: {
  recent: readonly Entry[];
  section?: readonly CountedRoom[];
  pinned?: readonly CountedRoom[];
  /** Pinned Threads, members of a group included: codexhost shows them in Pinned. */
  pinnedThreads?: readonly Thread[];
}) {
  const region = document.createElement("div");
  region.setAttribute("data-cx-region", "sidebar");
  const branches = new Map<string, HTMLElement>();
  if (options.pinned || options.pinnedThreads) {
    const pinned = element('<div role="group" aria-label="置顶" data-sidebar-pinned="true"></div>');
    for (const room of options.pinned ?? [])
      pinned.append(groupItem("pinned-group", room, countMeta(room)));
    for (const thread of options.pinnedThreads ?? []) {
      const branch = threadBranch(thread, "pinned");
      branches.set(thread.id, branch);
      pinned.append(branch);
    }
    region.append(pinned);
  }
  if (options.section) {
    const section = element(
      '<div data-slot="sidebar.workspaces.groups.section" style="display: contents;"><div role="group" aria-label="群聊" data-sidebar-group-chats=""><div role="treeitem" tabindex="-1" data-row-key="section:groups" aria-label="群聊" aria-expanded="true">群聊</div><div class="rows"></div></div></div>',
    );
    const rows = must(section.querySelector(".rows"), "section rows");
    for (const room of options.section) {
      const item = groupItem("group", room, countMeta(room));
      // The section lists its rows without a wrapper of their own.
      rows.append(must(item.querySelector("[data-group-room-id]"), "section row"));
    }
    region.append(section);
  }
  const recent = element(
    '<div data-sidebar-group="" style="--dsh-workspace-indent: 0px;"><div role="group" style="--dsh-workspace-indent: 0px;" class="groupSessions"></div></div>',
  );
  const list = must(recent.querySelector<HTMLElement>('[role="group"]'), "Recent list");
  const items = new Map<string, HTMLElement>();
  for (const entry of options.recent) {
    if ("room" in entry) {
      const item = groupItem(
        "recent-group",
        entry.room,
        '<span class="metaCluster"><span class="memberCount">21 分钟前</span></span>',
      );
      items.set(entry.room.id, item);
      list.append(item);
    } else {
      const branch = threadBranch(entry.thread);
      branches.set(entry.thread.id, branch);
      list.append(branch);
    }
  }
  list.append(element('<button type="button" data-row-key="overflow:" tabindex="-1">展开显示</button>'));
  region.append(recent);
  document.body.append(region);
  const rowOf = (threadId: string) =>
    must(branches.get(threadId)?.querySelector<HTMLElement>("[data-row-key]"), `row ${threadId}`);
  const groupRowOf = (roomId: string) =>
    must(items.get(roomId)?.querySelector<HTMLElement>("[data-group-room-id]"), `group ${roomId}`);
  return {
    region,
    list,
    branchOf: (threadId: string) => must(branches.get(threadId), `branch ${threadId}`),
    rowOf,
    itemOf: (roomId: string) => must(items.get(roomId), `item ${roomId}`),
    groupRowOf,
  };
}

/**
 * codexhost Web's extension API, with `storage` when `settings` is given; `read` answers its
 * `storage.get` instead, as a slow or failing read of the settings would.
 */
function webApi(
  options: {
    settings?: Record<string, unknown>;
    read?: () => Promise<Record<string, unknown>>;
    groups?: WebGroupOptions;
  } = {},
) {
  const abort = new AbortController();
  const disposers: Array<() => void> = [];
  let values = { ...(options.settings ?? {}) };
  const storageListeners = new Set<(values: Record<string, unknown>) => void>();
  const api: WebExtensionApi = {
    id: ID,
    apiVersion: 1,
    signal: abort.signal,
    dom: {
      mount(target, position = "append") {
        if (typeof target === "string") return undefined;
        const container = document.createElement("div");
        container.setAttribute(MOUNT, ID);
        target[position](container);
        return { container, dispose: () => container.remove() };
      },
      mark: (target, name) => target.setAttribute(`${MARK}${name}`, ""),
      unmark: (target, name) => target.removeAttribute(`${MARK}${name}`),
    },
    track: (dispose) => {
      disposers.push(() => void dispose());
    },
  };
  if (options.settings !== undefined)
    Object.assign(api, {
      storage: {
        get: options.read ?? (async () => ({ ...values })),
        set: async (next: Record<string, unknown>) => (values = { ...values, ...next }),
        onChange(listener: (values: Record<string, unknown>) => void) {
          storageListeners.add(listener);
          return () => {
            storageListeners.delete(listener);
          };
        },
      },
    });
  const stop = activateWebGroups(api, options.groups);
  cleanups.push(() => {
    stop();
    abort.abort();
    for (const dispose of disposers) dispose();
  });
  return {
    api,
    stop,
    abort: () => abort.abort(),
    /** codexhost reports values saved in the extension's settings form. */
    save(next: Record<string, unknown>) {
      values = { ...values, ...next };
      for (const listener of [...storageListeners]) listener({ ...values });
    },
  };
}

const folded = (branch: Element) => branch.hasAttribute(`${MARK}grouped`);
const summaryOf = (item: Element) => item.querySelector<HTMLElement>(".cxh-group-summary");
/** Everything the extension left on the page: its marks and its containers. */
function leftovers(): string[] {
  const found: string[] = [];
  for (const node of document.querySelectorAll("*"))
    for (const name of node.getAttributeNames())
      if (name.startsWith("data-cx-ext-") || name === MOUNT) found.push(name);
  return found;
}

/** Two groups, their members spread over Recent among other Threads, as in a busy sidebar. */
const DEV: Room = { id: "room-dev", name: "前端小组" };
const LAB: Room = { id: "room-lab", name: "论文小组" };
function twoGroups(
  overrides: {
    dev?: Record<string, Partial<Thread>>;
    section?: CountedRoom[];
    pinned?: CountedRoom[];
  } = {},
) {
  const member = (id: string, group: string, role: string): Thread => ({
    id,
    group,
    role,
    ...overrides.dev?.[id],
  });
  return webSidebar({
    recent: [
      { thread: { id: "plain-1", title: "整理文档", collapsed: "summary" } },
      { thread: member("lab-1", LAB.name, "评审员") },
      { room: DEV },
      { room: LAB },
      { thread: member("dev-1", DEV.name, "排版员") },
      { thread: member("dev-2", DEV.name, "配色员") },
      { thread: member("lab-2", LAB.name, "校对员") },
      { thread: member("dev-3", DEV.name, "记录员") },
      { thread: { id: "plain-2", title: "整理笔记" } },
    ],
    section: overrides.section ?? [
      { ...DEV, count: "3" },
      { ...LAB, count: "2" },
    ],
    ...(overrides.pinned ? { pinned: overrides.pinned } : {}),
  });
}

/**
 * The same two groups as codexhost 0.34.0 shows them: every member's prefix carries its group's id,
 * and Recent lists each group's members right after the group's row.
 */
function idGroups(overrides: { dev?: Record<string, Partial<Thread>>; lab?: Room } = {}) {
  const lab = overrides.lab ?? LAB;
  const member = (id: string, room: Room, role: string): Thread => ({
    id,
    group: room.name,
    groupId: room.id,
    role,
    ...overrides.dev?.[id],
  });
  return webSidebar({
    recent: [
      { thread: { id: "plain-1", title: "整理文档", collapsed: "summary" } },
      { room: DEV },
      { thread: member("dev-1", DEV, "排版员") },
      { thread: member("dev-2", DEV, "配色员") },
      { thread: member("dev-3", DEV, "记录员") },
      { room: lab },
      { thread: member("lab-1", lab, "评审员") },
      { thread: member("lab-2", lab, "校对员") },
      { thread: { id: "plain-2", title: "整理笔记" } },
    ],
    section: [
      { ...DEV, count: "3" },
      { ...lab, count: "2" },
    ],
  });
}

describe("group chats in Recent on Web", () => {
  it("folds a group's members under the group's row, with one summary line", async () => {
    const page = twoGroups();
    const before = page.list.innerHTML;
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-2", "dev-3", "lab-1", "lab-2"])
      expect(folded(page.branchOf(id)), id).toBe(true);
    for (const id of ["plain-1", "plain-2"]) expect(folded(page.branchOf(id)), id).toBe(false);
    // Web's rows stay where Web put them; only extension marks and containers were added.
    for (const id of ["dev-1", "plain-2"]) expect(page.branchOf(id).parentElement).toBe(page.list);
    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    expect(summary.textContent).toBe("3 个成员会话");
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(summary.getAttribute("aria-label")).toBe("前端小组，3 个成员会话，展开");
    // The summary line follows the group's row, inside the item Web holds it in.
    const mount = must(summary.closest(`[${MOUNT}]`), "container");
    expect(mount.parentElement).toBe(page.itemOf(DEV.id));
    expect(page.itemOf(DEV.id).firstElementChild?.contains(page.groupRowOf(DEV.id))).toBe(true);
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
    // Web's own markup is unchanged but for the extension's marks and containers.
    const clean = page.list.cloneNode(true) as HTMLElement;
    for (const mountElement of clean.querySelectorAll(`[${MOUNT}]`)) mountElement.remove();
    for (const node of clean.querySelectorAll("*"))
      for (const name of node.getAttributeNames())
        if (name.startsWith("data-cx-ext-")) node.removeAttribute(name);
    expect(clean.innerHTML).toBe(before);
  });

  it("counts the members where Web shows the group's size, and running and waiting ones from their rows", async () => {
    const page = twoGroups({
      dev: { "dev-1": { status: "ongoing" }, "dev-2": { status: "warning" }, "dev-3": { status: "ongoing" } },
      // Pinned shows the same count as Group chats.
      pinned: [{ ...DEV, count: "3" }],
    });
    webApi();
    await settle();

    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    expect(summary.textContent).toBe("3 个成员会话 · 2 运行中 · 1 待处理");
    expect(summary.querySelector('[data-cxh-activity="running"]')?.textContent).toBe(" · 2 运行中");
    expect(summary.querySelector('[data-cxh-activity="waiting"]')?.textContent).toBe(" · 1 待处理");
    // An unread member is not counted: the line names running and waiting members only.
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
  });

  it("counts the members Recent shows once their rows carry the group's id, as codexhost 0.35.0 hides some", async () => {
    // codexhost 0.35.0 keeps new members out of the sidebar; Group chats still counts all eight.
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, groupId: DEV.id, role: "排版员" } },
        { thread: { id: "dev-2", group: DEV.name, groupId: DEV.id, role: "配色员" } },
        { thread: { id: "dev-3", group: DEV.name, groupId: DEV.id, role: "记录员" } },
      ],
      section: [{ ...DEV, count: "8" }],
    });
    webApi();
    await settle();

    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    expect(summary.textContent).toBe("3 个成员会话");
    expect(summary.getAttribute("aria-label")).toBe("前端小组，3 个成员会话，展开");
    const arrow = must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow");
    expect(arrow.getAttribute("aria-label")).toBe("展开 3 个成员会话");
    arrow.click();
    await settle();
    // Expanded, the copies are as many as the line said.
    expect(page.itemOf(DEV.id).querySelectorAll(".cxh-group-member")).toHaveLength(3);
    expect(arrow.getAttribute("aria-label")).toBe("收起 3 个成员会话");
  });

  it("still counts the group's size from Group chats or Pinned while members are matched by name (0.33.0)", async () => {
    // Before codexhost 0.34.0, Recent may list only some members; the group's row counts them all.
    const page = twoGroups({
      section: [
        { ...DEV, count: "8" },
        { ...LAB, count: "2" },
      ],
    });
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-2", "dev-3"]) expect(folded(page.branchOf(id)), id).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("8 个成员会话");
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
  });

  it("leaves a group with no member rows in Recent as Web shows it, with no summary line", async () => {
    // A group made on codexhost 0.35.0: its members are hidden, so Recent lists its row alone.
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, groupId: DEV.id, role: "排版员" } },
        { room: LAB },
        { thread: { id: "plain-1", title: "整理笔记" } },
      ],
      section: [
        { ...DEV, count: "1" },
        { ...LAB, count: "4" },
      ],
    });
    webApi();
    await settle();

    expect(folded(page.branchOf("dev-1"))).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("1 个成员会话");
    const lab = page.itemOf(LAB.id);
    expect(lab.querySelector(`[${MOUNT}]`)).toBeNull();
    expect(
      [lab, ...lab.querySelectorAll("*")].flatMap((node) =>
        node.getAttributeNames().filter((name) => name.startsWith(MARK)),
      ),
    ).toEqual([]);
    expect(folded(page.branchOf("plain-1"))).toBe(false);
  });

  it("leaves a pinned member in Pinned, neither folded nor counted", async () => {
    // Pinned Threads always show, members of a group too, in Pinned and not in Recent.
    const page = webSidebar({
      pinnedThreads: [{ id: "dev-pin", group: DEV.name, groupId: DEV.id, role: "审稿员" }],
      recent: [
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, groupId: DEV.id, role: "排版员" } },
        { thread: { id: "dev-2", group: DEV.name, groupId: DEV.id, role: "配色员" } },
      ],
      section: [{ ...DEV, count: "3" }],
    });
    webApi();
    await settle();

    expect(folded(page.branchOf("dev-pin"))).toBe(false);
    expect(page.branchOf("dev-pin").getAttributeNames().filter((name) => name.startsWith(MARK))).toEqual([]);
    for (const id of ["dev-1", "dev-2"]) expect(folded(page.branchOf(id)), id).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("2 个成员会话");
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(DEV.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:dev-1", "recent:dev-2"]);
  });

  it("speaks English where Web does", async () => {
    document.documentElement.lang = "en";
    const page = twoGroups({ dev: { "dev-1": { status: "ongoing" }, "dev-2": { status: "warning" } } });
    webApi();
    await settle();

    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    expect(summary.textContent).toBe("3 member sessions · 1 running · 1 waiting");
    expect(summary.getAttribute("aria-label")).toBe(
      "前端小组, 3 member sessions · 1 running · 1 waiting, expand",
    );
  });

  it("leaves the count out where the page does not show one it can trust", async () => {
    // Running members: codexhost shows a status mark on the group's row instead of its size.
    let page = twoGroups({
      dev: { "dev-1": { status: "ongoing" }, "dev-2": { status: "ongoing" } },
      section: [
        { ...DEV, status: { state: "ongoing", label: "2 工作中" } },
        { ...LAB, count: "2" },
      ],
    });
    webApi();
    await settle();
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("成员会话 · 2 运行中");
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // Pinned and Group chats disagree, or a count smaller than the members Recent shows.
    page = twoGroups({
      section: [
        { ...DEV, count: "3" },
        { ...LAB, count: "1" },
      ],
      pinned: [{ ...DEV, count: "4" }],
    });
    webApi();
    await settle();
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("成员会话");
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("成员会话");
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // Neither section shows the group: the Group chats section is folded and it is not pinned.
    page = twoGroups({ section: [] });
    webApi();
    await settle();
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("成员会话");
  });

  it("shows no summary line in Web's compact tree style, as Web's tree does", async () => {
    const page = webSidebar({
      recent: [
        { thread: { id: "parent", collapsed: "ring" } },
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, role: "排版员", status: "ongoing" } },
      ],
      section: [{ ...DEV, count: "1" }],
    });
    webApi();
    await settle();

    expect(folded(page.branchOf("dev-1"))).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))).toBeNull();
    expect(page.itemOf(DEV.id).querySelector(`[${MOUNT}].cxh-group-fold`)).not.toBeNull();
  });

  it("expands into copies of the members' rows under the group's row, one level in", async () => {
    const page = twoGroups();
    webApi();
    await settle();
    must(summaryOf(page.itemOf(DEV.id)), "summary line").click();
    await settle();

    const fold = must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-fold"), "fold");
    expect(fold.getAttribute("data-expanded")).toBe("true");
    expect(summaryOf(page.itemOf(DEV.id))).toBeNull();
    const list = must(fold.querySelector<HTMLElement>('.cxh-group-members[role="group"]'), "members");
    const copies = [...list.querySelectorAll<HTMLElement>(":scope > .cxh-group-member")];
    // In the order Web lists them in Recent.
    expect(copies.map((copy) => copy.querySelector("[data-cxh-row-key]")?.getAttribute("data-cxh-row-key"))).toEqual(
      ["recent:dev-1", "recent:dev-2", "recent:dev-3"],
    );
    // Web's keyboard and motion code never take a copy for one of its rows.
    expect(fold.querySelector("[data-row-key]")).toBeNull();
    for (const copy of copies) {
      // The group's name before the title is left out; the role and the title stay.
      expect(copy.querySelector("[data-group-prefix]")).toBeNull();
      expect(copy.querySelector("[data-role-badge]")).not.toBeNull();
      expect(copy.querySelector("[data-session-title]")?.textContent).not.toBe("");
      // One level in, the way Web indents its rows and their guides.
      const branch = must(copy.querySelector<HTMLElement>("[data-thread-branch]"), "copied branch");
      expect(branch.style.getPropertyValue("--dsh-workspace-indent")).toBe("calc(0px + 24px)");
    }
    // Web's own rows stay hidden; the other group stays collapsed.
    for (const id of ["dev-1", "dev-2", "dev-3"]) expect(folded(page.branchOf(id))).toBe(true);
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
  });

  it("hands presses on a member's copy to Web's own row", async () => {
    const page = twoGroups();
    webApi();
    await settle();
    must(summaryOf(page.itemOf(DEV.id)), "summary line").click();
    await settle();

    const presses: string[] = [];
    const native = page.rowOf("dev-2");
    native.addEventListener("click", () => presses.push("row"));
    native.addEventListener("contextmenu", (event) =>
      presses.push(`menu@${String(event.clientX)},${String(event.clientY)}`),
    );
    native
      .querySelector('[aria-label="归档会话"]')
      ?.addEventListener("click", () => presses.push("archive"));
    page.groupRowOf(DEV.id).addEventListener("click", () => presses.push("group"));

    const copy = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>('[data-cxh-row-key="recent:dev-2"]'),
      "copy",
    );
    must(copy.querySelector<HTMLElement>(".titleText"), "title").click();
    must(copy.querySelector<HTMLElement>('[aria-label="归档会话"]'), "archive").click();
    copy.querySelector(".titleText")?.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }),
    );
    must(copy.querySelector<HTMLElement>('[aria-haspopup="menu"]'), "menu button").click();
    // The archive button's press bubbles to Web's row, as a press on Web's own button does.
    expect(presses).toEqual(["row", "archive", "row", "menu@40,50", "menu@0,0"]);
  });

  it("rebuilds a member's copy when Web changes its row", async () => {
    const page = twoGroups();
    webApi();
    await settle();
    must(summaryOf(page.itemOf(DEV.id)), "summary line").click();
    await settle();

    must(page.rowOf("dev-3").querySelector(".titleText"), "title").textContent = "改名后的成员";
    page.rowOf("dev-3").querySelector(".time")?.setAttribute("data-session-status", "ongoing");
    await settle();
    const copy = must(
      page.itemOf(DEV.id).querySelector('[data-cxh-row-key="recent:dev-3"]'),
      "copy",
    );
    expect(copy.querySelector(".titleText")?.textContent).toBe("改名后的成员");
    expect(copy.querySelector("[data-session-status]")?.getAttribute("data-session-status")).toBe(
      "ongoing",
    );
  });

  it("turns the group's avatars into an arrow under the pointer, on its row or its summary line", async () => {
    useStyles();
    const page = twoGroups();
    webApi();
    await settle();
    const arrow = () => must(page.itemOf(DEV.id).querySelector(".cxh-group-chevron"), "arrow");
    const avatars = () =>
      must(page.groupRowOf(DEV.id).querySelector('.avatarSlot > [aria-hidden="true"]'), "avatars");
    const shown = (): "avatars" | "arrow" => {
      const arrowShown = getComputedStyle(arrow()).display !== "none";
      expect(getComputedStyle(avatars()).visibility === "hidden", "the avatars give way").toBe(
        arrowShown,
      );
      return arrowShown ? "arrow" : "avatars";
    };
    // The arrow lies over the avatars, in a container of the extension's inside Web's row.
    expect(arrow().closest(`[${MOUNT}]`)?.parentElement).toBe(
      page.groupRowOf(DEV.id).querySelector(".avatarSlot"),
    );
    expect(shown()).toBe("avatars");
    for (const target of [
      must(page.groupRowOf(DEV.id).querySelector(".groupTitle"), "name"),
      must(summaryOf(page.itemOf(DEV.id)), "summary line"),
    ]) {
      pointAt(target);
      expect(shown()).toBe("arrow");
      pointAt(document.body, "mouseout");
      expect(shown()).toBe("avatars");
    }
    // Another group's row does not show this group's arrow.
    pointAt(page.groupRowOf(LAB.id));
    expect(shown()).toBe("avatars");
    // Over a member's copy, the group's arrow stays away, as over a child in Web's tree.
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "toggle").click();
    await settle();
    pointAt(must(page.itemOf(DEV.id).querySelector(".cxh-group-member .titleText"), "copy title"));
    expect(shown()).toBe("avatars");
  });

  it("expands and collapses from the arrow, while the rest of the group's row opens the group", async () => {
    const page = twoGroups();
    webApi();
    await settle();
    const opened: string[] = [];
    page.groupRowOf(DEV.id).addEventListener("click", () => opened.push("group"));
    const fold = must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-fold"), "fold");
    const toggle = must(
      page.itemOf(DEV.id).querySelector<HTMLButtonElement>("button.cxh-group-toggle"),
      "arrow button",
    );
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe("展开 3 个成员会话");

    toggle.click();
    await settle();
    expect(fold.getAttribute("data-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("收起 3 个成员会话");
    toggle.click();
    await settle();
    expect(fold.getAttribute("data-expanded")).toBe("false");
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
    expect(opened).toEqual([]);

    must(page.groupRowOf(DEV.id).querySelector<HTMLElement>(".groupTitle"), "name").click();
    await settle();
    expect(opened).toEqual(["group"]);
    expect(fold.getAttribute("data-expanded")).toBe("false");
  });

  it("works the arrow and the summary line from the keyboard", async () => {
    useStyles();
    const page = twoGroups();
    webApi();
    await settle();
    const keys: string[] = [];
    page.groupRowOf(DEV.id).addEventListener("keydown", (event) => keys.push(event.key));
    const toggle = must(
      page.itemOf(DEV.id).querySelector<HTMLButtonElement>("button.cxh-group-toggle"),
      "arrow button",
    );
    const arrow = must(toggle.querySelector(".cxh-group-chevron"), "arrow");

    tabTo(toggle);
    expect(toggle.matches(":focus-visible")).toBe(true);
    expect(getComputedStyle(arrow).display).not.toBe("none");
    expect(press(toggle, "Enter").defaultPrevented).toBe(true);
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    press(toggle, " ");
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    // Web's row never takes the keys for its own: Enter there would open the group.
    expect(keys).toEqual([]);

    // The summary line leaves once the members show; focus moves to the arrow, as on Web's tree.
    const summary = must(summaryOf(page.itemOf(DEV.id)), "summary line");
    summary.focus();
    press(summary, "Enter");
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggle);
  });

  it("shows an expanded group's arrow on screens without a fine pointer", async () => {
    useStyles(false);
    const page = twoGroups();
    webApi();
    await settle();
    const toggle = must(
      page.itemOf(DEV.id).querySelector<HTMLButtonElement>("button.cxh-group-toggle"),
      "arrow button",
    );
    const arrow = must(toggle.querySelector(".cxh-group-chevron"), "arrow");
    expect(getComputedStyle(arrow).display).toBe("none");
    toggle.click();
    await settle();
    expect(getComputedStyle(arrow).display).not.toBe("none");
  });

  it("lets a press on the group's avatars reach the arrow, also on a touch screen at rest", async () => {
    useStyles(false);
    const page = twoGroups();
    webApi();
    await settle();
    const avatars = must(
      page.groupRowOf(DEV.id).querySelector<HTMLElement>('.avatarSlot > [aria-hidden="true"]'),
      "avatars",
    );
    // codexhost stacks the avatars with z-indexes of their own; they take no presses, so a press
    // there finds the arrow, which covers them, as a press on a parent's icon in Web's tree folds it.
    expect(getComputedStyle(avatars).pointerEvents).toBe("none");
    const mount = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle-mount"),
      "arrow container",
    );
    expect(mount.parentElement?.contains(avatars)).toBe(true);
    expect(getComputedStyle(mount).position).toBe("absolute");
    // Without the fold, Web's avatars are as Web draws them.
    const plain = must(
      page.groupRowOf(LAB.id).closest("[data-cx-region]")?.querySelector<HTMLElement>(
        '[data-row-key^="group:"] .avatarSlot > [aria-hidden="true"]',
      ),
      "avatars in Group chats",
    );
    expect(getComputedStyle(plain).pointerEvents).not.toBe("none");
  });

  it("turns the arrow on the tree's curve, and not at all under Reduce Motion", () => {
    useStyles();
    const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]);
    const style = (selector: string, within: CSSRule[]) =>
      within
        .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
        .find((rule) => rule.selectorText === selector)?.style;
    const turn = style(".cxh-group-chevron::before", rules);
    expect(turn?.getPropertyValue("transition")).toBe(
      "transform 300ms cubic-bezier(0.19, 1, 0.22, 1)",
    );
    const reduced = rules
      .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule)
      .filter((rule) => rule.conditionText.includes("prefers-reduced-motion: reduce"))
      .flatMap((rule) => [...rule.cssRules]);
    expect(style(".cxh-group-chevron::before", reduced)?.getPropertyValue("transition")).toBe(
      "none",
    );
  });

  it("names only the extension's own classes in its stylesheet: Web's are hooked by data and ARIA", () => {
    const css = WEB_CSS.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/url\([^)]*\)/gu, "url()");
    const classes = [...css.matchAll(/\.(-?[_a-zA-Z][\w-]*)/gu)].map(([, name]) => name);
    expect(classes.length).toBeGreaterThan(0);
    for (const name of classes) expect(name, name).toMatch(/^cxh-/u);
  });

  it("remembers on this device the groups expanded by hand, by their id", async () => {
    let page = twoGroups();
    webApi();
    await settle();
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(JSON.parse(localStorage.getItem(GROUP_FOLDS_KEY) ?? "null")).toEqual([DEV.id]);

    // Web opens again: the group shows its members from the start, the other stays collapsed.
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
    page = twoGroups();
    webApi();
    await settle();
    expect(page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded")).toBe(
      "true",
    );
    expect(summaryOf(page.itemOf(LAB.id))).not.toBeNull();
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(JSON.parse(localStorage.getItem(GROUP_FOLDS_KEY) ?? "null")).toEqual([]);
  });

  it("expands the group of the open member for this window only", async () => {
    const page = twoGroups({ dev: { "dev-2": { current: true } } });
    webApi();
    await settle();
    const state = () =>
      page.itemOf(DEV.id).querySelector(".cxh-group-fold")?.getAttribute("data-expanded");
    expect(state()).toBe("true");
    expect(localStorage.getItem(GROUP_FOLDS_KEY)).toBeNull();

    // Collapsed by hand, it stays collapsed while the same member is open.
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    page.rowOf("dev-1").querySelector(".time")?.setAttribute("data-session-status", "ongoing");
    await settle();
    expect(state()).toBe("false");
    expect(JSON.parse(localStorage.getItem(GROUP_FOLDS_KEY) ?? "null")).toEqual([]);

    // Opening another member expands the group again; Web moves the open mark there.
    const move = (from: string, to: string) => {
      page.rowOf(from).removeAttribute("aria-current");
      page.rowOf(from).setAttribute("aria-selected", "false");
      page.rowOf(to).setAttribute("aria-current", "page");
      page.rowOf(to).setAttribute("aria-selected", "true");
    };
    move("dev-2", "dev-3");
    await settle();
    expect(state()).toBe("true");
    // It stays expanded when a Thread outside the group opens, so rows do not move under the pointer.
    move("dev-3", "plain-2");
    await settle();
    expect(state()).toBe("true");
    // Expanded for the open member, never saved.
    expect(JSON.parse(localStorage.getItem(GROUP_FOLDS_KEY) ?? "[]")).toEqual([]);
  });

  it("leaves a member to its handoff group: the handoff decides where it shows", async () => {
    // `dev-2` continues `old`, a Thread it took over by a context handoff; Web lists `dev-2` first.
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, role: "排版员" } },
        { thread: { id: "dev-2", group: DEV.name, role: "配色员", status: "ongoing" } },
        { thread: { id: "old", title: "页面初稿" } },
        { thread: { id: "dev-3", group: DEV.name, role: "记录员" } },
      ],
      section: [{ ...DEV, count: "3" }],
    });
    const tree: ThreadTreeSnapshot = threadTreeSnapshotSchema.parse({
      revision: 1,
      parents: {},
      handoffs: { "dev-2": { sourceThreadId: "old", createdAtMs: 5 } },
      nodes: Object.fromEntries(
        ["dev-1", "dev-2", "old", "dev-3"].map((id) => [
          id,
          { harnessId: "codex", status: "idle", archived: false },
        ]),
      ),
      truncated: false,
    });
    const abort = new AbortController();
    const api: WebExtensionApi = {
      id: ID,
      apiVersion: 1,
      signal: abort.signal,
      dom: {
        mount(target, position = "append") {
          if (typeof target === "string") return undefined;
          const container = document.createElement("div");
          container.setAttribute(MOUNT, ID);
          target[position](container);
          return { container, dispose: () => container.remove() };
        },
        mark: (target, name) => target.setAttribute(`${MARK}${name}`, ""),
        unmark: (target, name) => target.removeAttribute(`${MARK}${name}`),
      },
      track: () => undefined,
      threads: {
        watchTree(callback) {
          setTimeout(() => callback(tree), 0);
          return () => undefined;
        },
      },
      navigate: { openThread: async () => undefined },
      harnesses: { describe: () => undefined },
    };
    const stop = activate(api);
    cleanups.push(() => {
      stop();
      abort.abort();
    });
    await settle();

    // The handoff keeps `dev-2` where Web lists it, with the Thread it continues.
    expect(folded(page.branchOf("dev-2"))).toBe(false);
    expect(page.branchOf("dev-2").querySelector(".cxh-handoff")).not.toBeNull();
    expect(page.branchOf("old").hasAttribute(`${MARK}hidden`)).toBe(true);
    // The group's other members fold; the summary still counts every member Web shows.
    expect(folded(page.branchOf("dev-1"))).toBe(true);
    expect(folded(page.branchOf("dev-3"))).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话 · 1 运行中");
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(DEV.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:dev-1", "recent:dev-3"]);

    stop();
    expect(leftovers()).toEqual([]);
  });

  it("measures a fold again when its group's row or the fold changes size", async () => {
    let resize: () => void = () => undefined;
    const observed = new Set<Element>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe(target: Element) {
          observed.add(target);
        }
        unobserve(target: Element) {
          observed.delete(target);
        }
        disconnect() {
          observed.clear();
        }
      },
    );
    // jsdom lays nothing out: every element sits in the body, `data-x` pixels from its left.
    const layout = {
      offsetParent: {
        get(this: HTMLElement) {
          return this === document.body ? null : document.body;
        },
      },
      offsetLeft: {
        get(this: HTMLElement) {
          return Number(this.getAttribute("data-x") ?? 0);
        },
      },
      offsetTop: { get: () => 0 },
      offsetWidth: { get: () => 20 },
      offsetHeight: { get: () => 20 },
    };
    const saved = Object.fromEntries(
      Object.keys(layout).map((name) => [
        name,
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, name),
      ]),
    );
    for (const [name, descriptor] of Object.entries(layout))
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...descriptor });
    cleanups.push(() => {
      vi.unstubAllGlobals();
      for (const [name, descriptor] of Object.entries(saved))
        if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    });
    const page = twoGroups();
    const avatar = must(
      page.groupRowOf(DEV.id).querySelector<HTMLElement>('.stack > :first-child'),
      "first avatar",
    );
    avatar.setAttribute("data-x", "30");
    webApi();
    await settle();
    const arrowSlot = must(
      page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle-mount"),
      "arrow container",
    );
    expect(arrowSlot.style.getPropertyValue("--cxh-chevron-x")).toBe("30px");

    // Web's layout moves the avatar without changing the page; the row's size change tells.
    avatar.setAttribute("data-x", "42");
    await settle();
    expect(arrowSlot.style.getPropertyValue("--cxh-chevron-x")).toBe("30px");
    resize();
    await settle();
    expect(arrowSlot.style.getPropertyValue("--cxh-chevron-x")).toBe("42px");
  });

  it("does not take a member's prefix for a group row once it carries the group's id (0.34.0)", async () => {
    const page = idGroups();
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-2", "dev-3", "lab-1", "lab-2"])
      expect(folded(page.branchOf(id)), id).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
    // A prefix carries no fold of its own.
    expect(page.rowOf("dev-1").querySelector(`[${MOUNT}]`)).toBeNull();
  });

  it("matches a member to its group by the id on its prefix (0.34.0)", async () => {
    // As if the group were renamed and a member's prefix still named it the old way.
    const page = idGroups({ dev: { "dev-2": { group: "旧名小组" } } });
    webApi();
    await settle();

    expect(folded(page.branchOf("dev-2"))).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(DEV.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:dev-1", "recent:dev-2", "recent:dev-3"]);
  });

  it("matches members by their group's name when the prefixes carry no id (before 0.34.0)", async () => {
    const page = twoGroups();
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-2", "dev-3"]) expect(folded(page.branchOf(id)), id).toBe(true);
    for (const id of ["lab-1", "lab-2"]) expect(folded(page.branchOf(id)), id).toBe(true);
    must(page.itemOf(LAB.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(LAB.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:lab-1", "recent:lab-2"]);
  });

  it("folds two groups of the same name when their members carry the groups' ids", async () => {
    const twin: Room = { id: "room-twin", name: DEV.name };
    const page = idGroups({ lab: twin });
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-2", "dev-3", "lab-1", "lab-2"])
      expect(folded(page.branchOf(id)), id).toBe(true);
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
    expect(summaryOf(page.itemOf(twin.id))?.textContent).toBe("2 个成员会话");
    must(page.itemOf(twin.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(twin.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:lab-1", "recent:lab-2"]);
  });

  it("with only some prefixes carrying ids, folds the members it can place and leaves the rest", async () => {
    // Two groups share a name; a member without an id could be either's and stays where Web shows it.
    const twin: Room = { id: "room-twin", name: DEV.name };
    const page = webSidebar({
      recent: [
        { room: DEV },
        { thread: { id: "dev-1", group: DEV.name, groupId: DEV.id, role: "排版员" } },
        { thread: { id: "dev-2", group: DEV.name, role: "配色员" } },
        { thread: { id: "dev-3", group: DEV.name, groupId: DEV.id, role: "记录员" } },
        { room: twin },
        { thread: { id: "twin-1", group: twin.name, groupId: twin.id, role: "评审员" } },
        { room: LAB },
        // A name only one group has still places a member without an id.
        { thread: { id: "lab-1", group: LAB.name, role: "校对员" } },
        { thread: { id: "lab-2", group: LAB.name, groupId: LAB.id, role: "评审员" } },
      ],
      section: [
        { ...DEV, count: "3" },
        { ...twin, count: "1" },
        { ...LAB, count: "2" },
      ],
    });
    webApi();
    await settle();

    for (const id of ["dev-1", "dev-3", "twin-1", "lab-1", "lab-2"])
      expect(folded(page.branchOf(id)), id).toBe(true);
    expect(folded(page.branchOf("dev-2"))).toBe(false);
    // Placed by id, the line counts the members it folds, not the 3 of Group chats: dev-2, which
    // could be either group's, stays where Web shows it.
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("2 个成员会话");
    expect(summaryOf(page.itemOf(twin.id))?.textContent).toBe("1 个成员会话");
    expect(summaryOf(page.itemOf(LAB.id))?.textContent).toBe("2 个成员会话");
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(
      [...page.itemOf(DEV.id).querySelectorAll(".cxh-group-member [data-cxh-row-key]")].map((row) =>
        row.getAttribute("data-cxh-row-key"),
      ),
    ).toEqual(["recent:dev-1", "recent:dev-3"]);
  });

  it("hears nothing of changes outside the sidebar, such as a reply streaming in (issue #6)", async () => {
    const page = idGroups();
    // The conversation next to the sidebar, where a reply streams in.
    const conversation = element(
      '<div data-cx-region="conversation"><div class="messages"><p>Hello</p></div></div>',
    );
    document.body.append(conversation);
    const messages = must(conversation.querySelector(".messages"), "messages");
    const heard: MutationRecord[] = [];
    const Native = window.MutationObserver;
    vi.stubGlobal(
      "MutationObserver",
      class extends Native {
        constructor(callback: MutationCallback) {
          super((records, observer) => {
            heard.push(...records.filter((record) => !page.region.contains(record.target)));
            callback(records, observer);
          });
        }
      },
    );
    cleanups.push(() => vi.unstubAllGlobals());
    webApi();
    await settle();
    expect(folded(page.branchOf("dev-1"))).toBe(true);

    const frames = vi.spyOn(window, "requestAnimationFrame");
    for (let index = 0; index < 40; index += 1) {
      const paragraph = document.createElement("p");
      paragraph.innerHTML = `<span>token ${String(index)}</span><code data-row-key="x">x</code>`;
      messages.append(paragraph);
      const text = paragraph.querySelector("span")?.firstChild;
      if (text) text.textContent = `token ${String(index)} more`;
      paragraph.setAttribute("aria-current", "page");
    }
    await settle();
    expect(heard).toEqual([]);
    expect(frames).not.toHaveBeenCalled();

    // A change in the sidebar is heard as before.
    page.rowOf("dev-1").querySelector(".time")?.setAttribute("data-session-status", "ongoing");
    await settle();
    expect(summaryOf(page.itemOf(DEV.id))?.textContent).toBe("3 个成员会话 · 1 运行中");
  });

  it("starts once Web adds its sidebar, and follows a sidebar Web puts in its place", async () => {
    webApi();
    await settle();
    const page = idGroups();
    await settle();
    expect(folded(page.branchOf("dev-1"))).toBe(true);

    // Web puts in a new sidebar, as when it switches between its sidebar column and phone drawer.
    page.region.remove();
    await settle();
    const again = idGroups();
    await settle();
    expect(folded(again.branchOf("dev-1"))).toBe(true);
    expect(summaryOf(again.itemOf(DEV.id))?.textContent).toBe("3 个成员会话");
  });

  it("leaves two groups of the same name as Web shows them when their members carry no id", async () => {
    const twin: Room = { id: "room-twin", name: DEV.name };
    const page = webSidebar({
      recent: [
        { room: DEV },
        { room: twin },
        { room: LAB },
        { thread: { id: "dev-1", group: DEV.name, role: "排版员" } },
        { thread: { id: "lab-1", group: LAB.name, role: "评审员" } },
      ],
      section: [
        { ...DEV, count: "1" },
        { ...twin, count: "1" },
        { ...LAB, count: "1" },
      ],
    });
    webApi();
    await settle();

    expect(folded(page.branchOf("dev-1"))).toBe(false);
    expect(page.itemOf(DEV.id).querySelector(`[${MOUNT}]`)).toBeNull();
    expect(page.itemOf(twin.id).querySelector(`[${MOUNT}]`)).toBeNull();
    // Another group still folds.
    expect(folded(page.branchOf("lab-1"))).toBe(true);
  });

  it("leaves Web's sidebar as it is when its structure is not the one it knows", async () => {
    const variants: Array<[string, (page: ReturnType<typeof twoGroups>) => void]> = [
      ["a member prefix without the group's name", (page) => {
        page.rowOf("dev-2").querySelector("[data-group-prefix]")?.removeAttribute("title");
      }],
      ["a group row without its name", (page) => {
        page.groupRowOf(LAB.id).querySelector(".groupTitle")?.removeAttribute("title");
      }],
      ["a member row outside a Thread branch", (page) => {
        page.branchOf("dev-1").removeAttribute("data-thread-branch");
      }],
      ["a group row that is not a tree item", (page) => {
        page.groupRowOf(DEV.id).removeAttribute("role");
      }],
    ];
    for (const [variant, change] of variants) {
      const page = twoGroups();
      change(page);
      webApi();
      await settle();
      expect(leftovers(), variant).toEqual([]);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });
});

const manifest = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../manifest.json"), "utf8"),
) as { settingsSchema?: unknown };

describe("the setting that folds group chat members", () => {
  it("is a switch in the extension's settings, on unless turned off", () => {
    const fields = z.array(desktopExtensionSettingFieldSchema).max(32).parse(manifest.settingsSchema);
    expect(new Set(fields.map(({ key }) => key)).size).toBe(fields.length);
    const field = fields.find(({ key }) => key === FOLD_GROUP_MEMBERS_SETTING);
    expect(field?.type).toBe("boolean");
    expect(field?.default).toBe(true);
    expect(field?.label).toEqual({ en: "Fold group chat members", "zh-CN": "群聊成员会话收进群聊" });
    expect(foldGroupMembersOf({})).toBe(true);
    expect(foldGroupMembersOf({ [FOLD_GROUP_MEMBERS_SETTING]: false })).toBe(false);
    expect(foldGroupMembersOf({ [FOLD_GROUP_MEMBERS_SETTING]: "off" })).toBe(true);
    expect(foldGroupMembersOf(null)).toBe(true);
  });

  it("leaves Web's sidebar exactly as it is while off, and restores it when turned off", async () => {
    const page = twoGroups({ dev: { "dev-1": { status: "ongoing" } } });
    const before = page.region.innerHTML;
    const { save } = webApi({ settings: { [FOLD_GROUP_MEMBERS_SETTING]: false } });
    await settle();
    expect(leftovers()).toEqual([]);

    save({ [FOLD_GROUP_MEMBERS_SETTING]: true });
    await settle();
    expect(folded(page.branchOf("dev-1"))).toBe(true);
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(page.itemOf(DEV.id).querySelector(".cxh-group-member")).not.toBeNull();

    save({ [FOLD_GROUP_MEMBERS_SETTING]: false });
    await settle();
    expect(leftovers()).toEqual([]);
    expect(page.region.innerHTML).toBe(before);
  });

  it("folds only once the settings are read, and as on when they cannot be", async () => {
    let answer: (values: Record<string, unknown>) => void = () => undefined;
    let page = twoGroups();
    webApi({ settings: {}, read: () => new Promise((resolve) => (answer = resolve)) });
    await settle();
    expect(leftovers()).toEqual([]);
    answer({});
    await settle();
    expect(folded(page.branchOf("dev-1"))).toBe(true);
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    page = twoGroups();
    webApi({ settings: {}, read: () => Promise.reject(new Error("settings unavailable")) });
    await settle();
    expect(folded(page.branchOf("dev-1"))).toBe(true);
  });

  it("leaves nothing of its own behind when the extension stops", async () => {
    const page = twoGroups();
    const before = page.region.innerHTML;
    const { stop } = webApi();
    await settle();
    must(page.itemOf(DEV.id).querySelector<HTMLElement>(".cxh-group-toggle"), "arrow").click();
    await settle();
    expect(leftovers().length).toBeGreaterThan(0);
    stop();
    expect(leftovers()).toEqual([]);
    expect(page.region.innerHTML).toBe(before);

    // Once codexhost has unloaded the extension, it takes the marks away itself.
    const again = webApi();
    await settle();
    again.abort();
    expect(() => again.stop()).not.toThrow();
  });
});
