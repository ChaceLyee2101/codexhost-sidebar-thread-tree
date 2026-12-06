// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import {
  harnessIdSchema,
  threadTreeSnapshotSchema,
  type DesktopExtensionApiV1,
  type DesktopExtensionStorageApi,
  type DesktopSidebarRow,
  type DesktopThreadUnreadSnapshot,
  type ThreadTreeNode,
  type ThreadTreeSnapshot,
} from "@codexhost/shared-contracts";
import {
  SIDEBAR_TREE_ACTION_ATTRIBUTE,
  SIDEBAR_TREE_ACTIONS_CLASS,
  SIDEBAR_TREE_CHILDREN_ATTRIBUTE,
  SIDEBAR_TREE_EXPAND_ATTRIBUTE,
  SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE,
  SIDEBAR_TREE_MENU_ATTRIBUTE,
  SIDEBAR_TREE_NODE_ATTRIBUTE,
  SIDEBAR_TREE_PATH_ATTRIBUTE,
  SIDEBAR_TREE_SUMMARY_ATTRIBUTE,
  SIDEBAR_TREE_TOGGLE_ATTRIBUTE,
  SIDEBAR_TREE_TONE_ATTRIBUTE,
  SIDEBAR_TREE_VIRTUAL_ATTRIBUTE,
} from "../src/dom.js";
import { PATH_COLOR_VALUES, PATH_DIM_SHARE } from "../src/path-color.js";
import {
  THREAD_LINKS_EVENT,
  createEmptyThreadLinks,
  type ThreadLinksV1,
} from "../src/thread-links.js";
import {
  SIDEBAR_THREAD_TREE_EXPANDED_KEY,
  SIDEBAR_THREAD_TREE_HANDOFF_FOLDS_KEY,
  SIDEBAR_THREAD_TREE_MAX_HANDOFF_FOLDS,
  activate,
  type ExpandedStorage,
  type SidebarThreadTreeOptions,
} from "../src/sidebar-tree.js";
import { normalized, usePseudoPaint } from "./pseudo-paint.js";

it("updates real SSH parent rows when remote delegations arrive, finish, disappear or reconnect", () => {
  const hostId = "remote-ssh-discovered:example";
  const parent = "00000000-0000-4000-8000-000000000001";
  const child = "00000000-0000-4000-8000-000000000002";
  const callbacks = new Map<string, (s: ThreadTreeSnapshot | null) => void>();
  const stop = vi.fn();
  const h = createHarness(
    {},
    {
      watchHostTree(host, cb) {
        callbacks.set(host, cb);
        return stop;
      },
    },
  );
  const list = document.createElement("div");
  document.body.append(list);
  const row = (id: string, host = hostId) => {
    const r = makeListRow(list, id, id, { hostId: host, isLocal: false });
    r.row.element.setAttribute("data-app-action-sidebar-thread-id", "local:" + id);
    r.row.element.setAttribute("data-app-action-sidebar-thread-host-id", host);
    return r;
  };
  const p = row(parent),
    c = row(child),
    other = row(child, "remote-ssh-discovered:other");
  h.setRows([c.row, p.row, other.row]);
  const emit = must(callbacks.get(hostId));
  const tree = (status: "running" | "idle", linked = true) =>
    threadTreeSnapshotSchema.parse({
      revision: 1,
      truncated: false,
      parents: linked ? { [child]: parent } : {},
      nodes: {
        [parent]: makeNode(CODEX, "idle", "Parent"),
        [child]: makeNode(CODEX, status, "Child"),
      },
    });
  const hidden = () => c.item.hasAttribute("data-cx-sidebar-thread-tree-hidden");
  emit(tree("idle", false));
  expect(hidden()).toBe(false);
  c.row.element.setAttribute("aria-busy", "true");
  emit(tree("running"));
  expect(hidden()).toBe(false);
  expect(p.row.element.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`)).not.toBeNull();
  c.row.element.removeAttribute("aria-busy");
  emit(tree("idle"));
  expect(hidden()).toBe(true);
  expect(other.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);
  emit(null);
  expect(hidden()).toBe(false);
  emit(tree("idle"));
  expect(hidden()).toBe(true);
  emit(tree("idle", false));
  expect(hidden()).toBe(false);
  h.setRows([]);
  emit(tree("idle"));
  expect(hidden()).toBe(false);
  expect(stop).toHaveBeenCalledTimes(2);
});
const PI = harnessIdSchema.parse("pi");
const CODEX = harnessIdSchema.parse("codex");

const cleanups: Array<() => void> = [];

function must<T>(value: T | null | undefined, label = "value"): T {
  if (value === null || value === undefined) throw new Error(`Expected ${label} to be defined`);
  return value;
}

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  document.body.replaceChildren();
  document.documentElement.lang = "";
  window.localStorage.removeItem(SIDEBAR_THREAD_TREE_EXPANDED_KEY);
});

/** A subscription to the host's `watchUnread`, as codexhost 0.31.0 and later offer it. */
interface UnreadSubscription {
  host: string;
  ids: string[];
  deliver(snapshot: DesktopThreadUnreadSnapshot): void;
  stopped: boolean;
}

/** Lets a scheduled pass run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function createHarness(
  options: SidebarThreadTreeOptions = {},
  host: {
    omitScopedCapability?: boolean;
    unreadThrows?: boolean;
    watchUnread?: boolean;
    storage?: DesktopExtensionStorageApi;
    onHarnessChange?: DesktopExtensionApiV1["harnesses"]["onChange"];
    watchHostTree?: DesktopExtensionApiV1["threads"]["watchHostTree"];
  } = {},
) {
  const abort = new AbortController();
  const teardowns = new Set<() => void>();
  const mounted = new Set<Element>();
  const marks = new Map<Element, Set<string>>();
  let onRows: ((rows: readonly DesktopSidebarRow[]) => void) | undefined;
  let onTree: ((snapshot: ThreadTreeSnapshot) => void) | undefined;
  const openThread = vi.fn(async (_threadId: string): Promise<void> => undefined);
  const unreadSubscriptions: UnreadSubscription[] = [];

  const api: DesktopExtensionApiV1 = {
    id: "sidebar-thread-tree",
    apiVersion: 1,
    ...(host.watchHostTree && !host.omitScopedCapability
      ? { capabilities: { hostScopedThreads: true as const } }
      : {}),
    signal: abort.signal,
    sidebar: {
      observeRows(cb) {
        onRows = cb;
        return () => {
          onRows = undefined;
        };
      },
    },
    threads: {
      ...(host.watchHostTree ? { watchHostTree: host.watchHostTree } : {}),
      watchTree(cb) {
        onTree = cb;
        return () => {
          onTree = undefined;
        };
      },
      ...(host.watchUnread
        ? {
            watchUnread(
              threadIds: readonly string[],
              cb: (s: DesktopThreadUnreadSnapshot) => void,
              options?: { hostId?: string },
            ) {
              if (host.unreadThrows) throw new Error("optional unread unavailable");
              let last: DesktopThreadUnreadSnapshot | undefined;
              const subscription: UnreadSubscription = {
                ids: [...threadIds],
                host: options?.hostId ?? "local",
                deliver(values) {
                  if (
                    subscription.stopped ||
                    (last && threadIds.every((id) => last?.[id] === values[id]))
                  )
                    return;
                  last = values;
                  cb(values);
                },
                stopped: false,
              };
              unreadSubscriptions.push(subscription);
              // codexhost reports every Thread as unknown at once, then the native state.
              subscription.deliver(
                Object.freeze(Object.fromEntries(threadIds.map((id) => [id, null]))),
              );
              return () => {
                subscription.stopped = true;
              };
            },
          }
        : {}),
    },
    navigate: { openThread },
    harnesses: {
      ...(host.onHarnessChange ? { onChange: host.onHarnessChange } : {}),
      describe(harnessId) {
        if (harnessId === "pi") return { name: "Pi", icon: "data:image/svg+xml,<svg/>" };
        if (harnessId === "codex") return { name: "Codex" };
        return undefined;
      },
    },
    dom: {
      mount(node, parent, position = "append") {
        mounted.add(node);
        parent[position](node);
      },
      mark(target, name) {
        const attr = `data-cx-${api.id}-${name}`;
        target.setAttribute(attr, "");
        let set = marks.get(target);
        if (!set) marks.set(target, (set = new Set()));
        set.add(attr);
      },
      unmark(target, name) {
        const attr = `data-cx-${api.id}-${name}`;
        target.removeAttribute(attr);
        marks.get(target)?.delete(attr);
      },
    },
    track(teardown) {
      teardowns.add(teardown);
    },
    // Desktop also hands its scripts the extension's settings; older hosts do not.
    ...(host.storage ? { storage: host.storage } : {}),
  };

  const stopActivate = activate(api, { storage: null, ...options });

  const dispose = () => {
    stopActivate();
    abort.abort();
    for (const fn of teardowns) fn();
    teardowns.clear();
    for (const node of mounted) node.remove();
    mounted.clear();
    for (const [el, attrs] of marks) {
      for (const attr of attrs) el.removeAttribute(attr);
    }
    marks.clear();
  };
  cleanups.push(dispose);

  return {
    api,
    openThread,
    dispose,
    unreadSubscriptions,
    /** Reports Desktop's unread state to the latest subscription; Threads left out are unknown. */
    pushUnread(values: Record<string, boolean | null>, subscription = unreadSubscriptions.at(-1)) {
      const target = must(subscription, "unread subscription");
      if (target.stopped) return;
      target.deliver(
        Object.freeze({
          ...Object.fromEntries(target.ids.map((id) => [id, null])),
          ...values,
        }),
      );
    },
    setRows(rows: readonly DesktopSidebarRow[]) {
      onRows?.(rows);
    },
    setTree(tree: {
      revision: number;
      truncated: boolean;
      parents: Record<string, string>;
      /** BytePioneer-AI/codex-host#1477 and later: when each delegation was made, by child. */
      delegations?: Record<string, { createdAtMs: number }>;
      /** codexhost 0.29.0 and later: by target Thread. */
      handoffs?: Record<string, { sourceThreadId: string; createdAtMs: number }>;
      nodes: Record<string, ThreadTreeNode>;
    }) {
      onTree?.(threadTreeSnapshotSchema.parse(tree));
    },
    /**
     * Delivers a tree whose `delegations` the contract does not allow, as an older or a faulty
     * host might send them. The rest is checked as `setTree` checks it; `delegations` is passed on
     * as it is, so the extension's own checks of each entry are what the test sees.
     */
    setTreeWithUncheckedDelegations(
      tree: z.input<typeof threadTreeSnapshotSchema>,
      delegations: unknown,
    ) {
      const snapshot = { ...threadTreeSnapshotSchema.parse(tree), delegations };
      // What the contract does not allow has no type in it; the extension reads it as unknown.
      onTree?.(snapshot as unknown as ThreadTreeSnapshot);
    },
  };
}

function makeListRow(
  list: HTMLElement,
  threadId: string,
  titleText: string,
  options: { hostId?: string; isLocal?: boolean; agentIcon?: string } = {},
): { item: HTMLElement; row: DesktopSidebarRow; trigger: HTMLElement; icon: HTMLElement } {
  const item = document.createElement("div");
  item.setAttribute("role", "listitem");

  const rowElement = document.createElement("div");
  rowElement.setAttribute("role", "button");
  rowElement.setAttribute("data-app-action-sidebar-thread-row", "");
  rowElement.setAttribute("data-app-action-sidebar-thread-title", titleText);

  const trigger = document.createElement("div");
  trigger.setAttribute("data-thread-title-trigger", "");
  trigger.style.display = "flex";
  trigger.style.alignItems = "center";

  const icon = document.createElement("span");
  icon.setAttribute("data-codexhost-sidebar-agent-icon", options.agentIcon ?? "pi");
  const img = document.createElement("img");
  img.src = "data:image/png;base64,AA==";
  icon.append(img);

  const title = document.createElement("span");
  title.setAttribute("data-thread-title", "");
  title.textContent = titleText;

  trigger.append(icon, title);
  rowElement.append(trigger);
  item.append(rowElement);
  list.append(item);

  return {
    item,
    trigger,
    icon,
    row: {
      element: rowElement,
      hostId: options.hostId ?? "local",
      isLocal: options.isLocal ?? true,
      threadId,
      draftId: null,
      isConnected: () => rowElement.isConnected,
    },
  };
}

function makeNode(
  harnessId: ThreadTreeNode["harnessId"],
  status: ThreadTreeNode["status"],
  title: string,
): ThreadTreeNode {
  return { harnessId, status, title, archived: false };
}

describe("sidebar-thread-tree DOM behavior", () => {
  it("renders PR #947 native root chrome, hides children via api.dom.mark, and navigates via api.navigate.openThread", () => {
    document.documentElement.lang = "zh-CN";
    const harness = createHarness();
    const scroll = document.createElement("div");
    scroll.setAttribute("data-app-action-sidebar-scroll", "");
    const list = document.createElement("div");
    scroll.append(list);
    document.body.append(scroll);

    const parent = makeListRow(list, "parent", "梳理侧栏会话交互", { agentIcon: "codex" });
    const childWait = makeListRow(list, "child-wait", "确认规则");
    const childRun = makeListRow(list, "child-run", "核对状态");
    const childUnknown = makeListRow(list, "child-unknown", "未知状态");
    const childIdle = makeListRow(list, "child-idle", "整理术语");

    harness.setRows([parent.row, childWait.row, childRun.row, childUnknown.row, childIdle.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: {
        "child-wait": "parent",
        "child-run": "parent",
        "child-unknown": "parent",
        "child-idle": "parent",
      },
      nodes: {
        parent: makeNode(CODEX, "idle", "梳理侧栏会话交互"),
        "child-wait": makeNode(PI, "waiting", "确认规则"),
        "child-run": makeNode(CODEX, "running", "核对状态"),
        "child-unknown": makeNode(PI, "unknown", "未知状态"),
        "child-idle": makeNode(PI, "idle", "整理术语"),
      },
    });

    // Native children are hidden strictly via host-managed markers, never inline style.
    expect(childWait.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(true);
    expect(childWait.item.getAttribute("style")).toBeNull();
    expect(parent.item.hasAttribute("data-cx-sidebar-thread-tree-root-collapsed")).toBe(true);

    // Native root places .cxh-tree-toggle right before the Agent icon without touching icon attrs.
    const toggle = parent.row.element.querySelector<HTMLButtonElement>(
      `[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`,
    );
    expect(toggle).not.toBeNull();
    expect(toggle?.nextElementSibling).toBe(parent.icon);
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(parent.icon.getAttribute("style")).toBeNull();

    // Collapsed state renders PR #947 summary line + expand button, and no children group yet.
    const summaryLine = parent.item.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_SUMMARY_ATTRIBUTE}="parent"]`,
    );
    const summaryButton = summaryLine?.querySelector<HTMLButtonElement>(
      `[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="parent"]`,
    );
    // The summary's text sits next to its expand button, which reads it out.
    expect(summaryButton?.closest(".cxh-tree-summary")?.textContent).toBe(
      "1 待处理 · 1 运行中 · 共 4 个",
    );
    expect(parent.item.querySelector(`[${SIDEBAR_TREE_CHILDREN_ATTRIBUTE}]`)).toBeNull();

    // Clicking the summary line outside the summary button opens the parent via api.navigate.openThread.
    must(summaryLine, "summary line").click();
    expect(harness.openThread).toHaveBeenCalledWith("parent");

    // Clicking the toggle expands without bubbling to the native row.
    const rowClicks: string[] = [];
    parent.row.element.addEventListener("click", () => rowClicks.push("click"));
    must(toggle, "tree toggle").click();
    expect(rowClicks).toEqual([]);

    // Expanded state marks root-expanded, removes summary line, and mounts guided children.
    expect(parent.item.hasAttribute("data-cx-sidebar-thread-tree-root-expanded")).toBe(true);
    expect(parent.item.hasAttribute("data-cx-sidebar-thread-tree-root-collapsed")).toBe(false);
    expect(parent.item.querySelector(`[${SIDEBAR_TREE_SUMMARY_ATTRIBUTE}]`)).toBeNull();
    const childrenGroup = parent.item.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_CHILDREN_ATTRIBUTE}="parent"]`,
    );
    expect(childrenGroup?.hasAttribute("data-guide")).toBe(true);

    const waitRow = parent.item.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_NODE_ATTRIBUTE}="child-wait"]`,
    );
    const runRow = parent.item.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_NODE_ATTRIBUTE}="child-run"]`,
    );
    const unknownRow = parent.item.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_NODE_ATTRIBUTE}="child-unknown"]`,
    );
    const idleRow = parent.item.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_NODE_ATTRIBUTE}="child-idle"]`,
    );

    expect(waitRow?.querySelector('.cxh-tree-status[data-status="pending"]')).not.toBeNull();
    expect(runRow?.querySelector('.cxh-tree-status[data-status="running"] > svg')).not.toBeNull();
    expect(unknownRow?.querySelector('.cxh-tree-status[data-status="unknown"]')).not.toBeNull();
    expect(idleRow?.querySelector(".cxh-tree-status")).toBeNull();

    // Clicking a child row calls api.navigate.openThread.
    must(waitRow, "wait child row").click();
    expect(harness.openThread).toHaveBeenCalledWith("child-wait");

    // Keyboard Enter on a child row also navigates.
    must(runRow, "run child row").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(harness.openThread).toHaveBeenCalledWith("child-run");

    // Disposing restores all marks and removes all extension nodes.
    harness.dispose();
    expect(childWait.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);
    expect(parent.item.hasAttribute("data-cx-sidebar-thread-tree-root-expanded")).toBe(false);
    expect(parent.item.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`)).toBeNull();
    expect(parent.item.querySelector(`[${SIDEBAR_TREE_CHILDREN_ATTRIBUTE}]`)).toBeNull();
  });

  it("renders virtual root with anchor mark when child precedes parent, and moves focus on summary expand", () => {
    document.documentElement.lang = "en";
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);

    const child = makeListRow(list, "child-1", "Child task");
    const parent = makeListRow(list, "parent", "Parent task");

    harness.setRows([child.row, parent.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { "child-1": "parent" },
      nodes: {
        parent: makeNode(PI, "idle", "Parent task"),
        "child-1": makeNode(PI, "running", "Child task"),
      },
    });

    expect(child.item.hasAttribute("data-cx-sidebar-thread-tree-anchor")).toBe(true);
    expect(child.row.element.getAttribute("style")).toBeNull();
    expect(parent.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(true);

    const virtual = child.item.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_VIRTUAL_ATTRIBUTE}="parent"]`,
    );
    expect(virtual).not.toBeNull();
    const summaryBtn = virtual?.querySelector<HTMLButtonElement>(
      `[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="parent"]`,
    );
    expect(summaryBtn?.closest(".cxh-tree-summary")?.textContent).toBe("1 running · 1 total");

    // Focusing summary button then clicking moves focus to the root toggle after expand.
    const requiredSummaryBtn = must(summaryBtn, "summary button");
    requiredSummaryBtn.focus();
    requiredSummaryBtn.click();
    expect(virtual?.querySelector(`[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}]`)).toBeNull();
    const rootToggle = virtual?.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`,
    );
    expect(document.activeElement).toBe(rootToggle);
    expect(virtual?.querySelector(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="child-1"]`)).not.toBeNull();
  });

  it("auto-expands ancestors for the currently open Thread and marks it aria-current=page", () => {
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);

    const portal = document.createElement("div");
    portal.setAttribute("data-above-composer-conversation-id", "grandchild");
    document.body.append(portal);

    const parent = makeListRow(list, "parent", "Parent");
    const child = makeListRow(list, "child", "Child");
    const grandchild = makeListRow(list, "grandchild", "Grandchild");

    harness.setRows([parent.row, child.row, grandchild.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { child: "parent", grandchild: "child" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        child: makeNode(PI, "idle", "Child"),
        grandchild: makeNode(PI, "running", "Grandchild"),
      },
    });

    const activeRow = parent.item.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_NODE_ATTRIBUTE}="grandchild"]`,
    );
    expect(activeRow?.getAttribute("aria-current")).toBe("page");

    // User can still collapse the parent afterwards without auto-expand overriding it.
    must(
      parent.row.element.querySelector<HTMLButtonElement>(
        `[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`,
      ),
      "parent tree toggle",
    ).click();
    expect(parent.item.hasAttribute("data-cx-sidebar-thread-tree-root-collapsed")).toBe(true);
  });

  it("marks the guides on the way from the open Thread up to its tree's root, and only those", async () => {
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", "b2");
    document.body.append(composer);
    const parent = makeListRow(list, "parent", "Parent");
    harness.setRows([parent.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { a1: "parent", a2: "parent", a3: "parent", b1: "a3", b2: "a3" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        a1: makeNode(PI, "idle", "A1"),
        a2: makeNode(PI, "waiting", "A2"),
        a3: makeNode(PI, "running", "A3"),
        b1: makeNode(PI, "idle", "B1"),
        b2: makeNode(PI, "running", "B2"),
      },
    });

    const branchOf = (id: string) =>
      must(
        parent.item
          .querySelector(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${id}"]`)
          ?.closest<HTMLElement>(".cxh-tree-branch"),
        `${id} branch`,
      );
    /** Each group's and branch's place on the way, in display order. */
    const way = () => {
      const top = must(
        parent.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_CHILDREN_ATTRIBUTE}="parent"]`),
        "children of the root",
      );
      const below = must(branchOf("a3").querySelector<HTMLElement>(".cxh-tree-children"), "a3's");
      return {
        groups: [top, below].map((group) => group.getAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE)),
        branches: ["a1", "a2", "a3", "b1", "b2"].map((id) =>
          branchOf(id).getAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE),
        ),
      };
    };
    const open = async (threadId: string) => {
      composer.setAttribute("data-above-composer-conversation-id", threadId);
      await new Promise((resolve) => setTimeout(resolve, 20));
    };

    // The way runs down past a1 and a2, turns into a3, then down past b1 and into b2.
    expect(way()).toEqual({
      groups: ["", ""],
      branches: ["pass", "pass", "turn", "pass", "turn"],
    });

    // Opening a2 leaves its sibling below and a3's children off the way.
    await open("a2");
    expect(way()).toEqual({
      groups: ["", null],
      branches: ["pass", "turn", null, null, null],
    });

    // The root itself, or a Thread outside the tree, has no way to draw.
    for (const threadId of ["parent", "elsewhere"]) {
      await open(threadId);
      expect(way()).toEqual({
        groups: [null, null],
        branches: [null, null, null, null, null],
      });
    }
  });

  it("marks the way inside a tree drawn in place of a member's row", async () => {
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", "second");
    document.body.append(composer);
    const first = makeListRow(list, "first", "First child");
    const parent = makeListRow(list, "parent", "Parent");
    harness.setRows([first.row, parent.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { first: "parent", second: "parent" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        first: makeNode(PI, "idle", "First child"),
        second: makeNode(PI, "idle", "Second child"),
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const drawn = must(
      first.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_VIRTUAL_ATTRIBUTE}="parent"]`),
      "tree drawn in place of the first child's row",
    );
    const group = must(drawn.querySelector<HTMLElement>(".cxh-tree-children"), "children");
    expect(group.getAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE)).toBe("");
    expect(
      [...group.children].map((branch) => branch.getAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE)),
    ).toEqual(["pass", "turn"]);
  });

  it("leaves remote rows, shared listitems, and nodes omitted from truncated snapshots untouched", () => {
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);

    const remoteParent = makeListRow(list, "parent", "Remote parent", {
      hostId: "remote-1",
      isLocal: false,
    });
    const localParent = makeListRow(list, "parent", "Local parent");
    const localChild = makeListRow(list, "child", "Local child");
    const omittedRow = makeListRow(list, "omitted", "Omitted in truncated snapshot");

    harness.setRows([remoteParent.row, localParent.row, localChild.row, omittedRow.row]);
    harness.setTree({
      revision: 1,
      truncated: true,
      parents: { child: "parent" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Local parent"),
        child: makeNode(PI, "idle", "Local child"),
      },
    });

    expect(remoteParent.item.hasAttribute("data-cx-sidebar-thread-tree-root-collapsed")).toBe(
      false,
    );
    expect(remoteParent.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);
    expect(localParent.item.hasAttribute("data-cx-sidebar-thread-tree-root-collapsed")).toBe(true);
    expect(localChild.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(true);
    expect(omittedRow.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);
  });

  it("checks a plain list's layout once per pass and rechecks after a native change", () => {
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);
    const rows = ["first", "second", "third"].map((id) => makeListRow(list, id, id).row);
    const measure = vi.spyOn(list, "getClientRects");
    harness.setTree({ revision: 1, truncated: false, parents: {}, nodes: {} });
    harness.setRows(rows);
    expect(measure).toHaveBeenCalledTimes(1);
    harness.setRows(rows.slice(1));
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it.each([
    SIDEBAR_TREE_SUMMARY_ATTRIBUTE,
    SIDEBAR_TREE_CHILDREN_ATTRIBUTE,
    SIDEBAR_TREE_VIRTUAL_ATTRIBUTE,
  ])("removes a leftover %s container even when the row has no tree marks", (attribute) => {
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);
    const { item, row } = makeListRow(list, "plain", "Plain");
    const leftover = document.createElement("div");
    leftover.setAttribute(attribute, "");
    item.append(leftover);

    harness.setRows([row]);
    harness.setTree({ revision: 1, truncated: false, parents: {}, nodes: {} });

    expect(leftover.isConnected).toBe(false);
    expect(row.element.isConnected).toBe(true);
  });

  it("places the toggle before an Agent icon that sits outside the title trigger", () => {
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);

    const parent = makeListRow(list, "parent", "Parent");
    const child = makeListRow(list, "child-1", "Child");
    const spacer = document.createElement("div");
    parent.row.element.insertBefore(spacer, parent.trigger);
    parent.row.element.insertBefore(parent.icon, parent.trigger);

    harness.setRows([parent.row, child.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { "child-1": "parent" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        "child-1": makeNode(PI, "idle", "Child"),
      },
    });

    const toggle = parent.row.element.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`);
    expect(toggle?.previousElementSibling).toBe(spacer);
    expect(toggle?.nextElementSibling).toBe(parent.icon);
    expect(parent.icon.nextElementSibling).toBe(parent.trigger);
  });

  it("keeps toggle aligned when the native Agent icon is replaced in place", async () => {
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);

    const parent = makeListRow(list, "parent", "Parent");
    const child = makeListRow(list, "child-1", "Child");

    harness.setRows([parent.row, child.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { "child-1": "parent" },
      nodes: {
        parent: makeNode(PI, "idle", "Parent"),
        "child-1": makeNode(PI, "idle", "Child"),
      },
    });

    const toggle = parent.row.element.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`);
    expect(toggle?.nextElementSibling).toBe(parent.icon);

    const replacement = document.createElement("span");
    replacement.setAttribute("data-codexhost-sidebar-agent-icon", "codex");
    parent.icon.replaceWith(replacement);

    await new Promise((resolve) => setTimeout(resolve, 20));

    const updatedToggle = parent.row.element.querySelector(
      `[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`,
    );
    expect(updatedToggle).not.toBeNull();
    expect(updatedToggle?.nextElementSibling).toBe(replacement);
  });
  /** A parent with one delegated child, expanded so the child is a row codexhost draws. */
  function expandedChild(options: { childMounted?: boolean; childActive?: boolean } = {}) {
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);
    const parent = makeListRow(list, "parent", "Parent");
    const child = makeListRow(list, "child-1", "Child");
    const pressed: string[] = [];
    const holder = document.createElement("div");
    for (const label of ["Pin chat", "Archive chat"]) {
      const button = document.createElement("button");
      button.setAttribute("aria-label", label);
      button.innerHTML = '<svg viewBox="0 0 16 16"><path d="M2 2h12"/></svg>';
      button.addEventListener("click", () => pressed.push(label));
      holder.append(button);
    }
    const main = document.createElement("button");
    main.setAttribute("data-interactive-row-button", "");
    main.setAttribute("aria-label", "Child");
    main.innerHTML = '<svg viewBox="0 0 16 16"></svg>';
    child.row.element.append(main, holder);
    if (options.childActive)
      child.row.element.setAttribute("data-app-action-sidebar-thread-active", "true");
    harness.setRows(options.childMounted === false ? [parent.row] : [parent.row, child.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { "child-1": "parent" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        "child-1": makeNode(PI, "running", "Child"),
      },
    });
    if (!options.childActive)
      must(
        parent.row.element.querySelector<HTMLElement>(
          `[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`,
        ),
        "tree toggle",
      ).click();
    const drawn = must(
      parent.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="child-1"]`),
      "drawn child row",
    );
    return { harness, parent, child, drawn, pressed };
  }

  it("offers a drawn row its Thread's own pin and archive, pressing Desktop's buttons", () => {
    const { harness, drawn, pressed } = expandedChild();
    expect(drawn.querySelector(`.${SIDEBAR_TREE_ACTIONS_CLASS}`)).toBeNull();

    drawn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    const mirrored = [
      ...drawn.querySelectorAll<HTMLButtonElement>(`[${SIDEBAR_TREE_ACTION_ATTRIBUTE}]`),
    ];
    expect(mirrored.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Pin chat",
      "Archive chat",
    ]);
    expect(mirrored.every((button) => button.querySelector("svg") !== null)).toBe(true);

    must(mirrored[1], "archive").click();
    expect(pressed).toEqual(["Archive chat"]);
    expect(harness.openThread).not.toHaveBeenCalled();
  });

  it("opens Desktop's own menu of the drawn row's Thread, at the pointer", () => {
    const { parent, child, drawn } = expandedChild();
    const menus: { target: EventTarget | null; x: number; y: number }[] = [];
    child.row.element.addEventListener("contextmenu", (event) =>
      menus.push({ target: event.target, x: event.clientX, y: event.clientY }),
    );
    const elsewhere: string[] = [];
    parent.row.element.addEventListener("contextmenu", () => elsewhere.push("parent row"));
    parent.item.addEventListener("contextmenu", () => elsewhere.push("parent item"));

    const press = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 340,
      button: 2,
    });
    must(drawn.querySelector(".cxh-tree-title"), "drawn title").dispatchEvent(press);

    expect(press.defaultPrevented).toBe(true);
    expect(menus).toEqual([{ target: child.row.element, x: 120, y: 340 }]);
    expect(elsewhere).toEqual([]);
  });

  /**
   * Desktop's main view: the Composer names the open Thread, and the header toolbar has the
   * button that opens that Thread's own menu.
   */
  function mainView(openThreadId: string) {
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", openThreadId);
    const toolbar = document.createElement("div");
    toolbar.setAttribute("data-app-shell-header-toolbar", "true");
    const trigger = document.createElement("button");
    trigger.setAttribute("aria-label", "Chat actions");
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    toolbar.append(trigger);
    document.body.append(toolbar, composer);
    const keys: { key: string; openThread: string | null }[] = [];
    trigger.addEventListener("keydown", (event) =>
      keys.push({
        key: event.key,
        openThread: composer.getAttribute("data-above-composer-conversation-id"),
      }),
    );
    return { composer, trigger, keys };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 250));

  it("offers Desktop's own menu for a Thread whose Desktop row is not mounted", async () => {
    const { harness, drawn } = expandedChild({ childMounted: false });
    const view = mainView("parent");
    harness.openThread.mockImplementation(async (threadId) => {
      view.composer.setAttribute("data-above-composer-conversation-id", threadId);
    });

    drawn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    const buttons = [
      ...drawn.querySelectorAll<HTMLButtonElement>(`.${SIDEBAR_TREE_ACTIONS_CLASS} button`),
    ];
    expect(buttons).toHaveLength(1);
    const menu = must(buttons[0], "menu button");
    expect(menu.hasAttribute(SIDEBAR_TREE_MENU_ATTRIBUTE)).toBe(true);
    expect(menu.getAttribute("aria-label")).toBe("Chat actions");
    expect(menu.querySelector("svg")).not.toBeNull();

    menu.click();
    expect(harness.openThread).toHaveBeenCalledWith("child-1");
    await settle();
    // The menu opens only once the main view shows the Thread it is for.
    expect(view.keys).toEqual([{ key: "ArrowDown", openThread: "child-1" }]);
    expect(document.activeElement).toBe(view.trigger);
  });

  it("opens Desktop's own menu on a right-click of a Thread without a Desktop row", async () => {
    const { harness, drawn } = expandedChild({ childMounted: false });
    const view = mainView("child-1");

    const press = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    must(drawn.querySelector(".cxh-tree-title"), "drawn title").dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    await settle();
    // The Thread is already open, so it is not opened again.
    expect(harness.openThread).not.toHaveBeenCalled();
    expect(view.keys).toEqual([{ key: "ArrowDown", openThread: "child-1" }]);
  });

  it("finds the open Thread by its Composer's place when Desktop hides the empty portal", async () => {
    const { harness, drawn, parent } = expandedChild({ childMounted: false });
    // Desktop keeps the Composer of an earlier view, hidden further up, next to the open one.
    const earlier = mainView("parent");
    earlier.trigger.closest("[data-app-shell-header-toolbar]")?.remove();
    const shownView = mainView("child-1");
    const place = document.createElement("div");
    shownView.composer.replaceWith(place);
    place.append(shownView.composer);
    Object.defineProperty(place, "getClientRects", { value: () => [new DOMRect(0, 0, 600, 40)] });

    drawn.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await settle();
    expect(harness.openThread).not.toHaveBeenCalled();
    expect(shownView.keys).toEqual([{ key: "ArrowDown", openThread: "child-1" }]);
    // The open Thread's drawn row is marked as the open one, as Desktop marks its own rows.
    const row = parent.item.querySelector(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="child-1"]`);
    expect(row?.getAttribute("aria-current")).toBe("page");
  });

  it("uses the active page's Composer and header when a background page still has layout", async () => {
    const { harness, drawn } = expandedChild({ childMounted: false });
    const page = (id: string, active: boolean) => {
      const view = mainView(id);
      const shell = document.createElement("section");
      shell.setAttribute("data-app-shell-active-page", String(active));
      shell.append(must(view.trigger.parentElement), view.composer);
      document.body.append(shell);
      for (const element of [view.composer, view.trigger]) {
        Object.defineProperty(element, "getClientRects", {
          value: () => [new DOMRect(0, 0, 100, 32)],
        });
      }
      return { shell, ...view };
    };
    const background = page("parent", false);
    const current = page("child-1", true);
    const press = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    must(drawn.querySelector(".cxh-tree-title")).dispatchEvent(press);
    await settle();
    expect(harness.openThread).not.toHaveBeenCalled();
    expect(current.keys).toEqual([{ key: "ArrowDown", openThread: "child-1" }]);
    expect(background.keys).toEqual([]);
  });

  it("never opens the menu while the main view shows another Thread", async () => {
    const { harness, drawn } = expandedChild({ childMounted: false });
    const view = mainView("parent");
    // Opening fails to show the Thread, as when Desktop cannot open it.
    harness.openThread.mockImplementation(async () => undefined);

    drawn.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await settle();
    expect(harness.openThread).toHaveBeenCalledWith("child-1");
    expect(view.keys).toEqual([]);
  });

  it("keeps Desktop's row menu for a Thread whose Desktop row is mounted", async () => {
    const { harness, child, drawn } = expandedChild();
    const view = mainView("parent");
    const menus: EventTarget[] = [];
    child.row.element.addEventListener("contextmenu", (event) => {
      if (event.target) menus.push(event.target);
    });

    drawn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(drawn.querySelector(`[${SIDEBAR_TREE_MENU_ATTRIBUTE}]`)).toBeNull();
    expect(drawn.querySelectorAll(`[${SIDEBAR_TREE_ACTION_ATTRIBUTE}]`)).toHaveLength(2);
    drawn.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await settle();
    expect(menus).toEqual([child.row.element]);
    expect(harness.openThread).not.toHaveBeenCalled();
    expect(view.keys).toEqual([]);
  });

  it("renames the open Thread on a title double-click, as its Desktop row does", () => {
    const { child, drawn } = expandedChild({ childActive: true });
    expect(drawn.getAttribute("aria-current")).toBe("page");
    const renames: EventTarget[] = [];
    const nativeTitle = must(
      child.row.element.querySelector("[data-thread-title]"),
      "native title",
    );
    child.row.element.addEventListener("dblclick", (event) => {
      if (event.target) renames.push(event.target);
    });

    must(drawn.querySelector(".cxh-tree-title"), "drawn title").dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }),
    );
    expect(renames).toEqual([nativeTitle]);
  });
  it("leaves out a delegated Thread that no longer exists, not one that is unread or elsewhere", () => {
    const harness = createHarness();
    const list = document.createElement("div");
    document.body.append(list);
    const parent = makeListRow(list, "parent", "Parent");
    const unread = makeListRow(list, "child-unread", "Unread child");
    harness.setRows([parent.row, unread.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: {
        "child-deleted": "parent",
        grandchild: "child-deleted",
        "child-elsewhere": "parent",
        "child-unread": "parent",
      },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        // Deleted: the Host still lists it, unreadable, with no title and no Desktop row.
        "child-deleted": { harnessId: CODEX, status: "unknown", archived: false },
        grandchild: makeNode(CODEX, "idle", "Below the deleted one"),
        // In another project: no Desktop row in this list, but the Host knows its title.
        "child-elsewhere": makeNode(PI, "unknown", "Child in another project"),
        // Not read by the Host yet, but Desktop has its row.
        "child-unread": { harnessId: CODEX, status: "unknown", archived: false },
      },
    });

    const summary = parent.item
      .querySelector(`[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="parent"]`)
      ?.closest(".cxh-tree-summary");
    expect(summary?.textContent).toBe("2 child sessions");
    must(
      parent.row.element.querySelector<HTMLElement>(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`),
      "tree toggle",
    ).click();
    const shown = [...parent.item.querySelectorAll(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)].map((row) =>
      row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
    );
    expect(shown.sort()).toEqual(["child-elsewhere", "child-unread"]);
  });
});

describe("the Agent icon of an expanded parent", () => {
  /** desktop.css in this document, as on a computer with a mouse: jsdom matches no media feature. */
  async function useDesktopCss(): Promise<void> {
    // This file runs in jsdom, whose URL Node's fs does not take, so both come from Node.
    const { readFileSync } = await vi.importActual<{
      readFileSync(path: URL, encoding: "utf8"): string;
    }>("node:fs");
    const { URL: NodeURL } = await vi.importActual<{ URL: typeof URL }>("node:url");
    const style = document.createElement("style");
    style.textContent = readFileSync(
      new NodeURL("../src/desktop.css", import.meta.url),
      "utf8",
    ).replaceAll("@media (hover: hover) and (pointer: fine)", "@media all");
    document.head.append(style);
    cleanups.push(() => style.remove());
  }

  /** What a parent's icon place shows: its Agent icon or the arrow, one at a time. */
  function shown(toggle: HTMLElement): "icon" | "arrow" {
    const arrow = must(toggle.querySelector(".cxh-tree-chevron"), "arrow");
    // The toggle of a native row lies over Desktop's own icon, right after it.
    const icon = must(
      toggle.classList.contains("cxh-tree-toggle")
        ? toggle.nextElementSibling
        : toggle.querySelector(":scope > :not(.cxh-tree-chevron)"),
      "Agent icon",
    );
    const arrowShown = getComputedStyle(arrow).display !== "none";
    expect(getComputedStyle(icon).visibility === "hidden").toBe(arrowShown);
    return arrowShown ? "arrow" : "icon";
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
  }

  /** A native root that delegated `child` and `nested`, and `nested`, a row codexhost draws, one more. */
  async function parents(expanded: readonly string[]) {
    await useDesktopCss();
    const harness = createHarness({
      storage: { getItem: () => JSON.stringify(expanded), setItem: () => undefined },
    });
    const list = document.createElement("div");
    document.body.append(list);
    const parent = makeListRow(list, "parent", "Parent", { agentIcon: "codex" });
    const rows = ["child", "nested", "grandchild"].map((threadId) =>
      makeListRow(list, threadId, threadId),
    );
    harness.setRows([parent.row, ...rows.map(({ row }) => row)]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { child: "parent", nested: "parent", grandchild: "nested" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        child: makeNode(PI, "idle", "Child"),
        nested: makeNode(PI, "running", "Nested"),
        grandchild: makeNode(PI, "running", "Grandchild"),
      },
    });
    return (threadId: string) =>
      must(
        parent.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`),
        `${threadId} toggle`,
      );
  }

  it("shows the icon of an expanded parent, and its arrow only under the pointer or keyboard focus", async () => {
    const toggleOf = await parents(["parent", "nested"]);
    const native = toggleOf("parent");
    const drawn = toggleOf("nested");
    expect(native.classList.contains("cxh-tree-toggle")).toBe(true);
    expect(drawn.classList.contains("cxh-tree-identity")).toBe(true);

    for (const toggle of [native, drawn]) {
      expect(shown(toggle)).toBe("icon");
      pointAt(toggle);
      expect(shown(toggle)).toBe("arrow");
      pointAt(document.body, "mouseout");
      expect(shown(toggle)).toBe("icon");
      tabTo(toggle);
      expect(toggle.matches(":focus-visible")).toBe(true);
      expect(shown(toggle)).toBe("arrow");
      toggle.blur();
      expect(shown(toggle)).toBe("icon");
    }
    // What assistive technology reads is unchanged.
    expect(native.getAttribute("aria-expanded")).toBe("true");
    expect(native.getAttribute("aria-label")).toBe("Collapse 3 child sessions");
    expect(native.title).toBe("Collapse 3 child sessions");
    expect(drawn.getAttribute("aria-expanded")).toBe("true");
    expect(drawn.getAttribute("aria-label")).toBe("Collapse 1 child sessions");
  });

  it("keeps a collapsed parent as it was: the icon, and the arrow under the pointer or keyboard focus", async () => {
    // The native root collapsed; then expanded with its nested parent collapsed.
    for (const [expanded, threadId] of [
      [[], "parent"],
      [["parent"], "nested"],
    ] as const) {
      const toggle = (await parents(expanded))(threadId);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(shown(toggle)).toBe("icon");
      pointAt(toggle);
      expect(shown(toggle)).toBe("arrow");
      pointAt(document.body, "mouseout");
      tabTo(toggle);
      expect(shown(toggle)).toBe("arrow");
      toggle.blur();
      expect(shown(toggle)).toBe("icon");
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });
});

