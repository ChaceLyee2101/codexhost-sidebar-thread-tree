// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_THREAD_LINKS,
  MAX_THREAD_LINKS_PROVIDERS,
  MAX_THREAD_LINKS_PROVIDER_CHARS,
  MAX_THREAD_LINK_ENDPOINTS,
  THREAD_LINKS_EVENT,
  THREAD_LINKS_REQUEST_EVENT,
  applyThreadLinksSnapshot,
  createEmptyThreadLinks,
  isThreadLinksProvider,
  subscribeThreadLinks,
  validateThreadLinks,
  type ThreadLinksRequestV1,
  type ThreadLinksV1,
} from "../src/thread-links.js";
import { mergeHandoffs } from "../src/handoff.js";

const PROVIDER = "example-plugin";
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  vi.restoreAllMocks();
});

const edge = (source: string, target: string, createdAtMs = 1) => ({ target, source, createdAtMs });
const idle = { status: "idle" } as const;
const running = { status: "running" } as const;
const waiting = { status: "waiting" } as const;
const snapshotOf = (links: unknown, endpoints: unknown, provider: unknown = PROVIDER) => ({
  version: 1,
  provider,
  kind: "handoff",
  links,
  endpoints,
});

describe("thread link snapshot validation", () => {
  it("accepts valid provider IDs and rejects malformed or over-length provider IDs", () => {
    const validProviders = ["a", "0", "example-plugin", "p1-test-2", "a".repeat(MAX_THREAD_LINKS_PROVIDER_CHARS)];
    for (const provider of validProviders) {
      expect(isThreadLinksProvider(provider), provider).toBe(true);
      expect(
        validateThreadLinks(snapshotOf([edge("a", "b", 1)], { a: idle, b: idle }, provider))
          ?.provider,
      ).toBe(provider);
    }

    const invalidProviders: unknown[] = [
      "",
      "-leading-hyphen",
      "UpperCase",
      "with_underscore",
      "with.dot",
      "with space",
      " leading",
      "trailing ",
      "a".repeat(MAX_THREAD_LINKS_PROVIDER_CHARS + 1),
      "非ascii",
      123,
      null,
      undefined,
    ];
    for (const provider of invalidProviders) {
      expect(isThreadLinksProvider(provider), String(provider)).toBe(false);
      expect(
        validateThreadLinks({ ...snapshotOf([edge("a", "b", 1)], { a: idle, b: idle }), provider }),
        String(provider),
      ).toBeUndefined();
      expect(
        validateThreadLinks({ ...snapshotOf([], {}), provider }),
        String(provider),
      ).toBeUndefined();
    }
  });

  it("accepts valid snapshots with endpoints outside the host tree and boundary field sizes", () => {
    const target = "😀".repeat(128);
    const source = "__proto__";
    const maximum = Number.MAX_SAFE_INTEGER;
    const targetEndpoint = {
      status: "unknown" as const,
      harnessId: "a".repeat(128),
      title: "😀".repeat(80),
      updatedAtMs: maximum,
    };
    const result = validateThreadLinks(
      snapshotOf(
        [{ ...edge(source, target, maximum), extra: "ignored" }],
        {
          [source]: { ...waiting, updatedAtMs: 0, secret: "stripped" },
          [target]: targetEndpoint,
          unused: running,
        },
      ),
    );
    expect(result).toEqual(
      snapshotOf([edge(source, target, maximum)], {
        [source]: { ...waiting, updatedAtMs: 0 },
        [target]: targetEndpoint,
      }),
    );
    expect(Object.hasOwn(result?.endpoints ?? {}, source)).toBe(true);
    expect(result?.endpoints[target]).not.toBe(targetEndpoint);
  });

  it.each([
    ["null", null],
    ["primitive", "invalid"],
    ["array", []],
    ["wrong version", { ...createEmptyThreadLinks(PROVIDER), version: 2 }],
    ["missing provider", { version: 1, kind: "handoff", links: [], endpoints: {} }],
    ["wrong kind", { ...createEmptyThreadLinks(PROVIDER), kind: "parent" }],
    ["non-array links", { ...createEmptyThreadLinks(PROVIDER), links: {} }],
    ["array endpoints", { ...createEmptyThreadLinks(PROVIDER), endpoints: [] }],
    ["Map endpoints", { ...createEmptyThreadLinks(PROVIDER), endpoints: new Map() }],
    ["null endpoints", { ...createEmptyThreadLinks(PROVIDER), endpoints: null }],
  ] as const)("ignores malformed or unsupported envelope (%s)", (_label, payload) => {
    expect(validateThreadLinks(payload)).toBeUndefined();
  });

  it("enforces the 256-link and 512-endpoint limits strictly", () => {
    const links = Array.from({ length: MAX_THREAD_LINKS }, (_, index) =>
      edge(`source-${String(index)}`, `target-${String(index)}`, index),
    );
    const endpoints = Object.fromEntries(
      links.flatMap(({ source, target }) => [
        [source, idle],
        [target, running],
      ]),
    );
    expect(Object.keys(endpoints)).toHaveLength(MAX_THREAD_LINK_ENDPOINTS);
    expect(validateThreadLinks(snapshotOf(links, endpoints))?.links).toHaveLength(MAX_THREAD_LINKS);
    expect(validateThreadLinks(snapshotOf([...links, links[0]], endpoints))).toBeUndefined();
    expect(
      validateThreadLinks(snapshotOf(links, { ...endpoints, extra: idle })),
    ).toBeUndefined();
  });

  it.each([
    ["non-object link", "bad", { a: idle, b: idle }],
    ["empty source", edge("", "b"), { "": idle, b: idle }],
    ["empty target", edge("a", ""), { a: idle, "": idle }],
    ["non-string source", { ...edge("a", "b"), source: 12 }, { "12": idle, b: idle }],
    ["over-length target", edge("a", "😀".repeat(129)), { a: idle, ["😀".repeat(129)]: idle }],
    ["leading whitespace", edge(" a", "b"), { " a": idle, b: idle }],
    ["trailing whitespace", edge("a", "b\t"), { a: idle, "b\t": idle }],
    ["control character", edge("a\u0000x", "b"), { "a\u0000x": idle, b: idle }],
    ["self link", edge("a", "a"), { a: idle }],
    ["missing endpoint", edge("a", "b"), { a: idle }],
    ["inherited endpoint key", edge("a", "constructor"), { a: idle }],
    ["negative createdAtMs", edge("a", "b", -1), { a: idle, b: idle }],
    ["fractional createdAtMs", edge("a", "b", 1.5), { a: idle, b: idle }],
    ["unsafe createdAtMs", edge("a", "b", Number.MAX_SAFE_INTEGER + 1), { a: idle, b: idle }],
    ["NaN createdAtMs", edge("a", "b", Number.NaN), { a: idle, b: idle }],
    ["non-number createdAtMs", { target: "b", source: "a", createdAtMs: "1" }, { a: idle, b: idle }],
    ["invalid status", edge("a", "b"), { a: idle, b: { status: "archived" } }],
    ["missing status", edge("a", "b"), { a: idle, b: {} }],
    ["non-object endpoint", edge("a", "b"), { a: idle, b: "idle" }],
    ["negative updatedAtMs", edge("a", "b"), { a: idle, b: { ...idle, updatedAtMs: -1 } }],
    ["fractional updatedAtMs", edge("a", "b"), { a: idle, b: { ...idle, updatedAtMs: 0.5 } }],
    [
      "unsafe updatedAtMs",
      edge("a", "b"),
      { a: idle, b: { ...idle, updatedAtMs: Number.MAX_SAFE_INTEGER + 1 } },
    ],
    ["non-string updatedAtMs", edge("a", "b"), { a: idle, b: { ...idle, updatedAtMs: "1" } }],
    ["non-string harnessId", edge("a", "b"), { a: idle, b: { ...idle, harnessId: 42 } }],
    ["over-length harnessId", edge("a", "b"), { a: idle, b: { ...idle, harnessId: "x".repeat(129) } }],
    ["non-string title", edge("a", "b"), { a: idle, b: { ...idle, title: null } }],
    ["over-length title", edge("a", "b"), { a: idle, b: { ...idle, title: "😀".repeat(81) } }],
  ] as const)("skips invalid link (%s) and ignores all-invalid non-empty snapshots", (_label, bad, endpoints) => {
    expect(validateThreadLinks(snapshotOf([bad], endpoints))).toBeUndefined();
    const good = edge("origin", "next", 10);
    const goodEndpoints = { origin: idle, next: running };
    expect(validateThreadLinks(snapshotOf([bad, good], { ...endpoints, ...goodEndpoints }))).toEqual(
      snapshotOf([good], goodEndpoints),
    );
  });

  it("deduplicates targets by latest createdAtMs, breaking ties by smaller source", () => {
    const links = [
      edge("s1", "t2", 1),
      edge("s3", "t2", 5),
      edge("s2", "t2", 5),
      edge("s1", "t1", 5),
      edge("s1", "t3", 0),
    ];
    const endpoints = {
      s1: { status: "idle", title: "S1" },
      s2: running,
      s3: idle,
      t1: idle,
      t2: waiting,
      t3: idle,
      orphan: idle,
    };
    const result = validateThreadLinks(snapshotOf(links, endpoints));
    expect(result).toEqual(
      snapshotOf(
        [edge("s1", "t1", 5), edge("s2", "t2", 5), edge("s1", "t3", 0)],
        {
          s1: { status: "idle", title: "S1" },
          s2: running,
          t1: idle,
          t2: waiting,
          t3: idle,
        },
      ),
    );
  });

  it("accepts a valid empty snapshot to clear a provider's links and rejects empty links with dangling endpoints", () => {
    expect(validateThreadLinks(createEmptyThreadLinks(PROVIDER))).toEqual(
      createEmptyThreadLinks(PROVIDER),
    );
    expect(validateThreadLinks(snapshotOf([], { orphan: idle }))).toBeUndefined();
  });

  it("stores snapshots per provider and clears only the provider that sends an empty snapshot", () => {
    const byProvider = new Map<string, ThreadLinksV1>();
    const alpha: ThreadLinksV1 = {
      ...createEmptyThreadLinks("alpha-plugin"),
      links: [edge("a", "b", 10)],
      endpoints: { a: idle, b: running },
    };
    const beta: ThreadLinksV1 = {
      ...createEmptyThreadLinks("beta-plugin"),
      links: [edge("c", "d", 20)],
      endpoints: { c: idle, d: waiting },
    };

    expect(applyThreadLinksSnapshot(byProvider, alpha)).toBe(true);
    expect(applyThreadLinksSnapshot(byProvider, alpha)).toBe(false);
    expect(applyThreadLinksSnapshot(byProvider, beta)).toBe(true);
    expect([...byProvider.keys()]).toEqual(["alpha-plugin", "beta-plugin"]);

    expect(applyThreadLinksSnapshot(byProvider, createEmptyThreadLinks("alpha-plugin"))).toBe(true);
    expect(applyThreadLinksSnapshot(byProvider, createEmptyThreadLinks("alpha-plugin"))).toBe(false);
    expect([...byProvider.keys()]).toEqual(["beta-plugin"]);
    expect(byProvider.get("beta-plugin")).toEqual(beta);
  });

  it("caps stored providers at 32 by evicting the least-recently-seen provider, refreshes recency on identical resends without signaling a redraw, and drops evicted links from merges", () => {
    const providerId = (index: number) => `provider-${String(index).padStart(2, "0")}`;
    const makeProvider = (index: number, target = `tgt-${String(index)}`): ThreadLinksV1 => ({
      ...createEmptyThreadLinks(providerId(index)),
      links: [edge(`src-${String(index)}`, target, index + 1)],
      endpoints: { [`src-${String(index)}`]: idle, [target]: running },
    });

    // Adding a 33rd provider evicts the oldest provider (provider-00), keeps the newest, and drops
    // the evicted provider's links from merged handoffs.
    const capped = new Map<string, ThreadLinksV1>();
    for (let index = 0; index < MAX_THREAD_LINKS_PROVIDERS; index += 1) {
      expect(applyThreadLinksSnapshot(capped, makeProvider(index))).toBe(true);
    }
    expect(capped.size).toBe(MAX_THREAD_LINKS_PROVIDERS);
    expect(applyThreadLinksSnapshot(capped, makeProvider(MAX_THREAD_LINKS_PROVIDERS))).toBe(true);
    expect(capped.size).toBe(MAX_THREAD_LINKS_PROVIDERS);
    expect(capped.has(providerId(0))).toBe(false);
    expect(capped.has(providerId(MAX_THREAD_LINKS_PROVIDERS - 1))).toBe(true);
    expect(capped.has(providerId(MAX_THREAD_LINKS_PROVIDERS))).toBe(true);

    const cappedTargets = new Set(
      mergeHandoffs(undefined, capped.values()).links.map((link) => link.target),
    );
    expect(cappedTargets.has("tgt-0")).toBe(false);
    expect(cappedTargets.has("tgt-1")).toBe(true);
    expect(cappedTargets.has(`tgt-${String(MAX_THREAD_LINKS_PROVIDERS - 1)}`)).toBe(true);
    expect(cappedTargets.has(`tgt-${String(MAX_THREAD_LINKS_PROVIDERS)}`)).toBe(true);

    // Resending identical content for the oldest provider refreshes its recency without returning
    // true (no redraw), so the next new provider evicts provider-01 instead of provider-00.
    const refreshed = new Map<string, ThreadLinksV1>();
    for (let index = 0; index < MAX_THREAD_LINKS_PROVIDERS; index += 1) {
      expect(applyThreadLinksSnapshot(refreshed, makeProvider(index))).toBe(true);
    }
    expect(applyThreadLinksSnapshot(refreshed, makeProvider(0))).toBe(false);
    expect(refreshed.size).toBe(MAX_THREAD_LINKS_PROVIDERS);
    expect(applyThreadLinksSnapshot(refreshed, makeProvider(MAX_THREAD_LINKS_PROVIDERS))).toBe(true);
    expect(refreshed.size).toBe(MAX_THREAD_LINKS_PROVIDERS);
    expect(refreshed.has(providerId(0))).toBe(true);
    expect(refreshed.has(providerId(1))).toBe(false);
    expect(refreshed.has(providerId(MAX_THREAD_LINKS_PROVIDERS - 1))).toBe(true);
    expect(refreshed.has(providerId(MAX_THREAD_LINKS_PROVIDERS))).toBe(true);

    const refreshedTargets = new Set(
      mergeHandoffs(undefined, refreshed.values()).links.map((link) => link.target),
    );
    expect(refreshedTargets.has("tgt-0")).toBe(true);
    expect(refreshedTargets.has("tgt-1")).toBe(false);
    expect(refreshedTargets.has(`tgt-${String(MAX_THREAD_LINKS_PROVIDERS)}`)).toBe(true);

    // An updated snapshot for an existing provider signals a redraw and also refreshes recency.
    expect(applyThreadLinksSnapshot(refreshed, makeProvider(2, "tgt-2-updated"))).toBe(true);
    expect(applyThreadLinksSnapshot(refreshed, makeProvider(MAX_THREAD_LINKS_PROVIDERS + 1))).toBe(
      true,
    );
    expect(refreshed.has(providerId(2))).toBe(true);
    expect(refreshed.has(providerId(3))).toBe(false);
  });
});

