import { describe, expect, it } from "vitest";
import { threadTreeSnapshotSchema, type ThreadTreeSnapshot } from "@codexhost/shared-contracts";
import {
  EMPTY_HANDOFFS,
  EMPTY_MERGED_HANDOFFS,
  MAX_HANDOFF_CHAIN,
  handoffChainKey,
  handoffChains,
  handoffCollapseLabel,
  handoffCollapseTooltip,
  handoffFoldLabel,
  handoffFoldTooltip,
  handoffMembers,
  handoffPillDots,
  handoffRail,
  handoffsOfTree,
  isHandoffChainFoldable,
  mergeHandoffs,
  sameHandoffs,
  type HandoffLink,
} from "../src/handoff.js";
import { createEmptyThreadLinks, type ThreadLinksV1 } from "../src/thread-links.js";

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

function external(
  links: ThreadLinksV1["links"],
  endpoints: ThreadLinksV1["endpoints"],
  provider = "example-plugin",
): ThreadLinksV1 {
  return { ...createEmptyThreadLinks(provider), links, endpoints };
}

describe("merging host and external handoffs", () => {
  it("prefers host handoffs on the same target even when an external link is newer", () => {
    const hostTree = tree({
      revision: 1,
      parents: {},
      handoffs: { b: { sourceThreadId: "a", createdAtMs: 10 } },
      nodes: {
        a: node({ title: "Host A", status: "idle" }),
        b: node({ title: "Host B", harnessId: "claude-code", status: "running" }),
      },
      truncated: false,
    });
    const merged = mergeHandoffs(
      hostTree,
      external(
        [{ target: "b", source: "x", createdAtMs: 999 }],
        {
          x: { status: "idle", title: "External X" },
          b: { status: "waiting", harnessId: "gemini", title: "External B" },
        },
      ),
    );
    expect(merged.links).toEqual([{ target: "b", source: "a", at: 10 }]);
    expect(merged.threads).toEqual({
      a: { title: "Host A", agent: "codex" },
      b: { title: "Host B", agent: "claude-code" },
    });
    expect(merged.statuses).toEqual({ a: "idle", b: "running" });
    expect(merged.corroborated).toEqual(["b"]);
  });

  it("accepts external links whose endpoints are absent from tree.nodes and prefers host fields when present", () => {
    const hostTree = tree({
      revision: 1,
      parents: {},
      handoffs: {},
      nodes: {
        origin: node({ harnessId: "codex", status: "unknown" }),
      },
      truncated: false,
    });
    const merged = mergeHandoffs(
      hostTree,
      external(
        [
          { target: "step1", source: "origin", createdAtMs: 100 },
          { target: "step2", source: "step1", createdAtMs: 200 },
        ],
        {
          origin: { harnessId: "claude-code", title: "External Origin", status: "running", updatedAtMs: 50 },
          step1: { harnessId: "claude-code", title: "External Step 1", status: "waiting", updatedAtMs: 100 },
          step2: { status: "unknown" },
        },
      ),
    );
    expect(merged.links).toEqual([
      { target: "step1", source: "origin", at: 100 },
      { target: "step2", source: "step1", at: 200 },
    ]);
    // Host fields win for `origin`; absent `step1` and `step2` come from external endpoints.
    expect(merged.threads).toEqual({
      origin: { agent: "codex" },
      step1: { title: "External Step 1", agent: "claude-code", updatedAt: 100 },
      step2: {},
    });
    expect(merged.statuses).toEqual({
      origin: "unknown",
      step1: "waiting",
      step2: "unknown",
    });
    expect(merged.corroborated).toEqual(["origin", "step1", "step2"]);
  });

  it("omits external links when either end is a child in host parents or explicitly archived", () => {
    const hostTree = tree({
      revision: 1,
      parents: { child: "parent" },
      handoffs: {},
      nodes: {
        parent: node({ title: "Parent" }),
        child: node({ title: "Child" }),
        archived: node({ title: "Archived", archived: true }),
      },
      truncated: false,
    });
    const merged = mergeHandoffs(
      hostTree,
      external(
        [
          { target: "t1", source: "child", createdAtMs: 10 },
          { target: "child", source: "s1", createdAtMs: 20 },
          { target: "t2", source: "archived", createdAtMs: 30 },
          { target: "archived", source: "s2", createdAtMs: 40 },
          // A top-level parent (not a child itself) may still participate in a handoff.
          { target: "continued", source: "parent", createdAtMs: 50 },
        ],
        {
          child: { status: "idle" },
          parent: { status: "idle" },
          archived: { status: "idle" },
          s1: { status: "idle" },
          s2: { status: "idle" },
          t1: { status: "idle" },
          t2: { status: "idle" },
          continued: { status: "running", harnessId: "claude-code", title: "Continued" },
        },
      ),
    );
    expect(merged.links).toEqual([{ target: "continued", source: "parent", at: 50 }]);
    expect(merged.corroborated).toEqual(["continued", "parent"]);
  });

  it("skips external links that would form a cycle, alone or with host links, while keeping branching links", () => {
    const hostTree = tree({
      revision: 1,
      parents: {},
      handoffs: { h2: { sourceThreadId: "h1", createdAtMs: 5 } },
      nodes: { h1: node(), h2: node() },
      truncated: false,
    });
    const merged = mergeHandoffs(
      hostTree,
      external(
        [
          // Would close a 2-cycle with host link h2 -> h1.
          { target: "h1", source: "h2", createdAtMs: 500 },
          // External 3-cycle: c -> b (30) and b -> a (20) are newer, so a -> c (10) is skipped.
          { target: "c", source: "b", createdAtMs: 30 },
          { target: "b", source: "a", createdAtMs: 20 },
          { target: "a", source: "c", createdAtMs: 10 },
          // Branching from `a` is not a cycle and stays.
          { target: "d", source: "a", createdAtMs: 25 },
        ],
        {
          h1: { status: "idle" },
          h2: { status: "idle" },
          a: { status: "idle" },
          b: { status: "idle" },
          c: { status: "idle" },
          d: { status: "idle" },
        },
      ),
    );
    expect(merged.links).toEqual([
      { target: "b", source: "a", at: 20 },
      { target: "c", source: "b", at: 30 },
      { target: "d", source: "a", at: 25 },
      { target: "h2", source: "h1", at: 5 },
    ]);
  });

  it("merges snapshots across multiple providers and deduplicates shared targets by time then source", () => {
    const hostTree = tree({
      revision: 1,
      parents: {},
      handoffs: { hostTarget: { sourceThreadId: "hostSource", createdAtMs: 1 } },
      nodes: { hostSource: node(), hostTarget: node() },
      truncated: false,
    });
    const alpha = external(
      [
        { target: "onlyA", source: "srcA", createdAtMs: 10 },
        // Loses by createdAtMs to beta's newer link for `sharedNewer`.
        { target: "sharedNewer", source: "olderSrc", createdAtMs: 50 },
        // Same createdAtMs as beta for `sharedTie`, loses by source ("s2" > "s1").
        { target: "sharedTie", source: "s2", createdAtMs: 100 },
        // Host still wins on `hostTarget`.
        { target: "hostTarget", source: "overrideA", createdAtMs: 999 },
      ],
      {
        srcA: { status: "idle", title: "Source A" },
        onlyA: { status: "running", title: "Only A" },
        olderSrc: { status: "idle", title: "Older" },
        sharedNewer: { status: "idle", title: "Alpha Newer" },
        s2: { status: "idle", title: "S2" },
        sharedTie: { status: "idle", title: "Alpha Tie" },
        overrideA: { status: "idle" },
        hostTarget: { status: "idle" },
      },
      "alpha-plugin",
    );
    const beta = external(
      [
        { target: "onlyB", source: "srcB", createdAtMs: 20 },
        { target: "sharedNewer", source: "newerSrc", createdAtMs: 80 },
        { target: "sharedTie", source: "s1", createdAtMs: 100 },
      ],
      {
        srcB: { status: "idle", title: "Source B" },
        onlyB: { status: "waiting", title: "Only B" },
        newerSrc: { status: "idle", title: "Newer" },
        sharedNewer: { status: "running", title: "Beta Newer" },
        s1: { status: "idle", title: "S1" },
        sharedTie: { status: "waiting", title: "Beta Tie" },
      },
      "beta-plugin",
    );

    const first = mergeHandoffs(hostTree, [alpha, beta]);
    const reversed = mergeHandoffs(hostTree, [beta, alpha]);
    expect(first).toEqual(reversed);
    expect(first.links).toEqual([
      { target: "hostTarget", source: "hostSource", at: 1 },
      { target: "onlyA", source: "srcA", at: 10 },
      { target: "onlyB", source: "srcB", at: 20 },
      { target: "sharedNewer", source: "newerSrc", at: 80 },
      { target: "sharedTie", source: "s1", at: 100 },
    ]);
    expect(first.threads.sharedNewer).toEqual({ title: "Beta Newer" });
    expect(first.threads.sharedTie).toEqual({ title: "Beta Tie" });
    expect(first.threads.olderSrc).toBeUndefined();
    expect(first.threads.s2).toBeUndefined();
  });

  it("breaks ties on identical links across providers by lexicographically smaller provider regardless of arrival order", () => {
    const emptyTree = tree({ revision: 1, parents: {}, nodes: {}, truncated: false });
    const alpha = external(
      [{ target: "t1", source: "s1", createdAtMs: 100 }],
      {
        s1: { status: "idle", title: "Alpha Source", updatedAtMs: 50 },
        t1: { status: "running", title: "Alpha Target", updatedAtMs: 50 },
      },
      "alpha-plugin",
    );
    const beta = external(
      [{ target: "t1", source: "s1", createdAtMs: 100 }],
      {
        s1: { status: "idle", title: "Beta Source", updatedAtMs: 50 },
        t1: { status: "running", title: "Beta Target", updatedAtMs: 50 },
      },
      "beta-plugin",
    );

    const betaFirst = mergeHandoffs(emptyTree, [beta, alpha]);
    const alphaFirst = mergeHandoffs(emptyTree, [alpha, beta]);
    expect(betaFirst).toEqual(alphaFirst);
    expect(betaFirst.threads.s1?.title).toBe("Alpha Source");
    expect(betaFirst.threads.t1?.title).toBe("Alpha Target");
    expect(alphaFirst.threads.s1?.title).toBe("Alpha Source");
    expect(alphaFirst.threads.t1?.title).toBe("Alpha Target");
  });

  it("prefers endpoint metadata with newer updatedAtMs across providers, then newer link createdAtMs", () => {
    const emptyTree = tree({ revision: 1, parents: {}, nodes: {}, truncated: false });
    const providerA = external(
      [{ target: "m", source: "x", createdAtMs: 200 }],
      {
        x: { status: "idle", title: "X" },
        m: { status: "idle", title: "old", updatedAtMs: 100 },
      },
      "provider-a",
    );
    const providerB = external(
      [{ target: "y", source: "m", createdAtMs: 100 }],
      {
        m: { status: "running", title: "new", updatedAtMs: 200 },
        y: { status: "idle", title: "Y" },
      },
      "provider-b",
    );

    for (const order of [
      [providerA, providerB],
      [providerB, providerA],
    ]) {
      const merged = mergeHandoffs(emptyTree, order);
      expect(merged.threads.m?.title).toBe("new");
      expect(merged.statuses.m).toBe("running");
      expect(merged.threads.m?.updatedAt).toBe(200);
    }

    const earlierLink = external(
      [{ target: "n", source: "p", createdAtMs: 100 }],
      {
        p: { status: "idle", title: "P" },
        n: { status: "idle", title: "earlier link", updatedAtMs: 300 },
      },
      "provider-a",
    );
    const newerLink = external(
      [{ target: "q", source: "n", createdAtMs: 200 }],
      {
        n: { status: "waiting", title: "newer link", updatedAtMs: 300 },
        q: { status: "idle", title: "Q" },
      },
      "provider-b",
    );

    for (const order of [
      [earlierLink, newerLink],
      [newerLink, earlierLink],
    ]) {
      const merged = mergeHandoffs(emptyTree, order);
      expect(merged.threads.n?.title).toBe("newer link");
      expect(merged.statuses.n).toBe("waiting");
    }
  });

  it("returns EMPTY_MERGED_HANDOFFS when neither host nor external links exist", () => {
    const emptyTree = tree({ revision: 1, parents: {}, nodes: {}, truncated: false });
    expect(mergeHandoffs(emptyTree)).toBe(EMPTY_MERGED_HANDOFFS);
    expect(mergeHandoffs(emptyTree, createEmptyThreadLinks("example-plugin"))).toBe(
      EMPTY_MERGED_HANDOFFS,
    );
    expect(mergeHandoffs(undefined)).toBe(EMPTY_MERGED_HANDOFFS);
  });
});

