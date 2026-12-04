/**
 * Copies of codexhost Web's sidebar rows that the extension shows somewhere else than Web does:
 * next to a handoff (handoff-web.ts) or under a group chat (group-web.ts). Web's own row stays in
 * place, hidden through an extension mark; the copy is the extension's own element.
 *
 * A copy is rebuilt whenever Web changes its row, and a press, a secondary press or a press on one
 * of its buttons goes to the element of Web's row at the same place, so the row's own click, menu
 * and buttons act as they do on Web's row.
 */

export const MOUNT_ATTRIBUTE = "data-cx-web-ext-mount";
export const MOUNT_SELECTOR = `[${MOUNT_ATTRIBUTE}]`;
/** Copies keep Web's row key under this name, so Web's keyboard and motion code skip them. */
export const MIRROR_KEY_ATTRIBUTE = "data-cxh-row-key";
const ROW_SELECTOR = "[data-row-key]";

/** The window of the sidebar's document, with its element and observer classes. */
export type View = Window & typeof globalThis;

export function closestElement(target: EventTarget | null, selector: string): HTMLElement | null {
  const node = target as Node | null;
  const element = node?.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
  return element?.closest<HTMLElement>(selector) ?? null;
}

/** A deep copy of Web's element that Web's own code does not take for one of its rows. */
export function mirrorOf(native: HTMLElement): HTMLElement {
  const copy = native.cloneNode(true) as HTMLElement;
  for (const mount of copy.querySelectorAll(MOUNT_SELECTOR)) mount.remove();
  for (const element of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    for (const name of [...element.getAttributeNames()]) {
      if (name.startsWith("data-cx-ext-")) element.removeAttribute(name);
    }
    element.removeAttribute("id");
    element.removeAttribute("aria-controls");
    element.removeAttribute("draggable");
    if (element.hasAttribute("tabindex")) element.setAttribute("tabindex", "-1");
    const key = element.getAttribute("data-row-key");
    if (key !== null) {
      element.removeAttribute("data-row-key");
      element.setAttribute(MIRROR_KEY_ATTRIBUTE, key);
    }
  }
  return copy;
}

/** The path of child positions from `ancestor` down to `node`, or null when outside it. */
function pathFrom(ancestor: Element, node: Element): number[] | null {
  const path: number[] = [];
  for (let current: Element | null = node; current !== ancestor; current = current.parentElement) {
    if (!current?.parentElement) return null;
    path.unshift([...current.parentElement.children].indexOf(current));
  }
  return path;
}

function follow(root: Element, path: readonly number[]): Element | null {
  let current: Element | undefined = root;
  for (const index of path) {
    current = current?.children[index];
    if (!current) return null;
  }
  return current ?? null;
}

/** The element of Web's `native` at the place `target` has in `copy`, its mirror. */
export function counterpart(copy: Element | null, native: Element, target: Element): Element | null {
  if (!copy) return null;
  const path = pathFrom(copy, target);
  return path ? follow(native, path) : null;
}

/** Opens Web's own menu of a row at a point, as a secondary press on that row does. */
export function openMenuAt(view: View, row: Element, x: number, y: number): void {
  row.dispatchEvent(
    new view.MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      button: 2,
    }),
  );
}

/**
 * Hands a press inside `copy` (within `scope`) to Web's `native`: a press on a menu button opens
 * Web's menu of that row under the button; any other press clicks the same element of Web's row.
 */
export function forwardPress(
  view: View,
  scope: Element,
  copy: Element | null,
  native: Element,
  target: Element,
): void {
  const menu = closestElement(target, '[aria-haspopup="menu"]');
  if (menu && scope.contains(menu)) {
    const row = counterpart(copy, native, menu)?.closest(ROW_SELECTOR);
    const rect = menu.getBoundingClientRect();
    if (row) openMenuAt(view, row, rect.left, rect.bottom);
    return;
  }
  const element = counterpart(copy, native, target);
  if (element instanceof view.HTMLElement) element.click();
}

/** Hands a secondary press inside `copy` to the row of Web's `native` at the same place. */
export function forwardMenu(
  view: View,
  copy: Element | null,
  native: Element,
  target: Element,
  x: number,
  y: number,
): void {
  const row = counterpart(copy, native, target)?.closest(ROW_SELECTOR);
  if (row) openMenuAt(view, row, x, y);
}

/** Tells when Web changes an element the extension copies, so its copy is rebuilt. */
export interface MirrorWatch {
  /** Changes whenever Web changes `native`; watching starts with the first call. */
  signature(native: HTMLElement): string;
  /** Stops watching every element not in `keep`. */
  release(keep: ReadonlySet<HTMLElement>): void;
  dispose(): void;
}

export function watchMirrors(view: View, onChange: () => void): MirrorWatch {
  let nextId = 0;
  const watched = new Map<
    HTMLElement,
    { observer: MutationObserver; id: number; version: number }
  >();
  return {
    signature(native) {
      let state = watched.get(native);
      if (!state) {
        const created = {
          // Unique per element of Web's: Web may replace a branch with a new element.
          id: (nextId += 1),
          version: 0,
          observer: new view.MutationObserver((mutations) => {
            for (const mutation of mutations) {
              if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
                continue;
              const target =
                mutation.target.nodeType === 1
                  ? (mutation.target as Element)
                  : mutation.target.parentElement;
              if (target?.closest(MOUNT_SELECTOR)) continue;
              if (
                mutation.type === "childList" &&
                [...mutation.addedNodes, ...mutation.removedNodes].every(
                  (node) => node.nodeType === 1 && (node as Element).matches(MOUNT_SELECTOR),
                )
              )
                continue;
              created.version += 1;
              onChange();
              return;
            }
          }),
        };
        created.observer.observe(native, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
        watched.set(native, created);
        state = created;
      }
      return `${String(state.id)}.${String(state.version)}`;
    },
    release(keep) {
      for (const [native, state] of watched) {
        if (keep.has(native)) continue;
        state.observer.disconnect();
        watched.delete(native);
      }
    },
    dispose() {
      for (const state of watched.values()) state.observer.disconnect();
      watched.clear();
    },
  };
}
