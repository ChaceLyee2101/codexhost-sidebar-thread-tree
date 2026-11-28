import { describe, expect, it } from "vitest";
import { threadTreeSnapshotSchema, type ThreadTreeSnapshot } from "@codexhost/shared-contracts";
import {
  EMPTY_HANDOFFS,
  MAX_HANDOFF_CHAIN,
  handoffChains,
  handoffMembers,
  handoffRail,
  handoffsOfTree,
  sameHandoffs,
  type HandoffLink,
} from "../src/handoff.js";

const link = (target: string, source: string, at: number): HandoffLink => ({ target, source, at });

describe("handoff chains", () => {
  it("orders a chain from the Thread that received context most recently to where it started", () => {
    const chains = handoffChains([link("b", "a", 10), link("c", "b", 20)], () => true);
    expect(chains).toEqual([["c", "b", "a"]]);
  });

  it("keeps branching handoffs from one Thread together, newest first", () => {
    const chains = handoffChains([link("b", "a", 10), link("c", "a", 30)], () => true);
    expect(chains).toEqual([["c", "b", "a"]]);
  });

  it("stays joined through a Thread that is left out, and drops chains of one", () => {
    const links = [link("b", "a", 10), link("c", "b", 20), link("y", "x", 5)];
    const shown = new Set(["a", "c", "x"]);
    expect(handoffChains(links, (id) => shown.has(id))).toEqual([["c", "a"]]);
  });

  it("caps a chain at its newest Threads", () => {
    const links = Array.from({ length: MAX_HANDOFF_CHAIN + 4 }, (_, index) =>
      link(`t${String(index + 1)}`, `t${String(index)}`, index + 1),
    );
    const [chain] = handoffChains(links, () => true);
    expect(chain).toHaveLength(MAX_HANDOFF_CHAIN);
    expect(chain?.[0]).toBe(`t${String(MAX_HANDOFF_CHAIN + 4)}`);
  });

  it("lists every Thread a link touches", () => {
    expect([...handoffMembers([link("b", "a", 1), link("c", "b", 2)])].sort()).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

/** A Thread tree as codexhost 0.29.0 and later send it, checked against their contract. */
function tree(value: unknown): ThreadTreeSnapshot {
  return threadTreeSnapshotSchema.parse(value);
}

const node = (extra: Record<string, unknown> = {}) => ({
  harnessId: "codex",
  status: "idle",
  archived: false,
  ...extra,
});

describe("handoffs in the Thread tree", () => {
  it("reads every handoff and what the tree says of its Threads", () => {
    const snapshot = handoffsOfTree(
      tree({
        revision: 3,
        parents: { child: "a" },
        handoffs: {
          c: { sourceThreadId: "b", createdAtMs: 20 },
          b: { sourceThreadId: "a", createdAtMs: 10 },
        },
        nodes: {
          a: node({ title: "Plan", status: "running", updatedAtMs: 42 }),
          b: node({ harnessId: "claude-code", status: "waiting", archived: true }),
          c: node({ title: "Review" }),
          child: node(),
        },
        truncated: false,
      }),
    );
    expect(snapshot.links).toEqual([
      { target: "b", source: "a", at: 10 },
      { target: "c", source: "b", at: 20 },
    ]);
    expect(snapshot.threads).toEqual({
      a: { title: "Plan", agent: "codex", updatedAt: 42 },
      b: { agent: "claude-code", archived: true },
      c: { title: "Review", agent: "codex" },
    });
  });

  it("finds none in a tree from codexhost before 0.29.0, and skips malformed entries", () => {
    const old = tree({ revision: 1, parents: {}, nodes: { a: node() }, truncated: false });
    expect(handoffsOfTree(old)).toBe(EMPTY_HANDOFFS);
    expect(handoffsOfTree(undefined)).toBe(EMPTY_HANDOFFS);
    const odd = {
      ...old,
      handoffs: {
        a: { sourceThreadId: "a", createdAtMs: 1 },
        b: "junk",
        c: { sourceThreadId: "a", createdAtMs: Number.NaN },
        d: { sourceThreadId: 7 },
      },
    } as unknown as ThreadTreeSnapshot;
    const snapshot = handoffsOfTree(odd);
    expect(snapshot.links).toEqual([{ target: "c", source: "a", at: 0 }]);
    expect(snapshot.threads).toEqual({ a: { agent: "codex" } });
  });

  it("compares equal whatever order the tree lists its handoffs in", () => {
    const nodes = { a: node(), b: node(), c: node() };
    const first = handoffsOfTree(
      tree({
        revision: 1,
        parents: {},
        handoffs: {
          b: { sourceThreadId: "a", createdAtMs: 1 },
          c: { sourceThreadId: "b", createdAtMs: 2 },
        },
        nodes,
        truncated: false,
      }),
    );
    const second = handoffsOfTree(
      tree({
        revision: 2,
        parents: {},
        handoffs: {
          c: { sourceThreadId: "b", createdAtMs: 2 },
          b: { sourceThreadId: "a", createdAtMs: 1 },
        },
        nodes,
        truncated: false,
      }),
    );
    expect(sameHandoffs(first, second)).toBe(true);
  });
});

describe("the handoff rail", () => {
  it("uses the tree guides' elbow where there is room", () => {
    expect(handoffRail(32)).toEqual({ x: 15.5, width: 10.5 });
  });

  it("runs tighter where little space is left of the icons", () => {
    expect(handoffRail(8, -3)).toEqual({ x: -3, width: 8 });
    expect(handoffRail(5, 1).width).toBeGreaterThanOrEqual(4);
  });
});
