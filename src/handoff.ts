/**
 * Context handoffs, shared by Desktop and Web.
 *
 * codexhost can hand a conversation's context to another agent: a new Thread then continues the
 * old one. codexhost 0.29.0 and later report those links in the Thread tree that both surfaces
 * already watch (`api.threads.watchTree`), with both Threads of every link among the tree's
 * nodes. Here they become chains of Threads that the sidebar keeps next to each other, at their
 * own level, joined by a rail on their side.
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

/** Maximum middle Threads shown individually between the newest and origin before folding into a pill. */
export const MAX_VISIBLE_MIDDLE_HANDOFFS = 2;

/** Maximum status dots drawn on a collapsed handoff pill before showing an overflow count. */
export const MAX_HANDOFF_PILL_DOTS = 8;

export type HandoffDotState = "idle" | "running" | "waiting";

export interface HandoffFoldSummaryItem {
  threadId: string;
  title: string;
  agent: string;
  dot: HandoffDotState;
}

export interface HandoffPillDots {
  dots: HandoffDotState[];
  /** Number of folded Threads beyond `MAX_HANDOFF_PILL_DOTS`; 0 when all fit. */
  overflow: number;
}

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

function isChildInTree(tree: ThreadTreeSnapshot | undefined, threadId: string): boolean {
  const parents: unknown = tree?.parents;
  if (!isRecord(parents) || !Object.hasOwn(parents, threadId)) return false;
  const parent = parents[threadId];
  return typeof parent === "string" && parent.trim().length > 0;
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
 * Host links win on the same `target`. When multiple providers report the same `target`, the newer
 * `createdAtMs` wins (breaking ties by lexicographically smaller `source`, then smaller
 * `provider`). External links may connect Threads absent from `tree.nodes`, are omitted when
 * either end is a child in `tree.parents` or explicitly marked `archived` in `tree.nodes`, and are
 * skipped when adding them would form a cycle. Endpoint metadata and status use host `tree.nodes`
 * when present and fall back to external endpoints for absent Threads.
 */
export function mergeHandoffs(
  tree: ThreadTreeSnapshot | undefined,
  external?: ThreadLinksV1 | Iterable<ThreadLinksV1>,
): MergedHandoffSnapshot {
  const hostLinks = hostLinksOfTree(tree);
  const hostTargets = new Set<string>();
  const sourceOf = new Map<string, string>();
  for (const link of hostLinks) {
    hostTargets.add(link.target);
    sourceOf.set(link.target, link.source);
  }

  const links: HandoffLink[] = [...hostLinks];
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
      if (isChildInTree(tree, target) || isChildInTree(tree, source)) continue;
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
 */
export function handoffChains(
  links: readonly HandoffLink[],
  include: (threadId: string) => boolean,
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

/** The tree guides' elbow: 10.5px wide, ending 6px before the icon it points at. */
export const RAIL_ELBOW_PX = 10.5;
export const RAIL_GAP_PX = 6;
const RAIL_MIN_GAP_PX = 3;
const RAIL_MIN_ELBOW_PX = 4;

/**
 * Where the handoff rail runs, from the left of the icon column (`iconLeft`) and the first
 * position that is still drawn (`minX`): the tree guides' elbow where there is room, tighter
 * where the sidebar leaves little space beside the icons.
 */
export function handoffRail(iconLeft: number, minX = 1): { x: number; width: number } {
  let gap = RAIL_GAP_PX;
  let x = iconLeft - gap - RAIL_ELBOW_PX;
  if (x < minX) {
    gap = Math.max(RAIL_MIN_GAP_PX, iconLeft - minX - RAIL_ELBOW_PX);
    x = Math.max(minX, iconLeft - gap - RAIL_ELBOW_PX);
  }
  const width = Math.max(RAIL_MIN_ELBOW_PX, iconLeft - gap - x);
  return { x: Math.round(x * 2) / 2, width: Math.round(width * 2) / 2 };
}

/** Stable in-memory key for a handoff chain: the Thread where the chain started. */
export function handoffChainKey(chain: readonly string[]): string {
  return chain[chain.length - 1] ?? "";
}

/** Whether a display-order chain has more than 2 middle Threads and folds into a pill. */
export function isHandoffChainFoldable(length: number): boolean {
  return length > MAX_VISIBLE_MIDDLE_HANDOFFS + 2;
}

/**
 * Picks up to 8 status dots for a collapsed pill in display order. When more than 8 Threads are
 * folded, waiting and running Threads keep a dot before idle ones so live activity stays visible.
 */
export function handoffPillDots(states: readonly HandoffDotState[]): HandoffPillDots {
  if (states.length <= MAX_HANDOFF_PILL_DOTS) {
    return { dots: [...states], overflow: 0 };
  }
  const picked = new Set<number>();
  for (const target of ["waiting", "running", "idle"] as const) {
    for (let index = 0; index < states.length && picked.size < MAX_HANDOFF_PILL_DOTS; index += 1) {
      if (states[index] === target) picked.add(index);
    }
  }
  const dots = [...picked]
    .sort((left, right) => left - right)
    .map((index) => states[index] ?? "idle");
  return { dots, overflow: states.length - MAX_HANDOFF_PILL_DOTS };
}

/** Plain-text hover tooltip listing each folded Thread's title and agent, one per line. */
export function handoffFoldTooltip(
  items: readonly Pick<HandoffFoldSummaryItem, "title" | "agent">[],
): string {
  return items
    .map(({ title, agent }) => {
      const cleanTitle = title.trim();
      const cleanAgent = agent.trim();
      if (cleanTitle && cleanAgent && cleanTitle !== cleanAgent)
        return `${cleanTitle} · ${cleanAgent}`;
      return cleanTitle || cleanAgent;
    })
    .filter(Boolean)
    .join("\n");
}

export function handoffFoldLabel(count: number, chinese: boolean): string {
  return chinese ? `+${String(count)} 个会话` : `+${String(count)} Threads`;
}

export function handoffCollapseLabel(chinese: boolean): string {
  return chinese ? "收起" : "Collapse";
}

export function handoffCollapseTooltip(count: number, chinese: boolean): string {
  return chinese ? `收起 ${String(count)} 个会话` : `Collapse ${String(count)} Threads`;
}
