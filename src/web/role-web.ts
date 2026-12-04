import type { ThreadTreeSnapshot, WebExtensionApi, WebExtensionMount } from "@codexhost/shared-contracts";
import { threadIdOfRowKey } from "./handoff-web.js";
import { createSidebarObserver, SIDEBAR_REGION_SELECTOR } from "./sidebar-observer.js";

/**
 * Role rows in codexhost Web's sidebar.
 *
 * codexhost Web shows a Role Thread's circular avatar in the icon slot and its Role name in a pill
 * before the title. When `hideRoleAvatars` is turned on (off by default), this module marks the
 * document so `web.css` hides Role avatars on session rows in Web's sidebar:
 * - Expandable Role parents (`[data-thread-icon-toggle]`) receive a mounted 14px icon for their
 *   underlying agent (from `api.threads.watchTree` + sampled native `[data-harness-id]` artwork or
 *   `api.harnesses.describe`), so at rest they show the agent icon beside the Role label and turn
 *   into Web's fold arrow on hover or touch expansion just like ordinary parents. If the agent
 *   cannot be determined, `web.css` falls back to showing the fold arrow.
 * - Standalone and child Role rows collapse the empty avatar slot and start directly with the Role
 *   label.
 * - Group chat rows (`[data-group-room-id]`) keep their own avatars untouched.
 *
 * The setting comes from `api.storage` and follows what the settings form saves. Until it is read,
 * nothing changes; if the host has no settings API or reading fails, it stays off so Web's native
 * Role avatars remain visible. Turning the setting off or disabling the extension unmarks the
 * document and disposes every mounted icon, restoring Web's sidebar as it is.
 */

export const HIDE_ROLE_AVATARS_SETTING = "hideRoleAvatars";
export const HIDE_ROLE_AVATARS_MARK = "hide-role-avatars";

const MOUNT_ATTRIBUTE = "data-cx-web-ext-mount";
const MOUNT_SELECTOR = `[${MOUNT_ATTRIBUTE}]`;
const ROLE_AGENT_ATTRIBUTE = "data-cxh-role-agent";
const ICON_PX = 14;

/** Whether the extension's settings, as codexhost reports them, hide Role avatars on Web. */
export function hideRoleAvatarsOf(values: unknown): boolean {
  return (
    typeof values === "object" &&
    values !== null &&
    (values as Record<string, unknown>)[HIDE_ROLE_AVATARS_SETTING] === true
  );
}

/**
 * `api.storage` of codexhost Web's extension API (`packages/shared-contracts/src/
 * web-native-extensions.ts`), which contracts/shared-contracts.ts does not copy. Older hosts may
 * not hand it.
 */
interface SettingsApi {
  readonly storage?: Partial<{
    get(): Promise<Record<string, unknown>>;
    onChange(listener: (values: Record<string, unknown>) => void): () => void;
  }>;
}

interface AgentIconMount {
  /** Present for native Web rows; null for mirrored rows inside our own extension mount. */
  mount: WebExtensionMount | null;
  container: HTMLElement;
  harnessId: string;
  sampled: boolean;
}

/** Extracts the Harness display name suffix from RoleAvatar's `<Role> · <Harness>` tooltip. */
function tooltipHarnessName(avatar: Element): string | null {
  const raw = avatar.getAttribute("title") ?? avatar.getAttribute("aria-label") ?? "";
  const sep = raw.lastIndexOf(" · ");
  if (sep < 0) return null;
  const suffix = raw.slice(sep + 3).trim();
  return suffix ? suffix.toLowerCase() : null;
}

