/**
 * Layout of delegated child Threads in the sidebar lists Codex Desktop has mounted.
 *
 * The parent relation comes from the Host's Thread tree subscription (`api.threads.watchTree`).
 * Each sidebar list is its own view, as Desktop can list the same Thread in a project and in
 * Recents. Within a list, a tree appears once, where its topmost member in that list stands: on
 * the root's own row when that is the topmost, otherwise on a row codexhost draws for the root.
 * Members whose rows the tree replaces are hidden.
 *
 * Trees whose roots continue one another after a context handoff form a handoff group: the trees
 * stand next to each other at their own level, the one that received context most recently
 * first. A group is placed like a tree, where its topmost member in the list stands. Its older
 * trees fold under the newest one's own until its chain is expanded. Children of one parent that
 * continue one another stand together the same way among that parent's children.
 */
import {
  handoffChainKey,
  handoffChains,
  type HandedOffCounts,
  type HandoffLink,
} from "./handoff.js";

export type SidebarThreadTreeStatus = "pending" | "running" | "unknown" | "idle";

/** Waiting for the user (an approval or a question) outranks running, then unknown, then idle. */
const STATUS_PRIORITY: Record<SidebarThreadTreeStatus, number> = {
  pending: 0,
  running: 1,
  unknown: 2,
  idle: 3,
};

export function mostUrgentSidebarThreadStatus(
  statuses: Iterable<SidebarThreadTreeStatus>,
): SidebarThreadTreeStatus {
  let result: SidebarThreadTreeStatus = "idle";
  for (const status of statuses) {
    if (STATUS_PRIORITY[status] < STATUS_PRIORITY[result]) result = status;
  }
  return result;
}

/** Display rule: levels deeper than this keep its indentation and draw no guides. */
export const SIDEBAR_THREAD_TREE_MAX_INDENT_DEPTH = 3;
const MAX_ANCESTRY = 64;

/** What the Host describes about a Thread placed in the tree. */
export interface SidebarThreadTreeThread {
  status: SidebarThreadTreeStatus;
  /** The user archived the Thread. */
  archived: boolean;
  /** The Thread no longer exists. Like an archived one, it and its subtree are left out. */
  deleted?: boolean;
  /** Position among siblings: larger sorts first (delegation time). */
  order: number;
  /** Desktop shows the Thread as unread (`api.threads.watchUnread`). */
  unread?: boolean;
}

/** Live work and unread results below a Thread, for the collapsed summary. */
export interface SidebarThreadTreeActivity {
  running: number;
  pending: number;
  /** Unread Threads that are neither running nor waiting, which is when Desktop marks them. */
  unread: number;
  /** The first Thread below that waits for the user, in display order. */
  firstPending?: string;
  /** The first of the unread Threads below, in display order. */
  firstUnread?: string;
}

/** What a walk finds below a Thread. */
interface Below {
  count: number;
  statuses: SidebarThreadTreeStatus[];
  unread: number;
  firstPending: string | undefined;
  firstUnread: string | undefined;
}

/** The older Threads of a handoff chain, folded under its newest Thread unless expanded. */
export interface SidebarThreadTreeHandoffFold extends HandedOffCounts {
  /** The Thread the chain started from (`handoffChainKey`), which names the chain. */
  chainKey: string;
  expanded: boolean;
}

export interface SidebarThreadTreeNode {
  threadId: string;
  /** 1 for a direct child of the root. */
  depth: number;
  status: SidebarThreadTreeStatus;
  /** Desktop marks the Thread unread: it is unread, and neither running nor waiting. */
  unread: boolean;
  /** Threads below this one; 0 means it has nothing to expand. */
  descendants: number;
  expanded: boolean;
  /** Most urgent state below this one. */
  rollup: SidebarThreadTreeStatus;
  activity: SidebarThreadTreeActivity;
  /** The Thread is the newest of a chain of handoffs among its siblings, which folds the others. */
  handoffFold?: SidebarThreadTreeHandoffFold;
  /** The Thread is an older one of such a chain, shown while the chain is expanded. */
  handedOff?: true;
}