describe("expanding or collapsing a whole tree with Option", () => {
  /** A parent with a leaf and a child that has two levels below it. */
  function deepTree(remembered: readonly string[] = []) {
    document.documentElement.lang = "en";
    window.localStorage.setItem(SIDEBAR_THREAD_TREE_EXPANDED_KEY, JSON.stringify(remembered));
    const harness = createHarness({ storage: window.localStorage });
    const list = document.createElement("div");
    document.body.append(list);
    const parent = makeListRow(list, "parent", "Parent");
    harness.setRows([parent.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { child: "parent", leaf: "parent", grandchild: "child", great: "grandchild" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        child: makeNode(PI, "idle", "Child"),
        leaf: makeNode(PI, "idle", "Leaf"),
        grandchild: makeNode(PI, "idle", "Grandchild"),
        great: makeNode(PI, "running", "Great"),
      },
    });
    const within = (selector: string, label: string) =>
      must(parent.item.querySelector<HTMLElement>(selector), label);
    return {
      parent,
      /** The Threads the extension remembers as expanded. */
      remembered: (): unknown =>
        JSON.parse(window.localStorage.getItem(SIDEBAR_THREAD_TREE_EXPANDED_KEY) ?? "[]"),
      /** The arrow over the native root row's icon. */
      rootToggle: () => within(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`, "root toggle"),
      /** The arrow of a row codexhost draws. */
      toggleOf: (threadId: string) =>
        within(
          `[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"] [${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`,
          `${threadId} toggle`,
        ),
      summaryOf: (threadId: string) =>
        within(`[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="${threadId}"]`, `${threadId} summary`),
      collapsed: () => parent.item.hasAttribute("data-cx-sidebar-thread-tree-root-collapsed"),
      /** The rows codexhost draws, with whether each is expanded. */
      shown: () =>
        [...parent.item.querySelectorAll(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)].map((row) => [
          row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
          row.getAttribute("aria-expanded"),
        ]),
    };
  }
  const ALL_EXPANDED = [
    ["child", "true"],
    ["grandchild", "true"],
    ["great", null],
    ["leaf", null],
  ];
  const ONE_LEVEL = [
    ["child", "false"],
    ["leaf", null],
  ];

  /** A press of the pointer, with Option held when `alt` is set. */
  const press = (target: Element, alt: boolean) =>
    target.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, altKey: alt }),
    );
  /** The click Enter or Space gives a button: it carries the keys held, but no press count. */
  const pressFromKeyboard = (target: Element, alt: boolean) =>
    target.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0, altKey: alt }),
    );

  it("expands a native root and every level below it on an Option-click of its arrow, and remembers them", () => {
    const tree = deepTree();
    press(tree.rootToggle(), true);
    expect(tree.collapsed()).toBe(false);
    expect(tree.shown()).toEqual(ALL_EXPANDED);
    expect(tree.remembered()).toEqual(["parent", "child", "grandchild"]);
  });

  it("expands every level on an Option-click of a native root's summary", () => {
    const tree = deepTree();
    press(tree.summaryOf("parent"), true);
    expect(tree.shown()).toEqual(ALL_EXPANDED);
    expect(tree.remembered()).toEqual(["parent", "child", "grandchild"]);
  });

  it("collapses a root and every level below it on an Option-click, so expanding it again shows one level", () => {
    const tree = deepTree(["parent", "child", "grandchild"]);
    expect(tree.shown()).toEqual(ALL_EXPANDED);
    press(tree.rootToggle(), true);
    expect(tree.collapsed()).toBe(true);
    expect(tree.remembered()).toEqual([]);

    press(tree.rootToggle(), false);
    expect(tree.shown()).toEqual(ONE_LEVEL);
    // The nested parent shows its summary line again. Its text sits next to the expand button
    // (A3), most urgent first with the count last (A2).
    expect(tree.summaryOf("child").closest(".cxh-tree-summary")?.textContent).toBe(
      "1 running · 2 total",
    );
    expect(tree.remembered()).toEqual(["parent"]);
  });

  it("expands and collapses the whole tree of a drawn parent from its arrow or its summary", () => {
    const tree = deepTree(["parent"]);
    press(tree.toggleOf("child"), true);
    expect(tree.shown()).toEqual(ALL_EXPANDED);
    expect(tree.remembered()).toEqual(["parent", "child", "grandchild"]);

    press(tree.toggleOf("child"), true);
    expect(tree.shown()).toEqual(ONE_LEVEL);
    expect(tree.remembered()).toEqual(["parent"]);

    press(tree.summaryOf("child"), true);
    expect(tree.shown()).toEqual(ALL_EXPANDED);
    expect(tree.remembered()).toEqual(["parent", "child", "grandchild"]);
  });

  it("changes one level for a plain click, and for Enter or Space even with Option held", () => {
    const tree = deepTree();
    pressFromKeyboard(tree.rootToggle(), true);
    expect(tree.shown()).toEqual(ONE_LEVEL);
    pressFromKeyboard(tree.summaryOf("child"), true);
    expect(tree.shown()).toEqual([
      ["child", "true"],
      ["grandchild", "false"],
      ["leaf", null],
    ]);
    press(tree.toggleOf("grandchild"), false);
    expect(tree.shown()).toEqual(ALL_EXPANDED);
    pressFromKeyboard(tree.toggleOf("child"), true);
    expect(tree.shown()).toEqual(ONE_LEVEL);
    // Collapsing one level by hand keeps what is expanded below it.
    expect(tree.remembered()).toEqual(["parent", "grandchild"]);
    press(tree.rootToggle(), false);
    expect(tree.collapsed()).toBe(true);
    expect(tree.remembered()).toEqual(["grandchild"]);
  });
});

