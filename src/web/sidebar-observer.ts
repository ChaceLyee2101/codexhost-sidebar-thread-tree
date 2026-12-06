/**
 * Scopes a Web MutationObserver directly to codexhost Web's sidebar container
 * (`[data-cx-region="sidebar"]`) so high-frequency DOM streaming in the conversation pane never
 * wakes the observer.
 *
 * Lifecycle transitions handled automatically:
 * - While `[data-cx-region="sidebar"]` is connected, the content observer watches ONLY that
 *   sidebar element, and a non-subtree (`subtree: false`) lifecycle observer watches its ancestor
 *   chain (`sidebar.parentElement` up to `documentElement`) plus the `data-cx-region` attribute on
 *   the sidebar itself. Conversation streaming mutates deep inside the conversation pane and never
 *   alters direct children of the sidebar's ancestors, so neither observer fires during streaming.
 * - If the sidebar is unmounted or remounted (for example when Web switches between the desktop
 *   sidebar column and the phone drawer), the ancestor lifecycle observer detects the change and
 *   immediately rebinds to the new sidebar element (or falls back to waiting if none exists).
 * - If the extension activates before `[data-cx-region="sidebar"]` mounts (or on an older/custom
 *   host without that region), a waiting observer temporarily listens on `documentElement` and
 *   switches to direct sidebar observation as soon as `[data-cx-region="sidebar"]` appears.
 */

export const SIDEBAR_REGION_SELECTOR = '[data-cx-region="sidebar"]';
const SIDEBAR_REGION_ATTRIBUTE = "data-cx-region";

export interface ScopedSidebarObserverOptions {
  /** Attribute names to observe on the sidebar (and while waiting for it to mount). */
  attributeFilter?: readonly string[];
  /**
   * Called for mutations inside the attached sidebar (`attached === true`), or in fallback mode
   * while no `[data-cx-region="sidebar"]` exists in the document (`attached === false`).
   */
  onMutations(mutations: MutationRecord[], attached: boolean): void;
  /**
   * Called whenever the observed sidebar attaches after waiting, detaches, or switches to a
   * replacement sidebar element.
   */
  onSidebarChange?(sidebar: Element | null): void;
  /** Whether to begin observing immediately (default `true`). */
  active?: boolean;
}

export interface ScopedSidebarObserver {
  start(): void;
  stop(): void;
  /** The currently attached connected sidebar element, or `null` when waiting/stopped. */
  current(): Element | null;
}

export function createSidebarObserver(
  root: Document,
  view: Window & typeof globalThis,
  options: ScopedSidebarObserverOptions,
): ScopedSidebarObserver {
  const ObserverCtor = view.MutationObserver ?? globalThis.MutationObserver;
  const contentFilter = options.attributeFilter ? [...options.attributeFilter] : undefined;
  const waitingFilter = contentFilter
    ? [...new Set([...contentFilter, SIDEBAR_REGION_ATTRIBUTE])]
    : [SIDEBAR_REGION_ATTRIBUTE];
  const sidebarObserveOptions: MutationObserverInit = contentFilter
    ? { subtree: true, childList: true, attributes: true, attributeFilter: contentFilter }
    : { subtree: true, childList: true };
  const waitingObserveOptions: MutationObserverInit = {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: waitingFilter,
  };

  let running = false;
  let sidebar: Element | null = null;
  let observedParent: Element | null = null;

  const contentObserver = ObserverCtor
    ? new ObserverCtor((mutations) => {
        if (!running) return;
        if (sidebar === null) {
          const found = root.querySelector(SIDEBAR_REGION_SELECTOR);
          if (found) {
            attach(found);
            options.onSidebarChange?.(found);
            return;
          }
          options.onMutations(mutations, false);
          return;
        }
        options.onMutations(mutations, true);
      })
    : null;

  const lifecycleObserver = ObserverCtor
    ? new ObserverCtor(() => {
        if (!running) return;
        if (sidebar && sidebar.isConnected && sidebar.matches(SIDEBAR_REGION_SELECTOR)) {
          if (sidebar.parentElement !== observedParent) attach(sidebar);
          return;
        }
        const next = root.querySelector(SIDEBAR_REGION_SELECTOR);
        if (next) {
          attach(next);
          options.onSidebarChange?.(next);
        } else {
          enterWaiting();
          options.onSidebarChange?.(null);
        }
      })
    : null;

  const attach = (element: Element): void => {
    contentObserver?.disconnect();
    lifecycleObserver?.disconnect();
    sidebar = element;
    observedParent = element.parentElement;
    contentObserver?.observe(element, sidebarObserveOptions);
    if (lifecycleObserver) {
      lifecycleObserver.observe(element, {
        attributes: true,
        attributeFilter: [SIDEBAR_REGION_ATTRIBUTE],
        subtree: false,
      });
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        lifecycleObserver.observe(parent, { childList: true, subtree: false });
      }
    }
  };

  const enterWaiting = (): void => {
    contentObserver?.disconnect();
    lifecycleObserver?.disconnect();
    sidebar = null;
    observedParent = null;
    if (root.documentElement) contentObserver?.observe(root.documentElement, waitingObserveOptions);
  };

  const start = (): void => {
    if (running) return;
    running = true;
    const found = root.querySelector(SIDEBAR_REGION_SELECTOR);
    if (found) attach(found);
    else enterWaiting();
  };

  const stop = (): void => {
    if (!running) return;
    running = false;
    sidebar = null;
    observedParent = null;
    contentObserver?.disconnect();
    lifecycleObserver?.disconnect();
  };

  const current = (): Element | null =>
    sidebar && sidebar.isConnected && sidebar.matches(SIDEBAR_REGION_SELECTOR) ? sidebar : null;

  if (options.active !== false) start();

  return { start, stop, current };
}
