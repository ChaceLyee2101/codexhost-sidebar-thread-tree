import { describe, expect, it } from "vitest";
import {
  SIDEBAR_THREAD_TREE_MAX_INDENT_DEPTH,
  mostUrgentSidebarThreadStatus,
  planSidebarThreadTree,
  sidebarThreadTreeBranchesBelow,
  sidebarThreadTreeWay,
  type SidebarThreadTreeThread,
} from "../src/tree.js";

const thread = (
  status: SidebarThreadTreeThread["status"] = "idle",
  order = 0,
  archived = false,
): SidebarThreadTreeThread => ({
  status,
  archived,
  order,
});

describe("sidebar Thread tree placement", () => {
  it("places one tree per list at its first mounted member, with nested live activity and rollup", () => {
    const expanded = new Set(["parent", "child"]);
    const plans = planSidebarThreadTree({
      parents: { child: "parent", leaf: "child", other: "parent" },
      threads: new Map([
        ["parent", thread("idle", 10)],
        ["child", thread("running", 20)],
        ["leaf", thread("pending", 30)],
        ["other", thread("unknown", 15)],
      ]),
      rows: [
        { key: "recent-child", threadId: "child", list: "recents" },
        { key: "recent-parent", threadId: "parent", list: "recents" },
        { key: "project-parent", threadId: "parent", list: "project" },
        { key: "project-leaf", threadId: "leaf", list: "project" },
      ],
      expanded: (id) => expanded.has(id),
    });

    expect(plans.get("recent-child")).toEqual({
      kind: "virtual",
      tree: {
        threadId: "parent",
        status: "idle",
        descendants: 3,
        expanded: true,
        unread: false,
        rollup: "pending",
        activity: { running: 1, pending: 1, unread: 0, firstPending: "leaf" },
        nodes: [
          {
            threadId: "child",
            depth: 1,
            status: "running",
            descendants: 1,
            expanded: true,
            unread: false,
            rollup: "pending",
            activity: { running: 0, pending: 1, unread: 0, firstPending: "leaf" },
          },
          {
            threadId: "leaf",
            depth: 2,
            status: "pending",
            descendants: 0,
            expanded: false,
            unread: false,
            rollup: "idle",
            activity: { running: 0, pending: 0, unread: 0 },
          },
          {
            threadId: "other",
            depth: 1,
            status: "unknown",
            descendants: 0,
            expanded: false,
            unread: false,
            rollup: "idle",
            activity: { running: 0, pending: 0, unread: 0 },
          },
        ],
      },
    });
    expect(plans.get("recent-parent")).toEqual({ kind: "hidden", rootId: "parent" });
    expect(plans.get("project-parent")).toMatchObject({
      kind: "root",
      tree: { threadId: "parent", descendants: 3, expanded: true },
    });
    expect(plans.get("project-leaf")).toEqual({ kind: "hidden", rootId: "parent" });
  });

  it("omits nodes while collapsed while still counting descendants and activity", () => {
    const plans = planSidebarThreadTree({
      parents: { child: "parent", leaf: "child" },
      threads: new Map([
        ["parent", thread("idle")],
        ["child", thread("running")],
        ["leaf", thread("pending")],
      ]),
      rows: [
        { key: "parent", threadId: "parent", list: "project" },
        { key: "child", threadId: "child", list: "project" },
      ],
      expanded: () => false,
    });

    expect(plans.get("parent")).toEqual({
      kind: "root",
      tree: {
        threadId: "parent",
        status: "idle",
        descendants: 2,
        expanded: false,
        unread: false,
        rollup: "pending",
        activity: { running: 1, pending: 1, unread: 0, firstPending: "leaf" },
        nodes: [],
      },
    });
    expect(plans.get("child")).toEqual({ kind: "hidden", rootId: "parent" });
  });

  it("leaves unplaceable rows plain and keeps descendants below a promoted Thread", () => {
    const plans = planSidebarThreadTree({
      parents: {
        child: "pinned",
        archived: "parent",
        detached: "archived",
        missing: "not-in-snapshot",
        loop: "loop",
      },
      threads: new Map([
        ["parent", thread()],
        ["pinned", thread()],
        ["child", thread()],
        ["archived", thread("idle", 0, true)],
        ["detached", thread()],
        ["missing", thread()],
        ["loop", thread()],
      ]),
      rows: ["parent", "pinned", "child", "archived", "detached", "missing", "loop"].map(
        (threadId) => ({
          key: threadId,
          list: "project",
          threadId,
        }),
      ),
      expanded: () => true,
    });

    expect(plans.get("pinned")).toMatchObject({
      kind: "root",
      tree: { threadId: "pinned", descendants: 1, nodes: [{ threadId: "child", depth: 1 }] },
    });
    expect(plans.get("child")).toEqual({ kind: "hidden", rootId: "pinned" });
    for (const key of ["parent", "archived", "detached", "missing", "loop"]) {
      expect(plans.get(key)).toEqual({ kind: "plain" });
    }
  });

  it("marks unread Threads that are not running or waiting, and counts them below each Thread", () => {
    const plans = planSidebarThreadTree({
      parents: { a: "root", b: "root", c: "root", d: "root", e: "a" },
      threads: new Map([
        ["root", { ...thread("idle"), unread: true }],
        ["a", { ...thread("idle", 5), unread: true }],
        ["b", { ...thread("running", 4), unread: true }],
        ["c", { ...thread("pending", 3), unread: true }],
        ["d", { ...thread("unknown", 2), unread: true }],
        ["e", { ...thread("idle"), unread: false }],
      ]),
      rows: [{ key: "root", threadId: "root", list: "l" }],
      expanded: (id) => id === "root",
    });
    const plan = plans.get("root");
    if (plan?.kind !== "root") throw new Error("expected a root plan");
    expect(plan.tree.unread).toBe(true);
    expect(plan.tree.activity).toEqual({
      running: 1,
      pending: 1,
      unread: 2,
      firstPending: "c",
      firstUnread: "a",
    });
    expect(plan.tree.nodes.map((node) => [node.threadId, node.unread])).toEqual([
      ["a", true],
      ["b", false],
      ["c", false],
      ["d", true],
    ]);
    expect(plan.tree.nodes[0]?.activity).toEqual({ running: 0, pending: 0, unread: 0 });
  });

  it("names the first waiting and the first unread Thread below each Thread, in display order", () => {
    const plan = (expanded: boolean) =>
      planSidebarThreadTree({
        parents: { a: "root", b: "root", a1: "a", a2: "a", b1: "b" },
        threads: new Map([
          ["root", thread()],
          ["a", thread("idle", 20)],
          ["b", thread("pending", 10)],
          ["a1", { ...thread("idle", 5), unread: true }],
          ["a2", thread("pending", 4)],
          ["b1", { ...thread("idle"), unread: true }],
        ]),
        rows: [{ key: "root", threadId: "root", list: "l" }],
        expanded: () => expanded,
      }).get("root");

    // Display order is a, a1, a2, b, b1: a Thread comes before the Threads below it.
    const collapsed = plan(false);
    if (collapsed?.kind !== "root") throw new Error("expected a root plan");
    expect(collapsed.tree.nodes).toEqual([]);
    expect(collapsed.tree.activity).toEqual({
      running: 0,
      pending: 2,
      unread: 2,
      firstPending: "a2",
      firstUnread: "a1",
    });

    const expanded = plan(true);
    if (expanded?.kind !== "root") throw new Error("expected a root plan");
    expect(expanded.tree.nodes.map((node) => [node.threadId, node.activity])).toEqual([
      ["a", { running: 0, pending: 1, unread: 1, firstPending: "a2", firstUnread: "a1" }],
      ["a1", { running: 0, pending: 0, unread: 0 }],
      ["a2", { running: 0, pending: 0, unread: 0 }],
      // b waits itself; only what is below it counts for its own summary.
      ["b", { running: 0, pending: 0, unread: 1, firstUnread: "b1" }],
      ["b1", { running: 0, pending: 0, unread: 0 }],
    ]);
  });

  it("ranks pending > running > unknown > idle without conflating unknown with idle", () => {
    expect(SIDEBAR_THREAD_TREE_MAX_INDENT_DEPTH).toBe(3);
    expect(mostUrgentSidebarThreadStatus(["idle", "unknown"])).toBe("unknown");
    expect(mostUrgentSidebarThreadStatus(["unknown", "running"])).toBe("running");
    expect(mostUrgentSidebarThreadStatus(["running", "pending", "unknown"])).toBe("pending");
    expect(mostUrgentSidebarThreadStatus([])).toBe("idle");
  });
});