describe("context handoffs on Desktop", () => {
  const CLAUDE = harnessIdSchema.parse("claude-code");

  async function settle(): Promise<void> {
    for (let index = 0; index < 4; index += 1) await new Promise((done) => setTimeout(done, 20));
  }

  function sidebar(): HTMLElement {
    const scroll = document.createElement("div");
    scroll.setAttribute("data-app-action-sidebar-scroll", "");
    const list = document.createElement("div");
    scroll.append(list);
    document.body.append(scroll);
    return list;
  }

  /** `claude` continues `codex`, as codexhost reports it in the Thread tree. */
  const HANDOFF = { claude: { sourceThreadId: "codex", createdAtMs: 5 } };

  /** The line under the newest Thread of a chain, which folds its older Threads. */
  const foldIn = (scope: Element, chainKey: string) =>
    must(
      scope.querySelector<HTMLButtonElement>(
        `[${SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE}="${chainKey}"]`,
      ),
      `the line of the chain that started from ${chainKey}`,
    );

  /** The Threads codexhost draws in `scope`, in order. */
  const drawnIn = (scope: Element) =>
    [...scope.querySelectorAll(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)].map((row) =>
      row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
    );

  /**
   * A chain of handoffs whose Threads Desktop lists in the order given, newest first: each Thread
   * continues the one after it, so the newest Thread's row shows the group. `open` is the Thread
   * the main view shows.
   */
  async function chain(
    ids: readonly string[],
    options: {
      statuses?: Record<string, ThreadTreeNode["status"]>;
      unread?: readonly string[];
      storage?: ExpandedStorage;
      open?: string;
      /** Threads below the chain's, by their parent; Desktop lists none of them. */
      below?: Record<string, { parent: string; status?: ThreadTreeNode["status"]; archived?: boolean }>;
    } = {},
  ) {
    const harness = createHarness({ storage: options.storage ?? null }, { watchUnread: true });
    const list = sidebar();
    const rows = ids.map((id) => makeListRow(list, id, `Plan ${id}`, { agentIcon: "codex" }));
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", options.open ?? "elsewhere");
    document.body.append(composer);
    harness.setRows(rows.map(({ row }) => row));
    const below = Object.entries(options.below ?? {});
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: Object.fromEntries(below.map(([id, { parent }]) => [id, parent])),
      handoffs: Object.fromEntries(
        ids.slice(0, -1).map((id, index) => [
          id,
          { sourceThreadId: must(ids[index + 1]), createdAtMs: 100 - index },
        ]),
      ),
      nodes: Object.fromEntries([
        ...ids.map((id) => [id, makeNode(CODEX, options.statuses?.[id] ?? "idle", `Plan ${id}`)]),
        ...below.map(([id, { status, archived }]) => [
          id,
          { ...makeNode(CODEX, status ?? "idle", `Plan ${id}`), archived: archived === true },
        ]),
      ]),
    });
    harness.pushUnread(
      Object.fromEntries(ids.map((id) => [id, options.unread?.includes(id) === true])),
    );
    await settle();
    const item = must(rows[0], "the newest Thread's row").item;
    const chainKey = must(ids.at(-1), "where the chain started");
    return {
      harness,
      item,
      rows,
      fold: () => foldIn(item, chainKey),
      drawn: () => drawnIn(item),
      /** Desktop's main view shows another Thread. */
      async open(threadId: string) {
        composer.setAttribute("data-above-composer-conversation-id", threadId);
        await settle();
      },
    };
  }

  it("keeps the Thread that received context on its row, and folds the older one under a line below it", async () => {
    document.documentElement.lang = "zh-CN";
    const harness = createHarness();
    const list = sidebar();
    const claude = makeListRow(list, "claude", "评估第三方支付 SDK", {
      agentIcon: "claude-code",
    });
    const other = makeListRow(list, "other", "整理支付接入文档", { agentIcon: "claude-code" });
    const codex = makeListRow(list, "codex", "评估第三方支付 SDK", { agentIcon: "codex" });
    harness.setRows([claude.row, other.row, codex.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: {},
      handoffs: HANDOFF,
      nodes: {
        claude: makeNode(CLAUDE, "idle", "评估第三方支付 SDK"),
        codex: makeNode(CODEX, "idle", "评估第三方支付 SDK"),
      },
    });
    await settle();

    const group = must(
      claude.item.querySelector<HTMLElement>("[data-codexhost-sidebar-tree-handoff]"),
      "handoff group",
    );
    // Collapsed at first: the line says how many older Threads it folds, and none is drawn.
    expect(foldIn(group, "codex").textContent).toBe("1 个已转接会话");
    expect(foldIn(group, "codex").getAttribute("aria-expanded")).toBe("false");
    expect(foldIn(group, "codex").getAttribute("aria-label")).toBe(
      "评估第三方支付 SDK，1 个已转接会话，展开",
    );
    expect(drawnIn(group)).toEqual([]);
    expect(codex.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(true);
    expect(other.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);
    expect(claude.row.element.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`)).toBeNull();

    // Expanded, the older Thread follows the line at the newest one's level, set behind it.
    foldIn(group, "codex").click();
    expect(foldIn(group, "codex").textContent).toBe("收起已转接会话");
    expect(foldIn(group, "codex").getAttribute("aria-expanded")).toBe("true");
    expect(foldIn(group, "codex").getAttribute("aria-label")).toBe(
      "评估第三方支付 SDK，1 个已转接会话，收起",
    );
    expect([...group.children].map((child) => child.className)).toEqual([
      "cxh-tree-handoff-fold",
      "cxh-tree-branch",
    ]);
    const moved = must(
      group.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="codex"]`),
      "older row",
    );
    expect(moved.textContent).toContain("评估第三方支付 SDK");
    const branch = must(moved.closest<HTMLElement>(".cxh-tree-branch"), "older branch");
    expect(branch.hasAttribute("data-handed-off")).toBe(true);
    expect(branch.style.getPropertyValue("--cxh-indent")).toBe("0px");
    moved.click();
    expect(harness.openThread).toHaveBeenCalledWith("codex");

    // And folded again.
    foldIn(group, "codex").click();
    expect(drawnIn(group)).toEqual([]);
    expect(foldIn(group, "codex").getAttribute("aria-expanded")).toBe("false");
  });

  it("draws the whole group in place of the older Thread's row when that sorts first", async () => {
    const harness = createHarness();
    const list = sidebar();
    const codex = makeListRow(list, "codex", "Plan the run", { agentIcon: "codex" });
    const claude = makeListRow(list, "claude", "Plan the run", { agentIcon: "claude-code" });
    harness.setRows([codex.row, claude.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: {},
      handoffs: HANDOFF,
      nodes: {
        claude: makeNode(CLAUDE, "idle", "Plan the run"),
        codex: makeNode(CODEX, "idle", "Plan the run"),
      },
    });
    await settle();

    expect(codex.item.hasAttribute("data-cx-sidebar-thread-tree-anchor")).toBe(true);
    expect(claude.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(true);
    const drawn = must(
      codex.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_VIRTUAL_ATTRIBUTE}]`),
      "drawn group",
    );
    const members = () =>
      [...drawn.querySelectorAll<HTMLElement>(":scope > .cxh-tree-branch")].map((branch) => [
        branch
          .querySelector(`:scope > [${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)
          ?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
        branch.hasAttribute("data-handed-off"),
        [...branch.children].map((child) => child.classList[0]),
      ]);
    // The newest Thread first, the line under its row; the older Thread folded.
    expect(members()).toEqual([["claude", false, ["cxh-tree-row", "cxh-tree-handoff-fold"]]]);
    foldIn(drawn, "codex").click();
    expect(members()).toEqual([
      ["claude", false, ["cxh-tree-row", "cxh-tree-handoff-fold"]],
      ["codex", true, ["cxh-tree-row"]],
    ]);
  });

  it("follows a delegation tree of the first Thread and draws a Thread Desktop does not list from the Thread tree", async () => {
    const harness = createHarness();
    const list = sidebar();
    const claude = makeListRow(list, "claude", "New plan", { agentIcon: "claude-code" });
    const child = makeListRow(list, "child", "Sub task", { agentIcon: "codex" });
    harness.setRows([claude.row, child.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { child: "claude" },
      handoffs: HANDOFF,
      nodes: {
        claude: makeNode(CLAUDE, "idle", "New plan"),
        child: makeNode(CODEX, "running", "Sub task"),
        codex: makeNode(CODEX, "running", "Old plan"),
      },
    });
    await settle();

    // The first Thread's own summary comes first, then the line that folds the older Thread.
    const summary = must(
      claude.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_SUMMARY_ATTRIBUTE}="claude"]`),
      "summary line",
    );
    const group = must(
      claude.item.querySelector<HTMLElement>("[data-codexhost-sidebar-tree-handoff]"),
      "handoff group",
    );
    expect(summary.nextElementSibling).toBe(group);
    expect(group.firstElementChild?.className).toBe("cxh-tree-handoff-fold");
    expect(foldIn(group, "codex").textContent).toBe("1 handed-off session · 1 running");
    foldIn(group, "codex").click();
    const drawn = group.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="codex"]`);
    expect(drawn?.textContent).toContain("Old plan");
    expect(drawn?.querySelector('.cxh-tree-status[data-status="running"]')).not.toBeNull();
    // A Thread without a Desktop row opens Desktop's own menu from its "…" button.
    drawn?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(drawn?.querySelector(`[${SIDEBAR_TREE_MENU_ATTRIBUTE}]`)).not.toBeNull();

    harness.dispose();
    expect(claude.item.querySelector("[data-codexhost-sidebar-tree-handoff]")).toBeNull();
    expect(document.querySelector(`[${SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE}]`)).toBeNull();
  });

  it("follows the trees codexhost pushes: none before 0.29.0, a new handoff, then an archived Thread", async () => {
    const harness = createHarness();
    const list = sidebar();
    const claude = makeListRow(list, "claude", "New plan", { agentIcon: "claude-code" });
    const codex = makeListRow(list, "codex", "Old plan", { agentIcon: "codex" });
    harness.setRows([claude.row, codex.row]);
    const nodes = {
      claude: makeNode(CLAUDE, "idle", "New plan"),
      codex: makeNode(CODEX, "idle", "Old plan"),
    };
    const groupOf = () => claude.item.querySelector("[data-codexhost-sidebar-tree-handoff]");

    // A tree from codexhost before 0.29.0 carries no handoffs: the rows stay as they are.
    harness.setTree({ revision: 1, truncated: false, parents: {}, nodes });
    await settle();
    expect(groupOf()).toBeNull();
    expect(codex.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);

    harness.setTree({ revision: 2, truncated: false, parents: {}, handoffs: HANDOFF, nodes });
    await settle();
    expect(groupOf()).not.toBeNull();
    expect(codex.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(true);

    // Archiving the older Thread leaves the newer one on its own.
    harness.setTree({
      revision: 3,
      truncated: false,
      parents: {},
      handoffs: HANDOFF,
      nodes: { ...nodes, codex: { ...nodes.codex, archived: true } },
    });
    await settle();
    expect(groupOf()).toBeNull();
    expect(codex.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);
  });

  /** The rules of desktop.css `pick` chooses, with each selector on one line. */
  function cssRules(pick: (selector: string, body: string) => boolean) {
    // jsdom's URL would resolve the file against its page, so the path is joined by hand.
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../src/desktop.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
      .map(([, selector = "", body = ""]) => ({
        selector: selector.replace(/\s+/gu, " ").trim(),
        body,
      }))
      .filter(({ selector, body }) => pick(selector, body));
  }

  /**
   * The rules that set an older Thread back: its title in the tertiary text color, and its agent
   * icon at 0.45 opacity.
   */
  function handedOffSelectors(): { title: string; icon: string } {
    const title = cssRules(
      (selector, body) =>
        selector.includes("[data-handed-off]") && /color:\s*var\(--color-text-tertiary/u.test(body),
    );
    const icon = cssRules(
      (selector, body) => selector.includes("[data-handed-off]") && /opacity:\s*0\.45/u.test(body),
    );
    expect(title).toHaveLength(1);
    expect(icon).toHaveLength(1);
    return {
      title: must(title[0], "older title rule").selector,
      icon: must(icon[0], "older icon rule").selector,
    };
  }

  it("sets the older Threads of a group behind the newest one, unless one needs the user, is unread or open", async () => {
    const ids = ["newest", "idle", "unknown", "run", "wait", "unread", "open"] as const;
    const tree = await chain(ids, {
      statuses: { unknown: "unknown", run: "running", wait: "waiting" },
      unread: ["unread"],
      open: "open",
    });
    // The open Thread is an older one, so its chain shows expanded.
    expect(tree.fold().getAttribute("aria-expanded")).toBe("true");
    const rowOf = (id: string) =>
      must(tree.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${id}"]`), id);
    const titleOf = (id: string) => must(rowOf(id).querySelector(".cxh-tree-title"), `${id} title`);
    const iconOf = (id: string) =>
      must(rowOf(id).querySelector(".cxh-tree-identity > :not(.cxh-tree-chevron)"), `${id} icon`);
    const { title, icon } = handedOffSelectors();
    expect(ids.slice(1).filter((id) => titleOf(id).matches(title))).toEqual(["idle", "unknown"]);
    expect(ids.slice(1).filter((id) => iconOf(id).matches(icon))).toEqual(["idle", "unknown"]);
    // The newest Thread keeps its own Desktop row, which the extension leaves as it is.
    expect(must(tree.rows[0]).row.element.querySelector(".cxh-tree-title")).toBeNull();

    // Keyboard focus on an older Thread's row brings it forward.
    rowOf("idle").focus();
    expect(titleOf("idle").matches(title)).toBe(false);
    expect(iconOf("idle").matches(icon)).toBe(false);
    expect(titleOf("unknown").matches(title)).toBe(true);
  });

  it("sets the older Thread back in a group drawn in place of its row", async () => {
    const harness = createHarness();
    const list = sidebar();
    const codex = makeListRow(list, "codex", "Plan the run", { agentIcon: "codex" });
    const claude = makeListRow(list, "claude", "Plan the run", { agentIcon: "claude-code" });
    harness.setRows([codex.row, claude.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: {},
      handoffs: HANDOFF,
      nodes: {
        claude: makeNode(CLAUDE, "idle", "Plan the run"),
        codex: makeNode(CODEX, "idle", "Plan the run"),
      },
    });
    await settle();
    foldIn(codex.item, "codex").click();

    const { title } = handedOffSelectors();
    const titleOf = (id: string) =>
      must(
        codex.item.querySelector(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${id}"] > .cxh-tree-title`),
        `${id} title`,
      );
    expect(titleOf("claude").matches(title)).toBe(false);
    expect(titleOf("codex").matches(title)).toBe(true);
  });

  it("draws no line, arrowhead or mark beside a handoff group", async () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../src/desktop.css"),
      "utf8",
    );
    for (const gone of [
      "data-handoff=",
      "data-handoff-head",
      "--cxh-rail",
      "cxh-handoff-pill",
      "cxh-handoff-dot",
      // The rail's arrowhead.
      'viewBox="0 0 11 10"',
    ])
      expect(css, gone).not.toContain(gone);

    // Expanded, on the newest Thread's own row and drawn in place of the oldest one's.
    for (const order of [
      ["newest", "middle", "oldest"],
      ["oldest", "middle", "newest"],
    ]) {
      const harness = createHarness();
      const list = sidebar();
      const rows = order.map((id) => makeListRow(list, id, `Plan ${id}`));
      harness.setRows(rows.map(({ row }) => row));
      harness.setTree({
        revision: 1,
        truncated: false,
        parents: {},
        handoffs: {
          newest: { sourceThreadId: "middle", createdAtMs: 20 },
          middle: { sourceThreadId: "oldest", createdAtMs: 10 },
        },
        nodes: {
          newest: makeNode(CLAUDE, "idle", "Plan newest"),
          middle: makeNode(CODEX, "idle", "Plan middle"),
          oldest: makeNode(PI, "idle", "Plan oldest"),
        },
      });
      await settle();
      foldIn(list, "oldest").click();
      expect(drawnIn(list), order.join()).toEqual(
        order[0] === "newest" ? ["middle", "oldest"] : ["newest", "middle", "oldest"],
      );
      expect(list.querySelector("[data-handoff], [data-handoff-head]"), order.join()).toBeNull();
      expect(list.querySelector('[style*="--cxh-rail"]'), order.join()).toBeNull();
      harness.dispose();
      document.body.replaceChildren();
    }
  });

  it("draws external handoff links on codexhost:thread-links and clears them on an empty snapshot", async () => {
    document.documentElement.lang = "zh-CN";
    const harness = createHarness();
    const list = sidebar();
    const successor = makeListRow(list, "ext-next", "续接会话", { agentIcon: "claude-code" });
    const origin = makeListRow(list, "ext-origin", "原始会话", { agentIcon: "codex" });
    harness.setRows([successor.row, origin.row]);
    // Neither endpoint is in the host Thread tree's nodes or handoffs.
    harness.setTree({ revision: 1, truncated: false, parents: {}, handoffs: {}, nodes: {} });
    await settle();
    expect(successor.item.querySelector("[data-codexhost-sidebar-tree-handoff]")).toBeNull();

    const snapshot: ThreadLinksV1 = {
      ...createEmptyThreadLinks("example-plugin"),
      links: [{ target: "ext-next", source: "ext-origin", createdAtMs: 500 }],
      endpoints: {
        "ext-next": { harnessId: "claude-code", title: "续接会话", status: "running" },
        "ext-origin": { harnessId: "codex", title: "原始会话", status: "idle" },
      },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshot }));
    await settle();

    const group = must(
      successor.item.querySelector<HTMLElement>("[data-codexhost-sidebar-tree-handoff]"),
      "handoff group",
    );
    expect(foldIn(group, "ext-origin").textContent).toBe("1 个已转接会话");
    expect(origin.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(true);
    foldIn(group, "ext-origin").click();
    const drawnOrigin = group.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_NODE_ATTRIBUTE}="ext-origin"]`,
    );
    expect(drawnOrigin?.textContent).toContain("原始会话");

    // Invalid snapshots are ignored without disturbing the active external link.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: { ...snapshot, version: 2 } }),
    );
    await settle();
    expect(successor.item.querySelector("[data-codexhost-sidebar-tree-handoff]")).not.toBeNull();

    // A valid empty snapshot clears that provider's links.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: createEmptyThreadLinks("example-plugin") }),
    );
    await settle();
    expect(successor.item.querySelector("[data-codexhost-sidebar-tree-handoff]")).toBeNull();
    expect(origin.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);

    // After dispose, subsequent link events are ignored.
    harness.dispose();
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshot }));
    await settle();
    expect(successor.item.querySelector("[data-codexhost-sidebar-tree-handoff]")).toBeNull();
  });

  it("draws links from two providers together and clears only the provider that sends an empty snapshot", async () => {
    const harness = createHarness();
    const list = sidebar();
    const a2 = makeListRow(list, "a2", "Alpha Next", { agentIcon: "claude-code" });
    const a1 = makeListRow(list, "a1", "Alpha Start", { agentIcon: "codex" });
    const b2 = makeListRow(list, "b2", "Beta Next", { agentIcon: "claude-code" });
    const b1 = makeListRow(list, "b1", "Beta Start", { agentIcon: "codex" });
    harness.setRows([a2.row, a1.row, b2.row, b1.row]);
    harness.setTree({ revision: 1, truncated: false, parents: {}, handoffs: {}, nodes: {} });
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

    const foldOf = (item: Element, chainKey: string) =>
      item.querySelector(`[${SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE}="${chainKey}"]`);
    expect(foldOf(a2.item, "a1")).not.toBeNull();
    expect(foldOf(b2.item, "b1")).not.toBeNull();

    // Clearing alpha-plugin removes only alpha's link; beta's link stays drawn.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: createEmptyThreadLinks("alpha-plugin") }),
    );
    await settle();
    expect(a2.item.querySelector("[data-codexhost-sidebar-tree-handoff]")).toBeNull();
    expect(a1.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);
    expect(foldOf(b2.item, "b1")).not.toBeNull();
    expect(b1.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(true);
  });

  it("keeps manifest-backed endpoints without title or native row visible, prefers host node fields, and needs a visible anchor", async () => {
    const harness = createHarness();
    const list = sidebar();
    const successor = makeListRow(list, "ext-next", "Next", { agentIcon: "claude-code" });
    harness.setRows([successor.row]);
    // Host has a node for `host-origin` with status unknown and no title (normally treated as deleted).
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: {},
      handoffs: {},
      nodes: {
        "host-origin": { harnessId: PI, status: "unknown", archived: false },
      },
    });
    const snapshot: ThreadLinksV1 = {
      ...createEmptyThreadLinks("example-plugin"),
      links: [
        { target: "ext-next", source: "host-origin", createdAtMs: 200 },
        // Unanchored pair: neither end has a visible native row.
        { target: "ghost-next", source: "ghost-origin", createdAtMs: 300 },
      ],
      endpoints: {
        "ext-next": { harnessId: "claude-code", title: "Next", status: "idle" },
        "host-origin": { harnessId: "codex", title: "External Title", status: "running" },
        "ghost-next": { status: "unknown" },
        "ghost-origin": { status: "unknown" },
      },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshot }));
    await settle();

    foldIn(successor.item, "host-origin").click();
    const drawn = successor.item.querySelector<HTMLElement>(
      `[${SIDEBAR_TREE_NODE_ATTRIBUTE}="host-origin"]`,
    );
    expect(drawn).not.toBeNull();
    // Host node fields win (`pi` harness name "Pi" and status `unknown`), not the external fields.
    expect(drawn?.querySelector(".cxh-tree-title")?.textContent).toBe("Pi");
    expect(drawn?.querySelector('.cxh-tree-status[data-status="unknown"]')).not.toBeNull();
    // Unanchored external link without any visible native row renders nowhere.
    expect(document.querySelector(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="ghost-next"]`)).toBeNull();
    expect(document.querySelector(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="ghost-origin"]`)).toBeNull();
    expect(document.querySelector(`[${SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE}="ghost-origin"]`)).toBeNull();
  });

  it("says how many older Threads the line folds, and which of them run, wait or are unread", async () => {
    const ids = ["top", "m1", "m2", "m3", "m4", "origin"];
    const states = {
      statuses: { m1: "running", m2: "waiting", origin: "running" } as const,
      unread: ["m3"],
    };
    const parts = (fold: HTMLElement) =>
      [...fold.querySelectorAll<HTMLElement>("[data-activity]")].map((part) => [
        part.dataset.activity,
        part.textContent,
      ]);

    document.documentElement.lang = "zh-CN";
    const zh = await chain(ids, states);
    // How many first, then the running, the waiting and the unread ones, as a group chat's line.
    expect(zh.fold().textContent).toBe("5 个已转接会话 · 2 运行中 · 1 待处理 · 1 未读");
    expect(parts(zh.fold())).toEqual([
      ["running", "2 运行中"],
      ["pending", "1 待处理"],
      ["unread", "1 未读"],
    ]);
    expect(zh.fold().getAttribute("aria-label")).toBe(
      "Plan top，5 个已转接会话 · 2 运行中 · 1 待处理 · 1 未读，展开",
    );
    zh.fold().click();
    expect(zh.fold().textContent).toBe("收起已转接会话");
    expect(zh.fold().getAttribute("aria-label")).toBe("Plan top，5 个已转接会话，收起");
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    document.documentElement.lang = "en";
    const en = await chain(ids, states);
    expect(en.fold().textContent).toBe("5 handed-off sessions · 2 running · 1 waiting · 1 unread");
    expect(en.fold().getAttribute("aria-label")).toBe(
      "Plan top, 5 handed-off sessions · 2 running · 1 waiting · 1 unread, expand",
    );
    en.fold().click();
    expect(en.fold().textContent).toBe("Collapse handed-off sessions");
    expect(en.fold().getAttribute("aria-label")).toBe("Plan top, 5 handed-off sessions, collapse");
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // One older Thread, quiet.
    const one = await chain(["next", "first"]);
    expect(one.fold().textContent).toBe("1 handed-off session");
    expect(parts(one.fold())).toEqual([]);
  });

  it("adds what waits or runs below the folded Threads, in either language", async () => {
    // b handed to c, a to b: a's grandchild waits, b's child runs and its archived child waits.
    const below = {
      a1: { parent: "a" },
      a1x: { parent: "a1", status: "waiting" },
      b1: { parent: "b", status: "running" },
      b2: { parent: "b", status: "waiting", archived: true },
    } as const;
    const lead = (fold: HTMLElement) =>
      [...fold.childNodes].map((node) =>
        node instanceof HTMLElement ? [node.dataset.activity ?? "", node.textContent] : ["", node.textContent],
      );

    document.documentElement.lang = "zh-CN";
    const zh = await chain(["c", "b", "a"], { below });
    expect(zh.fold().textContent).toBe("2 个已转接会话 · 子会话 1 待处理 · 1 运行中");
    // Only the counts take the colors of the summary line's; the word before them does not.
    expect(lead(zh.fold())).toEqual([
      ["", "2 个已转接会话"],
      ["", " · "],
      ["", "子会话 "],
      ["pending", "1 待处理"],
      ["", " · "],
      ["running", "1 运行中"],
    ]);
    expect(zh.fold().getAttribute("aria-label")).toBe(
      "Plan c，2 个已转接会话 · 子会话 1 待处理 · 1 运行中，展开",
    );
    // Expanded, the line says no more than before; each older Thread keeps its own summary.
    zh.fold().click();
    expect(zh.fold().textContent).toBe("收起已转接会话");
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    document.documentElement.lang = "en";
    const en = await chain(["c", "b", "a"], { below });
    expect(en.fold().textContent).toBe("2 handed-off sessions · children: 1 waiting · 1 running");
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();

    // Nothing below waits or runs: the line is as before.
    const quiet = await chain(["c", "b", "a"], { below: { a1: { parent: "a" } } });
    expect(quiet.fold().textContent).toBe("2 handed-off sessions");
  });

  it("expands and collapses the older Threads from the line with Enter or Space, keeping focus on it", async () => {
    const tree = await chain(["c", "b", "a"]);
    const press = (key: string, repeat = false) =>
      tree
        .fold()
        .dispatchEvent(
          new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }),
        );
    tree.fold().focus();
    press("Enter");
    expect(tree.drawn()).toEqual(["b", "a"]);
    expect(tree.fold().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(tree.fold());
    press(" ");
    expect(tree.drawn()).toEqual([]);
    expect(document.activeElement).toBe(tree.fold());
    // A key held down does not toggle it again and again.
    press("Enter", true);
    expect(tree.drawn()).toEqual([]);
  });

  it("remembers on this device the chains expanded by hand, by the Thread each started from", async () => {
    const storage = memoryStorage();
    const first = await chain(["c", "b", "a"], { storage });
    expect(storage.folds()).toEqual([]);
    first.fold().click();
    expect(storage.folds()).toEqual(["a"]);
    // The trees the user expands are remembered as before, apart from the chains.
    expect(storage.remembered()).toEqual([]);

    // Desktop opens again: the chain is expanded as it was left.
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
    const again = await chain(["c", "b", "a"], { storage });
    expect(again.fold().getAttribute("aria-expanded")).toBe("true");
    expect(again.drawn()).toEqual(["b", "a"]);
    // Collapsed again, it is forgotten.
    again.fold().click();
    expect(storage.folds()).toEqual([]);
  });

  it("remembers only the chains expanded most recently, up to a limit", async () => {
    const older = Array.from(
      { length: SIDEBAR_THREAD_TREE_MAX_HANDOFF_FOLDS },
      (_, index) => `k${String(index)}`,
    );
    const storage = memoryStorage([], older);
    const tree = await chain(["c", "b", "a"], { storage });
    tree.fold().click();
    const saved = storage.folds() as string[];
    expect(saved).toHaveLength(SIDEBAR_THREAD_TREE_MAX_HANDOFF_FOLDS);
    expect(saved.at(-1)).toBe("a");
    expect(saved).not.toContain("k0");
  });

  it("expands the chain of an older Thread that is opened, for this window only", async () => {
    const storage = memoryStorage();
    const tree = await chain(["c", "b", "a"], { storage, open: "b" });
    expect(tree.fold().getAttribute("aria-expanded")).toBe("true");
    expect(tree.drawn()).toEqual(["b", "a"]);
    expect(storage.folds()).toEqual([]);

    // Collapsed by hand, it stays collapsed while that Thread is open, and when another opens.
    tree.fold().click();
    expect(tree.drawn()).toEqual([]);
    await tree.open("c");
    expect(tree.drawn()).toEqual([]);
    // Opening an older Thread again expands its chain again; still nothing is remembered.
    await tree.open("a");
    expect(tree.drawn()).toEqual(["b", "a"]);
    expect(storage.folds()).toEqual([]);
  });

  it("follows the older Threads' states on the line", async () => {
    const harness = createHarness();
    const list = sidebar();
    const top = makeListRow(list, "step4", "Top", { agentIcon: "claude-code" });
    harness.setRows([top.row]);
    harness.setTree({ revision: 1, truncated: false, parents: {}, handoffs: {}, nodes: {} });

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
        step2: { harnessId: "pi", title: "Step 2", status: s2 },
        step1: { harnessId: "codex", title: "Step 1", status: "idle" },
        origin: { harnessId: "codex", title: "Origin", status: "idle" },
      },
    });

    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshotWith("running", "idle") }),
    );
    await settle();
    expect(foldIn(top.item, "origin").textContent).toBe("4 handed-off sessions · 1 running");

    // step3 goes from running to idle, and step2 from idle to waiting.
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: snapshotWith("idle", "waiting") }),
    );
    await settle();
    expect(foldIn(top.item, "origin").textContent).toBe("4 handed-off sessions · 1 waiting");
  });

  it("leaves the sidebar unchanged when a link snapshot arrives after unload", async () => {
    const harness = createHarness();
    const list = sidebar();
    const successor = makeListRow(list, "ext-next", "Next", { agentIcon: "claude-code" });
    const origin = makeListRow(list, "ext-origin", "Origin", { agentIcon: "codex" });
    harness.setRows([successor.row, origin.row]);
    harness.setTree({ revision: 1, truncated: false, parents: {}, handoffs: {}, nodes: {} });
    await settle();

    harness.dispose();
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
    expect(successor.item.querySelector("[data-codexhost-sidebar-tree-handoff]")).toBeNull();
    expect(origin.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);
  });
});

describe("handoffs between children of one parent on Desktop", () => {
  async function settle(): Promise<void> {
    for (let index = 0; index < 4; index += 1) await new Promise((done) => setTimeout(done, 20));
  }

  const TITLES: Record<string, string> = {
    p: "Plan the checkout",
    q: "Write the tests",
    c1: "Map the payment API (continued)",
    c2: "Check the edge cases",
    c3: "Map the payment API",
    e1: "List the callers",
    e2: "Compare the fields",
    f1: "Collect the samples",
  };

  /**
   * p's tree in Desktop's sidebar, p and its child q expanded: q delegated c1, c2 and c3, which sort
   * by id, and c1 continues c3. c1 delegated e1 and e2, c3 delegated f1; c2 runs. Without the
   * handoff, c2 stands between c1 and c3.
   */
  async function siblings(
    options: { open?: string; storage?: ReturnType<typeof memoryStorage>; lang?: string } = {},
  ) {
    document.documentElement.lang = options.lang ?? "en";
    const scroll = document.createElement("div");
    scroll.setAttribute("data-app-action-sidebar-scroll", "");
    const list = document.createElement("div");
    scroll.append(list);
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", options.open ?? "elsewhere");
    document.body.append(scroll, composer);
    const storage = options.storage ?? memoryStorage(["p", "q"]);
    const harness = createHarness({ storage });
    const p = makeListRow(list, "p", must(TITLES.p));
    harness.setRows([p.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { q: "p", c1: "q", c2: "q", c3: "q", e1: "c1", e2: "c1", f1: "c3" },
      handoffs: { c1: { sourceThreadId: "c3", createdAtMs: 10 } },
      nodes: Object.fromEntries(
        Object.entries(TITLES).map(([threadId, title]) => [
          threadId,
          makeNode(threadId === "p" ? CODEX : PI, threadId === "c2" ? "running" : "idle", title),
        ]),
      ),
    });
    await settle();
    const find = (selector: string, label: string) =>
      must(p.item.querySelector<HTMLElement>(selector), label);
    const row = (threadId: string) => find(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"]`, threadId);
    const fold = () => find(`[${SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE}="c3"]`, "the line of c1's chain");
    /** q's children as drawn: each Thread, whether it is an older one, and what its branch holds. */
    const children = () =>
      [
        ...must(
          row("q").parentElement?.querySelector(":scope > .cxh-tree-children"),
          "q's children",
        ).querySelectorAll<HTMLElement>(":scope > .cxh-tree-branch"),
      ].map((branch) => [
        branch
          .querySelector(`:scope > [${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)
          ?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
        branch.hasAttribute("data-handed-off") ? "older" : "",
        [...branch.children].map((child) => child.classList[0]),
      ]);
    return {
      harness,
      storage,
      item: p.item,
      row,
      fold,
      children,
      toggle: (threadId: string) =>
        find(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`, `${threadId} toggle`),
      /** Each branch on the way to the open Thread, with its place. */
      way: () =>
        [...p.item.querySelectorAll<HTMLElement>(`.cxh-tree-branch[${SIDEBAR_TREE_PATH_ATTRIBUTE}]`)].map(
          (branch) => [
            branch
              .querySelector(`:scope > [${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)
              ?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
            branch.getAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE),
          ],
        ),
    };
  }

  /** Presses `key` where focus is; whether the extension handled it. */
  const key = (name: string) => {
    const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
    must(document.activeElement, "focused element").dispatchEvent(event);
    return event.defaultPrevented;
  };

  const row = "cxh-tree-row";
  const line = "cxh-tree-summary-line";
  const fold = "cxh-tree-handoff-fold";

  it("keeps a handoff between two children next to each other under their parent, the older one folded", async () => {
    const tree = await siblings();
    // The chain stands where c1 stands: c1 with its summary, then the line; c3 is folded.
    expect(tree.children()).toEqual([
      ["c1", "", [row, line, fold]],
      ["c2", "", [row]],
    ]);
    expect(tree.fold().textContent).toBe("1 handed-off session");
    expect(tree.fold().getAttribute("aria-expanded")).toBe("false");
    expect(tree.fold().getAttribute("aria-label")).toBe(
      "Map the payment API (continued), 1 handed-off session, expand",
    );
    // The parent's counts stay as they were: c3 and its tree are still among its Threads.
    expect(tree.toggle("p").getAttribute("aria-label")).toBe("Collapse 7 child sessions");
    expect(tree.toggle("q").getAttribute("aria-label")).toBe("Collapse 6 child sessions");

    // Expanded, c3 follows c1's line at the same level, set behind, its own summary under it.
    tree.fold().click();
    expect(tree.children()).toEqual([
      ["c1", "", [row, line, fold]],
      ["c3", "older", [row, line]],
      ["c2", "", [row]],
    ]);
    expect(tree.fold().textContent).toBe("Collapse handed-off sessions");
    const indent = (threadId: string) =>
      tree.row(threadId).parentElement?.style.getPropertyValue("--cxh-indent");
    expect(indent("c3")).toBe(indent("c1"));
    expect(tree.toggle("q").getAttribute("aria-label")).toBe("Collapse 6 child sessions");
    expect(tree.storage.folds()).toEqual(["c3"]);
  });

  it("says the same in Chinese", async () => {
    const tree = await siblings({ lang: "zh-CN" });
    expect(tree.fold().textContent).toBe("1 个已转接会话");
    expect(tree.fold().getAttribute("aria-label")).toBe(
      "Map the payment API (continued)，1 个已转接会话，展开",
    );
  });

  it("moves with ↑ and ↓ through the rows as drawn, and with ← from an older child to its real parent", async () => {
    const tree = await siblings();
    tree.row("c1").focus();
    // Folded, the older child is skipped.
    expect(key("ArrowDown")).toBe(true);
    expect(document.activeElement).toBe(tree.row("c2"));

    tree.fold().click();
    tree.row("c1").focus();
    expect(key("ArrowDown")).toBe(true);
    expect(document.activeElement).toBe(tree.row("c3"));
    expect(key("ArrowDown")).toBe(true);
    expect(document.activeElement).toBe(tree.row("c2"));
    expect(key("ArrowUp")).toBe(true);
    expect(document.activeElement).toBe(tree.row("c3"));
    // ← on the older child goes to q, the parent it was delegated from.
    expect(key("ArrowLeft")).toBe(true);
    expect(document.activeElement).toBe(tree.row("q"));
  });

  it("expands the chain of an older child that is opened, and draws the way to it through its siblings above it", async () => {
    const tree = await siblings({ open: "c3" });
    expect(tree.fold().getAttribute("aria-expanded")).toBe("true");
    expect(tree.row("c3").getAttribute("aria-current")).toBe("page");
    expect(tree.way()).toEqual([
      ["q", "turn"],
      ["c1", "pass"],
      ["c3", "turn"],
    ]);
    // Expanded for this window only.
    expect(tree.storage.folds()).toEqual([]);
  });
});

describe("the arrow on a hovered parent row", () => {
  /** desktop.css in this document; jsdom matches no media feature, so the test answers them. */
  async function useDesktopCss(finePointer: boolean): Promise<void> {
    // This file runs in jsdom, whose URL Node's fs does not take, so both come from Node.
    const { readFileSync } = await vi.importActual<{
      readFileSync(path: URL, encoding: "utf8"): string;
    }>("node:fs");
    const { URL: NodeURL } = await vi.importActual<{ URL: typeof URL }>("node:url");
    const style = document.createElement("style");
    style.textContent = readFileSync(
      new NodeURL("../src/desktop.css", import.meta.url),
      "utf8",
    ).replaceAll(
      "@media (hover: hover) and (pointer: fine)",
      finePointer ? "@media all" : "@media not all",
    );
    document.head.append(style);
    cleanups.push(() => style.remove());
  }

  /** What a parent's icon place shows: its Agent icon or the arrow, one at a time. */
  function shown(toggle: HTMLElement): "icon" | "arrow" {
    const arrow = must(toggle.querySelector(".cxh-tree-chevron"), "arrow");
    // The toggle of a native row lies over Desktop's own icon, right after it.
    const icon = must(
      toggle.classList.contains("cxh-tree-toggle")
        ? toggle.nextElementSibling
        : toggle.querySelector(":scope > :not(.cxh-tree-chevron)"),
      "Agent icon",
    );
    const arrowShown = getComputedStyle(arrow).display !== "none";
    expect(getComputedStyle(icon).visibility === "hidden").toBe(arrowShown);
    return arrowShown ? "arrow" : "icon";
  }

  /** jsdom matches :hover from the latest mouse event, and keeps styles until the DOM changes. */
  function pointAt(target: Element, type: "mouseover" | "mouseout" = "mouseover"): void {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    document.body.toggleAttribute("data-pointer-moved");
  }

  /**
   * A native root that delegated `leaf` and `nested`, and `nested`, a row codexhost draws, one
   * more; another native row follows them.
   */
  async function sidebar(expanded: readonly string[], finePointer = true) {
    await useDesktopCss(finePointer);
    const harness = createHarness({
      storage: { getItem: () => JSON.stringify(expanded), setItem: () => undefined },
    });
    const list = document.createElement("div");
    document.body.append(list);
    const parent = makeListRow(list, "parent", "Parent", { agentIcon: "codex" });
    const rows = ["leaf", "nested", "grandchild"].map((threadId) =>
      makeListRow(list, threadId, threadId),
    );
    const other = makeListRow(list, "other", "Other");
    harness.setRows([parent.row, ...rows.map(({ row }) => row), other.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { leaf: "parent", nested: "parent", grandchild: "nested" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        leaf: makeNode(PI, "idle", "Leaf"),
        nested: makeNode(PI, "running", "Nested"),
        grandchild: makeNode(PI, "running", "Grandchild"),
        other: makeNode(PI, "idle", "Other"),
      },
    });
    const find = (selector: string, label: string) =>
      must(parent.item.querySelector<HTMLElement>(selector), label);
    return {
      harness,
      parent,
      other,
      toggle: (threadId: string) =>
        find(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`, `${threadId} toggle`),
      row: (threadId: string) =>
        find(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"]`, `${threadId} drawn row`),
      summary: (threadId: string) =>
        find(`[${SIDEBAR_TREE_SUMMARY_ATTRIBUTE}="${threadId}"]`, `${threadId} summary line`),
    };
  }

  it("shows a collapsed parent's arrow anywhere on its row or its summary line", async () => {
    const { parent, other, toggle, summary } = await sidebar([]);
    const native = toggle("parent");
    expect(shown(native)).toBe("icon");

    pointAt(must(parent.row.element.querySelector("[data-thread-title]"), "native title"));
    expect(shown(native)).toBe("arrow");
    pointAt(must(summary("parent").querySelector("button"), "summary button"));
    expect(shown(native)).toBe("arrow");
    // The summary line around its button is part of the row's block too.
    pointAt(summary("parent"));
    expect(shown(native)).toBe("arrow");
    pointAt(other.row.element);
    expect(shown(native)).toBe("icon");
    pointAt(document.body, "mouseout");
    expect(shown(native)).toBe("icon");
  });

  it("shows the arrow of an expanded parent and of a nested parent on their rows, not a leaf's", async () => {
    const { parent, toggle, row, summary } = await sidebar(["parent"]);
    const native = toggle("parent");
    const nested = toggle("nested");
    const atRest = shown(native);

    pointAt(must(parent.row.element.querySelector("[data-thread-title]"), "native title"));
    expect(native.getAttribute("aria-expanded")).toBe("true");
    expect(shown(native)).toBe("arrow");

    // `nested` is collapsed: its title and its summary line show its arrow.
    pointAt(must(row("nested").querySelector(".cxh-tree-title"), "nested title"));
    expect(shown(nested)).toBe("arrow");
    pointAt(summary("nested"));
    expect(shown(nested)).toBe("arrow");
    // A child row is not its parent's row: the parent stays as it is at rest.
    expect(shown(native)).toBe(atRest);

    // A row without children keeps its icon, and leaves its neighbours alone.
    pointAt(must(row("leaf").querySelector(".cxh-tree-title"), "leaf title"));
    const leafIcon = must(row("leaf").querySelector(".cxh-tree-identity"), "leaf identity");
    expect(leafIcon.tagName).toBe("SPAN");
    expect(leafIcon.querySelector(".cxh-tree-chevron")).toBeNull();
    expect(getComputedStyle(must(leafIcon.firstElementChild)).visibility).not.toBe("hidden");
    expect(shown(nested)).toBe("icon");
    expect(shown(native)).toBe(atRest);
  });

  it("leaves the icon alone on a device without a fine pointer", async () => {
    const { parent, toggle } = await sidebar([], false);
    const native = toggle("parent");
    pointAt(must(parent.row.element.querySelector("[data-thread-title]"), "native title"));
    expect(shown(native)).toBe("icon");
    pointAt(native);
    expect(shown(native)).toBe("icon");
  });

  it("still opens the Thread from the rest of the row; only the arrow expands it", async () => {
    const { harness, parent, toggle, row } = await sidebar(["parent"]);
    const nativeClicks: string[] = [];
    parent.row.element.addEventListener("click", () => nativeClicks.push("row"));

    // The native row's title is Desktop's: it opens the Thread itself.
    must(parent.row.element.querySelector<HTMLElement>("[data-thread-title]"), "title").click();
    expect(nativeClicks).toEqual(["row"]);
    expect(toggle("parent").getAttribute("aria-expanded")).toBe("true");

    must(row("nested").querySelector<HTMLElement>(".cxh-tree-title"), "nested title").click();
    expect(harness.openThread).toHaveBeenCalledWith("nested");
    expect(toggle("nested").getAttribute("aria-expanded")).toBe("false");

    harness.openThread.mockClear();
    toggle("nested").click();
    expect(toggle("nested").getAttribute("aria-expanded")).toBe("true");
    expect(harness.openThread).not.toHaveBeenCalled();
  });
});

describe("the arrow keys on rows codexhost draws", () => {
  /**
   * A Desktop root row whose tree is shown: a child with two children of its own, and a leaf.
   * Desktop's row takes focus on its main button, as Desktop's rows do.
   */
  function keyboardTree(remembered: readonly string[]) {
    document.documentElement.lang = "en";
    window.localStorage.setItem(SIDEBAR_THREAD_TREE_EXPANDED_KEY, JSON.stringify(remembered));
    const harness = createHarness({ storage: window.localStorage });
    const list = document.createElement("div");
    document.body.append(list);
    const parent = makeListRow(list, "parent", "Parent");
    const main = document.createElement("button");
    main.setAttribute("data-interactive-row-button", "");
    main.setAttribute("aria-label", "Parent");
    parent.row.element.append(main);
    harness.setRows([parent.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { child: "parent", leaf: "parent", first: "child", second: "child" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        child: makeNode(PI, "running", "Child"),
        leaf: makeNode(PI, "idle", "Leaf"),
        first: makeNode(PI, "idle", "First"),
        second: makeNode(PI, "running", "Second"),
      },
    });
    /** Keys that reach Desktop's listitem, which holds the tree. */
    const reachedDesktop: string[] = [];
    parent.item.addEventListener("keydown", (event) => reachedDesktop.push(event.key));
    const rowOf = (threadId: string) =>
      must(
        parent.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"]`),
        `${threadId} row`,
      );
    /** Presses `key` on the focused row; whether the extension handled it. */
    const press = (key: string, modifiers: KeyboardEventInit = {}) => {
      const target = must(document.activeElement, "focused element");
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...modifiers,
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const focused = () =>
      document.activeElement?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE) ??
      document.activeElement?.getAttribute("aria-label");
    const saved = (): unknown =>
      JSON.parse(window.localStorage.getItem(SIDEBAR_THREAD_TREE_EXPANDED_KEY) ?? "[]");
    return { harness, parent, main, rowOf, press, focused, reachedDesktop, saved };
  }

  it("expands a collapsed row with →, keeping focus on it, then moves to its first child", () => {
    const tree = keyboardTree(["parent"]);
    tree.rowOf("child").focus();
    expect(tree.rowOf("child").getAttribute("aria-expanded")).toBe("false");

    expect(tree.press("ArrowRight")).toBe(true);
    // The tree is drawn again; focus stays on the same Thread's row.
    expect(tree.rowOf("child").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(tree.rowOf("child"));
    expect(tree.saved()).toEqual(["parent", "child"]);

    expect(tree.press("ArrowRight")).toBe(true);
    expect(tree.focused()).toBe("first");
    // A row without children does nothing with →, and Desktop gets the key.
    expect(tree.press("ArrowRight")).toBe(false);
    expect(tree.focused()).toBe("first");
    expect(tree.reachedDesktop).toEqual(["ArrowRight"]);
  });

  it("collapses an expanded row with ←, keeping focus on it, and otherwise moves to its parent's row", () => {
    const tree = keyboardTree(["parent", "child"]);
    tree.rowOf("second").focus();

    expect(tree.press("ArrowLeft")).toBe(true);
    expect(tree.focused()).toBe("child");
    expect(tree.press("ArrowLeft")).toBe(true);
    expect(tree.rowOf("child").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(tree.rowOf("child"));
    expect(tree.saved()).toEqual(["parent"]);

    // The parent is Desktop's own row: focus moves there, and the row is left as it is.
    expect(tree.press("ArrowLeft")).toBe(true);
    expect(document.activeElement).toBe(tree.main);
    expect(tree.parent.item.hasAttribute("data-cx-sidebar-thread-tree-root-expanded")).toBe(true);
    expect(tree.harness.openThread).not.toHaveBeenCalled();
    expect(tree.reachedDesktop).toEqual([]);
  });

  it("leaves modified arrows and other keys to Desktop, and keeps ↑ ↓ as they were", () => {
    const tree = keyboardTree(["parent", "child"]);
    tree.rowOf("child").focus();
    expect(tree.press("ArrowLeft", { metaKey: true })).toBe(false);
    expect(tree.press("ArrowRight", { altKey: true })).toBe(false);
    expect(tree.press("ArrowLeft", { shiftKey: true })).toBe(false);
    expect(tree.press("Home")).toBe(false);
    expect(tree.rowOf("child").getAttribute("aria-expanded")).toBe("true");
    expect(tree.focused()).toBe("child");
    expect(tree.reachedDesktop).toEqual(["ArrowLeft", "ArrowRight", "ArrowLeft", "Home"]);

    expect(tree.press("ArrowDown")).toBe(true);
    expect(tree.focused()).toBe("first");
    expect(tree.press("ArrowUp")).toBe(true);
    expect(tree.focused()).toBe("child");
  });

  it("moves within a tree drawn in place of a member's row, whose root has no parent row", () => {
    document.documentElement.lang = "en";
    const harness = createHarness({ storage: window.localStorage });
    const list = document.createElement("div");
    document.body.append(list);
    const child = makeListRow(list, "child", "Child");
    const parent = makeListRow(list, "parent", "Parent");
    harness.setRows([child.row, parent.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { child: "parent" },
      nodes: { parent: makeNode(CODEX, "idle", "Parent"), child: makeNode(PI, "idle", "Child") },
    });
    const rowOf = (threadId: string) =>
      child.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"]`);
    const press = (key: string) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      document.activeElement?.dispatchEvent(event);
      return event.defaultPrevented;
    };
    must(rowOf("parent"), "root row").focus();

    expect(press("ArrowLeft")).toBe(false);
    expect(press("ArrowRight")).toBe(true);
    expect(rowOf("parent")?.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(rowOf("parent"));
    expect(press("ArrowRight")).toBe(true);
    expect(document.activeElement).toBe(rowOf("child"));
    expect(press("ArrowLeft")).toBe(true);
    expect(document.activeElement).toBe(rowOf("parent"));
    expect(press("ArrowLeft")).toBe(true);
    expect(rowOf("parent")?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(rowOf("parent"));
  });
});

describe("Desktop's native unread state", () => {
  function setup(lang: string, host: { watchUnread?: boolean } = { watchUnread: true }) {
    document.documentElement.lang = lang;
    const harness = createHarness({}, host);
    const list = document.createElement("div");
    document.body.append(list);
    return { harness, list };
  }
  /** The collapsed summary that expands `parentId`, with its text. */
  const summaryOf = (item: HTMLElement, parentId = "parent") =>
    item
      .querySelector(`[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="${parentId}"]`)
      ?.closest<HTMLElement>(".cxh-tree-summary") ?? null;
  const drawnRow = (item: HTMLElement, threadId: string) =>
    item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"]`);

  it("marks an unread child in the collapsed summary and on its row, and clears it once read", async () => {
    const { harness, list } = setup("zh-CN");
    const parent = makeListRow(list, "parent", "Parent");
    const child = makeListRow(list, "child", "Child");
    harness.setRows([parent.row, child.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { child: "parent" },
      nodes: { parent: makeNode(PI, "idle", "Parent"), child: makeNode(CODEX, "idle", "Child") },
    });

    // Every Thread of the tree is watched, rows or not.
    expect([...must(harness.unreadSubscriptions.at(-1)).ids].sort()).toEqual(["child", "parent"]);
    expect(summaryOf(parent.item)?.textContent).toBe("1 个子会话");

    harness.pushUnread({ parent: false, child: true });
    await settle();
    const summary = must(summaryOf(parent.item), "summary");
    expect(summary.textContent).toBe("1 未读 · 共 1 个");
    expect(summary.querySelector('[data-activity="unread"]')?.textContent).toBe("1 未读");

    must(
      parent.row.element.querySelector<HTMLElement>(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`),
      "toggle",
    ).click();
    const status = drawnRow(parent.item, "child")?.querySelector<HTMLElement>(".cxh-tree-status");
    expect(status?.dataset.status).toBe("unread");
    expect(status?.getAttribute("aria-label")).toBe("未读");

    // Opening the Thread in Desktop marks it read, and the mark goes with it.
    harness.pushUnread({ parent: false, child: false });
    await settle();
    expect(drawnRow(parent.item, "child")?.querySelector(".cxh-tree-status")).toBeNull();
  });

  it("shows a running or waiting Thread's state instead of its unread mark", async () => {
    const { harness, list } = setup("en");
    const parent = makeListRow(list, "parent", "Parent");
    harness.setRows([parent.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { run: "parent", wait: "parent", done: "parent" },
      nodes: {
        parent: makeNode(PI, "idle", "Parent"),
        run: makeNode(CODEX, "running", "Run"),
        wait: makeNode(CODEX, "waiting", "Wait"),
        done: makeNode(CODEX, "idle", "Done"),
      },
    });
    harness.pushUnread({ parent: false, run: true, wait: true, done: true });
    await settle();
    expect(summaryOf(parent.item)?.textContent).toBe(
      "1 waiting · 1 running · 1 unread · 3 total",
    );
  });

  it("draws the unread mark on a root drawn in place of its child's row", async () => {
    const { harness, list } = setup("en");
    const child = makeListRow(list, "child", "Child");
    const parent = makeListRow(list, "parent", "Parent");
    harness.setRows([child.row, parent.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { child: "parent" },
      nodes: { parent: makeNode(PI, "idle", "Parent"), child: makeNode(CODEX, "idle", "Child") },
    });
    harness.pushUnread({ parent: true, child: false });
    await settle();
    expect(child.item.hasAttribute("data-cx-sidebar-thread-tree-anchor")).toBe(true);
    const root = drawnRow(child.item, "parent");
    expect(root?.querySelector<HTMLElement>(".cxh-tree-status")?.dataset.status).toBe("unread");
    expect(summaryOf(child.item)?.textContent).toBe("1 child sessions");
  });

  it("treats an unknown state as neither read nor unread, and stays as before on older hosts", async () => {
    const watched = setup("en");
    const parent = makeListRow(watched.list, "parent", "Parent");
    const child = makeListRow(watched.list, "child", "Child");
    watched.harness.setRows([parent.row, child.row]);
    const tree = {
      revision: 1,
      truncated: false,
      parents: { child: "parent" },
      nodes: { parent: makeNode(PI, "idle", "Parent"), child: makeNode(CODEX, "idle", "Child") },
    };
    watched.harness.setTree(tree);
    watched.harness.pushUnread({ parent: null, child: null });
    await settle();
    expect(summaryOf(parent.item)?.textContent).toBe("1 child sessions");

    // codexhost 0.30.0 and earlier have no watchUnread.
    const older = setup("en", {});
    const otherList = document.createElement("div");
    document.body.append(otherList);
    const olderParent = makeListRow(otherList, "parent", "Parent");
    const olderChild = makeListRow(otherList, "child", "Child");
    older.harness.setRows([olderParent.row, olderChild.row]);
    older.harness.setTree(tree);
    await settle();
    expect(older.harness.api.threads.watchUnread).toBeUndefined();
    expect(summaryOf(olderParent.item)?.textContent).toBe("1 child sessions");
  });

  it("watches again when the tree's Threads change, keeping the last state until the new watch reports", async () => {
    const { harness, list } = setup("en");
    const parent = makeListRow(list, "parent", "Parent");
    harness.setRows([parent.row]);
    const nodes = {
      parent: makeNode(PI, "idle", "Parent"),
      child: makeNode(CODEX, "idle", "Child"),
    };
    harness.setTree({ revision: 1, truncated: false, parents: { child: "parent" }, nodes });
    harness.pushUnread({ parent: false, child: true });
    await settle();
    expect(summaryOf(parent.item)?.textContent).toBe("1 unread · 1 total");

    // A new revision with the same Threads keeps the watch.
    harness.setTree({ revision: 2, truncated: false, parents: { child: "parent" }, nodes });
    expect(harness.unreadSubscriptions).toHaveLength(1);

    harness.setTree({
      revision: 3,
      truncated: false,
      parents: { child: "parent", second: "parent" },
      nodes: { ...nodes, second: makeNode(CODEX, "idle", "Second") },
    });
    const [first, second] = harness.unreadSubscriptions;
    expect([...must(second).ids].sort()).toEqual(["child", "parent", "second"]);
    // The new watch reports every Thread as unknown first; the mark stays meanwhile.
    await settle();
    expect(summaryOf(parent.item)?.textContent).toBe("1 unread · 2 total");
    expect(must(first).stopped).toBe(false);

    harness.pushUnread({ parent: false, child: true, second: true }, second);
    await settle();
    expect(summaryOf(parent.item)?.textContent).toBe("2 unread · 2 total");
    expect(must(first).stopped).toBe(true);

    harness.dispose();
    expect(must(second).stopped).toBe(true);
  });
});

describe("the collapsed summary line", () => {
  /** A collapsed parent whose children are in the given states, read in `lang`. */
  function collapsedParent(lang: string, children: Record<string, ThreadTreeNode["status"]>) {
    document.documentElement.lang = lang;
    const harness = createHarness({}, { watchUnread: true });
    const list = document.createElement("div");
    document.body.append(list);
    const parent = makeListRow(list, "parent", "Parent");
    harness.setRows([parent.row]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: Object.fromEntries(Object.keys(children).map((threadId) => [threadId, "parent"])),
      nodes: {
        parent: makeNode(PI, "idle", "Parent"),
        ...Object.fromEntries(
          Object.entries(children).map(([threadId, status]) => [
            threadId,
            makeNode(CODEX, status, threadId),
          ]),
        ),
      },
    });
    const line = must(
      parent.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_SUMMARY_ATTRIBUTE}="parent"]`),
      "summary line",
    );
    /** The expand button as the summary shows it now; a change rebuilds it. */
    const expand = () =>
      must(
        line.querySelector<HTMLElement>(`[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="parent"]`),
        "expand button",
      );
    return { harness, parent, line, expand };
  }

  it("says a child waits for the user as its row does, on screen and to screen readers", () => {
    const { line, expand } = collapsedParent("zh-CN", { ask: "waiting", approve: "waiting" });
    expect(line.querySelector('[data-activity="pending"]')?.textContent).toContain("2 待处理");
    expect(line.textContent).not.toContain("待批准");
    expect(expand().getAttribute("aria-label")).toContain("2 待处理");
    expect(expand().getAttribute("aria-label")).not.toContain("待批准");
  });

  it("says a child waits for the user in English with the word its row uses", () => {
    const { line, expand } = collapsedParent("en", { ask: "waiting" });
    expect(line.querySelector('[data-activity="pending"]')?.textContent).toContain("1 waiting");
    expect(line.textContent).not.toContain("approval");
    expect(expand().getAttribute("aria-label")).toContain("1 waiting");
    expect(expand().getAttribute("aria-label")).not.toContain("approval");
  });

  /** The text of each segment, and the whole line as it reads. */
  const segmentsOf = (line: HTMLElement) => ({
    parts: [...line.querySelectorAll(".cxh-tree-summary-part")].map((part) => part.textContent),
    text: line.querySelector(".cxh-tree-summary")?.textContent,
  });

  it("puts what needs the user first and the count last, on screen and to screen readers", async () => {
    const { harness, line, expand } = collapsedParent("zh-CN", {
      done: "idle",
      run: "running",
      ask: "waiting",
    });
    harness.pushUnread({ parent: false, done: true, run: false, ask: false });
    await settle();
    expect(segmentsOf(line)).toEqual({
      parts: ["1 待处理", "1 运行中", "1 未读", "共 3 个"],
      text: "1 待处理 · 1 运行中 · 1 未读 · 共 3 个",
    });
    expect(expand().getAttribute("aria-label")).toBe(
      "Parent，1 待处理 · 1 运行中 · 1 未读 · 共 3 个，展开",
    );
  });

  it("reads in the same order in English, with the count as a closing total", async () => {
    const { harness, line, expand } = collapsedParent("en", {
      done: "idle",
      run: "running",
      ask: "waiting",
    });
    harness.pushUnread({ parent: false, done: true, run: false, ask: false });
    await settle();
    expect(segmentsOf(line)).toEqual({
      parts: ["1 waiting", "1 running", "1 unread", "3 total"],
      text: "1 waiting · 1 running · 1 unread · 3 total",
    });
    expect(expand().getAttribute("aria-label")).toBe(
      "Parent, 1 waiting · 1 running · 1 unread · 3 total, expand",
    );
  });

  it("leaves out the segments that have nothing to count", () => {
    const { line } = collapsedParent("zh-CN", { run: "running", other: "idle" });
    expect(segmentsOf(line)).toEqual({ parts: ["1 运行中", "共 2 个"], text: "1 运行中 · 共 2 个" });
  });

  it("keeps the plain count of a quiet tree as it was", () => {
    const { line, expand } = collapsedParent("zh-CN", { done: "idle", other: "idle" });
    expect(segmentsOf(line)).toEqual({ parts: [], text: "2 个子会话" });
    expect(expand().getAttribute("aria-label")).toBe("Parent，2 个子会话，展开");
  });
});

describe("opening a Thread from the collapsed summary", () => {
  interface Below {
    parent: string;
    title: string;
    status?: ThreadTreeNode["status"];
    unread?: boolean;
    /** Desktop lists the Thread in the sidebar; one started outside a project has no row. */
    row?: boolean;
  }

  /**
   * A parent and the Threads below it, with Desktop's unread marks. Threads sort by id, so the
   * ids give the display order.
   */
  async function treeBelow(threads: Record<string, Below>, options: { lang?: string; expanded?: string[] } = {}) {
    document.documentElement.lang = options.lang ?? "zh-CN";
    const expanded = JSON.stringify(options.expanded ?? []);
    const harness = createHarness(
      { storage: { getItem: () => expanded, setItem: () => undefined } },
      { watchUnread: true },
    );
    const list = document.createElement("div");
    document.body.append(list);
    const parent = makeListRow(list, "parent", "Parent");
    const rows = [parent.row];
    for (const [threadId, below] of Object.entries(threads))
      if (below.row !== false) rows.push(makeListRow(list, threadId, below.title).row);
    harness.setRows(rows);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: Object.fromEntries(Object.entries(threads).map(([id, below]) => [id, below.parent])),
      nodes: {
        parent: makeNode(PI, "idle", "Parent"),
        ...Object.fromEntries(
          Object.entries(threads).map(([id, below]) => [
            id,
            makeNode(CODEX, below.status ?? "idle", below.title),
          ]),
        ),
      },
    });
    harness.pushUnread({
      parent: false,
      ...Object.fromEntries(Object.entries(threads).map(([id, below]) => [id, below.unread === true])),
    });
    await settle();
    return { harness, parent };
  }

  /** The collapsed summary of `threadId` and one of its segments, as drawn now. */
  const summaryOf = (scope: Element, threadId = "parent") =>
    must(
      scope
        .querySelector(`[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="${threadId}"]`)
        ?.closest<HTMLElement>(".cxh-tree-summary"),
      `summary of ${threadId}`,
    );
  const segment = (scope: Element, activity: string, threadId = "parent") =>
    must(
      summaryOf(scope, threadId).querySelector<HTMLElement>(`[data-activity="${activity}"]`),
      `${activity} segment of ${threadId}`,
    );
  const isExpanded = (item: HTMLElement) =>
    item.hasAttribute("data-cx-sidebar-thread-tree-root-expanded");

  /**
   * Whether focus counts as the keyboard's (:focus-visible) or a pointer's. jsdom judges it from
   * its last event, so a scripted click would always count as a pointer's.
   */
  const focusFrom = (input: "keyboard" | "pointer") => {
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      return selector === ":focus-visible"
        ? input === "keyboard" && this === this.ownerDocument.activeElement
        : matches.call(this, selector);
    });
  };
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const BUSY: Record<string, Below> = {
    a1: { parent: "parent", title: "梳理现有支付接口" },
    a2: { parent: "parent", title: "审查数据库迁移脚本", status: "waiting" },
    a3: { parent: "parent", title: "补全结账流程的单元测试", status: "running" },
    b1: { parent: "a3", title: "整理测试数据", unread: true, row: false },
    b2: { parent: "a3", title: "核对金额边界情况", status: "running" },
  };

  it("opens the first waiting Thread in display order from the waiting segment, without expanding", async () => {
    const { harness, parent } = await treeBelow({
      a1: { parent: "parent", title: "梳理接口" },
      // Below a1, so it comes before a2 although a2 is a child of the parent.
      "a1-wait": { parent: "a1", title: "确认退款规则", status: "waiting" },
      a2: { parent: "parent", title: "审查数据库迁移脚本", status: "waiting" },
    });
    const pending = segment(parent.item, "pending");
    expect(pending.textContent).toBe("2 待处理");
    expect(pending.getAttribute("aria-label")).toBe("2 待处理，打开 2 个中的第一个「确认退款规则」");

    pending.click();
    expect(harness.openThread.mock.calls).toEqual([["a1-wait"]]);
    expect(isExpanded(parent.item)).toBe(false);
  });

  it("opens the first unread Thread from the unread segment, even one Desktop has no row for", async () => {
    const { harness, parent } = await treeBelow(BUSY);
    expect(summaryOf(parent.item).textContent).toBe("1 待处理 · 2 运行中 · 1 未读 · 共 5 个");
    const unread = segment(parent.item, "unread");
    expect(unread.getAttribute("aria-label")).toBe("1 未读，打开「整理测试数据」");

    unread.click();
    expect(harness.openThread.mock.calls).toEqual([["b1"]]);
    segment(parent.item, "pending").click();
    expect(harness.openThread.mock.calls).toEqual([["b1"], ["a2"]]);
  });

  it("only expands from the running segment, the count and the rest of the summary", async () => {
    const { harness, parent } = await treeBelow(BUSY);
    const collapse = () =>
      must(
        parent.row.element.querySelector<HTMLElement>(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`),
        "toggle",
      ).click();
    const total = () =>
      must(
        [...summaryOf(parent.item).querySelectorAll<HTMLElement>(".cxh-tree-summary-part")].at(-1),
        "count",
      );
    for (const press of [
      () => segment(parent.item, "running"),
      total,
      () => must(summaryOf(parent.item).querySelector<HTMLElement>(`[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}]`)),
      () => summaryOf(parent.item),
    ]) {
      press().click();
      expect(isExpanded(parent.item)).toBe(true);
      collapse();
      expect(isExpanded(parent.item)).toBe(false);
    }
    expect(harness.openThread).not.toHaveBeenCalled();
  });

  it("makes each segment that opens a Thread a button of its own, next to the expand button", async () => {
    const { parent } = await treeBelow(BUSY);
    const summary = summaryOf(parent.item);
    const expand = must(
      summary.querySelector<HTMLButtonElement>(`:scope > [${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="parent"]`),
      "expand button",
    );
    expect(expand.tagName).toBe("BUTTON");
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    expect(expand.getAttribute("aria-label")).toBe(
      "Parent，1 待处理 · 2 运行中 · 1 未读 · 共 5 个，展开",
    );
    expect(expand.querySelector("button")).toBeNull();
    for (const activity of ["pending", "unread"]) {
      const button = segment(parent.item, activity);
      expect(button.tagName).toBe("BUTTON");
      expect(button.getAttribute("type")).toBe("button");
      expect(button.tabIndex).toBe(0);
      expect(button.parentElement?.closest("button")).toBeNull();
      expect(button.title).toBe(button.getAttribute("aria-label"));
    }
    // The running segment and the count stay text; the expand button already reads them out.
    expect(segment(parent.item, "running").tagName).toBe("SPAN");
    expect(segment(parent.item, "running").getAttribute("aria-hidden")).toBe("true");
  });

  it("names the Thread a segment opens in English, and says when it is the first of several", async () => {
    const { parent } = await treeBelow(
      {
        a1: { parent: "parent", title: "Review the migration", status: "waiting" },
        a2: { parent: "parent", title: "Collect test data", unread: true },
        a3: { parent: "parent", title: "Check the edge cases", unread: true },
      },
      { lang: "en" },
    );
    expect(segment(parent.item, "pending").getAttribute("aria-label")).toBe(
      "1 waiting, open “Review the migration”",
    );
    expect(segment(parent.item, "unread").getAttribute("aria-label")).toBe(
      "2 unread, open the first of 2, “Collect test data”",
    );
  });

  it("opens from the summary of a nested parent the tree draws", async () => {
    const { harness, parent } = await treeBelow(
      {
        mid: { parent: "parent", title: "补全结账流程的单元测试", status: "running" },
        leaf: { parent: "mid", title: "核对金额边界情况", status: "waiting" },
      },
      { expanded: ["parent"] },
    );
    expect(isExpanded(parent.item)).toBe(true);
    const pending = segment(parent.item, "pending", "mid");
    expect(pending.getAttribute("aria-label")).toBe("1 待处理，打开「核对金额边界情况」");
    pending.click();
    expect(harness.openThread.mock.calls).toEqual([["leaf"]]);
  });

  /** Desktop's main view, which shows a Thread once it is opened. */
  function openingShowsThread(harness: { openThread: ReturnType<typeof vi.fn> }) {
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", "elsewhere");
    document.body.append(composer);
    harness.openThread.mockImplementation(async (threadId: string) => {
      composer.setAttribute("data-above-composer-conversation-id", threadId);
    });
  }

  it("keeps focus on a segment while its summary changes, and on the opened Thread's row once shown", async () => {
    const { harness, parent } = await treeBelow(BUSY);
    openingShowsThread(harness);
    focusFrom("keyboard");
    segment(parent.item, "pending").focus();

    // Another Thread starts running: the summary is drawn again, and focus stays on the segment.
    harness.setTree({
      revision: 2,
      truncated: false,
      parents: { a1: "parent", a2: "parent", a3: "parent", b1: "a3", b2: "a3" },
      nodes: {
        parent: makeNode(PI, "idle", "Parent"),
        a1: makeNode(CODEX, "running", "梳理现有支付接口"),
        a2: makeNode(CODEX, "waiting", "审查数据库迁移脚本"),
        a3: makeNode(CODEX, "running", "补全结账流程的单元测试"),
        b1: makeNode(CODEX, "idle", "整理测试数据"),
        b2: makeNode(CODEX, "running", "核对金额边界情况"),
      },
    });
    await settle();
    expect(summaryOf(parent.item).textContent).toContain("3 运行中");
    expect(document.activeElement).toBe(segment(parent.item, "pending"));

    // Opening the Thread expands the tree around it; focus follows to its row.
    segment(parent.item, "pending").click();
    await settle();
    expect(isExpanded(parent.item)).toBe(true);
    const row = parent.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="a2"]`);
    expect(row?.getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(row);
  });

  it("leaves focus alone after a pointer press, so the opened row keeps its state mark", async () => {
    const { harness, parent } = await treeBelow(BUSY);
    openingShowsThread(harness);
    const pending = segment(parent.item, "pending");
    // A press focuses the button without :focus-visible, as browsers do for a pointer.
    focusFrom("pointer");
    pending.focus();
    pending.click();
    await settle();
    const row = must(
      parent.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="a2"]`),
      "opened row",
    );
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(parent.item.contains(document.activeElement)).toBe(false);
  });

  it("moves focus to the opened Thread's row from a nested parent's summary too", async () => {
    const { harness, parent } = await treeBelow(BUSY, { expanded: ["parent"] });
    openingShowsThread(harness);
    focusFrom("keyboard");
    const unread = segment(parent.item, "unread", "a3");
    unread.focus();
    unread.click();
    await settle();
    const row = parent.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="b1"]`);
    expect(row?.getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(row);
  });
});

describe("the turn of the expand arrow", () => {
  interface Played {
    element: Element;
    keyframes: Keyframe[];
    options: KeyframeAnimationOptions;
  }

  /** Element.animate as Desktop has it, which jsdom lacks: it records what it is asked to play. */
  function recordAnimations(): Played[] {
    const played: Played[] = [];
    const prototype = Element.prototype as { animate?: Element["animate"] };
    prototype.animate = function (this: Element, keyframes, options) {
      played.push({
        element: this,
        keyframes: keyframes as Keyframe[],
        options: options as KeyframeAnimationOptions,
      });
      return { onfinish: null, cancel: () => undefined } as unknown as Animation;
    };
    cleanups.push(() => delete prototype.animate);
    return played;
  }

  const turns = (played: readonly Played[]) =>
    played.filter(({ element }) => element.classList.contains("cxh-tree-chevron"));

  /** A native root in Desktop's scroll area that delegated `nested`, which delegated `leaf`. */
  function sidebar(expanded: readonly string[]) {
    const harness = createHarness({
      storage: { getItem: () => JSON.stringify(expanded), setItem: () => undefined },
    });
    const scroll = document.createElement("div");
    scroll.setAttribute("data-app-action-sidebar-scroll", "");
    const list = document.createElement("div");
    scroll.append(list);
    document.body.append(scroll);
    const parent = makeListRow(list, "parent", "Parent");
    const rows = ["nested", "leaf"].map((threadId) => makeListRow(list, threadId, threadId));
    harness.setRows([parent.row, ...rows.map(({ row }) => row)]);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { nested: "parent", leaf: "nested" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        nested: makeNode(PI, "idle", "Nested"),
        leaf: makeNode(PI, "idle", "Leaf"),
      },
    });
    return {
      parent,
      toggle: (threadId: string) =>
        must(
          parent.item.querySelector<HTMLElement>(
            `[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`,
          ),
          `${threadId} toggle`,
        ),
    };
  }

  const chevronOf = (toggle: HTMLElement) =>
    must(toggle.querySelector(":scope > .cxh-tree-chevron"), "chevron");

  /** Desktop's own sections: 300ms on cubic-bezier(0.19, 1, 0.22, 1), as the rows glide. */
  const GLIDE = { duration: 300, easing: "cubic-bezier(0.19, 1, 0.22, 1)" };

  it("turns a native root's arrow a quarter turn into its new direction, with the rows' glide", () => {
    const played = recordAnimations();
    const { parent, toggle } = sidebar([]);
    const native = toggle("parent");

    native.click();
    expect(native.getAttribute("aria-expanded")).toBe("true");
    // Down is a quarter turn clockwise from right, so the arrow starts a quarter turn back.
    expect(turns(played)).toEqual([
      {
        element: chevronOf(native),
        keyframes: [{ transform: "rotate(-90deg)" }, { transform: "none" }],
        options: GLIDE,
      },
    ]);

    played.length = 0;
    native.click();
    expect(native.getAttribute("aria-expanded")).toBe("false");
    expect(turns(played)).toEqual([
      {
        element: chevronOf(native),
        keyframes: [{ transform: "rotate(90deg)" }, { transform: "none" }],
        options: GLIDE,
      },
    ]);

    // Expanding from the summary line turns the same arrow.
    played.length = 0;
    must(
      parent.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="parent"]`),
      "summary",
    ).click();
    expect(turns(played).map(({ element, keyframes }) => [element, keyframes[0]])).toEqual([
      [chevronOf(native), { transform: "rotate(-90deg)" }],
    ]);
  });

  it("turns the arrow of a nested parent, which codexhost draws anew, and no other", () => {
    const played = recordAnimations();
    const { toggle } = sidebar(["parent"]);
    const before = toggle("nested");

    before.click();
    const after = toggle("nested");
    expect(after).not.toBe(before);
    expect(after.getAttribute("aria-expanded")).toBe("true");
    expect(turns(played)).toEqual([
      {
        element: chevronOf(after),
        keyframes: [{ transform: "rotate(-90deg)" }, { transform: "none" }],
        options: GLIDE,
      },
    ]);

    played.length = 0;
    after.click();
    expect(turns(played).map(({ element, keyframes }) => [element, keyframes[0]])).toEqual([
      [chevronOf(toggle("nested")), { transform: "rotate(90deg)" }],
    ]);
  });

  it("does not turn the arrow under Reduce Motion", () => {
    const played = recordAnimations();
    window.matchMedia = (query: string) =>
      ({ matches: query === "(prefers-reduced-motion: reduce)" }) as MediaQueryList;
    cleanups.push(() => delete (window as { matchMedia?: unknown }).matchMedia);
    const { toggle } = sidebar(["parent"]);

    toggle("parent").click();
    expect(toggle("parent").getAttribute("aria-expanded")).toBe("false");
    toggle("parent").click();
    toggle("nested").click();
    expect(toggle("nested").getAttribute("aria-expanded")).toBe("true");
    expect(played).toEqual([]);
  });
});

/**
 * Desktop's local storage, as the extension reads and writes it: the Threads expanded at first,
 * and the handoff chains, by where they started, when given.
 */
function memoryStorage(initial: readonly string[] = [], folds?: readonly string[]) {
  const values = new Map([[SIDEBAR_THREAD_TREE_EXPANDED_KEY, JSON.stringify(initial)]]);
  if (folds) values.set(SIDEBAR_THREAD_TREE_HANDOFF_FOLDS_KEY, JSON.stringify(folds));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    /** The Threads the extension remembers as expanded. */
    remembered: (): unknown => JSON.parse(values.get(SIDEBAR_THREAD_TREE_EXPANDED_KEY) ?? "[]"),
    /** The handoff chains the extension remembers as expanded, by the Thread each started from. */
    folds: (): unknown => JSON.parse(values.get(SIDEBAR_THREAD_TREE_HANDOFF_FOLDS_KEY) ?? "[]"),
  } satisfies ExpandedStorage & { remembered(): unknown; folds(): unknown };
}

describe("what the tree remembers as expanded", () => {
  /**
   * A Desktop window showing `open`: a project lists a parent, its child and grandchild, and
   * another Thread. Starting it again with the same storage is reopening Desktop.
   */
  function desktopWindow(storage: ExpandedStorage, open: string) {
    document.body.replaceChildren();
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", open);
    const list = document.createElement("div");
    document.body.append(list, composer);
    const harness = createHarness({ storage });
    const parent = makeListRow(list, "parent", "Parent");
    const child = makeListRow(list, "child", "Child");
    const grandchild = makeListRow(list, "grandchild", "Grandchild");
    const other = makeListRow(list, "other", "Other");
    const rows = [parent.row, child.row, grandchild.row, other.row];
    harness.setRows(rows);
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { child: "parent", grandchild: "child" },
      nodes: {
        parent: makeNode(CODEX, "idle", "Parent"),
        child: makeNode(PI, "idle", "Child"),
        grandchild: makeNode(PI, "running", "Grandchild"),
        other: makeNode(CODEX, "idle", "Other"),
      },
    });
    const toggle = () =>
      must(
        parent.row.element.querySelector<HTMLElement>(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="parent"]`),
        "parent toggle",
      );
    const drawn = (threadId: string) =>
      parent.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"]`);
    const expanded = () => parent.item.hasAttribute("data-cx-sidebar-thread-tree-root-expanded");
    /** Desktop reports its rows again, which lays the tree out again. */
    const relayout = () => harness.setRows(rows);
    return { harness, composer, parent, toggle, drawn, expanded, relayout };
  }

  it("expands the open Thread's ancestors for this window only, and remembers none of them", () => {
    const storage = memoryStorage();
    const first = desktopWindow(storage, "grandchild");
    expect(first.expanded()).toBe(true);
    expect(first.drawn("grandchild")?.getAttribute("aria-current")).toBe("page");
    expect(storage.remembered()).toEqual([]);

    // Another Thread is opened, and Desktop is opened again: the tree is collapsed.
    first.composer.setAttribute("data-above-composer-conversation-id", "other");
    first.harness.dispose();
    const second = desktopWindow(storage, "other");
    expect(second.expanded()).toBe(false);
    expect(storage.remembered()).toEqual([]);
  });

  it("remembers a tree the user expands by hand, after Desktop is opened again", () => {
    const storage = memoryStorage();
    const first = desktopWindow(storage, "other");
    expect(first.expanded()).toBe(false);
    first.toggle().click();
    expect(first.expanded()).toBe(true);
    expect(storage.remembered()).toEqual(["parent"]);

    first.harness.dispose();
    const second = desktopWindow(storage, "other");
    expect(second.expanded()).toBe(true);
  });

  it("keeps a revealed ancestor the user collapses closed, and remembers it once expanded by hand", () => {
    const storage = memoryStorage();
    const first = desktopWindow(storage, "grandchild");
    expect(first.expanded()).toBe(true);

    first.toggle().click();
    expect(first.expanded()).toBe(false);
    expect(storage.remembered()).toEqual([]);
    // The same Thread is still open; laying the tree out again does not open it again.
    first.relayout();
    expect(first.expanded()).toBe(false);

    // Expanded by hand, it is the user's own choice now. Its child was only revealed.
    first.toggle().click();
    expect(first.expanded()).toBe(true);
    expect(first.drawn("grandchild")).not.toBeNull();
    expect(storage.remembered()).toEqual(["parent"]);

    first.harness.dispose();
    const second = desktopWindow(storage, "other");
    expect(second.expanded()).toBe(true);
    expect(second.drawn("child")?.getAttribute("aria-expanded")).toBe("false");
    expect(second.drawn("grandchild")).toBeNull();
  });
});

