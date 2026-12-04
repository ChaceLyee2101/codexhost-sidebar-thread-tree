/**
 * Context handoffs, shared by Desktop and Web.
 *
 * codexhost can hand a conversation's context to another agent: a new Thread then continues the
 * old one. codexhost 0.29.0 and later report those links in the Thread tree that both surfaces
 * already watch (`api.threads.watchTree`), with both Threads of every link among the tree's
 * nodes. Here they become chains of Threads that the sidebar keeps next to each other, at their
 * own level, the older ones folded under a line below the newest one.
 */
import type { ThreadTreeSnapshot, ThreadTreeStatus } from "@codexhost/shared-contracts";
import {
  compareThreadLinkPriority,
  isLinkThreadId,
  isLinkTimestamp,
  isThreadLinksProvider,
  preferThreadLink,
  type ThreadLinkEndpointV1,
  type ThreadLinkV1,
  type ThreadLinksV1,
} from "./thread-links.js";

/** `target` continues `source` with another agent. */
export interface HandoffLink {
  target: string;
  source: string;
  /** When the handoff happened, in ms since the epoch; 0 when unknown. */
  at: number;
}

/** What the Thread tree says of a Thread of a handoff, for a row drawn for it. */
export interface HandoffThreadInfo {
  title?: string;
  /** The Thread's agent (Harness ID). */
  agent?: string;
  /** Last activity, in ms since the epoch. */
  updatedAt?: number;
  /** The user archived the Thread. */
  archived?: true;
}

export interface HandoffSnapshot {
  links: HandoffLink[];
  threads: Record<string, HandoffThreadInfo>;
}

/** Merged host and external handoffs, with resolved statuses and externally corroborated endpoints. */
export interface MergedHandoffSnapshot extends HandoffSnapshot {
  /** Status of each handoff Thread: host node when present, otherwise external endpoint. */
  statuses: Record<string, ThreadTreeStatus>;
  /** Sorted Thread IDs in `links` that also appear in the external link snapshot's endpoints. */
  corroborated: string[];
}

export const EMPTY_HANDOFFS: HandoffSnapshot = { links: [], threads: {} };
export const EMPTY_MERGED_HANDOFFS: MergedHandoffSnapshot = {
  links: [],
  threads: {},
  statuses: {},
  corroborated: [],
};

/** At most this many Threads are joined in one chain; longer chains keep their newest Threads. */
export const MAX_HANDOFF_CHAIN = 16;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown, max = 512): string | undefined {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max
    ? value
    : undefined;
}

