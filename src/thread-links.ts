/**
 * External Thread handoff link snapshots broadcast over page events (`codexhost:thread-links`),
 * shared by Desktop and Web.
 *
 * Other extensions that start top-level Threads to continue an earlier conversation can broadcast
 * full handoff link snapshots on `document` and resend them on `codexhost:thread-links:request`.
 * Every incoming snapshot is validated strictly before use, and snapshots are stored per provider.
 */

export const THREAD_LINKS_EVENT = "codexhost:thread-links";
export const THREAD_LINKS_REQUEST_EVENT = "codexhost:thread-links:request";

export const THREAD_LINKS_VERSION = 1;
export const THREAD_LINKS_KIND = "handoff";

export const MAX_THREAD_LINKS = 256;
export const MAX_THREAD_LINK_ENDPOINTS = 512;
export const MAX_THREAD_LINKS_PROVIDERS = 32;
export const MAX_THREAD_LINKS_PROVIDER_CHARS = 64;
export const MAX_LINK_THREAD_ID_CODE_UNITS = 256;
export const MAX_LINK_HARNESS_ID_CODE_UNITS = 128;
export const MAX_LINK_TITLE_CODE_UNITS = 160;

const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export type ThreadLinkStatusV1 = "running" | "waiting" | "idle" | "unknown";

export interface ThreadLinkEndpointV1 {
  harnessId?: string;
  title?: string;
  updatedAtMs?: number;
  status: ThreadLinkStatusV1;
}

export interface ThreadLinkV1 {
  target: string;
  source: string;
  createdAtMs: number;
}

export interface ThreadLinksV1 {
  version: 1;
  provider: string;
  kind: "handoff";
  links: ThreadLinkV1[];
  endpoints: Record<string, ThreadLinkEndpointV1>;
}

export interface ThreadLinksRequestV1 {
  version: 1;
  provider?: string;
}

export function createEmptyThreadLinks(provider: string): ThreadLinksV1 {
  return {
    version: THREAD_LINKS_VERSION,
    provider,
    kind: THREAD_LINKS_KIND,
    links: [],
    endpoints: {},
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function isThreadLinksProvider(value: unknown): value is string {
  return typeof value === "string" && PROVIDER_PATTERN.test(value);
}

export function isLinkThreadId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_LINK_THREAD_ID_CODE_UNITS &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
  );
}

export function isLinkTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** For duplicate targets, keep the newer link; break ties by the lexicographically smaller source. */
export function preferThreadLink(candidate: ThreadLinkV1, current: ThreadLinkV1): boolean {
  return (
    candidate.createdAtMs > current.createdAtMs ||
    (candidate.createdAtMs === current.createdAtMs && candidate.source < current.source)
  );
}

/** Canonical link order: newest first, then target in ascending lexicographical order. */
export function compareThreadLinkPriority(left: ThreadLinkV1, right: ThreadLinkV1): number {
  return right.createdAtMs - left.createdAtMs || compareIds(left.target, right.target);
}

function parseEndpoint(value: unknown): ThreadLinkEndpointV1 | undefined {
  if (!isPlainRecord(value)) return undefined;
  const { status, harnessId, title, updatedAtMs } = value;
  if (status !== "running" && status !== "waiting" && status !== "idle" && status !== "unknown")
    return undefined;
  if (
    harnessId !== undefined &&
    (typeof harnessId !== "string" || harnessId.length > MAX_LINK_HARNESS_ID_CODE_UNITS)
  )
    return undefined;
  if (title !== undefined && (typeof title !== "string" || title.length > MAX_LINK_TITLE_CODE_UNITS))
    return undefined;
  if (updatedAtMs !== undefined && !isLinkTimestamp(updatedAtMs)) return undefined;
  const endpoint: ThreadLinkEndpointV1 = { status };
  if (harnessId !== undefined) endpoint.harnessId = harnessId;
  if (title !== undefined) endpoint.title = title;
  if (updatedAtMs !== undefined) endpoint.updatedAtMs = updatedAtMs;
  return endpoint;
}

/**
 * Validates and normalizes an incoming `codexhost:thread-links` snapshot.
 *
 * Invalid individual links are skipped; malformed or over-limit envelopes, invalid provider IDs,
 * and non-empty snapshots with no surviving valid link are ignored (`undefined`). A valid empty
 * snapshot (`links: []` and `endpoints: {}`) clears only that provider's links.
 */