describe("the summary line, the arrows and the keys together", () => {
  /**
   * The busy tree of the preview: a native root with an idle, a waiting and a running child. The
   * running child has an unread child Desktop has no row for and a running child that waits on one
   * more Thread. Threads of one parent sort by id, so the ids give the display order.
   */
  const TITLES: Record<string, string> = {
    p1: "Parent",
    a1: "Idle child",
    a2: "Waiting child",
    a3: "Running child",
    b1: "Unread grandchild",
    b2: "Running grandchild",
    c1: "Waiting great-grandchild",
  };
  const PARENTS = { a1: "p1", a2: "p1", a3: "p1", b1: "a3", b2: "a3", c1: "b2" };
  const STATUSES: Record<string, ThreadTreeNode["status"]> = {
    p1: "idle",
    a1: "idle",
    a2: "waiting",
    a3: "running",
    b1: "idle",
    b2: "running",
    c1: "waiting",
  };
  /** The rows drawn with every level expanded, and with the root's own level only. */
  const ALL = [
    ["a1", null],
    ["a2", null],
    ["a3", "true"],
    ["b1", null],
    ["b2", "true"],
    ["c1", null],
  ];
  const ONE_LEVEL = [
    ["a1", null],
    ["a2", null],
    ["a3", "false"],
  ];

  /**
   * The busy tree in Desktop's scroll area, read in English. `rows` is the order of Desktop's own
   * rows: a child listed above the root draws the tree in place of that child's row.
   */
  async function busyTree(
    options: {
      storage?: ReturnType<typeof memoryStorage>;
      remembered?: readonly string[];
      rows?: readonly string[];
    } = {},
  ) {
    document.documentElement.lang = "en";
    const storage = options.storage ?? memoryStorage(options.remembered);
    const scroll = document.createElement("div");
    scroll.setAttribute("data-app-action-sidebar-scroll", "");
    const list = document.createElement("div");
    scroll.append(list);
    // The main view shows another Thread.
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", "elsewhere");
    document.body.append(scroll, composer);
    const harness = createHarness({ storage }, { watchUnread: true });
    // Desktop lists every Thread but the unread grandchild, which was started outside a project.
    const rows = (options.rows ?? ["p1", "a1", "a2", "a3", "b2", "c1"]).map((threadId) =>
      makeListRow(list, threadId, must(TITLES[threadId]), {
        agentIcon: threadId === "p1" ? "codex" : "pi",
      }),
    );
    harness.setRows(rows.map(({ row }) => row));
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: PARENTS,
      nodes: Object.fromEntries(
        Object.keys(TITLES).map((threadId) => [
          threadId,
          makeNode(
            threadId === "p1" ? CODEX : PI,
            must(STATUSES[threadId]),
            must(TITLES[threadId]),
          ),
        ]),
      ),
    });
    harness.pushUnread(
      Object.fromEntries(Object.keys(TITLES).map((threadId) => [threadId, threadId === "b1"])),
    );
    await settle();

    const find = (selector: string, label: string) =>
      must(list.querySelector<HTMLElement>(selector), label);
    /** The collapsed summary of `threadId` as drawn now. */
    const summary = (threadId: string) =>
      must(
        find(
          `[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="${threadId}"]`,
          `${threadId} expand`,
        ).closest<HTMLElement>(".cxh-tree-summary"),
        `${threadId} summary`,
      );
    return {
      harness,
      storage,
      list,
      root: must(rows[0]),
      summary,
      /** The summary line under a collapsed `threadId`, or null once it is expanded. */
      summaryLine: (threadId: string) =>
        list.querySelector<HTMLElement>(`[${SIDEBAR_TREE_SUMMARY_ATTRIBUTE}="${threadId}"]`),
      /** A segment of a summary, as the acceptance specs find it. */
      segment: (threadId: string, activity: string) =>
        must(
          summary(threadId).querySelector<HTMLElement>(`[data-activity="${activity}"]`),
          `${activity} of ${threadId}`,
        ),
      /** A separator between two segments: text that is only shown. */
      separator: (threadId: string) =>
        must(
          summary(threadId).querySelector<HTMLElement>(":scope > span:not(.cxh-tree-summary-part)"),
          `separator of ${threadId}`,
        ),
      /** The count of all Threads below, which closes the summary. */
      count: (threadId: string) =>
        must(
          [...summary(threadId).querySelectorAll<HTMLElement>(".cxh-tree-summary-part")].at(-1),
          `count of ${threadId}`,
        ),
      expandButton: (threadId: string) =>
        find(`[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="${threadId}"]`, `${threadId} expand`),
      /** The arrow of `threadId`: over a native root's icon, or a drawn row's identity. */
      toggle: (threadId: string) =>
        find(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`, `${threadId} toggle`),
      row: (threadId: string) => find(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"]`, threadId),
      /** The rows drawn, each with whether it is expanded. */
      shown: () =>
        [...list.querySelectorAll(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)]
          .filter((row) => row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE) !== "p1")
          .map((row) => [
            row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
            row.getAttribute("aria-expanded"),
          ]),
      expanded: (threadId: string) =>
        find(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`, `${threadId} toggle`).getAttribute(
          "aria-expanded",
        ) === "true",
      /** Desktop shows a Thread in the main view once it is opened. */
      followOpening: () =>
        harness.openThread.mockImplementation(async (threadId: string) => {
          composer.setAttribute("data-above-composer-conversation-id", threadId);
        }),
    };
  }

  /** A press of the pointer, with Option held when `alt` is set. */
  const press = (target: Element, alt = false) =>
    target.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, altKey: alt }),
    );

  /** Presses `key` where focus is; whether the extension handled it. */
  const key = (name: string) => {
    const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
    must(document.activeElement, "focused element").dispatchEvent(event);
    return event.defaultPrevented;
  };

  /** desktop.css in this document, as on a computer with a mouse: jsdom matches no media feature. */
  async function useDesktopCss(): Promise<void> {
    // This file runs in jsdom, whose URL Node's fs does not take, so both come from Node.
    const { readFileSync } = await vi.importActual<{
      readFileSync(path: URL, encoding: "utf8"): string;
    }>("node:fs");
    const { URL: NodeURL } = await vi.importActual<{ URL: typeof URL }>("node:url");
    const style = document.createElement("style");
    style.textContent = readFileSync(
      new NodeURL("../src/desktop.css", import.meta.url),
      "utf8",
    ).replaceAll("@media (hover: hover) and (pointer: fine)", "@media all");
    document.head.append(style);
    cleanups.push(() => style.remove());
  }

  /** What a parent's icon place shows: its Agent icon or the arrow, one at a time. */
  function shown(toggle: HTMLElement): "icon" | "arrow" {
    const arrow = must(toggle.querySelector(".cxh-tree-chevron"), "arrow");
    // The toggle of a native row lies over Desktop's own icon, right after it.
    const icon = must(
      toggle.classList.contains("cxh-tree-toggle")
        ? toggle.nextElementSibling
        : toggle.querySelector(":scope > :not(.cxh-tree-chevron)"),
      "Agent icon",
    );
    const arrowShown = getComputedStyle(arrow).display !== "none";
    expect(getComputedStyle(icon).visibility === "hidden").toBe(arrowShown);
    return arrowShown ? "arrow" : "icon";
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
  }

  interface Played {
    element: Element;
    keyframes: Keyframe[];
  }

  /** Element.animate as Desktop has it, which jsdom lacks: it records what it is asked to play. */
  function recordAnimations(): Played[] {
    const played: Played[] = [];
    const prototype = Element.prototype as { animate?: Element["animate"] };
    prototype.animate = function (this: Element, keyframes) {
      played.push({ element: this, keyframes: keyframes as Keyframe[] });
      return { onfinish: null, cancel: () => undefined } as unknown as Animation;
    };
    cleanups.push(() => delete prototype.animate);
    return played;
  }

  /** Each arrow turned, by its Thread, with the angle it turned from. */
  const turnsOf = (played: readonly Played[]) =>
    played
      .filter(({ element }) => element.classList.contains("cxh-tree-chevron"))
      .map(({ element, keyframes }) => [
        element.parentElement?.getAttribute(SIDEBAR_TREE_TOGGLE_ATTRIBUTE),
        keyframes[0]?.transform,
      ]);

  /** Errors thrown while the extension handles an event, which jsdom reports on the window. */
  function catchErrors(): unknown[] {
    const errors: unknown[] = [];
    const record = (event: ErrorEvent) => errors.push(event.error ?? event.message);
    window.addEventListener("error", record);
    cleanups.push(() => window.removeEventListener("error", record));
    return errors;
  }

  // 1. A3 × C2
  it("expands every level on an Option-click anywhere on a summary but its waiting and unread segments", async () => {
    const tree = await busyTree();
    const rootTargets: Array<[string, () => Element]> = [
      ["the expand button", () => tree.expandButton("p1")],
      ["the running segment, which is only shown", () => tree.segment("p1", "running")],
      ["a separator", () => tree.separator("p1")],
      ["the count", () => tree.count("p1")],
      ["the summary around them", () => tree.summary("p1")],
    ];
    for (const [label, target] of rootTargets) {
      press(target(), true);
      expect(tree.shown(), label).toEqual(ALL);
      expect(tree.storage.remembered(), label).toEqual(["p1", "a3", "b2"]);
      // An Option-click of the arrow collapses it all again.
      press(tree.toggle("p1"), true);
      expect(tree.expanded("p1"), label).toBe(false);
      expect(tree.storage.remembered(), label).toEqual([]);
    }

    // The summary of a nested parent does the same for the tree below it.
    press(tree.toggle("p1"));
    expect(tree.shown()).toEqual(ONE_LEVEL);
    const nestedTargets: Array<[string, () => Element]> = [
      ["the nested expand button", () => tree.expandButton("a3")],
      ["the nested running segment", () => tree.segment("a3", "running")],
      ["a nested separator", () => tree.separator("a3")],
      ["the nested count", () => tree.count("a3")],
    ];
    for (const [label, target] of nestedTargets) {
      press(target(), true);
      expect(tree.shown(), label).toEqual(ALL);
      expect(tree.storage.remembered(), label).toEqual(["p1", "a3", "b2"]);
      press(tree.toggle("a3"), true);
      expect(tree.shown(), label).toEqual(ONE_LEVEL);
      expect(tree.storage.remembered(), label).toEqual(["p1"]);
    }
    expect(tree.harness.openThread).not.toHaveBeenCalled();
  });

  it("opens the Thread of a waiting or unread segment on an Option-click, and expands nothing", async () => {
    const tree = await busyTree();
    press(tree.segment("p1", "pending"), true);
    press(tree.segment("p1", "unread"), true);
    expect(tree.harness.openThread.mock.calls).toEqual([["a2"], ["b1"]]);
    await settle();
    expect(tree.expanded("p1")).toBe(false);
    expect(tree.storage.remembered()).toEqual([]);

    press(tree.toggle("p1"));
    press(tree.segment("a3", "pending"), true);
    press(tree.segment("a3", "unread"), true);
    expect(tree.harness.openThread.mock.calls).toEqual([["a2"], ["b1"], ["c1"], ["b1"]]);
    await settle();
    expect(tree.shown()).toEqual(ONE_LEVEL);
    expect(tree.storage.remembered()).toEqual(["p1"]);
  });

  // 2. A3 × C1
  it("expands the ancestors of a Thread opened from a summary segment for this window only", async () => {
    const storage = memoryStorage();
    const tree = await busyTree({ storage });
    tree.followOpening();

    press(tree.segment("p1", "pending"));
    await settle();
    expect(tree.row("a2").getAttribute("aria-current")).toBe("page");
    expect(tree.shown()).toEqual(ONE_LEVEL);
    expect(storage.remembered()).toEqual([]);

    // Collapsed by hand, the root shows its summary again; its unread segment reveals two levels.
    press(tree.toggle("p1"));
    expect(tree.expanded("p1")).toBe(false);
    expect(storage.remembered()).toEqual([]);
    press(tree.segment("p1", "unread"));
    await settle();
    expect(tree.row("b1").getAttribute("aria-current")).toBe("page");
    expect(tree.shown()).toEqual([
      ["a1", null],
      ["a2", null],
      ["a3", "true"],
      ["b1", null],
      ["b2", "false"],
    ]);
    expect(storage.remembered()).toEqual([]);

    // A nested parent's segment, pressed with Option held, reveals the rest the same way.
    press(tree.segment("b2", "pending"), true);
    await settle();
    expect(tree.row("c1").getAttribute("aria-current")).toBe("page");
    expect(tree.shown()).toEqual(ALL);
    expect(storage.remembered()).toEqual([]);

    // Desktop opened again on another Thread: the tree is collapsed, as it was before.
    tree.harness.dispose();
    document.body.replaceChildren();
    const again = await busyTree({ storage });
    expect(again.expanded("p1")).toBe(false);
    expect(storage.remembered()).toEqual([]);
  });

  // 3. B2 × A3
  it("turns a collapsed parent's icon into its arrow under the pointer anywhere on its summary, segments included", async () => {
    await useDesktopCss();
    const tree = await busyTree();
    const native = tree.toggle("p1");
    pointAt(document.body, "mouseout");
    expect(shown(native)).toBe("icon");
    const rootTargets: Array<[string, () => Element]> = [
      ["the waiting segment", () => tree.segment("p1", "pending")],
      ["the unread segment", () => tree.segment("p1", "unread")],
      ["the running segment", () => tree.segment("p1", "running")],
      ["a separator", () => tree.separator("p1")],
      ["the count", () => tree.count("p1")],
      ["the expand button", () => tree.expandButton("p1")],
    ];
    for (const [label, target] of rootTargets) {
      pointAt(target());
      expect(shown(native), label).toBe("arrow");
      pointAt(document.body, "mouseout");
      expect(shown(native), label).toBe("icon");
    }

    press(native);
    const nested = tree.toggle("a3");
    expect(shown(nested)).toBe("icon");
    const nestedTargets: Array<[string, () => Element]> = [
      ["the nested waiting segment", () => tree.segment("a3", "pending")],
      ["the nested unread segment", () => tree.segment("a3", "unread")],
      ["the nested running segment", () => tree.segment("a3", "running")],
      ["the nested count", () => tree.count("a3")],
      ["the nested expand button", () => tree.expandButton("a3")],
    ];
    for (const [label, target] of nestedTargets) {
      pointAt(target());
      expect(shown(nested), label).toBe("arrow");
      // The expanded root is not under the pointer: it keeps its icon.
      expect(shown(native), label).toBe("icon");
      pointAt(document.body, "mouseout");
      expect(shown(nested), label).toBe("icon");
    }
  });

  // 4. B3 × C2
  it("turns the arrow of every level an Option-click expands or collapses, and none under Reduce Motion", async () => {
    const errors = catchErrors();
    const played = recordAnimations();
    const tree = await busyTree();

    // Down is a quarter turn clockwise from right, so an arrow that now points down starts a
    // quarter turn back; the levels below are drawn anew, and turn as the root's arrow does.
    press(tree.toggle("p1"), true);
    expect(tree.shown()).toEqual(ALL);
    expect(turnsOf(played)).toEqual([
      ["p1", "rotate(-90deg)"],
      ["a3", "rotate(-90deg)"],
      ["b2", "rotate(-90deg)"],
    ]);

    // Collapsing it all, the levels below leave with their rows; the root's arrow turns back.
    played.length = 0;
    press(tree.toggle("p1"), true);
    expect(turnsOf(played)).toEqual([["p1", "rotate(90deg)"]]);

    // From the summary, and for the tree of a nested parent.
    played.length = 0;
    press(tree.segment("p1", "running"), true);
    expect(turnsOf(played)).toEqual([
      ["p1", "rotate(-90deg)"],
      ["a3", "rotate(-90deg)"],
      ["b2", "rotate(-90deg)"],
    ]);
    played.length = 0;
    press(tree.toggle("a3"), true);
    expect(turnsOf(played)).toEqual([["a3", "rotate(90deg)"]]);
    played.length = 0;
    press(tree.count("a3"), true);
    expect(turnsOf(played)).toEqual([
      ["a3", "rotate(-90deg)"],
      ["b2", "rotate(-90deg)"],
    ]);
    // A plain click still turns the one arrow it changes: a level remembered below it is drawn
    // as it was, without a turn.
    played.length = 0;
    press(tree.toggle("p1"));
    press(tree.toggle("p1"));
    expect(turnsOf(played)).toEqual([
      ["p1", "rotate(90deg)"],
      ["p1", "rotate(-90deg)"],
    ]);
    expect(tree.shown()).toEqual(ALL);
    expect(errors).toEqual([]);

    // Under Reduce Motion nothing turns, however many levels change.
    window.matchMedia = (query: string) =>
      ({ matches: query === "(prefers-reduced-motion: reduce)" }) as MediaQueryList;
    cleanups.push(() => delete (window as { matchMedia?: unknown }).matchMedia);
    played.length = 0;
    press(tree.toggle("p1"), true);
    expect(tree.expanded("p1")).toBe(false);
    press(tree.count("p1"), true);
    expect(tree.shown()).toEqual(ALL);
    press(tree.toggle("a3"), true);
    press(tree.segment("a3", "running"), true);
    expect(tree.shown()).toEqual(ALL);
    expect(played).toEqual([]);
    expect(errors).toEqual([]);
  });

  // 5. D1 × A3
  it("keeps focus on a nested parent's row while → and ← take its summary line away and bring it back", async () => {
    const tree = await busyTree({ remembered: ["p1"] });
    tree.row("a3").focus();
    // Its summary has segments of its own to open: waiting, unread, and the expand button.
    expect(tree.summaryLine("a3")?.querySelectorAll("button")).toHaveLength(3);

    for (let round = 0; round < 2; round += 1) {
      expect(key("ArrowRight")).toBe(true);
      expect(tree.row("a3").getAttribute("aria-expanded")).toBe("true");
      expect(tree.summaryLine("a3")).toBeNull();
      expect(document.activeElement).toBe(tree.row("a3"));

      expect(key("ArrowLeft")).toBe(true);
      expect(tree.row("a3").getAttribute("aria-expanded")).toBe("false");
      expect(tree.summaryLine("a3")).not.toBeNull();
      expect(document.activeElement).toBe(tree.row("a3"));
    }
    expect(tree.storage.remembered()).toEqual(["p1"]);
    expect(tree.harness.openThread).not.toHaveBeenCalled();
  });

  it("keeps focus on the root of a tree drawn in place of a child's row as its summary comes and goes", async () => {
    // The waiting child is listed above its parent, so the tree is drawn in that child's place.
    const tree = await busyTree({ rows: ["a2", "p1", "a1", "a3", "b2", "c1"] });
    const rootRow = () => tree.row("p1");
    rootRow().focus();
    expect(tree.summaryLine("p1")?.querySelectorAll("button")).toHaveLength(3);

    expect(key("ArrowRight")).toBe(true);
    expect(rootRow().getAttribute("aria-expanded")).toBe("true");
    expect(tree.summaryLine("p1")).toBeNull();
    expect(document.activeElement).toBe(rootRow());

    expect(key("ArrowLeft")).toBe(true);
    expect(rootRow().getAttribute("aria-expanded")).toBe("false");
    expect(tree.summaryLine("p1")).not.toBeNull();
    expect(document.activeElement).toBe(rootRow());
  });

  // 6. B1 × D1
  it("shows a row expanded with → with its Agent icon at rest, not the arrow", async () => {
    await useDesktopCss();
    const tree = await busyTree({ remembered: ["p1"] });
    pointAt(document.body, "mouseout");
    tabTo(tree.row("a3"));
    expect(shown(tree.toggle("a3"))).toBe("icon");

    expect(key("ArrowRight")).toBe(true);
    const row = tree.row("a3");
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(row);
    expect(shown(tree.toggle("a3"))).toBe("icon");
    // A browser keeps the keyboard's focus ring on the row drawn again; jsdom loses track of it
    // there, so focus comes back from the keyboard once more to look at the row as it shows then.
    tabTo(row);
    expect(row.matches(":focus-visible")).toBe(true);
    expect(shown(tree.toggle("a3"))).toBe("icon");

    // Under the pointer, or with focus on the arrow itself, it still turns into the arrow.
    pointAt(row);
    expect(shown(tree.toggle("a3"))).toBe("arrow");
    pointAt(document.body, "mouseout");
    expect(shown(tree.toggle("a3"))).toBe("icon");
    tabTo(tree.toggle("a3"));
    expect(shown(tree.toggle("a3"))).toBe("arrow");

    // Collapsed again with ←, the row shows its icon too.
    tabTo(row);
    expect(key("ArrowLeft")).toBe(true);
    expect(tree.row("a3").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(tree.row("a3"));
    expect(shown(tree.toggle("a3"))).toBe("icon");
    tabTo(tree.row("a3"));
    expect(shown(tree.toggle("a3"))).toBe("icon");
  });
});

describe("the color of the way to the open Thread", () => {
  const PATH_MARK = "data-cx-sidebar-thread-tree-path-";
  /** The path color marks on the document, as the host's `api.dom.mark` writes them. */
  const pathMarks = () =>
    [...document.documentElement.attributes]
      .map(({ name }) => name)
      .filter((name) => name.startsWith(PATH_MARK));

  /** The extension's settings as Desktop keeps them, saved from its own settings form. */
  function settings(initial: Record<string, unknown>) {
    const listeners = new Set<(values: Record<string, unknown>) => void>();
    let values = { ...initial };
    const storage: DesktopExtensionStorageApi = {
      get: async () => ({ ...values }),
      set: async (next) => {
        values = { ...next };
        return { ...values };
      },
      onChange(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    return {
      storage,
      listeners,
      save(next: Record<string, unknown>) {
        values = { ...next };
        for (const listener of [...listeners]) listener({ ...values });
      },
    };
  }

  it("takes the color picked in the extension's settings and follows later changes", async () => {
    const picked = settings({ pathColor: "purple" });
    const harness = createHarness({}, { storage: picked.storage });
    await settle();
    expect(pathMarks()).toEqual([`${PATH_MARK}purple`]);

    picked.save({ pathColor: "rose" });
    expect(pathMarks()).toEqual([`${PATH_MARK}rose`]);
    picked.save({ pathColor: "accent" });
    expect(pathMarks()).toEqual([`${PATH_MARK}accent`]);
    // The default, or a value this version does not know, keeps the guides' own color.
    picked.save({ pathColor: "neutral" });
    expect(pathMarks()).toEqual([]);
    picked.save({ pathColor: "rose" });
    picked.save({ pathColor: "magenta" });
    expect(pathMarks()).toEqual([]);

    // Turning the extension off takes the mark and the subscription away.
    picked.save({ pathColor: "green" });
    harness.dispose();
    expect(pathMarks()).toEqual([]);
    expect(picked.listeners.size).toBe(0);
  });

  it("gives the marks their colors from a stylesheet it puts in the document while it runs", async () => {
    /** The extension's own stylesheets in the document's head that give the way a color. */
    const colorStyles = () =>
      [...document.head.querySelectorAll("style")].filter((style) =>
        style.textContent.includes("--cxh-path-color:"),
      );
    const picked = settings({ pathColor: "purple" });
    const harness = createHarness({}, { storage: picked.storage });
    await settle();
    expect(colorStyles()).toHaveLength(1);
    // The colors of src/path-color.ts, under the marks the host writes on the document.
    const pathColor = () =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--cxh-path-color")
        .replace(/\s+/gu, "");
    const [light, dark] = PATH_COLOR_VALUES.purple;
    expect(pathColor()).toBe(`light-dark(${light},${dark})`);
    picked.save({ pathColor: "accent" });
    expect(pathColor()).toBe("var(--color-accent,#0285ff)");

    harness.dispose();
    expect(colorStyles()).toHaveLength(0);
  });

  it("keeps a change saved while the settings are still being read", async () => {
    let answer: (values: Record<string, unknown>) => void = () => undefined;
    const picked = settings({});
    const storage: DesktopExtensionStorageApi = {
      ...picked.storage,
      get: () => new Promise((resolve) => (answer = resolve)),
    };
    createHarness({}, { storage });
    picked.save({ pathColor: "green" });
    answer({ pathColor: "purple" });
    await settle();
    expect(pathMarks()).toEqual([`${PATH_MARK}green`]);
  });

  it("keeps the guides' own color, without failing, when the host cannot give the settings", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // codexhost before Desktop scripts had storage.
    createHarness();
    await settle();
    expect(pathMarks()).toEqual([]);

    const unreadable = settings({});
    createHarness(
      {},
      {
        storage: {
          ...unreadable.storage,
          get: async () => {
            throw new Error("Desktop extension storage API is unavailable");
          },
          onChange() {
            throw new Error("Desktop extension storage API is unavailable");
          },
        },
      },
    );
    await settle();
    expect(pathMarks()).toEqual([]);
    warn.mockRestore();
  });
});

describe("the visual marks together with the summary, the arrows and the keys", () => {
  /**
   * The busy tree of the preview: a native root with an idle, a waiting and a running child. The
   * running child has an unread child Desktop has no row for and a running child that waits on one
   * more Thread. Threads of one parent sort by id, so the ids give the display order.
   */
  const TITLES: Record<string, string> = {
    p1: "Parent",
    a1: "Idle child",
    a2: "Waiting child",
    a3: "Running child",
    b1: "Unread grandchild",
    b2: "Running grandchild",
    c1: "Waiting great-grandchild",
  };
  const PARENTS = { a1: "p1", a2: "p1", a3: "p1", b1: "a3", b2: "a3", c1: "b2" };
  const STATUSES: Record<string, ThreadTreeNode["status"]> = {
    p1: "idle",
    a1: "idle",
    a2: "waiting",
    a3: "running",
    b1: "idle",
    b2: "running",
    c1: "waiting",
  };
  const ALL = [
    ["a1", null],
    ["a2", null],
    ["a3", "true"],
    ["b1", null],
    ["b2", "true"],
    ["c1", null],
  ];
  /** The way up from the running grandchild: the groups it runs through and the branches. */
  const WAY_TO_B2 = [
    ["group:p1", ""],
    ["a1", "pass"],
    ["a2", "pass"],
    ["a3", "turn"],
    ["group:a3", ""],
    ["b1", "pass"],
    ["b2", "turn"],
  ];
  const WAY_TO_B1 = [
    ["group:p1", ""],
    ["a1", "pass"],
    ["a2", "pass"],
    ["a3", "turn"],
    ["group:a3", ""],
    ["b1", "turn"],
  ];
  /** The way as far as the tree shows it while a3, above the open Thread, is collapsed. */
  const WAY_TO_A3 = [
    ["group:p1", ""],
    ["a1", "pass"],
    ["a2", "pass"],
    ["a3", "turn"],
  ];
  const PATH_MARK = "data-cx-sidebar-thread-tree-path-";

  /** The extension's settings as Desktop keeps them, saved from its own settings form. */
  function settings(initial: Record<string, unknown>) {
    const listeners = new Set<(values: Record<string, unknown>) => void>();
    let values = { ...initial };
    const storage: DesktopExtensionStorageApi = {
      get: async () => ({ ...values }),
      set: async (next) => {
        values = { ...next };
        return { ...values };
      },
      onChange(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    return {
      storage,
      save(next: Record<string, unknown>) {
        values = { ...next };
        for (const listener of [...listeners]) listener({ ...values });
      },
    };
  }

  /** The path color marks on the document, as the host's `api.dom.mark` writes them. */
  const pathMarks = () =>
    [...document.documentElement.attributes]
      .map(({ name }) => name)
      .filter((name) => name.startsWith(PATH_MARK));

  /** Each element on the way to the open Thread, a branch by its Thread, a group by its parent's. */
  const pathIn = (scope: Element) =>
    [...scope.querySelectorAll<HTMLElement>(`[${SIDEBAR_TREE_PATH_ATTRIBUTE}]`)].map((element) => {
      const value = element.getAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE);
      const own = (holder: Element | null) =>
        holder
          ?.querySelector(`:scope > [${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)
          ?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE);
      if (element.classList.contains("cxh-tree-branch")) return [own(element), value];
      return [
        `group:${element.getAttribute(SIDEBAR_TREE_CHILDREN_ATTRIBUTE) ?? own(element.parentElement)}`,
        value,
      ];
    });

  /**
   * The busy tree in Desktop's scroll area, read in English, with the main view showing `open`.
   * Opening a Thread shows it there, as Desktop does. `extensionSettings` is what Desktop hands
   * the script next to its API; an older host hands none.
   */
  async function busyTree(
    options: {
      open?: string;
      remembered?: readonly string[];
      extensionSettings?: DesktopExtensionStorageApi;
    } = {},
  ) {
    document.documentElement.lang = "en";
    const storage = memoryStorage(options.remembered);
    const scroll = document.createElement("div");
    scroll.setAttribute("data-app-action-sidebar-scroll", "");
    const list = document.createElement("div");
    scroll.append(list);
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", options.open ?? "elsewhere");
    document.body.append(scroll, composer);
    const harness = createHarness(
      { storage },
      {
        watchUnread: true,
        ...(options.extensionSettings ? { storage: options.extensionSettings } : {}),
      },
    );
    const rows = ["p1", "a1", "a2", "a3", "b2", "c1"].map((threadId) =>
      makeListRow(list, threadId, must(TITLES[threadId]), {
        agentIcon: threadId === "p1" ? "codex" : "pi",
      }),
    );
    harness.setRows(rows.map(({ row }) => row));
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: PARENTS,
      nodes: Object.fromEntries(
        Object.keys(TITLES).map((threadId) => [
          threadId,
          makeNode(
            threadId === "p1" ? CODEX : PI,
            must(STATUSES[threadId]),
            must(TITLES[threadId]),
          ),
        ]),
      ),
    });
    harness.pushUnread(
      Object.fromEntries(Object.keys(TITLES).map((threadId) => [threadId, threadId === "b1"])),
    );
    await settle();
    harness.openThread.mockImplementation(async (threadId: string) => {
      composer.setAttribute("data-above-composer-conversation-id", threadId);
    });
    const find = (selector: string, label: string) =>
      must(list.querySelector<HTMLElement>(selector), label);
    const summary = (threadId: string) =>
      must(
        find(
          `[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}="${threadId}"]`,
          `${threadId} expand`,
        ).closest<HTMLElement>(".cxh-tree-summary"),
        `${threadId} summary`,
      );
    return {
      harness,
      storage,
      list,
      segment: (threadId: string, activity: string) =>
        must(
          summary(threadId).querySelector<HTMLElement>(`[data-activity="${activity}"]`),
          `${activity} of ${threadId}`,
        ),
      count: (threadId: string) =>
        must(
          [...summary(threadId).querySelectorAll<HTMLElement>(".cxh-tree-summary-part")].at(-1),
          `count of ${threadId}`,
        ),
      toggle: (threadId: string) =>
        find(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`, `${threadId} toggle`),
      row: (threadId: string) => find(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"]`, threadId),
      expanded: (threadId: string) =>
        find(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`, `${threadId} toggle`).getAttribute(
          "aria-expanded",
        ) === "true",
      shown: () =>
        [...list.querySelectorAll(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)].map((row) => [
          row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
          row.getAttribute("aria-expanded"),
        ]),
      pathOf: () => pathIn(list),
    };
  }

  /**
   * Two handoff groups whose members each delegated Threads of their own: a pair (h2 continues
   * h1) and a chain (k3 continues k2, which continues k1). `rows` is the order of Desktop's own
   * rows, which decides where each group stands: on its newest Thread's row, or in place of the
   * row of the member listed first.
   */
  const HANDOFF_TITLES: Record<string, string> = {
    h2: "Evaluate the payment SDK",
    h1: "Evaluate the payment SDK",
    c1: "Compare the fees",
    c2: "Check the refund API",
    c3: "Collect compliance rules",
    c4: "Write the callback sample",
    k3: "Write the integration guide",
    k2: "Write the integration guide",
    k1: "Write the integration guide",
    d0: "Proofread the error codes",
    d1: "Document the rate limits",
    d2: "Investigate the order timeouts",
    d3: "Collect the samples",
    t3: "Fix the cart count",
    t4: "Upgrade the dependencies",
  };
  const HANDOFF_PARENTS = {
    c1: "h2",
    c2: "h2",
    c3: "h1",
    c4: "h1",
    d0: "k3",
    d1: "k2",
    d2: "k2",
    d3: "k1",
  };
  const HANDOFF_STATUSES: Record<string, ThreadTreeNode["status"]> = {
    c1: "running",
    c2: "waiting",
    d0: "running",
    d1: "waiting",
    d2: "running",
  };
  const HANDOFF_UNREAD = new Set(["c3", "d3"]);
  /** The pair on its newest Thread's own row; the chain in place of its middle Thread's row. */
  const ON_NEWEST_PAIR = ["h2", "t3", "k2", "k3", "t4", "h1", "k1"];
  /** The pair in place of its older Thread's row; the chain on its newest Thread's own row. */
  const ON_NEWEST_CHAIN = ["h1", "t3", "k3", "h2", "t4", "k2", "k1"];

  /**
   * `remembered` are the Threads expanded at first; `folds` the chains whose older Threads show, by
   * the Thread each started from: both of them unless said otherwise.
   */
  async function handoffTrees(
    rows: readonly string[],
    remembered: readonly string[] = [],
    folds: readonly string[] = ["h1", "k1"],
  ) {
    document.documentElement.lang = "en";
    const scroll = document.createElement("div");
    scroll.setAttribute("data-app-action-sidebar-scroll", "");
    const list = document.createElement("div");
    scroll.append(list);
    document.body.append(scroll);
    const harness = createHarness(
      { storage: memoryStorage(remembered, folds) },
      { watchUnread: true },
    );
    const made = rows.map((threadId) =>
      makeListRow(list, threadId, must(HANDOFF_TITLES[threadId]), { agentIcon: "codex" }),
    );
    harness.setRows(made.map(({ row }) => row));
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: HANDOFF_PARENTS,
      handoffs: {
        h2: { sourceThreadId: "h1", createdAtMs: 30 },
        k3: { sourceThreadId: "k2", createdAtMs: 20 },
        k2: { sourceThreadId: "k1", createdAtMs: 10 },
      },
      nodes: Object.fromEntries(
        Object.entries(HANDOFF_TITLES).map(([threadId, title]) => [
          threadId,
          makeNode(CODEX, HANDOFF_STATUSES[threadId] ?? "idle", title),
        ]),
      ),
    });
    harness.pushUnread(
      Object.fromEntries(
        Object.keys(HANDOFF_TITLES).map((threadId) => [threadId, HANDOFF_UNREAD.has(threadId)]),
      ),
    );
    await settle();
    await settle();
    const itemOf = (threadId: string) => must(made[rows.indexOf(threadId)], `${threadId} row`).item;
    const find = (selector: string, label: string) =>
      must(list.querySelector<HTMLElement>(selector), label);
    const summaryLine = (threadId: string) =>
      find(`[${SIDEBAR_TREE_SUMMARY_ATTRIBUTE}="${threadId}"]`, `${threadId} summary line`);
    return {
      harness,
      list,
      itemOf,
      summaryLine,
      /** The segment of a member's summary that opens a Thread. */
      jump: (threadId: string) =>
        must(
          summaryLine(threadId).querySelector<HTMLElement>("[data-codexhost-sidebar-tree-jump]"),
          `${threadId} jump`,
        ),
      count: (threadId: string) =>
        must(
          [...summaryLine(threadId).querySelectorAll<HTMLElement>(".cxh-tree-summary-part")].at(-1),
          `${threadId} count`,
        ),
      toggle: (threadId: string) =>
        find(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`, `${threadId} toggle`),
      row: (threadId: string) => find(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"]`, threadId),
      title: (threadId: string) =>
        find(
          `[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"] > .cxh-tree-title`,
          `${threadId} title`,
        ),
    };
  }

  /**
   * The members of a handoff group drawn by codexhost, in order: each as the newest Thread or an
   * older one, with what its branch holds, its row first.
   */
  const membersIn = (group: Element) =>
    [...group.querySelectorAll<HTMLElement>(":scope > .cxh-tree-branch")].map((branch) => [
      branch
        .querySelector(`:scope > [${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)
        ?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
      branch.hasAttribute("data-handed-off") ? "older" : "newest",
      [...branch.children].map((child) => child.classList[0]),
    ]);

  /** A press of the pointer, with Option held when `alt` is set. */
  const press = (target: Element, alt = false) =>
    target.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, altKey: alt }),
    );

  /** Presses `key` where focus is; whether the extension handled it. */
  const key = (name: string) => {
    const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
    must(document.activeElement, "focused element").dispatchEvent(event);
    return event.defaultPrevented;
  };

  /** desktop.css in this document, as on a computer with a mouse: jsdom matches no media feature. */
  async function useDesktopCss(): Promise<string> {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../src/desktop.css"),
      "utf8",
    ).replaceAll("@media (hover: hover) and (pointer: fine)", "@media all");
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    cleanups.push(() => style.remove());
    return css;
  }

  /**
   * The rule of desktop.css that sets the older Threads of a handoff group behind the newest one.
   * jsdom resolves no `var()` colors, so a title is behind when the rule's selector matches.
   */
  function behindSelector(css: string): string {
    const rules = [...css.replace(/\/\*[\s\S]*?\*\//gu, "").matchAll(/([^{}]+)\{([^{}]*)\}/gu)];
    const rule = rules.find(
      ([, selector = "", body = ""]) =>
        selector.includes("[data-handed-off]") &&
        selector.includes(".cxh-tree-title") &&
        body.includes("--color-text-tertiary"),
    );
    return must(rule?.[1], "the rule that sets earlier Threads behind")
      .replace(/\s+/gu, " ")
      .trim();
  }

  /** What a parent's icon place shows: its Agent icon or the arrow, one at a time. */
  function shown(toggle: HTMLElement): "icon" | "arrow" {
    const arrow = must(toggle.querySelector(".cxh-tree-chevron"), "arrow");
    const icon = must(
      toggle.classList.contains("cxh-tree-toggle")
        ? toggle.nextElementSibling
        : toggle.querySelector(":scope > :not(.cxh-tree-chevron)"),
      "Agent icon",
    );
    const arrowShown = getComputedStyle(arrow).display !== "none";
    expect(getComputedStyle(icon).visibility === "hidden").toBe(arrowShown);
    return arrowShown ? "arrow" : "icon";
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
  }

  /** Errors thrown while the extension handles an event, which jsdom reports on the window. */
  function catchErrors(): unknown[] {
    const errors: unknown[] = [];
    const record = (event: ErrorEvent) => errors.push(event.error ?? event.message);
    window.addEventListener("error", record);
    cleanups.push(() => window.removeEventListener("error", record));
    return errors;
  }

  // 1. V4 × A3 × C1
  it("draws the way to a Thread opened from a summary segment, and remembers none of the ancestors opened for it", async () => {
    const tree = await busyTree();
    expect(tree.pathOf()).toEqual([]);

    press(tree.segment("p1", "pending"));
    await settle();
    expect(tree.row("a2").getAttribute("aria-current")).toBe("page");
    expect(tree.pathOf()).toEqual([
      ["group:p1", ""],
      ["a1", "pass"],
      ["a2", "turn"],
    ]);
    expect(tree.storage.remembered()).toEqual([]);

    // The unread grandchild Desktop lists nowhere, from the nested parent's summary.
    press(tree.segment("a3", "unread"));
    await settle();
    expect(tree.row("b1").getAttribute("aria-current")).toBe("page");
    expect(tree.pathOf()).toEqual(WAY_TO_B1);
    expect(tree.storage.remembered()).toEqual([]);

    // One level deeper, with Option held: the waiting great-grandchild.
    press(tree.segment("b2", "pending"), true);
    await settle();
    expect(tree.row("c1").getAttribute("aria-current")).toBe("page");
    expect(tree.pathOf()).toEqual([
      ...WAY_TO_B2.slice(0, -2),
      ["b1", "pass"],
      ["b2", "turn"],
      ["group:b2", ""],
      ["c1", "turn"],
    ]);
    expect(tree.storage.remembered()).toEqual([]);
  });

  // 2. V4 × C2
  it("keeps the way to the open Thread right while Option expands or collapses whole trees", async () => {
    const tree = await busyTree({ open: "b2" });
    expect(tree.pathOf()).toEqual(WAY_TO_B2);

    // Collapsed all, the open Thread is not drawn, and neither is a way to it.
    press(tree.toggle("p1"), true);
    expect(tree.expanded("p1")).toBe(false);
    expect(tree.pathOf()).toEqual([]);
    // Expanded all, the way is drawn again in the rows drawn anew; b2's own children are off it.
    press(tree.toggle("p1"), true);
    expect(tree.shown()).toEqual(ALL);
    expect(tree.pathOf()).toEqual(WAY_TO_B2);

    // The whole tree of the nested parent, from its arrow and from its summary. Collapsed, it
    // hides the open Thread, and the way runs as far as the tree shows it: into a3.
    press(tree.toggle("a3"), true);
    expect(tree.pathOf()).toEqual(WAY_TO_A3);
    press(tree.count("a3"), true);
    expect(tree.shown()).toEqual(ALL);
    expect(tree.pathOf()).toEqual(WAY_TO_B2);
  });

  // 3. V4 × D1
  it("keeps the way to the open Thread right while → and ← expand and collapse rows", async () => {
    const tree = await busyTree({ open: "b2" });
    tree.row("a3").focus();

    expect(key("ArrowLeft")).toBe(true);
    expect(tree.expanded("a3")).toBe(false);
    expect(tree.pathOf()).toEqual(WAY_TO_A3);
    expect(key("ArrowRight")).toBe(true);
    expect(tree.pathOf()).toEqual(WAY_TO_B2);
    expect(document.activeElement).toBe(tree.row("a3"));

    // Down to the open Thread itself: expanding and collapsing it keeps the way up to it.
    expect(key("ArrowRight")).toBe(true);
    expect(key("ArrowDown")).toBe(true);
    expect(document.activeElement).toBe(tree.row("b2"));
    expect(key("ArrowRight")).toBe(true);
    expect(tree.expanded("b2")).toBe(true);
    expect(tree.pathOf()).toEqual(WAY_TO_B2);
    expect(key("ArrowLeft")).toBe(true);
    expect(tree.expanded("b2")).toBe(false);
    expect(tree.pathOf()).toEqual(WAY_TO_B2);
    expect(document.activeElement).toBe(tree.row("b2"));
  });

  // 4. The handoff fold × A2/A3
  it("puts the line of the older Threads after the newest one's summary line, each member's own summary under its row", async () => {
    for (const [rows, pairOnRow] of [
      [ON_NEWEST_PAIR, true],
      [ON_NEWEST_CHAIN, false],
    ] as const) {
      const tree = await handoffTrees(rows);
      const row = "cxh-tree-row";
      const line = "cxh-tree-summary-line";
      const fold = "cxh-tree-handoff-fold";
      // On a native root: its row, its summary line, then the line of the older Threads and them.
      const native = pairOnRow ? "h2" : "k3";
      const item = tree.itemOf(native);
      const head = tree.summaryLine(native);
      expect(head.parentElement).toBe(item);
      expect(head.previousElementSibling?.hasAttribute("data-app-action-sidebar-thread-row")).toBe(
        true,
      );
      const later = must(
        item.querySelector(`:scope > [data-codexhost-sidebar-tree-handoff="${native}"]`),
        "the later members",
      );
      expect(head.nextElementSibling).toBe(later);
      expect(later.firstElementChild?.className).toBe(fold);
      expect(membersIn(later)).toEqual(
        pairOnRow
          ? [["h1", "older", [row, line]]]
          : [
              ["k2", "older", [row, line]],
              ["k1", "older", [row, line]],
            ],
      );
      // A group drawn in place of a member's row: every member is a branch, its summary line in
      // it, and the newest one's branch ends with the line of the older Threads.
      const drawnIn = tree.itemOf(pairOnRow ? "k2" : "h1");
      const drawn = must(drawnIn.querySelector(":scope > .cxh-tree-virtual"), "drawn group");
      expect(membersIn(drawn)).toEqual(
        pairOnRow
          ? [
              ["k3", "newest", [row, line, fold]],
              ["k2", "older", [row, line]],
              ["k1", "older", [row, line]],
            ]
          : [
              ["h2", "newest", [row, line, fold]],
              ["h1", "older", [row, line]],
            ],
      );

      // The summaries are the new ones: most urgent first, and segments that open a Thread.
      expect(tree.summaryLine("k2").querySelector(".cxh-tree-summary")?.textContent).toBe(
        "1 waiting · 1 running · 2 total",
      );
      for (const [member, opens] of [
        ["h2", "c2"],
        ["h1", "c3"],
        ["k2", "d1"],
        ["k1", "d3"],
      ] as const) {
        tree.harness.openThread.mockClear();
        press(tree.jump(member));
        expect(tree.harness.openThread.mock.calls, member).toEqual([[opens]]);
      }
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });

  // 5. V3 × B2
  it("brings an earlier Thread's title forward with its arrow under the pointer on its row or summary, and with focus in either", async () => {
    const css = await useDesktopCss();
    const behind = behindSelector(css);
    const tree = await handoffTrees(ON_NEWEST_PAIR);
    const isBehind = (threadId: string) => tree.title(threadId).matches(behind);
    pointAt(document.body, "mouseout");
    expect(isBehind("k3")).toBe(false);

    for (const member of ["k2", "k1", "h1"]) {
      expect(isBehind(member), member).toBe(true);
      expect(shown(tree.toggle(member)), member).toBe("icon");
      for (const [label, target] of [
        ["its title", () => tree.title(member)],
        ["the count of its summary", () => tree.count(member)],
        ["a segment of its summary", () => tree.jump(member)],
      ] as const) {
        pointAt(target());
        expect(isBehind(member), `${member}, ${label}`).toBe(false);
        expect(shown(tree.toggle(member)), `${member}, ${label}`).toBe("arrow");
        pointAt(document.body, "mouseout");
        expect(isBehind(member), `${member}, after ${label}`).toBe(true);
        expect(shown(tree.toggle(member))).toBe("icon");
      }
      // Keyboard focus on its row, or on a segment of its summary.
      for (const target of [tree.row(member), tree.jump(member)]) {
        tabTo(target);
        expect(isBehind(member), `${member}, focus`).toBe(false);
        target.blur();
        expect(isBehind(member)).toBe(true);
      }
    }
  });

  // 6. V3 × B1
  it("shows the Agent icon of every expanded member at rest, the earlier ones still behind", async () => {
    const css = await useDesktopCss();
    const behind = behindSelector(css);
    for (const rows of [ON_NEWEST_PAIR, ON_NEWEST_CHAIN]) {
      const tree = await handoffTrees(rows, ["h2", "h1", "k3", "k2", "k1"]);
      pointAt(document.body, "mouseout");
      for (const member of ["h2", "h1", "k3", "k2", "k1"]) {
        expect(tree.toggle(member).getAttribute("aria-expanded"), member).toBe("true");
        expect(shown(tree.toggle(member)), member).toBe("icon");
      }
      for (const member of ["h1", "k2", "k1"])
        expect(tree.title(member).matches(behind), member).toBe(true);
      const drawnFirst = rows === ON_NEWEST_PAIR ? "k3" : "h2";
      expect(tree.title(drawnFirst).matches(behind)).toBe(false);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
      await useDesktopCss();
    }
  });

  // 7. R3
  it("draws the way in the color the settings pick through summary jumps, Option-clicks and arrow keys, and keeps the default without settings", async () => {
    const errors = catchErrors();
    await useDesktopCss();
    const picked = settings({ pathColor: "neutral" });
    const tree = await busyTree({ extensionSettings: picked.storage });
    const colorOnTheWay = () =>
      [...tree.list.querySelectorAll<HTMLElement>(`[${SIDEBAR_TREE_PATH_ATTRIBUTE}]`)].map(
        (element) =>
          getComputedStyle(element).getPropertyValue("--cxh-path-color").replace(/\s/gu, ""),
      );
    press(tree.segment("p1", "unread"));
    await settle();
    expect(tree.pathOf()).toEqual(WAY_TO_B1);
    expect(pathMarks()).toEqual([]);
    expect(new Set(colorOnTheWay())).toEqual(new Set([""]));

    // Desktop's settings form saves purple: the way takes it at once.
    picked.save({ pathColor: "purple" });
    expect(pathMarks()).toEqual([`${PATH_MARK}purple`]);
    expect(new Set(colorOnTheWay())).toEqual(new Set(["light-dark(#751ed9,#b377f8)"]));

    // Option collapses and expands it all; the keys collapse and expand the nested parent.
    press(tree.toggle("p1"), true);
    expect(tree.pathOf()).toEqual([]);
    press(tree.toggle("p1"), true);
    expect(tree.pathOf()).toEqual(WAY_TO_B1);
    tree.row("a3").focus();
    expect(key("ArrowLeft")).toBe(true);
    expect(tree.pathOf()).toEqual(WAY_TO_A3);
    expect(key("ArrowRight")).toBe(true);
    expect(tree.pathOf()).toEqual(WAY_TO_B1);
    expect(pathMarks()).toEqual([`${PATH_MARK}purple`]);
    expect(new Set(colorOnTheWay())).toEqual(new Set(["light-dark(#751ed9,#b377f8)"]));
    picked.save({ pathColor: "neutral" });
    expect(pathMarks()).toEqual([]);

    // A host that hands no settings: the same steps, in the default color, and nothing fails.
    for (const stop of cleanups.splice(0)) stop();
    document.body.replaceChildren();
    const plainErrors = catchErrors();
    await useDesktopCss();
    const plain = await busyTree();
    press(plain.segment("p1", "unread"));
    await settle();
    press(plain.toggle("p1"), true);
    press(plain.toggle("p1"), true);
    expect(plain.pathOf()).toEqual(WAY_TO_B1);
    expect(pathMarks()).toEqual([]);
    expect(errors).toEqual([]);
    expect(plainErrors).toEqual([]);
  });
});

describe("sibling order by delegation time on Desktop", () => {
  /** 2026-11-30, and a minute after it. */
  const T = Date.UTC(2026, 10, 30);
  const MINUTE = 60_000;

  /** An expanded parent with only its own Desktop row mounted; its children are drawn. */
  function setup(host: { watchUnread?: boolean } = {}) {
    document.documentElement.lang = "en";
    const harness = createHarness(
      { storage: { getItem: () => JSON.stringify(["parent"]), setItem: () => undefined } },
      host,
    );
    const list = document.createElement("div");
    document.body.append(list);
    const parent = makeListRow(list, "parent", "Parent");
    harness.setRows([parent.row]);
    return { harness, parent };
  }
  /** The parent's tree with these children. */
  const tree = (children: Record<string, ThreadTreeNode>, revision = 1) => ({
    revision,
    truncated: false,
    parents: Object.fromEntries(Object.keys(children).map((id) => [id, "parent"])),
    nodes: { parent: makeNode(PI, "idle", "Parent"), ...children },
  });
  /** The children drawn under the parent, top to bottom. */
  const shown = (item: HTMLElement) =>
    [...item.querySelectorAll<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)].map((row) =>
      row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
    );

  it("puts the newest delegation first, whatever the ids say", () => {
    const { harness, parent } = setup();
    // Delegated in this order: ① to ⑤. Codex ids carry the time; the others are random.
    const children = {
      "019b0a10": makeNode(CODEX, "idle", "① First"),
      c41d7e02: makeNode(PI, "idle", "② Second"),
      "019b0a3c": makeNode(CODEX, "idle", "③ Third"),
      "2f9e0b6a": makeNode(PI, "idle", "④ Fourth"),
      "8a53c1d4": makeNode(PI, "idle", "⑤ Fifth"),
    };
    harness.setTree(tree(children));
    expect(shown(parent.item)).toEqual(["019b0a10", "019b0a3c", "2f9e0b6a", "8a53c1d4", "c41d7e02"]);

    harness.setTree({
      ...tree(children, 2),
      delegations: {
        "019b0a10": { createdAtMs: T },
        c41d7e02: { createdAtMs: T + MINUTE },
        "019b0a3c": { createdAtMs: T + 2 * MINUTE },
        "2f9e0b6a": { createdAtMs: T + 3 * MINUTE },
        "8a53c1d4": { createdAtMs: T + 4 * MINUTE },
      },
    });
    expect(shown(parent.item)).toEqual(["8a53c1d4", "2f9e0b6a", "019b0a3c", "c41d7e02", "019b0a10"]);
  });

  it("keeps every child in place when its state, title, unread mark or activity changes", async () => {
    const { harness, parent } = setup({ watchUnread: true });
    const delegations = {
      x1: { createdAtMs: T },
      x2: { createdAtMs: T + MINUTE },
      x3: { createdAtMs: T + 2 * MINUTE },
    };
    harness.setTree({
      ...tree({
        x1: { ...makeNode(PI, "idle", "One"), updatedAtMs: T },
        x2: { ...makeNode(PI, "idle", "Two"), updatedAtMs: T + MINUTE },
        x3: { ...makeNode(PI, "idle", "Three"), updatedAtMs: T + 2 * MINUTE },
      }),
      delegations,
    });
    harness.pushUnread({ parent: false, x1: false, x2: false, x3: false });
    await settle();
    expect(shown(parent.item)).toEqual(["x3", "x2", "x1"]);

    // The oldest child gets a new message and runs; another waits; one has a result unread.
    harness.setTree({
      ...tree(
        {
          x1: { ...makeNode(PI, "running", "One, renamed"), updatedAtMs: T + 10 * MINUTE },
          x2: { ...makeNode(PI, "idle", "Two"), updatedAtMs: T + MINUTE },
          x3: { ...makeNode(PI, "waiting", "Three"), updatedAtMs: T + 9 * MINUTE },
        },
        2,
      ),
      delegations,
    });
    harness.pushUnread({ parent: false, x1: false, x2: true, x3: false });
    await settle();
    expect(shown(parent.item)).toEqual(["x3", "x2", "x1"]);
    expect(
      parent.item
        .querySelector(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="x2"] .cxh-tree-status`)
        ?.getAttribute("data-status"),
    ).toBe("unread");
  });

  it("puts a new delegation right under its parent and moves the others down one row", () => {
    const { harness, parent } = setup();
    const children = {
      x1: makeNode(PI, "idle", "One"),
      x2: makeNode(PI, "idle", "Two"),
      x3: makeNode(PI, "idle", "Three"),
    };
    const delegations = {
      x1: { createdAtMs: T },
      x2: { createdAtMs: T + MINUTE },
      x3: { createdAtMs: T + 2 * MINUTE },
    };
    harness.setTree({ ...tree(children), delegations });
    expect(shown(parent.item)).toEqual(["x3", "x2", "x1"]);

    // Its id sorts last; its delegation is the newest.
    harness.setTree({
      ...tree({ ...children, z9: makeNode(CODEX, "running", "New") }, 2),
      delegations: { ...delegations, z9: { createdAtMs: T + 3 * MINUTE } },
    });
    expect(shown(parent.item)).toEqual(["z9", "x3", "x2", "x1"]);
  });

  it("puts children with a delegation time first and the others after them, in id order", () => {
    const { harness, parent } = setup();
    // m5's time is not a number, which the contract does not allow: it counts as none.
    harness.setTreeWithUncheckedDelegations(
      tree({
        m0: makeNode(PI, "idle", "M0"),
        m1: makeNode(PI, "idle", "M1"),
        m2: makeNode(PI, "idle", "M2"),
        m3: makeNode(PI, "idle", "M3"),
        m4: makeNode(PI, "idle", "M4"),
        m5: makeNode(PI, "idle", "M5"),
      }),
      {
        m1: { createdAtMs: T },
        // The earliest time there is still counts as a time.
        m3: { createdAtMs: 0 },
        m4: { createdAtMs: T + MINUTE },
        m5: { createdAtMs: Number.NaN },
      },
    );
    expect(shown(parent.item)).toEqual(["m4", "m1", "m3", "m0", "m2", "m5"]);
  });

  it("keeps id order, without a warning, when the tree has no usable delegation times", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { harness, parent } = setup();
      const children = {
        c: makeNode(PI, "idle", "C"),
        a: makeNode(PI, "idle", "A"),
        b: makeNode(PI, "idle", "B"),
      };
      harness.setTree(tree(children));
      expect(shown(parent.item)).toEqual(["a", "b", "c"]);

      const unusable: unknown[] = [
        undefined,
        null,
        [],
        "a",
        5,
        { a: null, b: T, c: [T] },
        { a: {}, b: { createdAtMs: String(T) }, c: { createdAtMs: Number.NaN } },
        { a: { createdAtMs: -1 }, b: { createdAtMs: Number.POSITIVE_INFINITY } },
        // Threads that are not children here.
        { parent: { createdAtMs: T }, elsewhere: { createdAtMs: T } },
      ];
      for (const [index, delegations] of unusable.entries()) {
        harness.setTreeWithUncheckedDelegations(tree(children, index + 2), delegations);
        expect(shown(parent.item)).toEqual(["a", "b", "c"]);
      }
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });
});