export interface SidebarThreadTreeRoot {
  threadId: string;
  status: SidebarThreadTreeStatus;
  /** As on a node: shown when the root is drawn as a codexhost row. */
  unread: boolean;
  descendants: number;
  expanded: boolean;
  rollup: SidebarThreadTreeStatus;
  activity: SidebarThreadTreeActivity;
  /** Visible descendants in display order; empty while collapsed. */
  nodes: SidebarThreadTreeNode[];
}

/** A native row Desktop has mounted, in document order. */
export interface SidebarThreadTreeRowInput {
  key: string;
  threadId: string;
  /** The sidebar list the row belongs to. */
  list: string;
}

/** A tree, and the trees of the Threads it continues after context handoffs, folded or not. */
interface SidebarThreadTreeGroupPlan {
  tree: SidebarThreadTreeRoot;
  /** The trees of the Threads `tree` continues, in display order, at its level. */
  handoff?: SidebarThreadTreeRoot[];
  /** Whether those trees show under `tree`'s own, and what they hold. */
  handoffFold?: SidebarThreadTreeHandoffFold;
}

export type SidebarThreadTreeRowPlan =
  /** The row is the root and shows its tree, with its handoff group's older trees. */
  | ({ kind: "root" } & SidebarThreadTreeGroupPlan)
  /**
   * The row is the topmost member of a tree whose root row is elsewhere or not mounted, or of a
   * handoff group that does not start with this row's Thread.
   */
  | ({ kind: "virtual" } & SidebarThreadTreeGroupPlan)
  /** The row's Thread is shown in a tree or handoff group above it in the same list. */
  | { kind: "hidden"; rootId: string }
  | { kind: "plain" };

/** What a tree can show of the Host's Threads. */
interface SidebarThreadTreeIndex {
  /** The Thread's parent, unless its ancestry loops or is too long to trust. */
  parentOf(threadId: string): string | undefined;
  /** The Host describes the Thread, and it is neither archived nor deleted. */
  showable(threadId: string): boolean;
  /** Each Thread's children that can be shown, in display order. */
  childrenOf: ReadonlyMap<string, readonly string[]>;
  /**
   * Where a Thread stands for its handoffs: under its parent when the trees show it there, at the
   * top level (`undefined`) otherwise. A Thread that is not shown, such as an archived one, stands
   * where it would, so a chain stays joined through it.
   */
  scopeOf(threadId: string): string | undefined;
}

function indexSidebarThreadTree(
  parents: Readonly<Record<string, string>>,
  threads: ReadonlyMap<string, SidebarThreadTreeThread>,
): SidebarThreadTreeIndex {
  /** Number of ancestors, or null when the chain loops or is too long to trust. */
  const ancestry = (threadId: string): number | null => {
    const seen = new Set([threadId]);
    let depth = 0;
    for (
      let current = Object.hasOwn(parents, threadId) ? parents[threadId] : undefined;
      current !== undefined;
      current = Object.hasOwn(parents, current) ? parents[current] : undefined
    ) {
      if (seen.has(current) || depth >= MAX_ANCESTRY) return null;
      seen.add(current);
      depth += 1;
    }
    return depth;
  };
  const depths = new Map<string, number>();
  const parentOf = (threadId: string): string | undefined => {
    if (!Object.hasOwn(parents, threadId) || parents[threadId] === undefined) return undefined;
    let depth = depths.get(threadId);
    if (depth === undefined) depths.set(threadId, (depth = ancestry(threadId) ?? -1));
    return depth < 0 ? undefined : parents[threadId];
  };
  const showable = (threadId: string): boolean => {
    const thread = threads.get(threadId);
    return thread !== undefined && !thread.archived && thread.deleted !== true;
  };

  const childrenOf = new Map<string, string[]>();
  for (const childId of Object.keys(parents)) {
    const parentId = parentOf(childId);
    if (parentId === undefined || !showable(childId)) continue;
    let siblings = childrenOf.get(parentId);
    if (!siblings) childrenOf.set(parentId, (siblings = []));
    siblings.push(childId);
  }
  for (const siblings of childrenOf.values()) {
    siblings.sort(
      (left, right) =>
        (threads.get(right)?.order ?? 0) - (threads.get(left)?.order ?? 0) ||
        (left < right ? -1 : left > right ? 1 : 0),
    );
  }
  const scopeOf = (threadId: string): string | undefined => {
    const parentId = parentOf(threadId);
    return parentId !== undefined && showable(parentId) ? parentId : undefined;
  };
  return { parentOf, showable, childrenOf, scopeOf };
}