export function activateWebRoleRows(
  api: WebExtensionApi,
  options: { root?: Document } = {},
): () => void {
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const { storage } = api as WebExtensionApi & SettingsApi;
  let disposed = false;
  let marked = false;
  let scheduled = false;
  let rafId: number | undefined;
  const harnessByThread = new Map<string, string>();
  const mounted = new Map<HTMLElement, AgentIconMount>();
  const stops: Array<() => void> = [];

  const warn = (message: string, error: unknown): void => {
    if (!disposed && !api.signal.aborted) console.warn(message, error);
  };

  const disposeEntry = (toggle: HTMLElement, entry: AgentIconMount): void => {
    mounted.delete(toggle);
    if (entry.mount) {
      try {
        entry.mount.dispose();
      } catch {
        // Host already reclaimed the mount on unload.
      }
    } else {
      entry.container.remove();
    }
  };

  const clearMounts = (): void => {
    for (const [toggle, entry] of [...mounted]) disposeEntry(toggle, entry);
  };

  /** Native Harness icon rendered by Web elsewhere in the sidebar, by harness id or display name. */
  const collectSamples = (scope: ParentNode) => {
    const byId = new Map<string, HTMLElement>();
    const byName = new Map<string, { id: string; element: HTMLElement }>();
    for (const icon of scope.querySelectorAll<HTMLElement>("[data-harness-id]")) {
      if (icon.closest(MOUNT_SELECTOR)) continue;
      const id = icon.getAttribute("data-harness-id")?.trim();
      if (!id) continue;
      if (!byId.has(id)) byId.set(id, icon);
      const label = (icon.getAttribute("title") ?? icon.getAttribute("aria-label") ?? "")
        .trim()
        .toLowerCase();
      if (label && !byName.has(label)) byName.set(label, { id, element: icon });
    }
    return { byId, byName };
  };

  const threadIdOfRow = (row: HTMLElement): string | null => {
    const branchId = row.closest("[data-thread-branch]")?.getAttribute("data-thread-branch")?.trim();
    if (branchId) return branchId;
    return threadIdOfRowKey(
      row.getAttribute("data-row-key") ?? row.getAttribute("data-cxh-row-key"),
    );
  };

  const fillIcon = (
    container: HTMLElement,
    harnessId: string,
    sample: HTMLElement | undefined,
  ): void => {
    container.setAttribute(ROLE_AGENT_ATTRIBUTE, harnessId);
    if (sample) {
      const clone = sample.cloneNode(true) as HTMLElement;
      clone.removeAttribute("data-harness-id");
      clone.removeAttribute("role");
      clone.removeAttribute("aria-label");
      clone.removeAttribute("title");
      clone.setAttribute("aria-hidden", "true");
      container.replaceChildren(clone);
      return;
    }
    const described = api.harnesses?.describe(harnessId);
    const span = root.createElement("span");
    span.setAttribute("aria-hidden", "true");
    span.style.display = "inline-flex";
    span.style.width = `${String(ICON_PX)}px`;
    span.style.height = `${String(ICON_PX)}px`;
    span.style.flexShrink = "0";
    span.style.color = "inherit";
    const image = root.createElement("img");
    image.src =
      described?.icon ??
      new URL(`harness-icons/${encodeURIComponent(harnessId)}`, root.baseURI).href;
    image.width = ICON_PX;
    image.height = ICON_PX;
    image.alt = "";
    image.draggable = false;
    span.append(image);
    container.replaceChildren(span);
  };

  const syncIcons = (): void => {
    scheduled = false;
    rafId = undefined;
    if (disposed || api.signal.aborted) return;
    if (!marked) {
      clearMounts();
      return;
    }
    const scope =
      sidebarObserver.current() ?? root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root;
    const { byId, byName } = collectSamples(scope);
    const active = new Set<HTMLElement>();

    for (const toggle of scope.querySelectorAll<HTMLElement>("[data-thread-icon-toggle]")) {
      const outerMount = toggle.closest(MOUNT_SELECTOR);
      if (outerMount && outerMount.getAttribute(MOUNT_ATTRIBUTE) !== api.id) continue;
      const row = toggle.closest<HTMLElement>(
        '[role="treeitem"]:is([data-row-key], [data-cxh-row-key]):not([data-group-room-id])',
      );
      if (!row || !row.querySelector("[data-role-badge]")) continue;
      const avatar = toggle.querySelector("[data-role-avatar]");
      if (!avatar) continue;

      const threadId = threadIdOfRow(row);
      let harnessId = threadId ? harnessByThread.get(threadId) : undefined;
      if (!harnessId) {
        const name = tooltipHarnessName(avatar);
        if (name) harnessId = byName.get(name)?.id;
      }
      if (!harnessId) continue;

      const sample = byId.get(harnessId);
      const isSampled = sample !== undefined;
      const existing = mounted.get(toggle);
      if (existing && existing.container.parentElement === toggle) {
        active.add(toggle);
        if (existing.harnessId !== harnessId || (!existing.sampled && isSampled)) {
          fillIcon(existing.container, harnessId, sample);
          existing.harnessId = harnessId;
          existing.sampled = isSampled;
        }
        continue;
      }
      if (existing) disposeEntry(toggle, existing);

      let mount: WebExtensionMount | null = null;
      let container: HTMLElement | undefined;
      if (outerMount) {
        // Inside our own mirrored handoff row: append a plain element without nesting mounts.
        container = root.createElement("span");
        toggle.append(container);
      } else {
        try {
          mount = api.dom.mount(toggle, "append") ?? null;
        } catch (error) {
          warn("codexhost could not mount the Role parent agent icon", error);
        }
        container = mount?.container;
      }
      if (!container) continue;
      fillIcon(container, harnessId, sample);
      mounted.set(toggle, { mount, container, harnessId, sampled: isSampled });
      active.add(toggle);
    }

    for (const [toggle, entry] of [...mounted]) {
      if (!active.has(toggle) || !toggle.isConnected) disposeEntry(toggle, entry);
    }
  };

  const schedule = (): void => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function")
      rafId = view.requestAnimationFrame(syncIcons);
    else queueMicrotask(syncIcons);
  };

  const cancelScheduled = (): void => {
    if (!scheduled) return;
    scheduled = false;
    if (rafId !== undefined) {
      view.cancelAnimationFrame?.(rafId);
      rafId = undefined;
    }
  };

  const apply = (hide: boolean): void => {
    if (disposed || api.signal.aborted) return;
    if (hide !== marked) {
      marked = hide;
      if (hide) api.dom.mark(root.documentElement, HIDE_ROLE_AVATARS_MARK);
      else api.dom.unmark(root.documentElement, HIDE_ROLE_AVATARS_MARK);
    }
    if (!hide) {
      sidebarObserver.stop();
      cancelScheduled();
      clearMounts();
    } else {
      sidebarObserver.start();
      schedule();
    }
  };

  const isOwnMutation = (mutation: MutationRecord): boolean => {
    if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
      return true;
    const target =
      mutation.target.nodeType === 1 ? (mutation.target as Element) : mutation.target.parentElement;
    if (target?.closest(`[${ROLE_AGENT_ATTRIBUTE}]`)) return true;
    if (
      mutation.type === "childList" &&
      [...mutation.addedNodes, ...mutation.removedNodes].every(
        (node) =>
          node.nodeType === 1 &&
          ((node as Element).matches(MOUNT_SELECTOR) ||
            (node as Element).hasAttribute(ROLE_AGENT_ATTRIBUTE)),
      )
    ) {
      return true;
    }
    return false;
  };

  /** Fallback relevance filter used only when no `[data-cx-region="sidebar"]` exists yet. */
  const touchesRoleFallback = (mutation: MutationRecord): boolean => {
    const target =
      mutation.target.nodeType === 1 ? (mutation.target as Element) : mutation.target.parentElement;
    if (target?.closest("[data-thread-branch], [data-thread-icon-toggle], [data-harness-id]"))
      return true;
    if (mutation.type === "attributes")
      return mutation.attributeName !== "title" && mutation.attributeName !== "data-cx-region";
    return [...mutation.addedNodes, ...mutation.removedNodes].some(
      (node) =>
        node.nodeType === 1 &&
        ((node as Element).matches(
          "[data-thread-branch], [data-thread-icon-toggle], [data-harness-id], [data-role-avatar], [data-role-badge]",
        ) ||
          (node as Element).querySelector(
            "[data-thread-icon-toggle], [data-harness-id], [data-role-avatar]",
          ) !== null),
    );
  };

  const sidebarObserver = createSidebarObserver(root, view, {
    active: false,
    attributeFilter: ["data-role-avatar", "data-role-badge", "data-harness-id", "title"],
    onMutations(mutations, attached) {
      if (disposed || !marked) return;
      if (mutations.some((m) => !isOwnMutation(m) && (attached || touchesRoleFallback(m))))
        schedule();
    },
    onSidebarChange() {
      if (!disposed && marked) schedule();
    },
  });

  if (typeof api.threads?.watchTree === "function") {
    try {
      stops.push(
        api.threads.watchTree((tree: ThreadTreeSnapshot) => {
          harnessByThread.clear();
          const nodes = (tree as { nodes?: Record<string, { harnessId?: unknown }> } | null)?.nodes;
          if (nodes && typeof nodes === "object") {
            for (const [id, info] of Object.entries(nodes)) {
              if (typeof info?.harnessId === "string" && info.harnessId.trim())
                harnessByThread.set(id, info.harnessId.trim());
            }
          }
          if (marked) schedule();
        }),
      );
    } catch (error) {
      warn("codexhost could not report the Thread tree for Role icons", error);
    }
  }

  if (typeof storage?.get === "function" && typeof storage.onChange === "function") {
    let saved = false;
    try {
      stops.push(
        storage.onChange((values) => {
          saved = true;
          apply(hideRoleAvatarsOf(values));
        }),
      );
    } catch (error) {
      warn("codexhost could not watch the extension's settings", error);
    }
    const read = storage.get;
    new Promise<Record<string, unknown>>((resolve) => resolve(read.call(storage))).then(
      (values) => {
        if (!saved) apply(hideRoleAvatarsOf(values));
      },
      (error: unknown) => {
        warn("codexhost could not read the extension's settings", error);
        if (!saved) apply(false);
      },
    );
  } else {
    apply(false);
  }

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    sidebarObserver.stop();
    cancelScheduled();
    for (const stop of stops.splice(0)) {
      try {
        stop();
      } catch {
        // The host is unloading the extension and reclaims the subscription itself.
      }
    }
    clearMounts();
    if (!api.signal.aborted && marked) api.dom.unmark(root.documentElement, HIDE_ROLE_AVATARS_MARK);
    marked = false;
  };
  api.track(dispose);
  return dispose;
}