describe("the sibling order together with the summary, the keys and the way to the open Thread", () => {
  /** 2026-11-30, and a minute after it. */
  const T = Date.UTC(2026, 10, 30);
  const MINUTE = 60_000;
  /**
   * A native root `p` and what it delegated, where the order of the ids and the order of the
   * delegations disagree. Of its children, x and y wait for the user, u and v have unread
   * results, and n runs with two children of its own, n1 and n2, that both wait.
   */
  const PARENTS = { u: "p", v: "p", x: "p", y: "p", n: "p", n1: "n", n2: "n" };
  const STATUSES: Record<string, ThreadTreeNode["status"]> = {
    p: "idle",
    n: "running",
    n1: "waiting",
    n2: "waiting",
    u: "idle",
    v: "idle",
    x: "waiting",
    y: "waiting",
  };
  /** When each delegation was made: x first, then u, n, y, v; n1 before n2. */
  const TIMES = {
    x: { createdAtMs: T },
    u: { createdAtMs: T + MINUTE },
    n: { createdAtMs: T + 2 * MINUTE },
    y: { createdAtMs: T + 3 * MINUTE },
    v: { createdAtMs: T + 4 * MINUTE },
    n1: { createdAtMs: T + 5 * MINUTE },
    n2: { createdAtMs: T + 6 * MINUTE },
  };
  /** The rows drawn with both levels open, newest first; and in id order, as before. */
  const NEWEST_FIRST = ["v", "y", "n", "n2", "n1", "u", "x"];
  const BY_ID = ["n", "n1", "n2", "u", "v", "x", "y"];

  async function orderedTree(
    times: boolean,
    options: { open?: string; remembered?: readonly string[] } = {},
  ) {
    document.documentElement.lang = "en";
    const scroll = document.createElement("div");
    scroll.setAttribute("data-app-action-sidebar-scroll", "");
    const list = document.createElement("div");
    scroll.append(list);
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", options.open ?? "elsewhere");
    document.body.append(scroll, composer);
    const storage = memoryStorage(options.remembered);
    const harness = createHarness({ storage }, { watchUnread: true });
    const parent = makeListRow(list, "p", "Parent");
    harness.setRows([parent.row]);
    /** Each Thread's node, with its title, status and the time it last changed, if given. */
    const nodes = (
      titles: Record<string, string>,
      statuses: Record<string, ThreadTreeNode["status"]>,
      updated: Record<string, number>,
    ) =>
      Object.fromEntries(
        Object.keys(STATUSES).map((threadId) => {
          const node = makeNode(
            PI,
            must(statuses[threadId]),
            titles[threadId] ?? threadId.toUpperCase(),
          );
          const at = updated[threadId];
          return [threadId, at === undefined ? node : { ...node, updatedAtMs: at }];
        }),
      );
    const deliver = (revision: number, titles = {}, statuses = STATUSES, updated = {}) =>
      harness.setTree({
        revision,
        truncated: false,
        parents: PARENTS,
        nodes: nodes(titles, statuses, updated),
        ...(times ? { delegations: TIMES } : {}),
      });
    deliver(1);
    harness.pushUnread({ u: true, v: true });
    await settle();
    harness.openThread.mockImplementation(async (threadId: string) => {
      composer.setAttribute("data-above-composer-conversation-id", threadId);
    });
    const find = (selector: string, label: string) =>
      must(list.querySelector<HTMLElement>(selector), label);
    return {
      harness,
      storage,
      deliver,
      shown: () =>
        [...list.querySelectorAll(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)].map((row) =>
          row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
        ),
      row: (threadId: string) => find(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="${threadId}"]`, threadId),
      toggle: (threadId: string) =>
        find(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`, `${threadId} toggle`),
      segment: (threadId: string, activity: string) =>
        find(
          `[${SIDEBAR_TREE_SUMMARY_ATTRIBUTE}="${threadId}"] [data-activity="${activity}"]`,
          `${activity} of ${threadId}`,
        ),
      summaryText: (threadId: string) =>
        list.querySelector(`[${SIDEBAR_TREE_SUMMARY_ATTRIBUTE}="${threadId}"] .cxh-tree-summary`)
          ?.textContent,
      focused: () => document.activeElement?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE),
      /** Each element on the way to the open Thread, a branch by its Thread, a group by its parent's. */
      pathOf: () =>
        [...list.querySelectorAll<HTMLElement>("[data-path]")].map((element) => {
          const own = (holder: Element | null) =>
            holder
              ?.querySelector(`:scope > [${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)
              ?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE);
          return element.classList.contains("cxh-tree-branch")
            ? [own(element), element.getAttribute("data-path")]
            : [
                `group:${element.getAttribute(SIDEBAR_TREE_CHILDREN_ATTRIBUTE) ?? own(element.parentElement)}`,
                element.getAttribute("data-path"),
              ];
        }),
    };
  }

  const press = (target: Element) =>
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  const key = (name: string) => {
    const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
    must(document.activeElement, "focused element").dispatchEvent(event);
    return event.defaultPrevented;
  };
  /** Runs `check` on a tree with delegation times, then on the same tree from an older host. */
  const bothHosts = async (check: (times: boolean) => Promise<void> | void) => {
    for (const times of [true, false]) {
      await check(times);
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  };

  it("lays siblings out newest first at every level, and keeps them there as their states, titles and marks change", async () => {
    await bothHosts(async (times) => {
      const tree = await orderedTree(times, { remembered: ["p", "n"] });
      const order = times ? NEWEST_FIRST : BY_ID;
      expect(tree.shown(), String(times)).toEqual(order);

      // x, the oldest delegation, runs again, is renamed to come first by title and changed last;
      // n1 is answered and runs, y gets a result, and u and v are read.
      tree.deliver(
        2,
        { x: "Aardvark" },
        { ...STATUSES, n1: "running", x: "running", y: "idle" },
        { x: T + 60 * MINUTE },
      );
      tree.harness.pushUnread({ u: false, v: false, y: true });
      await settle();
      expect(tree.shown(), String(times)).toEqual(order);
      expect(tree.row("x").textContent).toContain("Aardvark");
      const status = tree.row("y").querySelector(".cxh-tree-status");
      expect(status?.getAttribute("data-status")).toBe("unread");
    });
  });

  it("opens the first waiting and the first unread Thread of a summary in the order drawn", async () => {
    await bothHosts(async (times) => {
      const tree = await orderedTree(times);
      // The collapsed root: its first unread Thread opens, and the root expands to show it.
      expect(tree.summaryText("p")).toBe("4 waiting · 1 running · 2 unread · 7 total");
      press(tree.segment("p", "unread"));
      await settle();
      // n's own summary: its children both wait; the first one drawn opens, and n expands.
      expect(tree.summaryText("n")).toBe("2 waiting · 2 total");
      press(tree.segment("n", "pending"));
      await settle();
      // The root collapsed again by hand: its first waiting Thread.
      press(tree.toggle("p"));
      press(tree.segment("p", "pending"));
      expect(tree.harness.openThread.mock.calls, String(times)).toEqual(
        times ? [["v"], ["n2"], ["y"]] : [["u"], ["n1"], ["n1"]],
      );
    });
  });

  it("moves with → ← ↑ ↓ through the rows in the order drawn", async () => {
    await bothHosts(async (times) => {
      const tree = await orderedTree(times, { remembered: ["p"] });
      tree.row(times ? "v" : "n").focus();
      // ↓ walks the rows as drawn; → opens n and moves to its first child, ← goes back to n.
      const walk: Array<string | null | undefined> = [tree.focused()];
      for (const name of ["ArrowDown", "ArrowDown"]) {
        expect(key(name)).toBe(true);
        walk.push(tree.focused());
      }
      expect(walk, String(times)).toEqual(times ? ["v", "y", "n"] : ["n", "u", "v"]);
      tree.row("n").focus();
      expect(key("ArrowRight")).toBe(true);
      expect(tree.row("n").getAttribute("aria-expanded")).toBe("true");
      expect(key("ArrowRight")).toBe(true);
      expect(tree.focused(), String(times)).toBe(times ? "n2" : "n1");
      expect(key("ArrowDown")).toBe(true);
      expect(tree.focused(), String(times)).toBe(times ? "n1" : "n2");
      expect(key("ArrowUp")).toBe(true);
      expect(key("ArrowLeft")).toBe(true);
      expect(tree.focused()).toBe("n");
      expect(tree.shown(), String(times)).toEqual(times ? NEWEST_FIRST : BY_ID);
    });
  });

  it("draws the way to the open Thread through the siblings above it in the order drawn", async () => {
    await bothHosts(async (times) => {
      const tree = await orderedTree(times, { open: "n1" });
      expect(tree.pathOf(), String(times)).toEqual(
        times
          ? [
              ["group:p", ""],
              ["v", "pass"],
              ["y", "pass"],
              ["n", "turn"],
              ["group:n", ""],
              ["n2", "pass"],
              ["n1", "turn"],
            ]
          : [
              ["group:p", ""],
              ["n", "turn"],
              ["group:n", ""],
              ["n1", "turn"],
            ],
      );
      // Opening the oldest child, drawn last when the times are known, passes every sibling.
      tree.harness.openThread.mockClear();
      await tree.harness.openThread("x");
      await settle();
      expect(tree.pathOf(), String(times)).toEqual(
        times
          ? [
              ["group:p", ""],
              ["v", "pass"],
              ["y", "pass"],
              ["n", "pass"],
              ["u", "pass"],
              ["x", "turn"],
            ]
          : [
              ["group:p", ""],
              ["n", "pass"],
              ["u", "pass"],
              ["v", "pass"],
              ["x", "turn"],
            ],
      );
    });
  });
});

describe("the open Thread's tree on Desktop", () => {
  /**
   * Two trees and a lone Thread, listed in one project by their own rows: p1 with three children,
   * the middle one with two of its own, and q1 with one. Threads of one parent sort by id.
   */
  const TITLES: Record<string, string> = {
    p1: "Plan the checkout",
    a1: "Map the payment API",
    a2: "Review the migrations",
    a3: "Write the unit tests",
    b1: "Collect the samples",
    b2: "Check the edge cases",
    q1: "Evaluate the SDK",
    r1: "Compare the fees",
    t1: "Fix the cart count",
  };
  const PARENTS = { a1: "p1", a2: "p1", a3: "p1", b1: "a2", b2: "a2", r1: "q1" };

  /** The extension's settings as Desktop hands them to its scripts. */
  function extensionSettings(values: Record<string, unknown>): DesktopExtensionStorageApi {
    return {
      get: async () => ({ ...values }),
      set: async (next) => next,
      onChange: () => () => undefined,
    };
  }

  /** The Thread whose row heads `holder`, a branch; for a native root's children, that root. */
  const threadOf = (holder: Element | null): string =>
    holder?.getAttribute(SIDEBAR_TREE_CHILDREN_ATTRIBUTE) ??
    holder
      ?.querySelector(`:scope > [${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)
      ?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE) ??
    "?";

  /**
   * How `scope` draws the open Thread's tree: each group of children by the Thread they belong
   * to, with its tone and `way` where the way to the open Thread runs through it, and each branch
   * with its place on the way.
   */
  function toneIn(scope: Element) {
    const groups: Record<string, string> = {};
    const branches: Record<string, string> = {};
    for (const group of scope.querySelectorAll<HTMLElement>(".cxh-tree-children")) {
      const owner =
        group.getAttribute(SIDEBAR_TREE_CHILDREN_ATTRIBUTE) ?? threadOf(group.parentElement);
      groups[owner] = [
        group.getAttribute(SIDEBAR_TREE_TONE_ATTRIBUTE) ?? "-",
        ...(group.hasAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE) ? ["way"] : []),
      ].join(" ");
    }
    for (const branch of scope.querySelectorAll<HTMLElement>(".cxh-tree-branch"))
      branches[threadOf(branch)] = branch.getAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE) ?? "-";
    return { groups, branches };
  }

  /** Desktop's sidebar with p1, a2 and q1 expanded and `open` in the main view. */
  async function sidebar(open: string, settings?: Record<string, unknown>) {
    document.documentElement.lang = "en";
    const list = document.createElement("div");
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", open);
    document.body.append(list, composer);
    const harness = createHarness(
      { storage: memoryStorage(["p1", "a2", "q1"]) },
      settings ? { storage: extensionSettings(settings) } : {},
    );
    const rows = ["p1", "q1", "t1"].map((threadId) =>
      makeListRow(list, threadId, must(TITLES[threadId])),
    );
    harness.setRows(rows.map(({ row }) => row));
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: PARENTS,
      nodes: Object.fromEntries(
        Object.entries(TITLES).map(([threadId, title]) => [
          threadId,
          makeNode(threadId === "p1" ? CODEX : PI, "idle", title),
        ]),
      ),
    });
    await settle();
    return {
      harness,
      list,
      tone: () => toneIn(list),
      /** Desktop's main view shows another Thread, and the extension draws the sidebar again. */
      async open(threadId: string) {
        composer.setAttribute("data-above-composer-conversation-id", threadId);
        await settle();
        // The pass the change scheduled runs in an animation frame, before this one.
        await new Promise((done) => requestAnimationFrame(() => done(undefined)));
      },
      async toggle(threadId: string) {
        must(
          list.querySelector<HTMLElement>(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}="${threadId}"]`),
          `${threadId} toggle`,
        ).click();
        await settle();
      },
    };
  }

  const UNTOUCHED = {
    groups: { p1: "-", a2: "-", q1: "-" },
    branches: { a1: "-", a2: "-", a3: "-", b1: "-", b2: "-", r1: "-" },
  };

  it("draws the whole tree at full strength while its root is open, and leaves other trees as they are", async () => {
    const tree = await sidebar("p1");
    expect(tree.tone()).toEqual({ ...UNTOUCHED, groups: { p1: "full", a2: "full", q1: "-" } });
  });

  it("draws the way down to an open child or grandchild, and dims the rest of its tree", async () => {
    const tree = await sidebar("a1");
    // The first child: the way only turns into it; a2's children are the rest of the tree.
    expect(tree.tone()).toEqual({
      groups: { p1: "dim way", a2: "dim", q1: "-" },
      branches: { ...UNTOUCHED.branches, a1: "turn" },
    });
    await tree.open("b2");
    expect(tree.tone()).toEqual({
      groups: { p1: "dim way", a2: "dim way", q1: "-" },
      branches: { ...UNTOUCHED.branches, a1: "pass", a2: "turn", b1: "pass", b2: "turn" },
    });
  });

  it("draws everything below an open Thread at full strength, as the way to it", async () => {
    const tree = await sidebar("a2");
    expect(tree.tone()).toEqual({
      groups: { p1: "dim way", a2: "full", q1: "-" },
      branches: { ...UNTOUCHED.branches, a1: "pass", a2: "turn" },
    });
  });

  it("draws the way as far as the tree shows it while a Thread above the open one is collapsed", async () => {
    const tree = await sidebar("b2");
    await tree.toggle("a2");
    // a2's children are not drawn: the way turns into a2, the rest of the tree is dimmed.
    expect(tree.tone()).toEqual({
      groups: { p1: "dim way", q1: "-" },
      branches: { a1: "pass", a2: "turn", a3: "-", r1: "-" },
    });
    await tree.toggle("a2");
    expect(tree.tone().groups).toEqual({ p1: "dim way", a2: "dim way", q1: "-" });
  });

  it("follows the Thread Desktop opens, and leaves every tree as it is while that one is in none", async () => {
    const tree = await sidebar("b2");
    // Another tree's Thread: only that tree is drawn, the first one is as before.
    await tree.open("r1");
    expect(tree.tone()).toEqual({
      groups: { p1: "-", a2: "-", q1: "dim way" },
      branches: { ...UNTOUCHED.branches, r1: "turn" },
    });
    for (const threadId of ["t1", "elsewhere"]) {
      await tree.open(threadId);
      expect(tree.tone(), threadId).toEqual(UNTOUCHED);
    }
    await tree.open("a1");
    expect(tree.tone().groups).toEqual({ p1: "dim way", a2: "dim", q1: "-" });
  });

  it("takes all of it away when turned off", async () => {
    const tree = await sidebar("b2", { pathColor: "purple" });
    expect(tree.list.querySelector(`[${SIDEBAR_TREE_TONE_ATTRIBUTE}]`)).not.toBeNull();
    tree.harness.dispose();
    expect(
      document.querySelector(
        `[${SIDEBAR_TREE_TONE_ATTRIBUTE}], [${SIDEBAR_TREE_PATH_ATTRIBUTE}], .cxh-tree-children`,
      ),
    ).toBeNull();
    expect(document.head.querySelector("[data-codexhost-sidebar-tree-colors]")).toBeNull();
    expect(
      document.documentElement.getAttributeNames().filter((name) => name.startsWith("data-cx-")),
    ).toEqual([]);
  });

  /**
   * A handoff group: n continues o. Each delegated Threads of its own, o two levels deep. `rows`
   * is the order of their Desktop rows: n first puts the group on n's own row, o first draws it
   * in place of o's row. `folds` are the chains remembered as expanded: o's, unless said otherwise.
   */
  async function handoffGroup(
    rows: readonly ["n", "o"] | readonly ["o", "n"],
    open: string,
    folds: readonly string[] = ["o"],
  ) {
    document.documentElement.lang = "en";
    const list = document.createElement("div");
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", open);
    document.body.append(list, composer);
    const harness = createHarness({ storage: memoryStorage(["n", "o", "o1"], folds) });
    const made = rows.map((threadId) => makeListRow(list, threadId, `Plan ${threadId}`));
    harness.setRows(made.map(({ row }) => row));
    const threads = ["n", "n1", "o", "o1", "o2", "o11"];
    harness.setTree({
      revision: 1,
      truncated: false,
      parents: { n1: "n", o1: "o", o2: "o", o11: "o1" },
      handoffs: { n: { sourceThreadId: "o", createdAtMs: 10 } },
      nodes: Object.fromEntries(
        threads.map((threadId) => [threadId, makeNode(PI, "idle", `Plan ${threadId}`)]),
      ),
    });
    await settle();
    return { tone: () => toneIn(list) };
  }

  it("draws only the open Thread's tree of a handoff group", async () => {
    for (const rows of [
      ["n", "o"],
      ["o", "n"],
    ] as const) {
      const untouched = await handoffGroup(rows, "elsewhere");
      expect(untouched.tone().groups, rows.join()).toEqual({ n: "-", o: "-", o1: "-" });
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();

      // The older Thread's grandchild: its tree only, n's tree stays as it was. Opening it
      // expands the chain even when the chain was not remembered as expanded.
      for (const folds of [["o"], []]) {
        const older = await handoffGroup(rows, "o11", folds);
        expect(older.tone(), `${rows.join()} ${folds.join()}`).toEqual({
          groups: { n: "-", o: "dim way", o1: "dim way" },
          // On n's own row, n is Desktop's row; drawn in place of o's, it is a branch too.
          branches: {
            ...(rows[0] === "o" ? { n: "-" } : {}),
            n1: "-",
            o: "-",
            o1: "turn",
            o11: "turn",
            o2: "-",
          },
        });
        for (const stop of cleanups.splice(0)) stop();
        document.body.replaceChildren();
      }

      // The newest Thread itself: all of its tree, and nothing of the older one's.
      const newest = await handoffGroup(rows, "n");
      expect(newest.tone().groups, rows.join()).toEqual({ n: "full", o: "-", o1: "-" });
      for (const stop of cleanups.splice(0)) stop();
      document.body.replaceChildren();
    }
  });

  describe("as drawn by desktop.css", () => {
    const desktopCss = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../src/desktop.css"),
      "utf8",
    );

    /**
     * What every guide of `scope` is painted with, by the Thread it belongs to: each group's stem
     * from its parent's icon (`<parent>'s children`), and each branch's guide, its ::before then
     * its ::after, where the way is drawn. `full` is the picked color, `dim` the same color at
     * the shared share, `guide` the guides' own color, `-` nothing.
     */
    function paints(scope: Element, color: { full: string }) {
      const pseudo = usePseudoPaint(desktopCss);
      cleanups.push(() => pseudo.remove());
      const full = normalized(color.full);
      const names: Record<string, string> = {
        [full]: "full",
        [normalized(`color-mix(in srgb, ${color.full} ${String(PATH_DIM_SHARE)}%, transparent)`)]:
          "dim",
        [normalized("color-mix(in srgb, currentColor 18%, transparent)")]: "guide",
        none: "-",
      };
      const name = (value: string) => names[value] ?? value;
      const painted: Record<string, string> = {};
      for (const group of scope.querySelectorAll<HTMLElement>(".cxh-tree-children[data-guide]")) {
        const owner =
          group.getAttribute(SIDEBAR_TREE_CHILDREN_ATTRIBUTE) ?? threadOf(group.parentElement);
        painted[`${owner}'s children`] = name(pseudo.paint(group, "before"));
        for (const branch of group.querySelectorAll<HTMLElement>(":scope > .cxh-tree-branch"))
          painted[threadOf(branch)] = [
            name(pseudo.paint(branch, "before")),
            name(pseudo.paint(branch, "after")),
          ].join(" ");
      }
      pseudo.remove();
      return painted;
    }

    const [light, dark] = PATH_COLOR_VALUES.purple;
    const PURPLE = { full: `light-dark(${light}, ${dark})` };
    /** The guides' text color, which jsdom resolves to its fallback. */
    const NEUTRAL = { full: "color-mix(in srgb, currentColor 60%, transparent)" };
    const OTHER_TREE = { "q1's children": "guide", r1: "guide -" };

    it("paints the open Thread's tree in the picked color: full on the way and below it, dimmed by the shared share elsewhere", async () => {
      for (const [settings, color] of [
        [{ pathColor: "purple" }, PURPLE],
        [{}, NEUTRAL],
      ] as const) {
        const label = JSON.stringify(settings);
        const tree = await sidebar("p1", settings);
        // The root: all of its tree at full strength.
        expect(paints(tree.list, color), label).toEqual({
          "p1's children": "full",
          a1: "full -",
          a2: "full -",
          "a2's children": "full",
          b1: "full -",
          b2: "full -",
          a3: "full -",
          ...OTHER_TREE,
        });
        // A grandchild: the way at full strength, drawn over the dimmed rest of each guide on it.
        await tree.open("b2");
        expect(paints(tree.list, color), label).toEqual({
          "p1's children": "full",
          a1: "dim full",
          a2: "dim full",
          "a2's children": "full",
          b1: "dim full",
          b2: "dim full",
          a3: "dim -",
          ...OTHER_TREE,
        });
        // A parent of an expanded group: the way to it, and all below it.
        await tree.open("a2");
        expect(paints(tree.list, color), label).toEqual({
          "p1's children": "full",
          a1: "dim full",
          a2: "dim full",
          "a2's children": "full",
          b1: "full -",
          b2: "full -",
          a3: "dim -",
          ...OTHER_TREE,
        });
        // The first child: the way turns into it, every other guide of the tree is dimmed.
        await tree.open("a1");
        expect(paints(tree.list, color), label).toEqual({
          "p1's children": "full",
          a1: "dim full",
          a2: "dim -",
          "a2's children": "dim",
          b1: "dim -",
          b2: "dim -",
          a3: "dim -",
          ...OTHER_TREE,
        });
        // A Thread in no tree: every guide keeps its own color.
        await tree.open("t1");
        expect(paints(tree.list, color), label).toEqual({
          "p1's children": "guide",
          a1: "guide -",
          a2: "guide -",
          "a2's children": "guide",
          b1: "guide -",
          b2: "guide -",
          a3: "guide -",
          ...OTHER_TREE,
        });
        for (const stop of cleanups.splice(0)) stop();
        document.body.replaceChildren();
      }
    });
  });

  describe("observer scoping on Desktop", () => {
    const flushObserverFrame = async () => {
      await new Promise((done) => setTimeout(done, 0));
      await new Promise((done) => requestAnimationFrame(() => done(undefined)));
      await settle();
    };

    it("ignores conversation-area streaming outside the sidebar without querying added nodes", async () => {
      const scroll = document.createElement("div");
      scroll.setAttribute("data-app-action-sidebar-scroll", "");
      const list = document.createElement("div");
      scroll.append(list);
      const main = document.createElement("main");
      const transcript = document.createElement("div");
      const composer = document.createElement("div");
      composer.setAttribute("data-above-composer-conversation-id", "elsewhere");
      main.append(transcript, composer);
      document.body.append(scroll, main);

      const harness = createHarness();
      const parent = makeListRow(list, "parent", "Parent", { agentIcon: "codex" });
      const child = makeListRow(list, "child", "Child", { agentIcon: "pi" });
      harness.setRows([parent.row, child.row]);
      harness.setTree({
        revision: 1,
        truncated: false,
        parents: { child: "parent" },
        nodes: {
          parent: makeNode(CODEX, "idle", "Parent"),
          child: makeNode(PI, "idle", "Child"),
        },
      });
      await flushObserverFrame();

      const msg = document.createElement("div");
      msg.innerHTML = `<pre><code>streaming response</code></pre>`;
      const msgQuerySpy = vi.spyOn(msg, "querySelector");
      const tooltip = document.createElement("div");
      tooltip.setAttribute("data-radix-popper-content-wrapper", "");
      tooltip.innerHTML = `<span>Tooltip</span>`;
      const tooltipQuerySpy = vi.spyOn(tooltip, "querySelector");
      const rafSpy = vi.spyOn(window, "requestAnimationFrame");
      transcript.append(msg);
      msg.remove();
      document.body.append(tooltip);
      tooltip.remove();
      await settle();

      expect(msgQuerySpy).not.toHaveBeenCalled();
      expect(tooltipQuerySpy).not.toHaveBeenCalled();
      expect(rafSpy).not.toHaveBeenCalled();
      rafSpy.mockRestore();
    });

    it("still follows composer changes and sidebar remounts once scoped to the sidebar", async () => {
      const shell = document.createElement("div");
      const sidebarHost = document.createElement("div");
      const scroll = document.createElement("div");
      scroll.setAttribute("data-app-action-sidebar-scroll", "");
      const list = document.createElement("div");
      scroll.append(list);
      sidebarHost.append(scroll);

      const main = document.createElement("main");
      const transcript = document.createElement("div");
      const composer = document.createElement("div");
      composer.setAttribute("data-above-composer-conversation-id", "elsewhere");
      main.append(transcript, composer);
      shell.append(sidebarHost, main);
      document.body.append(shell);

      const harness = createHarness();
      const parent = makeListRow(list, "parent", "Parent", { agentIcon: "codex" });
      const child = makeListRow(list, "child", "Child", { agentIcon: "pi" });
      harness.setRows([parent.row, child.row]);
      harness.setTree({
        revision: 1,
        truncated: false,
        parents: { child: "parent" },
        nodes: {
          parent: makeNode(CODEX, "idle", "Parent"),
          child: makeNode(PI, "idle", "Child"),
        },
      });
      await flushObserverFrame();
      expect(parent.item.hasAttribute("data-cx-sidebar-thread-tree-root-collapsed")).toBe(true);

      // Composer attribute change still reveals the open child.
      composer.setAttribute("data-above-composer-conversation-id", "child");
      await flushObserverFrame();
      expect(
        parent.item
          .querySelector(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="child"]`)
          ?.getAttribute("aria-current"),
      ).toBe("page");

      // Replacing the composer portal element with a new one still updates the open thread.
      composer.remove();
      const nextComposer = document.createElement("div");
      nextComposer.setAttribute("data-above-composer-conversation-id", "elsewhere");
      main.append(nextComposer);
      await flushObserverFrame();
      expect(
        parent.item
          .querySelector(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}="child"]`)
          ?.getAttribute("aria-current"),
      ).toBeNull();

      // Remounting the sidebar scroll container rebinds observation to the new container.
      scroll.remove();
      const scroll2 = document.createElement("div");
      scroll2.setAttribute("data-app-action-sidebar-scroll", "");
      const list2 = document.createElement("div");
      scroll2.append(list2);
      sidebarHost.append(scroll2);
      const parent2 = makeListRow(list2, "parent", "Old Title", { agentIcon: "codex" });
      const child2 = makeListRow(list2, "child", "Child", { agentIcon: "pi" });
      harness.setRows([parent2.row, child2.row]);
      await flushObserverFrame();
      parent2.row.element.setAttribute("data-app-action-sidebar-thread-title", "Renamed");
      await flushObserverFrame();

      const msg = document.createElement("div");
      msg.innerHTML = `<p>stream after remount</p>`;
      const msgQuerySpy = vi.spyOn(msg, "querySelector");
      transcript.append(msg);
      await flushObserverFrame();
      expect(msgQuerySpy).not.toHaveBeenCalled();
    });
  });
});