export function validateThreadLinks(value: unknown): ThreadLinksV1 | undefined {
  if (
    !isPlainRecord(value) ||
    value.version !== THREAD_LINKS_VERSION ||
    !isThreadLinksProvider(value.provider) ||
    value.kind !== THREAD_LINKS_KIND
  )
    return undefined;
  const { provider, links, endpoints } = value;
  if (!Array.isArray(links) || links.length > MAX_THREAD_LINKS || !isPlainRecord(endpoints))
    return undefined;
  const endpointCount = Object.keys(endpoints).length;
  if (endpointCount > MAX_THREAD_LINK_ENDPOINTS) return undefined;
  if (links.length === 0) return endpointCount === 0 ? createEmptyThreadLinks(provider) : undefined;

  const linksByTarget = new Map<string, ThreadLinkV1>();
  const validEndpoints = new Map<string, ThreadLinkEndpointV1>();
  for (const entry of links as unknown[]) {
    if (!isPlainRecord(entry)) continue;
    const { target, source, createdAtMs } = entry;
    if (
      !isLinkThreadId(target) ||
      !isLinkThreadId(source) ||
      target === source ||
      !isLinkTimestamp(createdAtMs)
    )
      continue;
    if (!Object.hasOwn(endpoints, source) || !Object.hasOwn(endpoints, target)) continue;
    const sourceEndpoint = parseEndpoint(endpoints[source]);
    const targetEndpoint = parseEndpoint(endpoints[target]);
    if (!sourceEndpoint || !targetEndpoint) continue;
    const link: ThreadLinkV1 = { target, source, createdAtMs };
    const current = linksByTarget.get(target);
    if (current && !preferThreadLink(link, current)) continue;
    linksByTarget.set(target, link);
    validEndpoints.set(source, sourceEndpoint);
    validEndpoints.set(target, targetEndpoint);
  }
  if (linksByTarget.size === 0) return undefined;

  const snapshot = createEmptyThreadLinks(provider);
  snapshot.links = Array.from(linksByTarget.values()).sort(compareThreadLinkPriority);
  const endpointIds = new Set(snapshot.links.flatMap(({ source, target }) => [source, target]));
  snapshot.endpoints = Object.fromEntries(
    Array.from(validEndpoints)
      .filter(([id]) => endpointIds.has(id))
      .sort(([left], [right]) => compareIds(left, right)),
  );
  return snapshot;
}

/**
 * Applies a validated snapshot to the per-provider LRU map (capped at `MAX_THREAD_LINKS_PROVIDERS`).
 * An empty snapshot removes only that provider's entry. A non-empty snapshot refreshes that
 * provider's recency even when its contents match the stored snapshot; a new provider beyond the
 * cap evicts the least-recently-seen provider. Returns whether the visible snapshot set changed.
 */
export function applyThreadLinksSnapshot(
  byProvider: Map<string, ThreadLinksV1>,
  snapshot: ThreadLinksV1,
): boolean {
  if (snapshot.links.length === 0) return byProvider.delete(snapshot.provider);
  const previous = byProvider.get(snapshot.provider);
  if (previous !== undefined) {
    const unchanged = JSON.stringify(previous) === JSON.stringify(snapshot);
    byProvider.delete(snapshot.provider);
    byProvider.set(snapshot.provider, unchanged ? previous : snapshot);
    return !unchanged;
  }
  while (byProvider.size >= MAX_THREAD_LINKS_PROVIDERS) {
    const oldest = byProvider.keys().next().value;
    if (oldest === undefined) break;
    byProvider.delete(oldest);
  }
  byProvider.set(snapshot.provider, snapshot);
  return true;
}

/**
 * Listens for external Thread link snapshots on `doc`, then broadcasts a v1 resend request so any
 * provider that activated earlier answers immediately. Returns an idempotent teardown that removes
 * the listener.
 */
export function subscribeThreadLinks(
  doc: Document,
  onSnapshot: (snapshot: ThreadLinksV1) => void,
): () => void {
  let active = true;
  const onEvent = (event: Event): void => {
    if (!active) return;
    const detail: unknown = "detail" in event ? (event as CustomEvent).detail : undefined;
    const snapshot = validateThreadLinks(detail);
    if (!snapshot) return;
    onSnapshot(snapshot);
  };
  doc.addEventListener(THREAD_LINKS_EVENT, onEvent);
  const CustomEventCtor = doc.defaultView?.CustomEvent ?? globalThis.CustomEvent;
  if (typeof CustomEventCtor === "function") {
    const request: ThreadLinksRequestV1 = { version: THREAD_LINKS_VERSION };
    doc.dispatchEvent(new CustomEventCtor(THREAD_LINKS_REQUEST_EVENT, { detail: request }));
  }
  return () => {
    if (!active) return;
    active = false;
    doc.removeEventListener(THREAD_LINKS_EVENT, onEvent);
  };
}
