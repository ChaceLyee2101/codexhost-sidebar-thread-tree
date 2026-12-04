import type { WebExtensionApi, WebExtensionMount } from "@codexhost/shared-contracts";
import { layoutOffset, threadIdOfRowKey } from "./handoff-web.js";
import {
  MIRROR_KEY_ATTRIBUTE,
  MOUNT_SELECTOR,
  closestElement,
  forwardMenu,
  forwardPress,
  mirrorOf,
  watchMirrors,
  type View,
} from "./mirror.js";
import { SIDEBAR_REGION_SELECTOR, createSidebarObserver } from "./sidebar-observer.js";

/**
 * Group chats in codexhost Web's sidebar.
 *
 * codexhost 0.33.0 starts a Thread for every member of a group chat. Web lists those Threads in
 * Recent among all the others, each with the group's name before its title, and the group's own
 * row among them, so the members of a group spread over Recent. This folds them under the group's
 * row there: collapsed, a summary line under the row says how many member Threads the group has
 * and how many of those Web shows run or wait for the user, as the summary line of Web's own tree
 * does.
 *
 * codexhost tells extensions nothing of group chats, so the page says which Thread belongs to which
 * group: the group's row (`data-group-room-id`, the group's name in a `span[title]`) and the prefix
 * of a member's row (`data-group-prefix`, the group's name as its title, and from codexhost 0.34.0
 * on the group's `data-group-room-id`). A member goes with the group its prefix's id names; without
 * an id, with the group of its name, unless two groups have that name. Members placed by id are
 * counted as Recent shows them: the group's row in the Group chats or Pinned section counts every
 * member, also those codexhost keeps out of the sidebar once a group can hide them
 * (BytePioneer-AI/codex-host#1641). Members placed by name are counted where Web shows the group's
 * size, on that row, as Recent may not list them all.
 * The running and waiting members are counted from the member rows Web shows
 * (`data-session-status`). A number the page does not show is not written. Members in Pinned stay
 * there, and are not counted.
 *
 * Expanded, copies of the members' rows hang under the group's row, one level in, on rounded guides
 * in the look of Web's tree. Web's rows are never moved: a member's own branch is hidden through
 * an extension mark, and its copy (mirror.ts) is rebuilt whenever Web changes the row; a press, a
 * secondary press or a press on one of its buttons goes to Web's own row. The group's name before a
 * member's title is left out of the copy, where the group's row above says it.
 *
 * As on a parent of Web's tree, the group's avatars turn into an arrow under the pointer, on its row
 * or its summary line, and while the arrow has keyboard focus; the arrow and the summary line expand
 * or collapse the members, and the rest of the row opens the group chat, as before. The arrow is the
 * extension's own button, in a container inside the avatars.
 *
 * Groups start collapsed. The ones the user expands are remembered in this browser, by their id;
 * opening a member's Thread expands its group for the current window only, as opening a Thread
 * expands its parents on Desktop.
 *
 * A member that a handoff group holds, codexhost's or another extension's (handoff-web.ts), stays
 * with its handoff, where it is: the group folds its other members, and its summary line still
 * counts it.
 *
 * The extension's settings turn it off (`foldGroupMembers`, read through `api.storage`); it then
 * leaves Web's sidebar exactly as it is. Until the settings are read, nothing folds.
 */

const ROOM_ATTRIBUTE = "data-group-room-id";
const ROW_KEY_ATTRIBUTE = "data-row-key";
const ROW_SELECTOR = `[${ROW_KEY_ATTRIBUTE}]`;
/** Group rows in Recent, whose members fold under them. */
const RECENT_KEY = "recent-group:";
/** Group rows of the Group chats and Pinned sections, which show how many members a group has. */
const COUNT_KEYS = ["group:", "pinned-group:"] as const;
const PREFIX_ATTRIBUTE = "data-group-prefix";
const PREFIX_SELECTOR = `[${PREFIX_ATTRIBUTE}]`;
/** A copy's prefix: kept in its place, so presses find their way to Web's row, and hidden. */
const MIRROR_PREFIX_ATTRIBUTE = "data-cxh-group-prefix";
const BRANCH_SELECTOR = "[data-thread-branch]";
const STATUS_ATTRIBUTE = "data-session-status";
const ICON_SELECTOR = "[data-harness-id], [data-role-avatar]";
/** How far Web indents a list's rows and their guides, which a copy one level in extends. */
const INDENT_PROPERTY = "--dsh-workspace-indent";
/** One level of Web's tree. */
const LEVEL_PX = 24;
/** Room left below the group's avatars before the guide starts, as Web leaves below a parent. */
const GUIDE_GAP_PX = 10;
const SUMMARY_SELECTOR = "[data-thread-summary]";
const RING_SELECTOR = "[data-thread-ring]";
/** Where Web keeps its own sidebar preferences in this browser, the tree style among them. */
const WEB_PREFERENCES_KEY = "codexhost.web.preferences.v1:ui-workspace";
/** The extension's setting that folds group chat members; on unless turned off. */
export const FOLD_GROUP_MEMBERS_SETTING = "foldGroupMembers";