describe("what codexhost 0.35.0 counts and presses when it pages a project again on Desktop", () => {
  /**
   * codex-host#1665: reopening a project, codexhost counts Desktop's rows in its list, then presses
   * the one button that reads "Show more" until as many rows are back.
   */
  const NATIVE_ROW = "[data-app-action-sidebar-thread-row][data-app-action-sidebar-thread-host-id]";
  const SHOW_MORE = /^(展开显示|Show more|Show all)$/u;
  const showMoreButtons = (scope: Element) =>
    [...scope.querySelectorAll<HTMLElement>('button, [role="button"]')].filter((button) =>
      SHOW_MORE.test((button.textContent ?? "").trim()),
    );

  async function settleAll(): Promise<void> {
    for (let index = 0; index < 4; index += 1) await new Promise((done) => setTimeout(done, 20));
  }

  for (const lang of ["zh-CN", "en"]) {
    it(`adds no row codexhost would count and no button it would press (${lang})`, async () => {
      document.documentElement.lang = lang;
      const scroll = document.createElement("div");
      scroll.setAttribute("data-app-action-sidebar-scroll", "");
      const list = document.createElement("div");
      scroll.append(list);
      document.body.append(scroll);
      // Desktop's rows: an expanded parent and one of its children, a collapsed parent, a handoff
      // pair and a chain of three. Desktop's own "Show more" ends the list.
      const rows = [
        makeListRow(list, "p1", "Parent", { agentIcon: "codex" }),
        makeListRow(list, "a2", "Child with a row", { agentIcon: "pi" }),
        makeListRow(list, "q1", "Collapsed parent", { agentIcon: "codex" }),
        makeListRow(list, "h2", "Plan (continued)", { agentIcon: "codex" }),
        makeListRow(list, "h1", "Plan", { agentIcon: "codex" }),
        makeListRow(list, "k3", "Notes (continued 2)", { agentIcon: "codex" }),
        makeListRow(list, "k2", "Notes (continued)", { agentIcon: "codex" }),
        makeListRow(list, "k1", "Notes", { agentIcon: "codex" }),
      ];
      for (const { row } of rows)
        row.element.setAttribute("data-app-action-sidebar-thread-host-id", "local");
      const showMore = document.createElement("button");
      showMore.type = "button";
      showMore.textContent = lang === "en" ? "Show more" : "展开显示";
      list.append(showMore);
      const before = new Set(list.querySelectorAll("*"));
      expect(list.querySelectorAll(NATIVE_ROW)).toHaveLength(rows.length);

      // The parent is expanded and the pair's earlier Thread shown; the chain stays folded.
      const harness = createHarness({ storage: memoryStorage(["p1"], ["h1"]) });
      harness.setRows(rows.map(({ row }) => row));
      harness.setTree({
        revision: 1,
        truncated: false,
        parents: { a1: "p1", a2: "p1", b1: "q1", b2: "q1" },
        handoffs: {
          h2: { sourceThreadId: "h1", createdAtMs: 20 },
          k3: { sourceThreadId: "k2", createdAtMs: 12 },
          k2: { sourceThreadId: "k1", createdAtMs: 11 },
        },
        nodes: {
          p1: makeNode(CODEX, "idle", "Parent"),
          a1: makeNode(PI, "running", "Child without a row"),
          a2: makeNode(PI, "idle", "Child with a row"),
          q1: makeNode(CODEX, "idle", "Collapsed parent"),
          b1: makeNode(PI, "waiting", "Hidden child"),
          b2: makeNode(PI, "idle", "Another hidden child"),
          h2: makeNode(CODEX, "idle", "Plan (continued)"),
          h1: makeNode(CODEX, "idle", "Plan"),
          k3: makeNode(CODEX, "idle", "Notes (continued 2)"),
          k2: makeNode(CODEX, "idle", "Notes (continued)"),
          k1: makeNode(CODEX, "idle", "Notes"),
        },
      });
      await settleAll();

      const added = [...list.querySelectorAll<HTMLElement>("*")].filter((node) => !before.has(node));
      // The extension drew child rows, a summary line, handed-off lines and their buttons.
      expect(added.some((node) => node.hasAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE))).toBe(true);
      expect(added.some((node) => node.hasAttribute(SIDEBAR_TREE_EXPAND_ATTRIBUTE))).toBe(true);
      expect(added.filter((node) => node.hasAttribute(SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE))).toHaveLength(2);
      // None of it carries what marks a row of Desktop's ...
      expect(
        added.filter(
          (node) =>
            node.hasAttribute("data-app-action-sidebar-thread-row") ||
            node.hasAttribute("data-app-action-sidebar-thread-host-id"),
        ),
      ).toEqual([]);
      // ... so codexhost counts Desktop's rows alone, the ones the extension hides included.
      expect(list.querySelectorAll(NATIVE_ROW)).toHaveLength(rows.length);
      // Nothing it added reads as Desktop's button, which stays the only one codexhost presses.
      expect(added.filter((node) => SHOW_MORE.test((node.textContent ?? "").trim()))).toEqual([]);
      expect(showMoreButtons(list)).toEqual([showMore]);
    });
  }
});