describe("handoff groups", () => {
  const unit = (threadId: string, descendants = 0) => ({
    threadId,
    status: "idle" as const,
    descendants,
    expanded: false,
    unread: false,
    rollup: "idle" as const,
    activity: { running: 0, pending: 0, unread: 0 },
    nodes: [],
  });

  it("puts the Thread that received context first, on its own row, and hides the other's row", () => {
    const plans = planSidebarThreadTree({
      parents: {},
      threads: new Map([
        ["claude", thread()],
        ["codex", thread()],
        ["other", thread()],
      ]),
      rows: [
        { key: "claude", threadId: "claude", list: "recents" },
        { key: "other", threadId: "other", list: "recents" },
        { key: "codex", threadId: "codex", list: "recents" },
      ],
      expanded: () => false,
      handoffs: [{ target: "claude", source: "codex", at: 5 }],
    });
    expect(plans.get("claude")).toEqual({
      kind: "root",
      tree: unit("claude"),
      handoff: [unit("codex")],
    });
    expect(plans.get("codex")).toEqual({ kind: "hidden", rootId: "claude" });
    expect(plans.get("other")).toEqual({ kind: "plain" });
  });

  it("draws the whole group where the older Thread stands when it sorts first", () => {
    const plans = planSidebarThreadTree({
      parents: { child: "codex" },
      threads: new Map([
        ["claude", thread()],
        ["codex", thread()],
        ["child", thread("running")],
      ]),
      rows: [
        { key: "codex", threadId: "codex", list: "recents" },
        { key: "claude", threadId: "claude", list: "recents" },
      ],
      expanded: () => false,
      handoffs: [{ target: "claude", source: "codex", at: 5 }],
    });
    expect(plans.get("codex")).toEqual({
      kind: "virtual",
      tree: unit("claude"),
      handoff: [{ ...unit("codex", 1), rollup: "running", activity: { running: 1, pending: 0, unread: 0 } }],
    });
    expect(plans.get("claude")).toEqual({ kind: "hidden", rootId: "claude" });
  });

  it("leaves a delegated child in its parent's tree and a lone Thread alone", () => {
    const plans = planSidebarThreadTree({
      parents: { child: "parent" },
      threads: new Map([
        ["parent", thread()],
        ["child", thread()],
        ["claude", thread()],
        ["solo", thread()],
      ]),
      rows: [
        { key: "parent", threadId: "parent", list: "recents" },
        { key: "claude", threadId: "claude", list: "recents" },
        { key: "solo", threadId: "solo", list: "recents" },
      ],
      expanded: () => false,
      handoffs: [
        { target: "claude", source: "child", at: 5 },
        { target: "solo", source: "archived-or-unknown", at: 6 },
      ],
    });
    expect(plans.get("parent")).toMatchObject({ kind: "root", tree: { threadId: "parent" } });
    expect(plans.get("parent")).not.toHaveProperty("handoff");
    expect(plans.get("claude")).toEqual({ kind: "plain" });
    expect(plans.get("solo")).toEqual({ kind: "plain" });
  });

  it("shows a group once in every list that has one of its Threads", () => {
    const plans = planSidebarThreadTree({
      parents: {},
      threads: new Map([
        ["claude", thread()],
        ["codex", thread()],
      ]),
      rows: [
        { key: "recent-claude", threadId: "claude", list: "recents" },
        { key: "project-codex", threadId: "codex", list: "project" },
      ],
      expanded: () => false,
      handoffs: [{ target: "claude", source: "codex", at: 5 }],
    });
    expect(plans.get("recent-claude")).toMatchObject({
      kind: "root",
      handoff: [{ threadId: "codex" }],
    });
    expect(plans.get("project-codex")).toMatchObject({
      kind: "virtual",
      tree: { threadId: "claude" },
      handoff: [{ threadId: "codex" }],
    });
  });
});

