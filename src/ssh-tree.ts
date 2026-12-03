import type {
  DesktopSidebarRow,
  ThreadTreeSnapshot,
  ThreadTreeNode,
} from "@codexhost/shared-contracts";

import { delegationTimesOfTree } from "./delegation.js";

export interface History {
  hostId: string;
  parents: Map<string, string>;
  children: Map<string, string[]>;
  times: ReadonlyMap<string, number>;
  nodes: Readonly<Record<string, ThreadTreeNode>>;
}

/** The remote owner is authoritative. Rebuild on each snapshot, including removed edges. */
export function liveHistory(hostId: string, tree: ThreadTreeSnapshot): History {
  const nodes: Readonly<Record<string, ThreadTreeNode>> = tree.nodes;
  const parents = new Map<string, string>();
  const children = new Map<string, string[]>();
  for (const [child, parent] of Object.entries(tree.parents)) {
    const node = nodes[child],
      owner = nodes[parent];
    if (!node || !owner || node.archived || owner.archived) continue;
    parents.set(child, parent);
    const siblings = children.get(parent);
    if (siblings) siblings.push(child);
    else children.set(parent, [child]);
  }
  return { hostId, parents, children, times: delegationTimesOfTree(tree), nodes };
}
const rawId = (id: string | null) => id?.replace(/^local:/u, "") ?? "";
const prefix = "sidebar-ssh-history:";
export const historyKey = (host: string, id: string) => prefix + JSON.stringify([host, id]);
export const isHistoryKey = (id: string) => id.startsWith(prefix);

/** Require both the observed identity and the current native DOM identity after row recycling. */
export function matchesHistoryRow(row: DesktopSidebarRow, host: string, id: string): boolean {
  const el = row.element;
  return (
    row.isConnected() &&
    !row.isLocal &&
    row.hostId === host &&
    rawId(row.threadId) === id &&
    el.getAttribute("data-app-action-sidebar-thread-host-id") === host &&
    rawId(el.getAttribute("data-app-action-sidebar-thread-id")) === id
  );
}

export function projectHistory(
  history: History,
  observed: readonly DesktopSidebarRow[],
  usable: (row: DesktopSidebarRow) => boolean,
) {
  const { hostId, nodes } = history;
  const lists = new Map<Element, Map<string, DesktopSidebarRow | null>>();
  const pinned = new Set<string>();
  for (const row of observed) {
    const id = rawId(row.threadId);
    if (
      (!history.parents.has(id) && !history.children.has(id)) ||
      !matchesHistoryRow(row, hostId, id)
    )
      continue;
    const list = row.element.closest('[role="listitem"]')?.parentElement;
    if (!list) continue;
    if (row.element.getAttribute("data-app-action-sidebar-thread-pinned") === "true")
      pinned.add(id);
    let rows = lists.get(list);
    if (!rows) lists.set(list, (rows = new Map()));
    rows.set(id, rows.has(id) || !usable(row) ? null : row);
  }
  const parents: Record<string, string> = {};
  const rawIds = new Map<string, string>();
  const mounted: Array<{ threadId: string; element: HTMLElement }> = [];
  const keys = (id: string) => historyKey(hostId, id);
  for (const rows of lists.values()) {
    // Starting at real roots prevents the planner from replacing an orphan row in a different list.
    const queue = [...rows.keys()].filter(
      (id) => rows.get(id) && !history.parents.has(id) && history.children.has(id),
    );
    const added = new Set<string>();
    function add(id: string) {
      const key = keys(id);
      rawIds.set(key, id);
      const row = rows.get(id);
      if (row && !added.has(id)) {
        mounted.push({ threadId: key, element: row.element });
        added.add(id);
      }
      return key;
    }
    for (let i = 0; i < queue.length; i++) {
      const parent = queue[i]!;
      for (const child of history.children.get(parent) ?? []) {
        const row = rows.get(child);
        if (row === null || pinned.has(child)) continue;
        const node = nodes[child];
        if (!node || (!row && !node.title && node.status === "unknown")) continue;
        const parentKey = add(parent);
        parents[add(child)] = parentKey;
        queue.push(child);
      }
    }
  }
  return { parents, mounted, rawIds };
}