/**
 * The chains of handoffs the trees show, each in display order, the newest Thread first: at the
 * top level, and among the children of each parent, as `planSidebarThreadTree` places them.
 */
export function sidebarThreadTreeHandoffChains(input: {
  parents: Readonly<Record<string, string>>;
  threads: ReadonlyMap<string, SidebarThreadTreeThread>;
  handoffs: readonly HandoffLink[];
}): string[][] {
  const { showable, scopeOf } = indexSidebarThreadTree(input.parents, input.threads);
  return handoffChains(input.handoffs, showable, scopeOf);
}

/**
 * The Threads below `threadId` that have Threads of their own to show, in display order: what
 * expanding or collapsing the whole tree below `threadId` changes besides `threadId` itself.
 */
export function sidebarThreadTreeBranchesBelow(
  input: {
    parents: Readonly<Record<string, string>>;
    threads: ReadonlyMap<string, SidebarThreadTreeThread>;
  },
  threadId: string,
): string[] {
  const { childrenOf } = indexSidebarThreadTree(input.parents, input.threads);
  const branches: string[] = [];
  // Ancestry that loops is cut by the index, so the walk ends.
  const visit = (parentId: string): void => {
    for (const childId of childrenOf.get(parentId) ?? []) {
      if (!childrenOf.get(childId)?.length) continue;
      branches.push(childId);
      visit(childId);
    }
  };
  visit(threadId);
  return branches;
}

/**
 * The way from `threadId` up to the root of the tree that shows it: the Thread itself, then every
 * Thread it is shown under, the root last. A Thread no tree shows, archived or not described by
 * the Host, has none; a root's way is the root alone.
 */
export function sidebarThreadTreeWay(
  input: {
    parents: Readonly<Record<string, string>>;
    threads: ReadonlyMap<string, SidebarThreadTreeThread>;
  },
  threadId: string,
): string[] {
  const { parentOf, showable } = indexSidebarThreadTree(input.parents, input.threads);
  if (!showable(threadId)) return [];
  const way = [threadId];
  // As planSidebarThreadTree places trees: a Thread is shown under every showable ancestor up to
  // the first one that is not. Ancestry that loops has no parent in the index, so the walk ends.
  for (let parentId = parentOf(threadId); parentId !== undefined && showable(parentId); ) {
    way.push(parentId);
    parentId = parentOf(parentId);
  }
  return way;
}

/**
 * Plans every mounted row. Threads the Host has not described and archived Threads are left out
 * of trees, with everything below them; such a Thread's descendants form their own trees. A
 * Thread whose ancestry loops is left as it is. A handoff joins two Threads shown at the same
 * level: the trees of two top-level Threads into a handoff group, or two children of one parent
 * next to each other among its children, where the topmost of them stands. Either way the newest
 * Thread comes first, and the older ones after its own tree while their chain is expanded.
 */
