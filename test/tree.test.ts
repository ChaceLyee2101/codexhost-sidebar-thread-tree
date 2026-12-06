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
  /** The fold of a quiet chain that started from `chainKey`, with `count` older Threads. */
  const fold = (chainKey: string, count = 1, expanded = false) => ({
    chainKey,
    expanded,
    count,
    running: 0,
    pending: 0,
    unread: 0,
    children: { pending: 0, running: 0 },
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
      handoffFold: fold("codex"),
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
      // codex's running child counts on the line, as a child of a folded Thread.
      handoffFold: { ...fold("codex"), children: { pending: 0, running: 1 } },
    });
    expect(plans.get("claude")).toEqual({ kind: "hidden", rootId: "claude" });
  });

  it("folds a group's older Threads unless its chain is expanded, counting those that run, wait or are unread", () => {
    const ids = ["newest", "run", "wait", "unread", "idle", "busy", "origin"];
    const plan = (expanded: boolean) =>
      planSidebarThreadTree({
        parents: { kid: "idle" },
        threads: new Map([
          ["newest", { ...thread("running"), unread: true }],
          ["run", thread("running")],
          ["wait", thread("pending")],
          ["unread", { ...thread("idle"), unread: true }],
          // A running child of an older Thread counts among the children, not the older Threads.
          ["idle", thread()],
          ["kid", thread("running")],
          // Desktop shows a running or waiting Thread's state instead of its unread mark.
          ["busy", { ...thread("running"), unread: true }],
          ["origin", thread("unknown")],
        ]),
        rows: [{ key: "newest", threadId: "newest", list: "recents" }],
        expanded: () => false,
        handoffs: ids
          .slice(0, -1)
          .map((target, index) => ({ target, source: ids[index + 1] ?? "", at: 100 - index })),
        handoffExpanded: (chainKey) => expanded && chainKey === "origin",
      }).get("newest");
    for (const expanded of [false, true]) {
      const shown = plan(expanded);
      if (shown?.kind !== "root") throw new Error("expected a root plan");
      expect(shown.handoff?.map((unit) => unit.threadId)).toEqual(ids.slice(1));
      expect(shown.handoffFold).toEqual({
        chainKey: "origin",
        expanded,
        count: 6,
        running: 2,
        pending: 1,
        unread: 1,
        children: { pending: 0, running: 1 },
      });
    }
  });

  it("counts what waits or runs below the folded Threads, a grandchild too, but nothing archived or below it", () => {
    /** The fold of `newest`'s chain, `newest` continuing each Thread after it in `chain`. */
    const foldBelow = (
      chain: readonly string[],
      threads: Record<string, ReturnType<typeof thread>>,
      parents: Record<string, string>,
    ) => {
      const plan = planSidebarThreadTree({
        parents,
        threads: new Map([...chain.map((id) => [id, thread()] as const), ...Object.entries(threads)]),
        rows: [{ key: "newest", threadId: "newest", list: "recents" }],
        expanded: () => false,
        handoffs: chain
          .slice(0, -1)
          .map((target, index) => ({ target, source: chain[index + 1] ?? "", at: 100 - index })),
      }).get("newest");
      if (plan?.kind !== "root") throw new Error("expected a root plan");
      return plan.handoffFold?.children;
    };

    // One handoff: the Thread that handed off has a child waiting and one running.
    expect(
      foldBelow(["newest", "a"], { a1: thread("pending"), a2: thread("running") }, { a1: "a", a2: "a" }),
    ).toEqual({ pending: 1, running: 1 });
    // A handed to B, B to the newest: both folded Threads' children add up.
    expect(
      foldBelow(
        ["newest", "b", "a"],
        { a1: thread("pending"), b1: thread("running"), b2: thread("pending") },
        { a1: "a", b1: "b", b2: "b" },
      ),
    ).toEqual({ pending: 2, running: 1 });
    // A grandchild counts as Web's and Desktop's own summary lines count it.
    expect(
      foldBelow(["newest", "a"], { a1: thread(), a1x: thread("running") }, { a1: "a", a1x: "a1" }),
    ).toEqual({ pending: 0, running: 1 });
    // An archived child counts for nothing, and neither does anything below it.
    expect(
      foldBelow(
        ["newest", "a"],
        { a1: thread("running", 0, true), a1x: thread("pending"), a2: thread("pending") },
        { a1: "a", a1x: "a1", a2: "a" },
      ),
    ).toEqual({ pending: 1, running: 0 });
    // The newest Thread's own children are its own summary's, not the line's.
    expect(
      foldBelow(["newest", "a"], { n1: thread("running"), a1: thread() }, { n1: "newest", a1: "a" }),
    ).toEqual({ pending: 0, running: 0 });

    // Among the children of one parent: c2 continues c1, whose child waits.
    const children = planSidebarThreadTree({
      parents: { c1: "p", c2: "p", c1x: "c1" },
      threads: new Map([
        ["p", thread()],
        ["c1", thread("idle", 1)],
        ["c2", thread("idle", 2)],
        ["c1x", thread("pending")],
      ]),
      rows: [{ key: "p", threadId: "p", list: "recents" }],
      expanded: () => true,
      handoffs: [{ target: "c2", source: "c1", at: 5 }],
    }).get("p");
    if (children?.kind !== "root") throw new Error("expected a root plan");
    const newest = children.tree.nodes.find((node) => node.threadId === "c2");
    expect(newest?.handoffFold?.children).toEqual({ pending: 1, running: 0 });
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

  it("never joins two top-level Threads through a delegated child or a Thread under another parent", () => {
    const plans = planSidebarThreadTree({
      parents: { child: "parent", other: "elsewhere" },
      threads: new Map([
        ["parent", thread()],
        ["child", thread()],
        ["elsewhere", thread()],
        ["other", thread()],
        ["claude", thread()],
        ["codex", thread()],
        ["gemini", thread()],
      ]),
      rows: [
        { key: "claude", threadId: "claude", list: "recents" },
        { key: "codex", threadId: "codex", list: "recents" },
        { key: "gemini", threadId: "gemini", list: "recents" },
      ],
      expanded: () => false,
      handoffs: [
        // claude continues child, which continues codex: each link leaves the top level.
        { target: "claude", source: "child", at: 20 },
        { target: "child", source: "codex", at: 10 },
        // gemini continues other, under another parent, which continues codex.
        { target: "gemini", source: "other", at: 40 },
        { target: "other", source: "codex", at: 30 },
      ],
    });
    for (const key of ["claude", "codex", "gemini"])
      expect(plans.get(key), key).toEqual({ kind: "plain" });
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

describe("handoffs between children of one parent", () => {
  /**
   * p delegated a2, a3 and a1, newest first; a2 continues a1 and delegated d1 and d2 itself. Without
   * the handoff, a3 would stand between a2 and a1.
   */
  const plan = (options: {
    chainExpanded?: boolean;
    expanded?: readonly string[];
    handoffs?: { target: string; source: string; at: number }[];
    order?: Record<string, number>;
  }) => {
    const order = options.order ?? { a2: 30, a3: 20, a1: 10 };
    const shown = planSidebarThreadTree({
      parents: { a1: "p", a2: "p", a3: "p", d1: "a2", d2: "a2", b1: "q" },
      threads: new Map([
        ["p", thread()],
        ["q", thread()],
        ["a2", thread("idle", order.a2)],
        ["a3", thread("running", order.a3)],
        ["a1", thread("idle", order.a1)],
        ["d1", thread("idle", 2)],
        ["d2", thread("pending", 1)],
        ["b1", thread()],
      ]),
      rows: [{ key: "p", threadId: "p", list: "l" }],
      expanded: (id) => (options.expanded ?? ["p", "a2"]).includes(id),
      handoffs: options.handoffs ?? [{ target: "a2", source: "a1", at: 5 }],
      handoffExpanded: () => options.chainExpanded === true,
    }).get("p");
    if (shown?.kind !== "root") throw new Error("expected a root plan");
    return shown.tree;
  };
  const order = (tree: ReturnType<typeof plan>) =>
    tree.nodes.map((node) =>
      [
        node.threadId,
        node.depth,
        node.handoffFold
          ? `fold ${node.handoffFold.chainKey} ${node.handoffFold.expanded ? "open" : "shut"}`
          : "",
        node.handedOff ? "older" : "",
      ]
        .filter((part) => part !== "")
        .join(" "),
    );

  it("places a chain where its topmost child stands, the newest first, the older ones right after its own tree", () => {
    expect(order(plan({ chainExpanded: true }))).toEqual([
      "a2 1 fold a1 open",
      "d1 2",
      "d2 2",
      "a1 1 older",
      "a3 1",
    ]);
    // Folded, the older child is not drawn; collapsed, the newest one's tree is not either.
    expect(order(plan({}))).toEqual(["a2 1 fold a1 shut", "d1 2", "d2 2", "a3 1"]);
    expect(order(plan({ expanded: ["p"], chainExpanded: true }))).toEqual([
      "a2 1 fold a1 open",
      "a1 1 older",
      "a3 1",
    ]);
  });

  it("places a chain where an older child stands when that one sorts first", () => {
    const older = { a1: 30, a3: 20, a2: 10 };
    expect(order(plan({ order: older, expanded: ["p"], chainExpanded: true }))).toEqual([
      "a2 1 fold a1 open",
      "a1 1 older",
      "a3 1",
    ]);
    expect(order(plan({ order: older, expanded: ["p"] }))).toEqual(["a2 1 fold a1 shut", "a3 1"]);
  });

  it("keeps the parent's counts as they were, and counts the older children that run, wait or are unread", () => {
    const without = plan({ handoffs: [] });
    for (const chainExpanded of [false, true]) {
      const tree = plan({ chainExpanded });
      expect(tree.descendants).toBe(without.descendants);
      expect(tree.activity).toEqual(without.activity);
      expect(tree.rollup).toBe(without.rollup);
    }
    // a3 continues a2, which continues a1: a3 is the newest, a2 and a1 the older ones.
    const chain = plan({
      handoffs: [
        { target: "a2", source: "a1", at: 5 },
        { target: "a3", source: "a2", at: 6 },
      ],
      expanded: ["p"],
    });
    expect(chain.nodes[0]?.handoffFold).toEqual({
      chainKey: "a1",
      expanded: false,
      count: 2,
      running: 0,
      pending: 0,
      unread: 0,
      // a2's child d2 waits.
      children: { pending: 1, running: 0 },
    });
    const running = planSidebarThreadTree({
      parents: { n1: "p", n2: "p", n3: "p" },
      threads: new Map([
        ["p", thread()],
        ["n3", thread("idle", 3)],
        ["n2", thread("running", 2)],
        ["n1", { ...thread("idle", 1), unread: true }],
      ]),
      rows: [{ key: "p", threadId: "p", list: "l" }],
      expanded: () => true,
      handoffs: [
        { target: "n3", source: "n2", at: 6 },
        { target: "n2", source: "n1", at: 5 },
      ],
    }).get("p");
    if (running?.kind !== "root") throw new Error("expected a root plan");
    expect(running.tree.nodes[0]?.handoffFold).toMatchObject({ count: 2, running: 1, unread: 1 });
  });

  it("joins no children of two parents", () => {
    const tree = plan({ handoffs: [{ target: "a2", source: "b1", at: 5 }] });
    expect(order(tree)).toEqual(["a2 1", "d1 2", "d2 2", "a3 1", "a1 1"]);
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