describe("collapsed middle handoff pill helpers", () => {
  it("folds only when more than 2 middle Threads sit between newest and origin", () => {
    expect(isHandoffChainFoldable(2)).toBe(false);
    expect(isHandoffChainFoldable(3)).toBe(false);
    expect(isHandoffChainFoldable(4)).toBe(false);
    expect(isHandoffChainFoldable(5)).toBe(true);
    expect(handoffChainKey(["newest", "m1", "m2", "m3", "origin"])).toBe("origin");
  });

  it("caps pill dots at 8 with overflow count while keeping running and waiting dots visible", () => {
    expect(handoffPillDots(["running", "waiting", "idle"])).toEqual({
      dots: ["running", "waiting", "idle"],
      overflow: 0,
    });
    expect(
      handoffPillDots(["idle", "idle", "idle", "idle", "idle", "idle", "idle", "idle"]),
    ).toEqual({
      dots: ["idle", "idle", "idle", "idle", "idle", "idle", "idle", "idle"],
      overflow: 0,
    });
    expect(
      handoffPillDots([
        "idle",
        "idle",
        "idle",
        "idle",
        "idle",
        "idle",
        "idle",
        "idle",
        "running",
        "waiting",
      ]),
    ).toEqual({
      dots: ["idle", "idle", "idle", "idle", "idle", "idle", "running", "waiting"],
      overflow: 2,
    });
  });

  it("formats localized pill labels and plain-text hover tooltips", () => {
    expect(handoffFoldLabel(3, true)).toBe("+3 个会话");
    expect(handoffFoldLabel(3, false)).toBe("+3 Threads");
    expect(handoffCollapseLabel(true)).toBe("收起");
    expect(handoffCollapseLabel(false)).toBe("Collapse");
    expect(handoffCollapseTooltip(3, true)).toBe("收起 3 个会话");
    expect(handoffCollapseTooltip(3, false)).toBe("Collapse 3 Threads");
    expect(
      handoffFoldTooltip([
        { title: "修复构建", agent: "Claude Code" },
        { title: "Codex", agent: "Codex" },
        { title: "方案评估", agent: "Gemini CLI" },
      ]),
    ).toBe("修复构建 · Claude Code\nCodex\n方案评估 · Gemini CLI");
  });
});
