import type { DesktopThreadUnreadSnapshot } from "@codexhost/shared-contracts";

type Snapshot = ReadonlyMap<string, boolean>;
type Watch = (
  ids: readonly string[],
  receive: (snapshot: DesktopThreadUnreadSnapshot) => void,
) => () => void;

export function createUnreadTracker(
  watch: Watch | undefined,
  changed: (snapshot: Snapshot) => void,
) {
  let wanted = new Set<string>();
  let shown: Snapshot = new Map();
  let newest: { stop(): void } | null = null;
  let reporting: { stop(): void } | null = null;
  const stop = (entry: { stop(): void } | null) => {
    try {
      entry?.stop();
    } catch {
      /* The Host may already be unloading. */
    }
  };
  function publish(next: Snapshot) {
    if (next.size === shown.size && [...next].every(([id, v]) => shown.get(id) === v)) return;
    shown = next;
    changed(next);
  }
  function clear() {
    const a = newest,
      b = reporting;
    newest = null;
    reporting = null;
    wanted.clear();
    stop(a);
    if (b !== a) stop(b);
    publish(new Map());
  }
  return {
    clear,
    set(ids: readonly string[]) {
      if (!watch) return;
      const next = new Set(ids);
      if (next.size === wanted.size && [...next].every((id) => wanted.has(id))) return;
      if (!next.size) {
        clear();
        return;
      }
      wanted = next;
      // The old reporter must continue to deliver account/identity invalidations until
      // the replacement actually reports known state. Its initial nulls may be deduplicated.
      const previous = newest;
      newest = null;
      if (previous !== reporting) stop(previous);
      publish(new Map([...shown].filter(([id]) => wanted.has(id))));
      const entry = { stop: () => {} };
      newest = entry;
      try {
        const release = watch([...next].sort(), (values) => {
          if (entry !== newest && entry !== reporting) return;
          const known = new Map<string, boolean>();
          for (const [id, value] of Object.entries(values))
            if (wanted.has(id) && typeof value === "boolean") known.set(id, value);
          if (entry !== reporting) {
            if (!known.size) return;
            const old = reporting;
            reporting = entry;
            stop(old);
          }
          publish(known);
        });
        if (entry === newest || entry === reporting) entry.stop = release;
        else release();
      } catch {
        if (newest === entry) newest = null;
        if (reporting === entry) reporting = null;
        if (!reporting) publish(new Map());
      }
    },
  };
}