describe("the branches below a Thread", () => {
  it("lists the Threads below one that have Threads of their own, as its tree shows them", () => {
    const threads = new Map([
      ["root", thread()],
      ["child", thread("idle", 1)],
      ["grandchild", thread()],
      ["great", thread("running")],
      ["second", thread("idle", 5)],
      ["second-leaf", thread()],
      ["leaf", thread()],
      ["archived", thread("idle", 9, true)],
      ["under-archived", thread()],
      ["loop-a", thread()],
      ["loop-b", thread()],
    ]);
    const parents = {
      child: "root",
      grandchild: "child",
      great: "grandchild",
      second: "root",
      "second-leaf": "second",
      leaf: "root",
      // An archived Thread is left out with everything below it.
      archived: "root",
      "under-archived": "archived",
      // A Thread the Host does not describe is left out as well.
      "under-unknown": "leaf",
      "loop-a": "loop-b",
      "loop-b": "loop-a",
    };
    // In display order: siblings delegated later first, each followed by its own tree.
    expect(sidebarThreadTreeBranchesBelow({ parents, threads }, "root")).toEqual([
      "second",
      "child",
      "grandchild",
    ]);
    expect(sidebarThreadTreeBranchesBelow({ parents, threads }, "grandchild")).toEqual([]);
    expect(sidebarThreadTreeBranchesBelow({ parents, threads }, "loop-a")).toEqual([]);
  });
});