export function planSidebarThreadTree(input: {
  parents: Readonly<Record<string, string>>;
  threads: ReadonlyMap<string, SidebarThreadTreeThread>;
  rows: readonly SidebarThreadTreeRowInput[];
  expanded(threadId: string): boolean;
  handoffs?: readonly HandoffLink[];
  /** Whether a handoff chain shows its older Threads, by the Thread it started from. */
  handoffExpanded?(chainKey: string): boolean;
}): Map<string, SidebarThreadTreeRowPlan> {
  const { threads } = input;
  const { parentOf, showable, childrenOf, scopeOf } = indexSidebarThreadTree(
    input.parents,
    threads,
  );
  /** Desktop's rows show a running or waiting Thread's state instead of its unread mark. */
  const unreadOf = (threadId: string): boolean => {
    const thread = threads.get(threadId);
    return thread?.unread === true && thread.status !== "running" && thread.status !== "pending";
  };

  /** The highest Thread this one is shown under, or itself. */
  const topOf = (threadId: string): string => {
    let current = threadId;
    for (let parentId = parentOf(current); parentId !== undefined; parentId = parentOf(current)) {
      if (!showable(current) || !showable(parentId)) break;
      current = parentId;
    }
    return current;
  };

  /** Whether a chain shows its older Threads, by the Thread it started from. */
  const foldExpanded = (chain: readonly string[]): boolean =>
    input.handoffExpanded?.(handoffChainKey(chain)) === true;

  /**
   * The fold of a chain's older Threads: how many there are and how many of them run, wait or are
   * unread, as their rows would show them; and how many Threads below them wait or run, as each of
   * their summary lines counts them (`older`, their trees or nodes, laid out).
   */
  const foldOf = (
    chain: readonly string[],
    older: readonly { activity: SidebarThreadTreeActivity }[],
  ): SidebarThreadTreeHandoffFold => {
    let running = 0;
    let pending = 0;
    let unread = 0;
    for (const threadId of chain.slice(1)) {
      const status = threads.get(threadId)?.status ?? "idle";
      if (status === "running") running += 1;
      else if (status === "pending") pending += 1;
      if (unreadOf(threadId)) unread += 1;
    }
    const children = { pending: 0, running: 0 };
    for (const { activity } of older) {
      children.pending += activity.pending;
      children.running += activity.running;
    }
    return {
      chainKey: handoffChainKey(chain),
      expanded: foldExpanded(chain),
      count: chain.length - 1,
      running,
      pending,
      unread,
      children,
    };
  };

  const chains = handoffChains(input.handoffs ?? [], showable, scopeOf);
  /** Each chain of handoffs among the children of one parent, by each of its Threads. */
  const chainOfChild = new Map<string, readonly string[]>();
  for (const chain of chains) {
    const [newest] = chain;
    if (newest === undefined || scopeOf(newest) === undefined) continue;
    for (const threadId of chain) chainOfChild.set(threadId, chain);
  }

  const walk = (
    parentId: string,
    depth: number,
    emit: boolean,
    out: SidebarThreadTreeNode[],
  ): Below => {
    let count = 0;
    let unread = 0;
    const statuses: SidebarThreadTreeStatus[] = [];
    let firstPending: string | undefined;
    let firstUnread: string | undefined;
    /** Lays out a child and its tree; `show` says whether it is drawn. */
    const visit = (childId: string, show: boolean, handedOff = false): SidebarThreadTreeNode => {
      const status = threads.get(childId)?.status ?? "idle";
      const childUnread = unreadOf(childId);
      const expanded = input.expanded(childId);
      const node: SidebarThreadTreeNode = {
        threadId: childId,
        depth,
        status,
        unread: childUnread,
        descendants: 0,
        expanded,
        rollup: "idle",
        activity: { running: 0, pending: 0, unread: 0 },
        ...(handedOff ? { handedOff: true as const } : {}),
      };
      if (show) out.push(node);
      const below = walk(childId, depth + 1, show && expanded, out);
      node.descendants = below.count;
      node.rollup = mostUrgentSidebarThreadStatus(below.statuses);
      node.activity = activityOf(below);
      count += 1 + below.count;
      unread += Number(childUnread) + below.unread;
      statuses.push(status, ...below.statuses);
      // In display order a Thread comes before the Threads below it.
      firstPending ??= status === "pending" ? childId : below.firstPending;
      firstUnread ??= childUnread ? childId : below.firstUnread;
      return node;
    };
    const placedChains = new Set<readonly string[]>();
    for (const childId of childrenOf.get(parentId) ?? []) {
      const chain = chainOfChild.get(childId);
      if (!chain) {
        visit(childId, emit);
        continue;
      }
      // A chain stands where its topmost child stands: its newest Thread with its own tree, then
      // its older ones while the chain is expanded, each with its own tree. They are counted
      // either way.
      if (placedChains.has(chain)) continue;
      placedChains.add(chain);
      const [newest, ...older] = chain;
      if (newest === undefined) continue;
      const head = visit(newest, emit);
      const shown = emit && foldExpanded(chain);
      head.handoffFold = foldOf(
        chain,
        older.map((threadId) => visit(threadId, shown, true)),
      );
    }
    return { count, statuses, unread, firstPending, firstUnread };
  };

  const trees = new Map<string, SidebarThreadTreeRoot>();
  const treeOf = (rootId: string): SidebarThreadTreeRoot => {
    let tree = trees.get(rootId);
    if (!tree) {
      const nodes: SidebarThreadTreeNode[] = [];
      const expanded = input.expanded(rootId);
      const below = walk(rootId, 1, expanded, nodes);
      tree = {
        threadId: rootId,
        status: threads.get(rootId)?.status ?? "idle",
        unread: unreadOf(rootId),
        descendants: below.count,
        expanded,
        rollup: mostUrgentSidebarThreadStatus(below.statuses),
        activity: activityOf(below),
        nodes,
      };
      trees.set(rootId, tree);
    }
    return tree;
  };

  /** Each handoff group's trees in display order and its fold, by the root of each tree. */
  const groups = new Map<
    string,
    { units: SidebarThreadTreeRoot[]; fold: SidebarThreadTreeHandoffFold }
  >();
  for (const chain of chains) {
    const [newest] = chain;
    // Chains of children are laid out in their parent's tree.
    if (newest === undefined || scopeOf(newest) !== undefined) continue;
    const units = chain.map(treeOf);
    const group = { units, fold: foldOf(chain, units.slice(1)) };
    for (const unit of group.units) groups.set(unit.threadId, group);
  }

  const plans = new Map<string, SidebarThreadTreeRowPlan>();
  const placed = new Set<string>();
  for (const row of input.rows) {
    const rootId = topOf(row.threadId);
    const handoff = showable(rootId) ? groups.get(rootId) : undefined;
    const head = handoff?.units[0];
    if (handoff && head) {
      const group = `${row.list}\u0000${head.threadId}`;
      if (placed.has(group)) {
        plans.set(row.key, { kind: "hidden", rootId: head.threadId });
        continue;
      }
      placed.add(group);
      plans.set(row.key, {
        kind: row.threadId === head.threadId ? "root" : "virtual",
        tree: head,
        handoff: handoff.units.slice(1),
        handoffFold: handoff.fold,
      });
      continue;
    }
    // topOf stops at the row's own Thread when that is not showable: its children form their
    // own trees, under their own rows.
    const tree = showable(rootId) ? treeOf(rootId) : null;
    if (!tree || tree.descendants === 0) {
      plans.set(row.key, { kind: "plain" });
      continue;
    }
    const group = `${row.list}\u0000${rootId}`;
    if (placed.has(group)) {
      plans.set(row.key, { kind: "hidden", rootId });
      continue;
    }
    placed.add(group);
    plans.set(row.key, { kind: row.threadId === rootId ? "root" : "virtual", tree });
  }
  return plans;
}

function activityOf(below: Below): SidebarThreadTreeActivity {
  let running = 0;
  let pending = 0;
  for (const status of below.statuses) {
    if (status === "running") running += 1;
    else if (status === "pending") pending += 1;
  }
  return {
    running,
    pending,
    unread: below.unread,
    ...(below.firstPending === undefined ? {} : { firstPending: below.firstPending }),
    ...(below.firstUnread === undefined ? {} : { firstUnread: below.firstUnread }),
  };
}
