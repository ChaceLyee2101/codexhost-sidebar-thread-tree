/**
 * Context handoffs, shared by Desktop and Web.
 *
 * codexhost can hand a conversation's context to another agent: a new Thread then continues the
 * old one. codexhost 0.29.0 and later report those links in the Thread tree that both surfaces
 * already watch (`api.threads.watchTree`), with both Threads of every link among the tree's
 * nodes. Here they become chains of Threads that the sidebar keeps next to each other, at their
 * own level, joined by a rail on their side.
 */
import type { ThreadTreeSnapshot } from "@codexhost/shared-contracts";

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

export const EMPTY_HANDOFFS: HandoffSnapshot = { links: [], threads: {} };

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

/**
 * The handoffs of a Thread tree and what the tree says of their Threads, keeping only well-formed
 * entries. A tree from codexhost before 0.29.0 has no handoffs. The result lists links and
 * Threads in a fixed order, so the same handoffs always compare equal.
 */
export function handoffsOfTree(tree: ThreadTreeSnapshot | undefined): HandoffSnapshot {
  const handoffs: unknown = tree?.handoffs;
  if (!tree || !isRecord(handoffs)) return EMPTY_HANDOFFS;
  const links: HandoffLink[] = [];
  for (const target of Object.keys(handoffs).sort()) {
    const entry = handoffs[target];
    if (!nonEmpty(target, 256) || !isRecord(entry)) continue;
    const source = nonEmpty(entry.sourceThreadId, 256);
    if (!source || source === target) continue;
    const at = entry.createdAtMs;
    links.push({ target, source, at: typeof at === "number" && Number.isFinite(at) ? at : 0 });
  }
  const threads: Record<string, HandoffThreadInfo> = {};
  const nodes: unknown = tree.nodes;
  for (const threadId of [...handoffMembers(links)].sort()) {
    const node = isRecord(nodes) && Object.hasOwn(nodes, threadId) ? nodes[threadId] : undefined;
    if (!isRecord(node)) continue;
    const info: HandoffThreadInfo = {};
    const title = nonEmpty(node.title, 4096);
    const agent = nonEmpty(node.harnessId, 128);
    if (title) info.title = title;
    if (agent) info.agent = agent;
    if (typeof node.updatedAtMs === "number" && Number.isFinite(node.updatedAtMs))
      info.updatedAt = node.updatedAtMs;
    if (node.archived === true) info.archived = true;
    threads[threadId] = info;
  }
  return links.length === 0 ? EMPTY_HANDOFFS : { links, threads };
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