describe("the way from a Thread up to its tree's root", () => {
  it("runs through every Thread the trees show it under, the root last", () => {
    const threads = new Map([
      ["root", thread()],
      ["child", thread()],
      ["grandchild", thread("running")],
      ["sibling", thread()],
      ["archived", thread("idle", 0, true)],
      ["under-archived", thread()],
      ["loop-a", thread()],
      ["loop-b", thread()],
    ]);
    const parents = {
      child: "root",
      grandchild: "child",
      sibling: "root",
      // An archived Thread is left out with everything below it: its child starts a tree.
      archived: "root",
      "under-archived": "archived",
      // A Thread the Host does not describe is left out as well.
      "under-unknown": "child",
      "loop-a": "loop-b",
      "loop-b": "loop-a",
    };
    const way = (threadId: string) => sidebarThreadTreeWay({ parents, threads }, threadId);
    expect(way("grandchild")).toEqual(["grandchild", "child", "root"]);
    expect(way("sibling")).toEqual(["sibling", "root"]);
    // A root's way is the root alone.
    expect(way("root")).toEqual(["root"]);
    expect(way("under-archived")).toEqual(["under-archived"]);
    // A Thread whose ancestry loops is shown as it is, under none of them.
    expect(way("loop-a")).toEqual(["loop-a"]);
    // A Thread no tree shows has no way.
    expect(way("archived")).toEqual([]);
    expect(way("under-unknown")).toEqual([]);
    expect(way("nowhere")).toEqual([]);
  });
});