/** Whether the extension's settings, as codexhost reports them, let group members fold. */
export function foldGroupMembersOf(values: unknown): boolean {
  return !(
    typeof values === "object" &&
    values !== null &&
    (values as Record<string, unknown>)[FOLD_GROUP_MEMBERS_SETTING] === false
  );
}

/**
 * `api.storage` of codexhost Web's extension API (`packages/shared-contracts/src/
 * web-native-extensions.ts`), which contracts/shared-contracts.ts does not copy; it reads and reports
 * the extension's settings. Older hosts may not hand it.
 */
interface SettingsApi {
  readonly storage?: Partial<{
    get(): Promise<Record<string, unknown>>;
    onChange(listener: (values: Record<string, unknown>) => void): () => void;
  }>;
}

/** The groups the user expanded, by id, in this browser's local storage. */
export const GROUP_FOLDS_KEY = "codexhost.sidebar-thread-tree.web-group-folds.v1";
const MAX_REMEMBERED = 200;
/** A count codexhost shows on a group's row: the bare number, or with its word for members. */
const COUNT_PATTERN = /^(\d{1,4})(?:\s*(?:人|members?))?$/u;

/** A group row of Web's whose members fold under it; its avatars; a member's own branch. */
type Mark = "group" | "group-avatars" | "grouped";

/** How Web's tree shows a collapsed parent: a summary line, or a ring round its icon. */
type CollapseStyle = "summary" | "ring";

/** The Threads another part of the extension holds, which a group leaves where they are. */
export interface ThreadClaims {
  current(): ReadonlySet<string>;
  subscribe(listener: () => void): () => void;
}

/** Claims one part of the extension tells (`publish`) and another reads. */
export function createThreadClaims(): ThreadClaims & {
  publish(threadIds: ReadonlySet<string>): void;
} {
  let held: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  return {
    current: () => held,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(threadIds) {
      held = new Set(threadIds);
      for (const listener of [...listeners]) listener();
    },
  };
}

export interface WebGroupOptions {
  root?: Document;
  /** Threads a handoff group holds: they stay with their handoff. */
  claims?: ThreadClaims;
}

/** A member Thread's row in Recent. */
interface Member {
  threadId: string;
  branch: HTMLElement;
  row: HTMLElement;
  /** Web's state mark on the row: "ongoing", "warning", "done", or none. */
  status: string | null;
  /** The group its prefix names: by id from codexhost 0.34.0 on, and by name. */
  roomId: string | null;
  name: string;
}

/** What a group chat in Recent folds, as the page shows it. */
interface Room {
  roomId: string;
  name: string;
  /** Web's list of Recent, and the element of it that holds the group's row. */
  list: HTMLElement;
  item: HTMLElement;
  row: HTMLElement;
  /** The group's avatars, at the start of its row. */
  avatars: HTMLElement;
  members: Member[];
  /** The member Web shows open, if any. */
  open: string | null;
  /**
   * How many member Threads the line counts: those Recent shows when their prefixes carry the
   * group's id, else the group's size where the page shows it.
   */
  total: number | null;
  running: number;
  waiting: number;
}

interface Fold {
  roomId: string;
  item: HTMLElement;
  mount: WebExtensionMount;
  /** The arrow over the group's avatars, in a container of its own inside them. */
  avatars: HTMLElement;
  arrowMount: WebExtensionMount;
  arrow: HTMLButtonElement;
  /** The copy of each member's branch, by its Thread, and Web's own branch. */
  wrappers: Map<string, HTMLElement>;
  natives: Map<string, HTMLElement>;
}

/** The wording of a group's fold, in the language of Web's page. */
export function groupFoldLabels(chinese: boolean) {
  return {
    members: (total: number | null): string =>
      total === null
        ? chinese
          ? "成员会话"
          : "Member sessions"
        : chinese
          ? `${String(total)} 个成员会话`
          : `${String(total)} member session${total === 1 ? "" : "s"}`,
    running: (count: number): string =>
      chinese ? `${String(count)} 运行中` : `${String(count)} running`,
    waiting: (count: number): string =>
      chinese ? `${String(count)} 待处理` : `${String(count)} waiting`,
    expandSummary: (name: string, summary: string): string =>
      chinese ? `${name}，${summary}，展开` : `${name}, ${summary}, expand`,
    expand: (total: number | null): string =>
      chinese
        ? `展开${total === null ? "" : ` ${String(total)} 个`}成员会话`
        : `Expand ${total === null ? "member sessions" : groupFoldLabels(false).members(total)}`,
    collapse: (total: number | null): string =>
      chinese
        ? `收起${total === null ? "" : ` ${String(total)} 个`}成员会话`
        : `Collapse ${total === null ? "member sessions" : groupFoldLabels(false).members(total)}`,
  };
}

