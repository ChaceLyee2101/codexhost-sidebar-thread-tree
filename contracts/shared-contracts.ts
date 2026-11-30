/**
 * The part of codexhost's `@codexhost/shared-contracts` this extension is built against: the
 * Desktop extension API v1 and the Thread tree it reads, and the Web extension API. Copied from
 * BytePioneer-AI/codex-host (`packages/shared-contracts`, LGPL-3.0-only) so the extension builds
 * on its own.
 *
 * The bundle uses only the types. The tests use the schemas to check their fixtures.
 */
import { z } from "zod";

const opaqueIdSchema = z.string().refine((value) => value.trim().length > 0, {
  message: "Identifier must not be empty or whitespace",
});

export const harnessIdSchema = opaqueIdSchema.brand<"HarnessId">();
export type HarnessId = z.infer<typeof harnessIdSchema>;

export const hostThreadIdSchema = opaqueIdSchema.brand<"HostThreadId">();
export type HostThreadId = z.infer<typeof hostThreadIdSchema>;

export const THREAD_TREE_MAX_NODES = 5000;

export const threadTreeStatusSchema = z.enum(["running", "waiting", "idle", "unknown"]);
export type ThreadTreeStatus = z.infer<typeof threadTreeStatusSchema>;

/** The Thread that a context handoff's target continues (codexhost 0.29.0 and later). */
export const threadTreeHandoffSchema = z.strictObject({
  sourceThreadId: hostThreadIdSchema,
  createdAtMs: z.number().int().nonnegative(),
});
export type ThreadTreeHandoff = z.infer<typeof threadTreeHandoffSchema>;

export const threadTreeNodeSchema = z.strictObject({
  harnessId: harnessIdSchema,
  title: z.string().optional(),
  status: threadTreeStatusSchema,
  archived: z.boolean(),
  updatedAtMs: z.number().int().nonnegative().optional(),
});
export type ThreadTreeNode = z.infer<typeof threadTreeNodeSchema>;

export const threadTreeSnapshotSchema = z
  .strictObject({
    revision: z.int().nonnegative(),
    parents: z.record(hostThreadIdSchema, hostThreadIdSchema),
    /** By target Thread. Both ends of every handoff are in `nodes`. */
    handoffs: z.record(hostThreadIdSchema, threadTreeHandoffSchema).optional(),
    nodes: z.record(hostThreadIdSchema, threadTreeNodeSchema),
    truncated: z.boolean(),
  })
  .refine(
    (snapshot) => Object.keys(snapshot.nodes).length <= THREAD_TREE_MAX_NODES,
    "Too many Thread tree nodes",
  )
  .refine(
    ({ parents, handoffs, nodes }) =>
      Object.entries(parents).every(
        ([child, parent]) => Object.hasOwn(nodes, child) && Object.hasOwn(nodes, parent),
      ) &&
      Object.entries(handoffs ?? {}).every(
        ([target, { sourceThreadId }]) =>
          Object.hasOwn(nodes, target) && Object.hasOwn(nodes, sourceThreadId),
      ),
    "Missing Thread tree node",
  );
export type ThreadTreeSnapshot = z.infer<typeof threadTreeSnapshotSchema>;

export interface DesktopSidebarRow {
  readonly element: HTMLElement;
  readonly hostId: string | null;
  readonly isLocal: boolean;
  readonly threadId: string | null;
  readonly draftId: string | null;
  isConnected(): boolean;
}

/** Local Desktop Thread ids mapped to native unread state. Null means the native state is
 * unavailable; consumers must not treat it as a read acknowledgement. */
export type DesktopThreadUnreadSnapshot = Readonly<Record<string, boolean | null>>;

export interface DesktopExtensionApiV1 {
  readonly id: string;
  readonly apiVersion: 1;
  readonly signal: AbortSignal;
  sidebar: { observeRows(cb: (rows: readonly DesktopSidebarRow[]) => void): () => void };
  threads: {
    watchTree(cb: (tree: ThreadTreeSnapshot) => void): () => void;
    /** Read-only, client-scoped native unread markers, including Threads without a sidebar row.
     * Internal native subagent Threads are excluded. Older hosts may omit this method
     * (BytePioneer-AI/codex-host#1392). */
    watchUnread?(
      threadIds: readonly string[],
      cb: (snapshot: DesktopThreadUnreadSnapshot) => void,
    ): () => void;
  };
  navigate: { openThread(threadId: string): Promise<void> };
  harnesses: { describe(harnessId: string): { name: string; icon?: string } | undefined };
  dom: {
    mount(
      node: Element,
      parent: Element,
      position?: "append" | "prepend" | "before" | "after",
    ): void;
    mark(target: Element, name: string): void;
    unmark(target: Element, name: string): void;
  };
  track(teardown: () => void): void;
}

export type DesktopExtensionDispose = () => void | Promise<void>;
export interface DesktopExtensionDefinitionV1 {
  activate(
    api: DesktopExtensionApiV1,
  ): void | DesktopExtensionDispose | Promise<void | DesktopExtensionDispose>;
}
export type DesktopExtensionDefine = (definition: DesktopExtensionDefinitionV1) => void;

/**
 * `packages/shared-contracts/src/web-native-extensions.ts`: the API of a Web extension. Only the
 * part this extension uses; `threads`, `navigate` and `harnesses` arrived in codexhost 0.29.0.
 */
export const WEB_EXTENSION_REGIONS = ["app", "topbar", "sidebar", "conversation"] as const;
export type WebExtensionRegion = (typeof WEB_EXTENSION_REGIONS)[number];
export type WebExtensionMount = { container: HTMLElement; dispose: () => void };
export interface WebExtensionApi {
  readonly id: string;
  readonly signal: AbortSignal;
  readonly apiVersion: 1;
  dom: {
    /** HTMLElement parent or a stable data-cx-region value. Returns undefined if absent. */
    mount(
      target: HTMLElement | WebExtensionRegion,
      position?: "append" | "prepend",
    ): WebExtensionMount | undefined;
    mark(target: Element, name: string): void;
    unmark(target: Element, name: string): void;
  };
  threads?: {
    /** Subscribe to read-only delegation and context handoff relationships across local Threads. */
    watchTree(callback: (tree: ThreadTreeSnapshot) => void): () => void;
  };
  navigate?: {
    /** Navigate CH Web to a local or known Thread, loading its summary if needed. */
    openThread(threadId: string): Promise<void>;
  };
  harnesses?: {
    /** Describe a known Harness's display name and icon URL for UI rendering. */
    describe(harnessId: string): { name: string; icon?: string } | undefined;
  };
  track(dispose: () => void | Promise<void>): void;
}