it("updates active highlights when retained pages switch without changing their Composer nodes", async () => {
  const h = createHarness();
  const shell = (id: string, active: boolean) => {
    const page = document.createElement("section");
    page.setAttribute("data-app-shell-active-page", String(active));
    const composer = document.createElement("div");
    composer.setAttribute("data-above-composer-conversation-id", id);
    Object.defineProperty(composer, "getClientRects", {
      value: () => [new DOMRect(0, 0, 100, 32)],
    });
    page.append(composer);
    document.body.append(page);
    return page;
  };
  const one = shell("child-a", true);
  const two = shell("child-b", false);
  const unrelated = document.createElement("div");
  document.body.append(unrelated);
  const list = document.createElement("div");
  list.setAttribute("data-app-action-sidebar-scroll", "");
  document.body.append(list);
  const parent = makeListRow(list, "parent", "Parent");
  h.setRows([parent.row]);
  h.setTree({
    revision: 1,
    truncated: false,
    parents: { "child-a": "parent", "child-b": "parent" },
    nodes: {
      parent: makeNode(CODEX, "idle", "Parent"),
      "child-a": makeNode(PI, "idle", "Child A"),
      "child-b": makeNode(PI, "idle", "Child B"),
    },
  });
  const active = () =>
    parent.item.querySelector('[aria-current="page"]')?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE);
  expect(active()).toBe("child-a");
  await settle();
  const queries = vi.spyOn(document, "querySelectorAll");
  unrelated.setAttribute("aria-hidden", "true");
  await settle();
  expect(
    queries.mock.calls.some(([selector]) =>
      selector.includes("data-above-composer-conversation-id"),
    ),
  ).toBe(false);
  queries.mockRestore();
  one.setAttribute("data-app-shell-active-page", "false");
  two.setAttribute("data-app-shell-active-page", "true");
  await vi.waitFor(() => expect(active()).toBe("child-b"));
  two.setAttribute("inert", "");
  await vi.waitFor(() => expect(active()).toBeUndefined());
  two.removeAttribute("inert");
  await vi.waitFor(() => expect(active()).toBe("child-b"));
});

