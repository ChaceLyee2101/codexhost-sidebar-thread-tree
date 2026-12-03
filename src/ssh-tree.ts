import type { DesktopSidebarRow, ThreadTreeSnapshot,ThreadTreeNode } from "@codexhost/shared-contracts";

export interface History {
  hostId: string;
  parents: Map<string, string>;
  titles: Map<string, string>;
  nodes: Readonly<Record<string,ThreadTreeNode>>;
}

/** The remote owner is authoritative. Rebuild on each snapshot, including removed edges. */
export function liveHistory(hostId: string, tree: ThreadTreeSnapshot): History {
  const nodes: Readonly<Record<string, ThreadTreeNode>> = tree.nodes;
  const parents = new Map<string, string>(),
    titles = new Map<string, string>();
  for (const [child, parent] of Object.entries(tree.parents)) {
    const node = nodes[child],
      owner = nodes[parent];
    if (!node || !owner || node.archived || owner.archived) continue;
    parents.set(child, parent);
    if (node.title) titles.set(child, node.title);
  }
  return { hostId, parents, titles, nodes };
}
const rawId = (id: string | null) => id?.replace(/^local:/u, "") ?? "";
const prefix = "sidebar-ssh-history:";
export const historyKey = (host: string, id: string) =>
  prefix + JSON.stringify([host, id]);
export const isHistoryKey = (id: string) => id.startsWith(prefix);

/** Require both the observed identity and the current native DOM identity after row recycling. */
export function matchesHistoryRow(
  row: DesktopSidebarRow,
  host: string,
  id: string,
): boolean {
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
  open: ReadonlySet<string>,
) {
  const key = (id: string) => historyKey(history.hostId, id);
  const candidates = new Map<string, DesktopSidebarRow | null>();
  for (const row of observed) {
    const id = rawId(row.threadId);
    if (matchesHistoryRow(row, history.hostId, id))
      candidates.set(id, candidates.has(id) ? null : row);
  }
  const rows = new Map<string, DesktopSidebarRow>();
  const parents: Record<string, string> = {};
  const rawIds = new Map<string, string>();
  for (const [child, parent] of history.parents) {
    const c = candidates.get(child);
    const p = candidates.get(parent);
    if (
      !p ||
      !usable(p) ||
      c === null ||
      open.has(child) ||
      open.has("local:" + child)
    )
      continue;
    if (!c) {
      if (history.titles.has(child)) {
        parents[key(child)] = key(parent);
        rows.set(key(parent), p);
        rawIds.set(key(parent), parent);
        rawIds.set(key(child), child);
      }
      continue;
    }
    if (!usable(c)) continue;
    const container = (r: DesktopSidebarRow) =>
      r.element.closest('[role="listitem"]')?.parentElement;
    if (!container(c) || container(c) !== container(p)) continue;
    if (
      c.element.matches(
        '[data-app-action-sidebar-thread-active="true"],[data-app-action-sidebar-thread-selected="true"],[data-app-action-sidebar-thread-pinned="true"]',
      ) ||
      c.element.contains(c.element.ownerDocument.activeElement) ||
      c.element.matches('[aria-busy="true"]') ||
      c.element.querySelector('[aria-busy="true"],[role="progressbar"]')
    )
      continue;
    parents[key(child)] = key(parent);
    for (const [id, row] of [
      [parent, p],
      [child, c],
    ] as const) {
      rows.set(key(id), row);
      rawIds.set(key(id), id);
    }
  }
  // The planner anchors each tree at its first row. Prefer the actual root even when a child is newer.
  const mounted = [...rows]
    .sort(([a], [b]) => Number(a in parents) - Number(b in parents))
    .map(([threadId, row]) => ({ threadId, element: row.element }));
  return { parents, mounted, rawIds };
}
