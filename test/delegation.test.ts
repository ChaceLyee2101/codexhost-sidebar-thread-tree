import { describe, expect, it } from "vitest";
import { threadTreeSnapshotSchema } from "@codexhost/shared-contracts";
import { delegationOrder, delegationTimesOfTree } from "../src/delegation.js";
import { planSidebarThreadTree, type SidebarThreadTreeThread } from "../src/tree.js";

/** 2026-11-30, and a minute after it. */
const T = Date.UTC(2026, 10, 30);
const MINUTE = 60_000;

describe("delegation times in the Thread tree", () => {
  it("reads each child's delegation time", () => {
    const times = delegationTimesOfTree({
      parents: { a: "p", b: "p", c: "a" },
      delegations: {
        a: { createdAtMs: T },
        b: { createdAtMs: T + MINUTE },
        c: { createdAtMs: 0 },
      },
    });
    expect([...times]).toEqual([
      ["a", T],
      ["b", T + MINUTE],
      ["c", 0],
    ]);
  });

  it("has none for a tree from codexhost that does not report them", () => {
    expect(delegationTimesOfTree(undefined).size).toBe(0);
    expect(delegationTimesOfTree({ parents: { a: "p" } }).size).toBe(0);
  });

  it("ignores a delegations value that is not an object", () => {
    for (const delegations of [null, [], [{ createdAtMs: T }], "a", 5, true]) {
      expect(delegationTimesOfTree({ parents: { a: "p" }, delegations }).size).toBe(0);
    }
  });

  it("ignores an entry that is not an object or whose time is not a finite non-negative number", () => {
    const times = delegationTimesOfTree({
      parents: { a: "p", b: "p", c: "p", d: "p", e: "p", f: "p", g: "p", h: "p", i: "p" },
      delegations: {
        a: null,
        b: T,
        c: [T],
        d: {},
        e: { createdAtMs: String(T) },
        f: { createdAtMs: Number.NaN },
        g: { createdAtMs: Number.POSITIVE_INFINITY },
        h: { createdAtMs: -1 },
        i: { createdAtMs: T },
      },
    });
    expect([...times]).toEqual([["i", T]]);
  });

  it("ignores a Thread that is not a child in the tree, and inherited keys", () => {
    const delegations = Object.assign(Object.create({ inherited: { createdAtMs: T } }) as object, {
      root: { createdAtMs: T },
      gone: { createdAtMs: T },
      child: { createdAtMs: T + MINUTE },
    });
    const times = delegationTimesOfTree({ parents: { child: "root" }, delegations });
    expect([...times]).toEqual([["child", T + MINUTE]]);
  });
});

describe("sibling order by delegation time", () => {
  const plan = (
    parents: Record<string, string>,
    delegations: unknown,
  ): string[] => {
    const times = delegationTimesOfTree({ parents, delegations });
    const threads = new Map<string, SidebarThreadTreeThread>();
    for (const threadId of ["root", ...Object.keys(parents)]) {
      threads.set(threadId, {
        status: "idle",
        archived: false,
        order: delegationOrder(times, threadId),
      });
    }
    const plans = planSidebarThreadTree({
      parents,
      threads,
      rows: [{ key: "root", threadId: "root", list: "project" }],
      expanded: () => true,
    });
    const rootPlan = plans.get("root");
    if (rootPlan?.kind !== "root") throw new Error("expected a root plan");
    return rootPlan.tree.nodes.map((node) => node.threadId);
  };

  it("puts the newest delegation first, whatever the ids say", () => {
    expect(
      plan(
        { a: "root", b: "root", c: "root" },
        {
          a: { createdAtMs: T },
          b: { createdAtMs: T + 2 * MINUTE },
          c: { createdAtMs: T + MINUTE },
        },
      ),
    ).toEqual(["b", "c", "a"]);
  });

  it("puts children with a time first, then the others in id order, a time of 0 included", () => {
    expect(
      plan(
        { m0: "root", m1: "root", m2: "root", m3: "root", m4: "root", m5: "root" },
        {
          m1: { createdAtMs: T },
          m3: { createdAtMs: 0 },
          m4: { createdAtMs: T + MINUTE },
          m5: { createdAtMs: Number.NaN },
        },
      ),
    ).toEqual(["m4", "m1", "m3", "m0", "m2", "m5"]);
  });

  it("keeps id order when no child has a time, as before", () => {
    expect(plan({ c: "root", a: "root", b: "root" }, undefined)).toEqual(["a", "b", "c"]);
  });

  it("orders each level on its own", () => {
    expect(
      plan(
        { a: "root", b: "root", a1: "a", a2: "a" },
        {
          a: { createdAtMs: T + 3 * MINUTE },
          b: { createdAtMs: T },
          a1: { createdAtMs: T + MINUTE },
          a2: { createdAtMs: T + 2 * MINUTE },
        },
      ),
    ).toEqual(["a", "a2", "a1", "b"]);
  });
});

describe("delegation times in codexhost's Thread tree contract", () => {
  const node = { harnessId: "codex", status: "idle", archived: false };
  const tree = { revision: 1, truncated: false, parents: { a: "p" }, nodes: { p: node, a: node } };

  it("passes well-formed times on, and refuses times it does not allow", () => {
    const parsed = threadTreeSnapshotSchema.parse({
      ...tree,
      delegations: { a: { createdAtMs: T } },
    });
    expect(parsed.delegations).toEqual({ a: { createdAtMs: T } });
    // A Thread without a parent edge, and times that are not whole numbers of at least 0: an
    // extension still reads each entry defensively, as a host may send them anyway.
    for (const delegations of [
      { p: { createdAtMs: T } },
      { a: { createdAtMs: T + 0.5 } },
      { a: { createdAtMs: -1 } },
      { a: {} },
    ])
      expect(threadTreeSnapshotSchema.safeParse({ ...tree, delegations }).success).toBe(false);
    // A tree from a host before it keeps working.
    expect(threadTreeSnapshotSchema.parse(tree).delegations).toBeUndefined();
  });
});