it.each(["none", "local row", "local tree", "other SSH row"] as const)(
  "highlights and reveals an unmounted SSH child only with unique ownership (%s)",
  (collision) => {
    const host = "remote-ssh-codex-managed:focus";
    let receive!: (tree: ThreadTreeSnapshot | null) => void;
    const h = createHarness(
      {},
      {
        watchHostTree(id, callback) {
          if (id === host) receive = callback;
          return () => {};
        },
      },
    );
    const list = document.createElement("div");
    const portal = document.createElement("div");
    portal.setAttribute("data-above-composer-conversation-id", "child");
    document.body.append(list, portal);
    const parent = makeListRow(list, "parent", "Parent", { hostId: host, isLocal: false });
    parent.row.element.dataset.appActionSidebarThreadHostId = host;
    parent.row.element.dataset.appActionSidebarThreadId = "local:parent";
    const rows = [parent.row];
    if (collision === "local row") rows.push(makeListRow(list, "child", "Local").row);
    if (collision === "other SSH row")
      rows.push(
        makeListRow(list, "child", "Other SSH", { hostId: "remote-ssh:other", isLocal: false }).row,
      );
    h.setRows(rows);
    if (collision === "local tree") {
      h.setTree({
        revision: 1,
        truncated: false,
        parents: { child: "local-parent" },
        nodes: {
          "local-parent": makeNode(CODEX, "idle", "Local parent"),
          child: makeNode(PI, "idle", "Local child"),
        },
      });
    }
    receive(
      threadTreeSnapshotSchema.parse({
        revision: 1,
        truncated: false,
        parents: { child: "parent" },
        nodes: { parent: makeNode(CODEX, "idle", "Parent"), child: makeNode(PI, "idle", "Child") },
      }),
    );
    const toggle = must(
      parent.item.querySelector<HTMLButtonElement>(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`),
    );
    expect(toggle.getAttribute("aria-expanded")).toBe(collision === "none" ? "true" : "false");
    if (collision !== "none") toggle.click();
    const child = must(parent.item.querySelector(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`));
    expect(child.getAttribute("aria-current")).toBe(collision === "none" ? "page" : null);
  },
);

it("opens unmounted SSH children on the owning Host and reports isolated unread marks and icons", async () => {
  const hosts = ["remote-ssh:one", "remote-ssh-codex-managed:two"];
  const callbacks = new Map<string, (tree: ThreadTreeSnapshot | null) => void>();
  const h = createHarness(
    {},
    {
      watchUnread: true,
      watchHostTree(host, fn) {
        callbacks.set(host, fn);
        return () => {};
      },
    },
  );
  const roots = hosts.map((host) => {
    const list = document.createElement("div");
    document.body.append(list);
    const p = makeListRow(list, "parent", "Parent", {
      hostId: host,
      isLocal: false,
      agentIcon: "pi",
    });
    p.row.element.dataset.appActionSidebarThreadHostId = host;
    p.row.element.dataset.appActionSidebarThreadId = "local:parent";
    p.icon.querySelector("img")!.src = "https://example.invalid/" + encodeURIComponent(host);
    return p;
  });
  h.setRows(roots.map((p) => p.row));
  const tree = threadTreeSnapshotSchema.parse({
    revision: 1,
    truncated: false,
    parents: { child: "parent" },
    nodes: {
      parent: makeNode(PI, "idle", "Parent"),
      child: makeNode(PI, "idle", "Child"),
    },
  });
  for (const cb of callbacks.values()) cb(tree);
  const [one, two] = roots;
  const [first, second] = hosts;
  const portal = document.createElement("div");
  portal.setAttribute("data-above-composer-conversation-id", "child");
  document.body.append(portal);
  h.setRows(roots.map((p) => p.row));
  expect(roots.every((p) => p.item.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`))).toBe(true);
  const sub = must(h.unreadSubscriptions.find((s) => s.host === second));
  sub.deliver({ child: true, parent: false });
  await settle();
  expect(one!.item.querySelector(".cxh-tree-summary")?.textContent).not.toMatch(/unread/i);
  expect(two!.item.querySelector(".cxh-tree-summary")?.textContent).toMatch(/unread/i);
  for (const [index, root] of roots.entries()) {
    must(root.item.querySelector<HTMLButtonElement>(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`)).click();
    const child = must(root.item.querySelector<HTMLElement>(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`));
    expect(child.getAttribute("aria-disabled")).not.toBe("true");
    expect(child.getAttribute("aria-current")).toBeNull();
    expect(child.querySelector("img")?.getAttribute("src")).toBe(
      "https://example.invalid/" + encodeURIComponent(hosts[index]!),
    );
    child.click();
    expect(h.openThread).toHaveBeenLastCalledWith("child", { hostId: hosts[index] });
  }
  callbacks.get(second!)!(null);
  expect(sub.stopped).toBe(true);
  sub.deliver({ child: true });
  await settle();
  expect(two!.item.querySelector(".cxh-tree-summary")).toBeNull();
  expect(callbacks.has(first!)).toBe(true);
});

it("keeps remote rows flat on an older Host even when obsolete settings remain", async () => {
  const watchHostTree = vi.fn(() => () => {});
  const h = createHarness(
    {},
    {
      omitScopedCapability: true,
      watchHostTree,
      storage: {
        get: async () => ({ sshHistory: '{"hostId":"remote-ssh:old"}' }),
        set: async (v) => v,
        onChange: () => () => {},
      },
    },
  );
  const list = document.createElement("div");
  document.body.append(list);
  const child = makeListRow(list, "child", "Child", { isLocal: false, hostId: "remote-ssh:old" });
  h.setRows([child.row]);
  h.setTree({ revision: 1, truncated: false, parents: {}, nodes: {} });
  await settle();
  expect(child.item.hasAttribute("data-cx-sidebar-thread-tree-hidden")).toBe(false);
  expect(watchHostTree).not.toHaveBeenCalled();
  expect(h.openThread).not.toHaveBeenCalled();
});

it("draws reachable SSH grandchildren newest-first even when unread subscriptions fail", () => {
  const host = "remote-ssh:example";
  let publish!: (tree: ThreadTreeSnapshot | null) => void;
  const h = createHarness(
    {},
    {
      watchUnread: true,
      unreadThrows: true,
      watchHostTree(_host, cb) {
        publish = cb;
        return () => {};
      },
    },
  );
  const list = document.createElement("div");
  document.body.append(list);
  const parent = makeListRow(list, "root", "Root", { hostId: host, isLocal: false });
  parent.row.element.dataset.appActionSidebarThreadHostId = host;
  parent.row.element.dataset.appActionSidebarThreadId = "local:root";
  h.setRows([parent.row]);
  publish(
    threadTreeSnapshotSchema.parse({
      revision: 1,
      truncated: false,
      parents: { middle: "root", a: "middle", z: "middle" },
      delegations: { a: { createdAtMs: 1 }, z: { createdAtMs: 2 } },
      nodes: {
        root: makeNode(CODEX, "idle", "Root"),
        middle: makeNode(CODEX, "idle", "Middle"),
        a: makeNode(CODEX, "idle", "Older"),
        z: makeNode(CODEX, "waiting", "Newer"),
      },
    }),
  );
  must(parent.item.querySelector<HTMLButtonElement>(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`)).click();
  must(
    parent.item.querySelector<HTMLButtonElement>(
      `.cxh-tree-children [${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`,
    ),
  ).click();
  expect(
    [...parent.item.querySelectorAll(".cxh-tree-children .cxh-tree-title")].map(
      (n) => n.textContent,
    ),
  ).toEqual(["Middle", "Newer", "Older"]);
});

it("keeps known unread markers while replacing the projected set, then accepts invalidation", async () => {
  const host = "remote-ssh:example";
  let publish!: (s: ThreadTreeSnapshot | null) => void;
  const h = createHarness(
    {},
    {
      watchUnread: true,
      watchHostTree(_host, cb) {
        publish = cb;
        return () => {};
      },
    },
  );
  const list = document.createElement("div");
  document.body.append(list);
  const r = makeListRow(list, "root", "Root", { hostId: host, isLocal: false });
  r.row.element.dataset.appActionSidebarThreadHostId = host;
  r.row.element.dataset.appActionSidebarThreadId = "root";
  h.setRows([r.row]);
  const emit = (ids: string[]) =>
    publish(
      threadTreeSnapshotSchema.parse({
        revision: 1,
        truncated: false,
        parents: { ...Object.fromEntries(ids.map((id) => [id, "root"])), orphan: "unmounted" },
        nodes: Object.fromEntries(
          ["root", "orphan", "unmounted", ...ids].map((id) => [id, makeNode(CODEX, "idle", id)]),
        ),
      }),
    );
  emit(["a"]);
  const first = must(h.unreadSubscriptions.at(-1));
  expect(first.ids.sort()).toEqual(["a", "root"]);
  first.deliver({ a: true, root: false });
  await settle();
  emit(["a", "b"]);
  expect(first.stopped).toBe(false);
  expect(r.item.querySelector(".cxh-tree-summary")?.textContent).toMatch(/unread/i);
  const second = must(h.unreadSubscriptions.at(-1)); // A real Host de-duplicates its initial all-null reply. Only the old reporting
  // subscription signals the transition from unread to unknown at an account switch.
  first.deliver({ a: null, root: null });
  await settle();
  expect(r.item.querySelector(".cxh-tree-summary")?.textContent).not.toMatch(/unread/i);
  second.deliver({ a: false, b: true, root: false });
  await settle();
  expect(first.stopped).toBe(true);
  expect(r.item.querySelector(".cxh-tree-summary")?.textContent).toMatch(/unread/i);
});

it("releases the Harness presentation subscription exactly once on disposal", () => {
  const stop = vi.fn();
  const onHarnessChange = vi.fn(() => stop);
  const h = createHarness({}, { onHarnessChange });
  expect(onHarnessChange).toHaveBeenCalledOnce();
  h.dispose();
  expect(stop).toHaveBeenCalledOnce();
});