describe("thread link event subscription", () => {
  it("listens for snapshots before requesting a resend with { version: 1 } and receives synchronous replies", () => {
    const order: string[] = [];
    const addSpy = vi.spyOn(document, "addEventListener");
    const dispatchSpy = vi.spyOn(document, "dispatchEvent");
    const initial: ThreadLinksV1 = {
      ...createEmptyThreadLinks(PROVIDER),
      links: [edge("origin", "successor", 42)],
      endpoints: { origin: idle, successor: running },
    };
    const requestDetails: unknown[] = [];
    const onRequest = (event: Event) => {
      order.push("request");
      const detail = (event as CustomEvent<ThreadLinksRequestV1>).detail;
      requestDetails.push(detail);
      document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: initial }));
    };
    document.addEventListener(THREAD_LINKS_REQUEST_EVENT, onRequest);
    cleanups.push(() => document.removeEventListener(THREAD_LINKS_REQUEST_EVENT, onRequest));

    const received: ThreadLinksV1[] = [];
    const stop = subscribeThreadLinks(document, (snapshot) => {
      order.push("snapshot");
      received.push(snapshot);
    });
    cleanups.push(stop);

    expect(requestDetails).toEqual([{ version: 1 }]);
    expect(Object.keys(requestDetails[0] as Record<string, unknown>)).toEqual(["version"]);
    expect(order).toEqual(["request", "snapshot"]);
    expect(received).toEqual([initial]);

    const addOrder = addSpy.mock.invocationCallOrder.find(
      (_, index) => addSpy.mock.calls[index]?.[0] === THREAD_LINKS_EVENT,
    );
    const dispatchOrder = dispatchSpy.mock.invocationCallOrder.find((_, index) => {
      const arg = dispatchSpy.mock.calls[index]?.[0];
      return arg instanceof Event && arg.type === THREAD_LINKS_REQUEST_EVENT;
    });
    expect(addOrder).toBeDefined();
    expect(dispatchOrder).toBeDefined();
    expect(addOrder!).toBeLessThan(dispatchOrder!);
  });

  it("clears on a valid empty snapshot, ignores invalid events, and removes its listener on cleanup", () => {
    const received: ThreadLinksV1[] = [];
    const stop = subscribeThreadLinks(document, (snapshot) => received.push(snapshot));
    cleanups.push(stop);

    const valid: ThreadLinksV1 = {
      ...createEmptyThreadLinks(PROVIDER),
      links: [edge("a", "b", 10)],
      endpoints: { a: idle, b: running },
    };
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: valid }));
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: { version: 2 } }));
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: { ...valid, provider: "Bad_Provider" } }),
    );
    document.dispatchEvent(new Event(THREAD_LINKS_EVENT));
    document.dispatchEvent(
      new CustomEvent(THREAD_LINKS_EVENT, { detail: createEmptyThreadLinks(PROVIDER) }),
    );
    expect(received).toEqual([valid, createEmptyThreadLinks(PROVIDER)]);

    stop();
    document.dispatchEvent(new CustomEvent(THREAD_LINKS_EVENT, { detail: valid }));
    expect(received).toHaveLength(2);
  });
});