function treeStatus(value: unknown): ThreadTreeStatus | undefined {
  return value === "running" || value === "waiting" || value === "idle" || value === "unknown"
    ? value
    : undefined;
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hostLinksOfTree(tree: ThreadTreeSnapshot | undefined): HandoffLink[] {
  const handoffs: unknown = tree?.handoffs;
  if (!tree || !isRecord(handoffs)) return [];
  const links: HandoffLink[] = [];
  for (const target of Object.keys(handoffs).sort()) {
    const entry = handoffs[target];
    if (!nonEmpty(target, 256) || !isRecord(entry)) continue;
    const source = nonEmpty(entry.sourceThreadId, 256);
    if (!source || source === target) continue;
    const at = entry.createdAtMs;
    links.push({ target, source, at: typeof at === "number" && Number.isFinite(at) ? at : 0 });
  }
  return links;
}

function infoOfNode(node: Record<string, unknown>): HandoffThreadInfo {
  const info: HandoffThreadInfo = {};
  const title = nonEmpty(node.title, 4096);
  const agent = nonEmpty(node.harnessId, 128);
  if (title) info.title = title;
  if (agent) info.agent = agent;
  if (typeof node.updatedAtMs === "number" && Number.isFinite(node.updatedAtMs))
    info.updatedAt = node.updatedAtMs;
  if (node.archived === true) info.archived = true;
  return info;
}

function infoOfEndpoint(endpoint: Record<string, unknown>): HandoffThreadInfo {
  const info: HandoffThreadInfo = {};
  const title = nonEmpty(endpoint.title, 4096);
  const agent = nonEmpty(endpoint.harnessId, 128);
  if (title) info.title = title;
  if (agent) info.agent = agent;
  if (typeof endpoint.updatedAtMs === "number" && Number.isFinite(endpoint.updatedAtMs))
    info.updatedAt = endpoint.updatedAtMs;
  return info;
}

/** The Thread's parent in the Thread tree; none for a Thread at the top level. */
function parentInTree(tree: ThreadTreeSnapshot | undefined, threadId: string): string | undefined {
  const parents: unknown = tree?.parents;
  if (!isRecord(parents) || !Object.hasOwn(parents, threadId)) return undefined;
  const parent = parents[threadId];
  return typeof parent === "string" && parent.trim().length > 0 ? parent : undefined;
}

/**
 * Whether two Threads stand at the same level of the Thread tree, where the sidebar can show them
 * next to each other: both at the top level, or both children of one parent.
 */
function sameLevel(tree: ThreadTreeSnapshot | undefined, left: string, right: string): boolean {
  return parentInTree(tree, left) === parentInTree(tree, right);
}

function isArchivedInTree(tree: ThreadTreeSnapshot | undefined, threadId: string): boolean {
  const nodes: unknown = tree?.nodes;
  if (!isRecord(nodes) || !Object.hasOwn(nodes, threadId)) return false;
  const node = nodes[threadId];
  return isRecord(node) && node.archived === true;
}

/** Whether walking `sourceOf` from `start` reaches `goal` (safe if `sourceOf` already loops). */
function reaches(sourceOf: ReadonlyMap<string, string>, start: string, goal: string): boolean {
  const seen = new Set<string>();
  for (
    let current: string | undefined = start;
    current !== undefined;
    current = sourceOf.get(current)
  ) {
    if (current === goal) return true;
    if (seen.has(current)) return false;
    seen.add(current);
  }
  return false;
}

/**
 * The handoffs of a Thread tree and what the tree says of their Threads, keeping only well-formed
 * entries. A tree from codexhost before 0.29.0 has no handoffs. The result lists links and
 * Threads in a fixed order, so the same handoffs always compare equal.
 */
export function handoffsOfTree(tree: ThreadTreeSnapshot | undefined): HandoffSnapshot {
  const links = hostLinksOfTree(tree);
  if (links.length === 0) return EMPTY_HANDOFFS;
  const threadEntries: [string, HandoffThreadInfo][] = [];
  const nodes: unknown = tree?.nodes;
  for (const threadId of [...handoffMembers(links)].sort()) {
    const node = isRecord(nodes) && Object.hasOwn(nodes, threadId) ? nodes[threadId] : undefined;
    if (!isRecord(node)) continue;
    threadEntries.push([threadId, infoOfNode(node)]);
  }
  return { links, threads: Object.fromEntries(threadEntries) };
}

interface ExternalCandidate {
  link: ThreadLinkV1;
  provider: string;
  sourceEndpoint: Record<string, unknown>;
  targetEndpoint: Record<string, unknown>;
}

function externalSnapshotsOf(
  external: ThreadLinksV1 | Iterable<ThreadLinksV1> | undefined,
): ThreadLinksV1[] {
  if (!external) return [];
  const list =
    Symbol.iterator in external ? Array.from(external) : [external];
  return list
    .filter((snapshot) => isThreadLinksProvider(snapshot.provider))
    .sort((left, right) => compareIds(left.provider, right.provider));
}

function preferEndpoint(
  candidate: { endpoint: Record<string, unknown>; linkAt: number; provider: string },
  current: { endpoint: Record<string, unknown>; linkAt: number; provider: string },
): boolean {
  const candidateUpdated =
    typeof candidate.endpoint.updatedAtMs === "number" &&
    Number.isFinite(candidate.endpoint.updatedAtMs)
      ? candidate.endpoint.updatedAtMs
      : -1;
  const currentUpdated =
    typeof current.endpoint.updatedAtMs === "number" &&
    Number.isFinite(current.endpoint.updatedAtMs)
      ? current.endpoint.updatedAtMs
      : -1;
  if (candidateUpdated !== currentUpdated) return candidateUpdated > currentUpdated;
  if (candidate.linkAt !== current.linkAt) return candidate.linkAt > current.linkAt;
  return candidate.provider < current.provider;
}

/**
 * Merges host handoffs from `tree` with validated external handoff snapshots from one or more
 * providers.
 *
 * Only links between two Threads at the same level are kept, from either source: two top-level
 * Threads, or two children of one parent in `tree.parents`. A link between a child and a top-level
 * Thread, or between children of two parents, is omitted. Host links win on the same `target`,
 * even one that is omitted. When multiple providers report the same `target`, the newer
 * `createdAtMs` wins (breaking ties by lexicographically smaller `source`, then smaller
 * `provider`). External links may connect Threads absent from `tree.nodes`, are omitted when
 * either end is explicitly marked `archived` in `tree.nodes`, and are skipped when adding them
 * would form a cycle. Endpoint metadata and status use host `tree.nodes` when present and fall
 * back to external endpoints for absent Threads.
 */
export function mergeHandoffs(
  tree: ThreadTreeSnapshot | undefined,
  external?: ThreadLinksV1 | Iterable<ThreadLinksV1>,
): MergedHandoffSnapshot {
  const hostTargets = new Set<string>();
  const sourceOf = new Map<string, string>();
  const links: HandoffLink[] = [];
  for (const link of hostLinksOfTree(tree)) {
    // codexhost's own record of where a Thread's context came from stands, shown or not.
    hostTargets.add(link.target);
    if (!sameLevel(tree, link.target, link.source)) continue;
    sourceOf.set(link.target, link.source);
    links.push(link);
  }

  const snapshots = externalSnapshotsOf(external);
  const winningEndpoints = new Map<
    string,
    { endpoint: Record<string, unknown>; linkAt: number; provider: string }
  >();
  const recordEndpoint = (
    threadId: string,
    endpoint: Record<string, unknown>,
    linkAt: number,
    provider: string,
  ): void => {
    const candidate = { endpoint, linkAt, provider };
    const current = winningEndpoints.get(threadId);
    if (!current || preferEndpoint(candidate, current)) winningEndpoints.set(threadId, candidate);
  };

  if (snapshots.length > 0) {
    const deduped = new Map<string, ExternalCandidate>();
    for (const snapshot of snapshots) {
      const endpoints: unknown = snapshot.endpoints;
      if (!Array.isArray(snapshot.links) || !isRecord(endpoints)) continue;
      for (const entry of snapshot.links) {
        if (
          !isLinkThreadId(entry.target) ||
          !isLinkThreadId(entry.source) ||
          entry.target === entry.source ||
          !isLinkTimestamp(entry.createdAtMs)
        )
          continue;
        if (!Object.hasOwn(endpoints, entry.source) || !Object.hasOwn(endpoints, entry.target))
          continue;
        const sourceEndpoint = endpoints[entry.source];
        const targetEndpoint = endpoints[entry.target];
        if (!isRecord(sourceEndpoint) || !isRecord(targetEndpoint)) continue;
        const link: ThreadLinkV1 = {
          target: entry.target,
          source: entry.source,
          createdAtMs: entry.createdAtMs,
        };
        const current = deduped.get(link.target);
        if (current && !preferThreadLink(link, current.link)) continue;
        deduped.set(link.target, {
          link,
          provider: snapshot.provider,
          sourceEndpoint,
          targetEndpoint,
        });
      }
    }
    const ordered = Array.from(deduped.values()).sort(
      (left, right) =>
        compareThreadLinkPriority(left.link, right.link) ||
        compareIds(left.provider, right.provider),
    );
    for (const { link, provider, sourceEndpoint, targetEndpoint } of ordered) {
      const { target, source, createdAtMs } = link;
      if (hostTargets.has(target)) continue;
      if (!sameLevel(tree, target, source)) continue;
      if (isArchivedInTree(tree, target) || isArchivedInTree(tree, source)) continue;
      if (reaches(sourceOf, source, target)) continue;
      sourceOf.set(target, source);
      links.push({ target, source, at: createdAtMs });
      recordEndpoint(source, sourceEndpoint, createdAtMs, provider);
      recordEndpoint(target, targetEndpoint, createdAtMs, provider);
    }
  }

  if (links.length === 0) return EMPTY_MERGED_HANDOFFS;
  links.sort((left, right) => compareIds(left.target, right.target));

  const threadEntries: [string, HandoffThreadInfo][] = [];
  const statusEntries: [string, ThreadTreeStatus][] = [];
  const corroborated: string[] = [];
  const nodes: unknown = tree?.nodes;

  const anySnapshotEndpoint = (threadId: string): ThreadLinkEndpointV1 | undefined => {
    for (const snapshot of snapshots) {
      const endpoints: unknown = snapshot.endpoints;
      if (isRecord(endpoints) && Object.hasOwn(endpoints, threadId) && isRecord(endpoints[threadId]))
        return endpoints[threadId] as unknown as ThreadLinkEndpointV1;
    }
    return undefined;
  };

  for (const threadId of [...handoffMembers(links)].sort()) {
    const node = isRecord(nodes) && Object.hasOwn(nodes, threadId) ? nodes[threadId] : undefined;
    const winning = winningEndpoints.get(threadId)?.endpoint;
    const fallbackEndpoint = winning ?? anySnapshotEndpoint(threadId);
    if (isRecord(fallbackEndpoint)) corroborated.push(threadId);
    if (isRecord(node)) {
      threadEntries.push([threadId, infoOfNode(node)]);
      const status = treeStatus(node.status);
      if (status) statusEntries.push([threadId, status]);
    } else if (isRecord(fallbackEndpoint)) {
      threadEntries.push([threadId, infoOfEndpoint(fallbackEndpoint)]);
      const status = treeStatus(fallbackEndpoint.status);
      if (status) statusEntries.push([threadId, status]);
    }
  }

  return {
    links,
    threads: Object.fromEntries(threadEntries),
    statuses: Object.fromEntries(statusEntries),
    corroborated,
  };
}

/** Whether two snapshots say the same. */
export function sameHandoffs(left: HandoffSnapshot, right: HandoffSnapshot): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

/** The Threads a link touches. */
export function handoffMembers(links: readonly HandoffLink[]): Set<string> {
  const members = new Set<string>();
  for (const { target, source } of links) members.add(target).add(source);
  return members;
}

/**
 * Chains of Threads joined by handoffs, each in display order: the Thread that received context
 * most recently first, the Thread the chain started from last. A chain stays joined through
 * Threads `include` leaves out, such as an archived Thread between two shown ones. Chains of
 * fewer than two included Threads are left out.
 *
 * With `scopeOf`, chains are made within each scope, from the links whose ends share it, such as
 * the top level (`undefined`) and the children of each parent: two siblings are never joined
 * through a Thread at the top level or under another parent.
 */
export function handoffChains(
  links: readonly HandoffLink[],
  include: (threadId: string) => boolean,
  scopeOf?: (threadId: string) => string | undefined,
): string[][] {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    for (let next = parent.get(root); next !== undefined && next !== root; next = parent.get(root))
      root = next;
    // Path compression keeps later lookups short.
    for (let node = id; node !== root;) {
      const next = parent.get(node) ?? root;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  const arrival = new Map<string, number>();
  for (const { target, source, at } of links) {
    if (scopeOf && scopeOf(target) !== scopeOf(source)) continue;
    if (!parent.has(target)) parent.set(target, target);
    if (!parent.has(source)) parent.set(source, source);
    const a = find(target);
    const b = find(source);
    if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
    arrival.set(target, Math.max(arrival.get(target) ?? Number.NEGATIVE_INFINITY, at));
  }
  const groups = new Map<string, string[]>();
  for (const id of parent.keys()) {
    if (!include(id)) continue;
    const root = find(id);
    let members = groups.get(root);
    if (!members) groups.set(root, (members = []));
    members.push(id);
  }
  const chains: string[][] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    // A Thread that never received context (where the chain started) sorts last.
    members.sort(
      (left, right) =>
        (arrival.get(right) ?? Number.NEGATIVE_INFINITY) -
          (arrival.get(left) ?? Number.NEGATIVE_INFINITY) ||
        (left < right ? -1 : left > right ? 1 : 0),
    );
    chains.push(members.slice(0, MAX_HANDOFF_CHAIN));
  }
  return chains;
}

/** Stable key for a handoff chain: the Thread where the chain started. */
export function handoffChainKey(chain: readonly string[]): string {
  return chain[chain.length - 1] ?? "";
}

/** What the line under the newest Thread of a handoff chain counts of its older Threads. */
export interface HandedOffCounts {
  /** The older Threads, which handed their context on. */
  count: number;
  /** How many of them run, wait for the user, or are unread. */
  running: number;
  pending: number;
  unread: number;
  /**
   * How many Threads below them wait for the user or run: every Thread their parents lead down
   * to, as the summary line of each counts them, without an archived or deleted Thread or what is
   * below it. Unread ones are left out: Web cannot tell of a Thread it does not show.
   */
  children: { pending: number; running: number };
}

/** A segment of that line; one that counts a state says which. */
export interface HandedOffPart {
  /** Words before the segment's count that no state colors, as the Threads below lead theirs. */
  lead?: string;
  text: string;
  activity?: "running" | "pending" | "unread";
}

/** Between the segments of the line, as between those of a summary line. */
export const HANDED_OFF_SEPARATOR = " · ";

function handedOffCount(count: number, chinese: boolean): string {
  return chinese
    ? `${String(count)} 个已转接会话`
    : `${String(count)} handed-off session${count === 1 ? "" : "s"}`;
}

/**
 * The line under the newest Thread of a handoff chain, on Desktop and Web alike. Collapsed, it
 * says how many older Threads it folds, then how many of them run, wait for the user or are
 * unread, in the order of a group chat's line, then how many Threads below them wait or run, the
 * waiting first, as a summary line puts the most urgent first; expanded, that it collapses them.
 */
export function handedOffParts(
  fold: HandedOffCounts & { expanded: boolean },
  chinese: boolean,
): HandedOffPart[] {
  if (fold.expanded) return [{ text: chinese ? "收起已转接会话" : "Collapse handed-off sessions" }];
  const parts: HandedOffPart[] = [{ text: handedOffCount(fold.count, chinese) }];
  if (fold.running > 0)
    parts.push({
      text: chinese ? `${String(fold.running)} 运行中` : `${String(fold.running)} running`,
      activity: "running",
    });
  if (fold.pending > 0)
    parts.push({
      text: chinese ? `${String(fold.pending)} 待处理` : `${String(fold.pending)} waiting`,
      activity: "pending",
    });
  if (fold.unread > 0)
    parts.push({
      text: chinese ? `${String(fold.unread)} 未读` : `${String(fold.unread)} unread`,
      activity: "unread",
    });
  const below: HandedOffPart[] = [];
  const { pending, running } = fold.children;
  if (pending > 0)
    below.push({
      text: chinese ? `${String(pending)} 待处理` : `${String(pending)} waiting`,
      activity: "pending",
    });
  if (running > 0)
    below.push({
      text: chinese ? `${String(running)} 运行中` : `${String(running)} running`,
      activity: "running",
    });
  const [first, ...rest] = below;
  if (first) parts.push({ lead: chinese ? "子会话 " : "children: ", ...first }, ...rest);
  return parts;
}

/** What that line reads out: the newest Thread's title, what the line says, what a press does. */
export function handedOffLabel(
  title: string,
  fold: HandedOffCounts & { expanded: boolean },
  chinese: boolean,
): string {
  const said = fold.expanded
    ? handedOffCount(fold.count, chinese)
    : handedOffParts(fold, chinese)
        .map((part) => `${part.lead ?? ""}${part.text}`)
        .join(HANDED_OFF_SEPARATOR);
  return chinese
    ? `${title}，${said}，${fold.expanded ? "收起" : "展开"}`
    : `${title}, ${said}, ${fold.expanded ? "collapse" : "expand"}`;
}
