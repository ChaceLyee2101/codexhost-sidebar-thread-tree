/**
 * When each delegation was made, for the order of a parent's children on Desktop.
 *
 * codexhost reports them in the Thread tree from BytePioneer-AI/codex-host#1477 on: an optional
 * `delegations` record, by child Thread, `{ createdAtMs }`, the time the delegation in `parents`
 * was made. Every entry is still read defensively and none is required, so a tree from an older
 * host, which has none, keeps the order it had before.
 */

/** The part of a Thread tree snapshot that delegation times come from. */
export interface DelegationTimesSource {
  readonly parents: Readonly<Record<string, string>>;
  /** Declared from codex-host#1477 on; still read as anything a host might send. */
  readonly delegations?: unknown;
}

/** Sorts after every delegation time, as times are never negative. */
const NO_DELEGATION_TIME = -1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Each child's delegation time, in ms since the epoch. An entry counts only when it is an object
 * whose `createdAtMs` is a finite number of at least 0, for a Thread that is a child in `parents`.
 */
export function delegationTimesOfTree(
  tree: DelegationTimesSource | undefined,
): ReadonlyMap<string, number> {
  const times = new Map<string, number>();
  const delegations = tree?.delegations;
  if (!tree || !isRecord(delegations) || !isRecord(tree.parents)) return times;
  for (const [threadId, entry] of Object.entries(delegations)) {
    if (!Object.hasOwn(tree.parents, threadId) || !isRecord(entry)) continue;
    const at = entry.createdAtMs;
    if (typeof at === "number" && Number.isFinite(at) && at >= 0) times.set(threadId, at);
  }
  return times;
}

/**
 * A Thread's position among its siblings (`order` of the tree layout, larger first): its
 * delegation time, so the newest delegation comes first. A Thread without one sorts after every
 * Thread with one, and such Threads keep their order by id, as all Threads did before.
 */
export function delegationOrder(times: ReadonlyMap<string, number>, threadId: string): number {
  return times.get(threadId) ?? NO_DELEGATION_TIME;
}