function setAttribute(element: Element, name: string, value: string | null): void {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** The element of `list` that holds `node`. */
function itemOf(list: Element, node: Element): HTMLElement | null {
  let current: Element | null = node;
  while (current && current.parentElement !== list) current = current.parentElement;
  return current as HTMLElement | null;
}

/** A group row's name: the text of its `span[title]`, which a remote group's title extends. */
function groupName(row: Element): string | null {
  const span = row.querySelector(":scope > span[title]");
  const text = span?.textContent?.trim();
  const title = span?.getAttribute("title")?.trim();
  if (!text || !title) return null;
  return title === text || title.startsWith(`${text} · `) ? text : null;
}

/** The group's avatars: what comes before its name in its row. */
function avatarsOf(row: Element): HTMLElement | null {
  const slot = row.querySelector(":scope > span[title]")?.previousElementSibling;
  return slot?.querySelector('[aria-hidden="true"]') ? (slot as HTMLElement) : null;
}

/**
 * The numbers a group's row shows as text of their own: outside its buttons and outside what
 * carries a title, which its name, a remote Host's badge and a state mark do.
 */
function shownNumbers(row: Element): number[] {
  const numbers: number[] = [];
  for (const element of row.querySelectorAll("*")) {
    if (element.childElementCount > 0) continue;
    const titled = element.closest("button, [title]");
    if (titled && row.contains(titled)) continue;
    const match = COUNT_PATTERN.exec(element.textContent?.trim() ?? "");
    if (match) numbers.push(Number(match[1]));
  }
  return numbers;
}

export function activateWebGroups(api: WebExtensionApi, options: WebGroupOptions = {}): () => void {
  const root = options.root ?? document;
  const view = (root.defaultView ?? window) as View;
  let disposed = false;
  let scheduled = false;
  let rafId: number | undefined;
  const folds = new Map<string, Fold>();
  const marks = new Map<Element, Mark>();
  const { storage: settings } = api as WebExtensionApi & SettingsApi;
  const readsSettings =
    typeof settings?.get === "function" && typeof settings.onChange === "function";
  /** Whether the settings let members fold; unknown until they are read, where codexhost has them. */
  let enabled: boolean | null = readsSettings ? null : true;
  const warn = (message: string, error: unknown): void => {
    if (!disposed && !api.signal.aborted) console.warn(message, error);
  };
  const local = (() => {
    try {
      return view.localStorage;
    } catch {
      return null;
    }
  })();
  /** The groups the user expanded, remembered in this browser. */
  const remembered = (() => {
    try {
      const saved: unknown = JSON.parse(local?.getItem(GROUP_FOLDS_KEY) ?? "[]");
      if (Array.isArray(saved))
        return new Set(saved.filter((id): id is string => typeof id === "string" && id !== ""));
    } catch {
      // An unreadable entry starts every group collapsed.
    }
    return new Set<string>();
  })();
  /**
   * The groups expanded only to show the open member. They hold for this window and are never
   * saved, so the sidebar does not stay expanded wherever the user has looked.
   */
  const revealed = new Set<string>();
  /** The open member whose group was already expanded for it. */
  let revealedFor: string | null = null;
  const isExpanded = (roomId: string): boolean => remembered.has(roomId) || revealed.has(roomId);
  const save = (): void => {
    try {
      local?.setItem(GROUP_FOLDS_KEY, JSON.stringify([...remembered].slice(-MAX_REMEMBERED)));
    } catch {
      // A full or blocked storage keeps the choice for this window only.
    }
  };
  /** Rebuilds a copy whenever Web changes the row it copies. */
  const mirrors = watchMirrors(view, () => {
    schedule();
  });
  /**
   * Measures again when a group's row or fold changes size without Web changing the page, as when
   * the sidebar shows again or Web's rows grow on a touch screen.
   */
  const resizeObserver =
    typeof view.ResizeObserver === "function"
      ? new view.ResizeObserver(() => {
          schedule();
        })
      : null;
  const resized = new Set<Element>();

  const setMark = (element: Element, mark: Mark | null): void => {
    const current = marks.get(element);
    if (current === mark) return;
    if (current) api.dom.unmark(element, current);
    if (mark) {
      api.dom.mark(element, mark);
      marks.set(element, mark);
    } else {
      marks.delete(element);
    }
  };

  const chineseLocale = (): boolean =>
    /^zh\b/iu.test(root.documentElement.lang || view.navigator.language || "");

  /** Web's tree style: what its collapsed parents show, or else what this browser saved for it. */
  const collapseStyle = (scope: Element): CollapseStyle => {
    const shown = (selector: string) =>
      [...scope.querySelectorAll(selector)].some((element) => !element.closest(MOUNT_SELECTOR));
    const ring = shown(RING_SELECTOR);
    const summary = shown(SUMMARY_SELECTOR);
    if (ring !== summary) return ring ? "ring" : "summary";
    try {
      const saved: unknown = JSON.parse(view.localStorage.getItem(WEB_PREFERENCES_KEY) ?? "null");
      const style = (saved as { user?: { threadTreeCollapseStyle?: unknown } } | null)?.user
        ?.threadTreeCollapseStyle;
      if (style === "ring") return "ring";
    } catch {
      // Web's own default.
    }
    return "summary";
  };

  /**
   * The member rows at the top of a list of Web's; null when one is not built as Web builds them: a
   * prefix naming its group (by id, by name or both), in a Thread's row, in that Thread's branch.
   */
  const membersOf = (list: Element): Member[] | null => {
    const members: Member[] = [];
    for (const prefix of list.querySelectorAll(PREFIX_SELECTOR)) {
      if (prefix.closest(MOUNT_SELECTOR)) continue;
      const name = prefix.getAttribute("title")?.trim() ?? "";
      const roomId = prefix.getAttribute(ROOM_ATTRIBUTE)?.trim() || null;
      const row = prefix.closest<HTMLElement>(ROW_SELECTOR);
      const branch = row?.closest<HTMLElement>(BRANCH_SELECTOR);
      const threadId = threadIdOfRowKey(row?.getAttribute(ROW_KEY_ATTRIBUTE) ?? null);
      if ((!name && !roomId) || !row || row.getAttribute("role") !== "treeitem") return null;
      if (!branch || !threadId || !list.contains(branch)) return null;
      // Only a Thread at the top of the list folds; a member below another Thread stays in its tree.
      if (branch.parentElement !== list || branch.querySelector(ROW_SELECTOR) !== row) continue;
      const status = row.querySelector(`[${STATUS_ATTRIBUTE}]`)?.getAttribute(STATUS_ATTRIBUTE);
      members.push({ threadId, branch, row, status: status ?? null, roomId, name });
    }
    return members;
  };

  /** How many members the group has, as its row in Group chats or Pinned shows it. */
  const totalOf = (rows: readonly Element[], shown: number): number | null => {
    const counts = new Set<number>();
    for (const row of rows) {
      const key = row.getAttribute(ROW_KEY_ATTRIBUTE) ?? "";
      if (!COUNT_KEYS.some((prefix) => key.startsWith(prefix))) continue;
      const numbers = shownNumbers(row);
      if (numbers.length > 1) return null;
      if (numbers[0] !== undefined) counts.add(numbers[0]);
    }
    const [total] = counts;
    // Rows that disagree, or a count below the members Recent shows, are not to be trusted.
    return counts.size === 1 && total !== undefined && total >= shown ? total : null;
  };

  /**
   * The group chats in Recent whose members fold, as the page shows them now; null when the page is
   * not built as the extension knows it, which leaves the whole sidebar as Web shows it.
   */
  const plan = (): Room[] | null => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR);
    if (!scope) return [];
    // From codexhost 0.34.0 on, a member's prefix carries its group's id too; it is no group row.
    const groupRows = [
      ...scope.querySelectorAll<HTMLElement>(`[${ROOM_ATTRIBUTE}]:not(${PREFIX_SELECTOR})`),
    ].filter((row) => !row.closest(MOUNT_SELECTOR));
    const rowsOfRoom = new Map<string, HTMLElement[]>();
    /** The groups of every name the page shows. */
    const roomsNamed = new Map<string, Set<string>>();
    for (const row of groupRows) {
      const roomId = row.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      const name = groupName(row);
      // Every group row is a tree item with Web's row key, the group's id and its name.
      if (!roomId || name === null || row.getAttribute("role") !== "treeitem") return null;
      if (!row.getAttribute(ROW_KEY_ATTRIBUTE)) return null;
      let rows = rowsOfRoom.get(roomId);
      if (!rows) rowsOfRoom.set(roomId, (rows = []));
      rows.push(row);
      let named = roomsNamed.get(name);
      if (!named) roomsNamed.set(name, (named = new Set()));
      named.add(roomId);
    }
    const members = new Map<Element, Member[]>();
    const claimed = options.claims?.current() ?? new Set<string>();
    const rooms: Room[] = [];
    for (const row of groupRows) {
      if (!row.getAttribute(ROW_KEY_ATTRIBUTE)?.startsWith(RECENT_KEY)) continue;
      const roomId = row.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      const name = groupName(row) ?? "";
      const list = row.parentElement?.closest<HTMLElement>('[role="group"]');
      const item = list ? itemOf(list, row) : null;
      const avatars = avatarsOf(row);
      if (!list || !item || !avatars) return null;
      let listed = members.get(list);
      if (!listed) {
        const found = membersOf(list);
        if (!found) return null;
        members.set(list, (listed = found));
      }
      // A prefix names its group by id from codexhost 0.34.0 on; before that only by name, which
      // two groups may share: a member it could place in either stays where Web shows it.
      const named = (roomsNamed.get(name)?.size ?? 0) === 1;
      const own = listed.filter((member) =>
        member.roomId !== null ? member.roomId === roomId : named && member.name === name,
      );
      // A member a handoff group holds stays with its handoff.
      const folding = own.filter((member) => !claimed.has(member.threadId));
      if (folding.length === 0) continue;
      // From codexhost 0.34.0 on, prefixes carry the group's id and Recent lists every member the
      // sidebar shows, while the group's row in Group chats or Pinned counts every member, the ones
      // codexhost hides from the sidebar too (BytePioneer-AI/codex-host#1641). The line then counts
      // the members Recent shows. Matched by name, Recent may not list them all: the group's row counts.
      const byId = own.some((member) => member.roomId !== null);
      rooms.push({
        roomId,
        name,
        list,
        item,
        row,
        avatars,
        members: folding,
        open:
          folding.find((member) => member.row.getAttribute("aria-current") === "page")?.threadId ??
          null,
        total: byId ? own.length : totalOf(rowsOfRoom.get(roomId) ?? [], own.length),
        running: own.filter((member) => member.status === "ongoing").length,
        waiting: own.filter((member) => member.status === "warning").length,
      });
    }
    return rooms;
  };

  /** Copies of the members' rows, one level in, in the order Web lists them. */
  const renderMembers = (fold: Fold, room: Room, mirrored: Set<HTMLElement>): void => {
    const container = fold.mount.container;
    let list = container.querySelector<HTMLElement>(":scope > .cxh-group-members");
    if (!list) {
      list = root.createElement("div");
      list.className = "cxh-group-members";
      list.setAttribute("role", "group");
    }
    setAttribute(list, "aria-label", room.name);
    // Web indents a list's rows, and the guides of their trees, by this property; a copy one level
    // in extends it. Without it, the copy is set in by its own padding instead.
    const base = room.list.style.getPropertyValue(INDENT_PROPERTY).trim();
    const indent = base ? `calc(${base} + ${String(LEVEL_PX)}px)` : null;
    const wrappers = new Map<string, HTMLElement>();
    fold.natives = new Map();
    for (const member of room.members) {
      mirrored.add(member.branch);
      fold.natives.set(member.threadId, member.branch);
      let wrapper = fold.wrappers.get(member.threadId);
      if (!wrapper) {
        wrapper = root.createElement("div");
        wrapper.className = "cxh-group-member";
        wrapper.dataset.thread = member.threadId;
      }
      const signature = `${mirrors.signature(member.branch)}:${indent ?? "pad"}`;
      if (wrapper.dataset.signature !== signature) {
        const copy = mirrorOf(member.branch);
        const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        for (const prefix of row?.querySelectorAll(PREFIX_SELECTOR) ?? []) {
          prefix.removeAttribute(PREFIX_ATTRIBUTE);
          prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE, "");
        }
        if (indent) copy.style.setProperty(INDENT_PROPERTY, indent);
        setAttribute(wrapper, "data-indent", indent ? null : "pad");
        wrapper.replaceChildren(copy);
        wrapper.dataset.signature = signature;
      }
      wrappers.set(member.threadId, wrapper);
    }
    fold.wrappers = wrappers;
    const children = [...wrappers.values()];
    const current = [...list.children];
    if (current.length !== children.length || children.some((child, index) => current[index] !== child))
      list.replaceChildren(...children);
    if (container.firstElementChild !== list || container.childElementCount !== 1)
      container.replaceChildren(list);
  };

  /** Collapsed: the summary line, in Web's Detailed tree style; nothing in its Compact style. */
  const renderSummary = (fold: Fold, room: Room, style: CollapseStyle): void => {
    const container = fold.mount.container;
    fold.wrappers.clear();
    fold.natives.clear();
    if (style !== "summary") {
      if (container.childElementCount > 0) container.replaceChildren();
      return;
    }
    const chinese = chineseLocale();
    const labels = groupFoldLabels(chinese);
    const signature = JSON.stringify([chinese, room.name, room.total, room.running, room.waiting]);
    let summary = container.querySelector<HTMLButtonElement>(":scope > .cxh-group-summary");
    if (!summary) {
      summary = root.createElement("button");
      summary.type = "button";
      summary.className = "cxh-group-summary";
      summary.setAttribute("aria-expanded", "false");
    }
    if (summary.dataset.signature !== signature) {
      const parts: Node[] = [root.createTextNode(labels.members(room.total))];
      for (const [state, count, label] of [
        ["running", room.running, labels.running],
        ["waiting", room.waiting, labels.waiting],
      ] as const) {
        if (count === 0) continue;
        const span = root.createElement("span");
        span.setAttribute("data-cxh-activity", state);
        span.textContent = ` · ${label(count)}`;
        parts.push(span);
      }
      summary.replaceChildren(...parts);
      summary.setAttribute("aria-label", labels.expandSummary(room.name, summary.textContent ?? ""));
      summary.dataset.signature = signature;
    }
    if (container.firstElementChild !== summary || container.childElementCount !== 1)
      container.replaceChildren(summary);
  };

  /**
   * Places the summary line under the group's name, and the guides from the group's first avatar to
   * each member's icon, from the rows as laid out; it does not change their layout. Positions come
   * from layout offsets, which leave out the transforms Web glides moved rows with.
   */
  const measure = (fold: Fold, room: Room): void => {
    const container = fold.mount.container;
    const name = room.row.querySelector<HTMLElement>(":scope > span[title]");
    if (!name || container.offsetParent === null) return;
    const box = layoutOffset(container);
    const px = (value: number) => `${String(Math.round(value * 2) / 2)}px`;
    const set = (element: HTMLElement, property: string, value: string) => {
      if (element.style.getPropertyValue(property) !== value)
        element.style.setProperty(property, value);
    };
    set(container, "--cxh-group-title-x", px(layoutOffset(name).x - box.x));
    // The arrow takes the place of the group's first avatar, where the guides leave from its
    // middle, as Web's leave a parent's icon.
    const stack = room.avatars.querySelector<HTMLElement>(':scope > [aria-hidden="true"]');
    const first = stack?.firstElementChild;
    const avatar = first instanceof view.HTMLElement ? first : (stack ?? room.avatars);
    const avatarBox = layoutOffset(avatar);
    const slot = fold.arrowMount.container;
    set(slot, "--cxh-chevron-x", px(avatarBox.x - layoutOffset(room.avatars).x));
    set(slot, "--cxh-chevron-w", px(avatar.offsetWidth));
    if (fold.wrappers.size === 0) return;
    const axis = avatarBox.x - box.x + avatar.offsetWidth / 2 + 0.5;
    const avatarBottom = avatarBox.y - box.y + avatar.offsetHeight;
    set(container, "--cxh-group-axis", px(axis));
    let index = 0;
    for (const wrapper of fold.wrappers.values()) {
      const top = layoutOffset(wrapper).y - box.y;
      const icon = wrapper
        .querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`)
        ?.querySelector<HTMLElement>(ICON_SELECTOR);
      if (icon) {
        const iconBox = layoutOffset(icon);
        set(wrapper, "--cxh-icon-cy", px(iconBox.y - box.y - top + icon.offsetHeight / 2));
        set(wrapper, "--cxh-elbow-w", px(Math.max(4, iconBox.x - box.x - axis - 3)));
      }
      set(
        wrapper,
        "--cxh-stem-start",
        px(index === 0 ? Math.max(0, avatarBottom + GUIDE_GAP_PX - top) : 0),
      );
      index += 1;
    }
  };

  const toggle = (roomId: string, source: HTMLElement): void => {
    if (disposed || api.signal.aborted) return;
    const focused = root.activeElement !== null && source.contains(root.activeElement);
    // What the user expands is remembered, a revealed group included once expanded again by hand;
    // what the user collapses is no longer expanded either way.
    if (isExpanded(roomId)) {
      remembered.delete(roomId);
      revealed.delete(roomId);
    } else {
      remembered.add(roomId);
    }
    save();
    apply();
    // The summary line leaves once the members show; keyboard focus moves to the group's arrow,
    // as Web's tree moves it to the parent's.
    if (focused && !source.isConnected) folds.get(roomId)?.arrow.focus({ preventScroll: true });
  };

  /** The arrow's presses and keys are its own: the group's row would open the group chat. */
  const wireArrow = (fold: Fold): void => {
    const arrow = fold.arrow;
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick"])
      arrow.addEventListener(type, (event) => event.stopPropagation(), { signal });
    arrow.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggle(fold.roomId, arrow);
      },
      { signal },
    );
    arrow.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle(fold.roomId, arrow);
      },
      { signal },
    );
  };

  /** Presses in a fold: the summary line expands it; a copy's go to Web's own row. */
  const wire = (fold: Fold): void => {
    const container = fold.mount.container;
    const signal = api.signal;
    // Web's row handlers (presses, drags) never see a press meant for the extension's elements.
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"])
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    const memberAt = (target: EventTarget | null) => {
      const wrapper = closestElement(target, ".cxh-group-member");
      const native = wrapper ? fold.natives.get(wrapper.dataset.thread ?? "") : undefined;
      return wrapper && native && container.contains(wrapper) ? { wrapper, native } : null;
    };
    container.addEventListener(
      "click",
      (event) => {
        const summary = closestElement(event.target, ".cxh-group-summary");
        if (summary && container.contains(summary)) {
          event.preventDefault();
          event.stopPropagation();
          toggle(fold.roomId, summary);
          return;
        }
        const member = memberAt(event.target);
        if (!member) return;
        event.preventDefault();
        event.stopPropagation();
        forwardPress(
          view,
          member.wrapper,
          member.wrapper.firstElementChild,
          member.native,
          event.target as Element,
        );
      },
      { signal },
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const summary = closestElement(event.target, ".cxh-group-summary");
        if (!summary || !container.contains(summary)) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle(fold.roomId, summary);
      },
      { signal },
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const member = memberAt(event.target);
        if (!member) return;
        event.preventDefault();
        event.stopPropagation();
        forwardMenu(
          view,
          member.wrapper.firstElementChild,
          member.native,
          event.target as Element,
          event.clientX,
          event.clientY,
        );
      },
      { signal },
    );
  };

  const disposeFold = (fold: Fold): void => {
    folds.delete(fold.roomId);
    fold.mount.dispose();
    fold.arrowMount.dispose();
  };

  /** A fold for a group: its container after the group's row, and the arrow over its avatars. */
  const createFold = (room: Room): Fold | null => {
    const mount = api.dom.mount(room.item, "append");
    const arrowMount = mount ? api.dom.mount(room.avatars, "append") : undefined;
    if (!mount || !arrowMount) {
      mount?.dispose();
      return null;
    }
    mount.container.classList.add("cxh-group-fold");
    arrowMount.container.classList.add("cxh-group-toggle-mount");
    const arrow = root.createElement("button");
    arrow.type = "button";
    arrow.className = "cxh-group-toggle";
    const chevron = root.createElement("span");
    chevron.className = "cxh-group-chevron";
    chevron.setAttribute("aria-hidden", "true");
    arrow.append(chevron);
    arrowMount.container.append(arrow);
    const fold: Fold = {
      roomId: room.roomId,
      item: room.item,
      mount,
      avatars: room.avatars,
      arrowMount,
      arrow,
      wrappers: new Map(),
      natives: new Map(),
    };
    wire(fold);
    wireArrow(fold);
    return fold;
  };

  const render = (rooms: readonly Room[]): void => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR);
    const style = scope ? collapseStyle(scope) : "summary";
    const nextMarks = new Map<Element, Mark>();
    const live = new Set<string>();
    const mirrored = new Set<HTMLElement>();
    // Opening a member expands its group once; it can be collapsed again while the member is open.
    // It stays expanded after another Thread opens, so rows never move under the pointer.
    const open = rooms.find((room) => room.open !== null);
    if (!open) revealedFor = null;
    else if (open.open !== revealedFor) {
      revealedFor = open.open;
      if (!isExpanded(open.roomId)) revealed.add(open.roomId);
    }
    for (const room of rooms) {
      let fold = folds.get(room.roomId);
      if (
        fold &&
        (fold.item !== room.item ||
          fold.avatars !== room.avatars ||
          !fold.mount.container.isConnected ||
          !fold.arrowMount.container.isConnected)
      ) {
        disposeFold(fold);
        fold = undefined;
      }
      if (!fold) {
        const created = createFold(room);
        if (!created) continue;
        folds.set(room.roomId, (fold = created));
      }
      live.add(room.roomId);
      nextMarks.set(room.item, "group");
      nextMarks.set(room.avatars, "group-avatars");
      for (const member of room.members) nextMarks.set(member.branch, "grouped");
      const shown = isExpanded(room.roomId);
      setAttribute(fold.mount.container, "data-expanded", String(shown));
      const labels = groupFoldLabels(chineseLocale());
      const label = shown ? labels.collapse(room.total) : labels.expand(room.total);
      setAttribute(fold.arrow, "aria-expanded", String(shown));
      setAttribute(fold.arrow, "aria-label", label);
      setAttribute(fold.arrow, "title", label);
      if (shown) renderMembers(fold, room, mirrored);
      else renderSummary(fold, room, style);
      // Web may add elements of its own; the fold stays after the group's row, the arrow last in
      // its avatars.
      if (room.item.lastElementChild !== fold.mount.container)
        room.item.append(fold.mount.container);
      if (room.avatars.lastElementChild !== fold.arrowMount.container)
        room.avatars.append(fold.arrowMount.container);
      measure(fold, room);
    }
    for (const fold of [...folds.values()]) if (!live.has(fold.roomId)) disposeFold(fold);
    const watched = new Set<Element>();
    for (const room of rooms) {
      const fold = folds.get(room.roomId);
      if (fold) watched.add(room.row).add(fold.mount.container);
    }
    for (const element of resized) {
      if (watched.has(element)) continue;
      resizeObserver?.unobserve(element);
      resized.delete(element);
    }
    for (const element of watched) {
      if (resized.has(element)) continue;
      resizeObserver?.observe(element);
      resized.add(element);
    }
    for (const element of [...marks.keys()]) if (!nextMarks.has(element)) setMark(element, null);
    for (const [element, mark] of nextMarks) setMark(element, mark);
    mirrors.release(mirrored);
  };

  const apply = (): void => {
    scheduled = false;
    rafId = undefined;
    if (disposed || api.signal.aborted) return;
    render(enabled === true ? (plan() ?? []) : []);
  };

  const schedule = (): void => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function")
      rafId = view.requestAnimationFrame(apply);
    else queueMicrotask(apply);
  };

  /** Whether a change in Web's sidebar is Web's own, rather than the extension's. */
  const concerns = (mutation: MutationRecord): boolean => {
    const target =
      mutation.target.nodeType === 1 ? (mutation.target as Element) : mutation.target.parentElement;
    if (!target || target.closest(MOUNT_SELECTOR)) return false;
    if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
      return false;
    const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
    return !(
      mutation.type === "childList" &&
      nodes.every((node) => node.nodeType === 1 && (node as Element).matches(MOUNT_SELECTOR))
    );
  };

  // Web's sidebar, and only it, is watched (issue #6, sidebar-observer.ts): a reply streaming into
  // the conversation never wakes the extension. Before a sidebar is there, nothing folds; its coming
  // is a change of the sidebar.
  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: [
      ROW_KEY_ATTRIBUTE,
      ROOM_ATTRIBUTE,
      "data-group-prefix",
      "data-thread-branch",
      STATUS_ATTRIBUTE,
      "title",
      "role",
      "aria-current",
    ],
    onMutations(mutations, attached) {
      if (!disposed && attached && mutations.some(concerns)) schedule();
    },
    onSidebarChange() {
      if (!disposed) schedule();
    },
  });

  // Watch `<html lang>` directly (non-subtree): a change of the page's language rewords the folds.
  const langObserver = new view.MutationObserver(() => {
    if (!disposed) schedule();
  });
  langObserver.observe(root.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
    subtree: false,
  });
  const stopClaims = options.claims?.subscribe(schedule);
  const setEnabled = (next: boolean): void => {
    if (disposed || next === enabled) return;
    enabled = next;
    schedule();
  };
  // The setting. codexhost reports what its settings form saves; the saved values are read once.
  let stopSettings: (() => void) | undefined;
  if (readsSettings && settings.get && settings.onChange) {
    // A save reported while the settings are still being read is newer than what they return.
    let saved = false;
    try {
      stopSettings = settings.onChange((values) => {
        saved = true;
        setEnabled(foldGroupMembersOf(values));
      });
    } catch (error) {
      warn("codexhost could not watch the extension's settings", error);
    }
    const read = settings.get;
    new Promise<Record<string, unknown>>((resolve) => resolve(read.call(settings))).then(
      (values) => {
        if (!saved) setEnabled(foldGroupMembersOf(values));
      },
      (error: unknown) => {
        warn("codexhost could not read the extension's settings", error);
        if (enabled === null) setEnabled(true);
      },
    );
  }
  schedule();

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    stopClaims?.();
    try {
      stopSettings?.();
    } catch {
      // The host is unloading the extension and reclaims the subscription itself.
    }
    sidebarObserver.stop();
    langObserver.disconnect();
    resizeObserver?.disconnect();
    resized.clear();
    if (rafId !== undefined) view.cancelAnimationFrame?.(rafId);
    mirrors.dispose();
    for (const fold of [...folds.values()]) disposeFold(fold);
    // After an abort, the host takes its marks away itself.
    if (!api.signal.aborted) for (const element of [...marks.keys()]) setMark(element, null);
    marks.clear();
  };
  api.track(dispose);
  return dispose;
}
