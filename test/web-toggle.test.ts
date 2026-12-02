// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * codexhost Web's own rules for a row's icon button, from
 * apps/web-ui/packages/client/ui-workspace/src/client/rows/Rows.module.css and
 * ThreadTreeRing.module.css, with the build's generated class names spelled plainly. At rest a
 * collapsed parent shows its icon; Web shows an expanded one's arrow instead, and under the pointer
 * or keyboard focus on the button the arrow takes the place of everything else on it.
 */
const WEB_ROW_CSS = `
.identityButton { appearance: none; padding: 0; border: 0; background: transparent; }
.foldChevron { position: absolute; inset: 0; display: none; }
.identityButton[aria-expanded="true"] > :not(.foldChevron) { visibility: hidden; }
.identityButton[aria-expanded="true"] .foldChevron { display: flex; }
@media (hover: hover) and (pointer: fine) {
  .identityButton:hover > :not(.foldChevron),
  .identityButton:focus-visible > :not(.foldChevron) { visibility: hidden; }
  .identityButton:hover .foldChevron,
  .identityButton:focus-visible .foldChevron { display: flex; }
}
.slot { position: relative; display: inline-flex; }
.statusOverlay { display: contents; }
.ring { position: absolute; pointer-events: none; }
`;

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  document.body.replaceChildren();
});

/** Web's stylesheet and the extension's, as on a computer with a mouse or on a touch screen. */
async function useStyles(finePointer = true): Promise<void> {
  // This file runs in jsdom, whose URL Node's fs does not take, so both come from Node.
  const { readFileSync } = await vi.importActual<{
    readFileSync(path: URL, encoding: "utf8"): string;
  }>("node:fs");
  const { URL: NodeURL } = await vi.importActual<{ URL: typeof URL }>("node:url");
  const extension = readFileSync(new NodeURL("../src/web/web.css", import.meta.url), "utf8");
  const style = document.createElement("style");
  // jsdom matches no media feature, so the test answers the one both stylesheets ask.
  style.textContent = `${WEB_ROW_CSS}\n${extension}`.replaceAll(
    "@media (hover: hover) and (pointer: fine)",
    finePointer ? "@media all" : "@media not all",
  );
  document.head.append(style);
  cleanups.push(() => style.remove());
}

/**
 * A row of Web's sidebar tree as Rows.tsx and SessionRowContent.tsx render it: a parent's icon
 * sits in a button that folds the row, with the arrow after it; a collapsed parent has a summary
 * line in the summary style, or a ring around its icon in the compact style.
 */
function webRow(options: {
  children?: boolean;
  expanded?: boolean;
  style?: "summary" | "ring";
  chevron?: string;
}): HTMLElement {
  const { children = true, expanded = false, style = "summary", chevron = "" } = options;
  const row = document.createElement("div");
  row.setAttribute("role", "treeitem");
  row.setAttribute("data-row-key", "recent:parent");
  row.setAttribute("tabindex", "-1");
  if (children) row.setAttribute("aria-expanded", String(expanded));
  const identity = `<div data-slot="sidebar.session.row.identity" style="display: contents;"><span data-harness-id="codex" role="img" aria-label="Codex"><svg></svg></span></div>${
    children && !expanded && style === "ring"
      ? '<span class="ring" data-thread-ring="running" aria-hidden="true"><svg></svg></span>'
      : ""
  }<span class="statusOverlay"><div data-slot="sidebar.session.row.leading" style="display: contents;"></div></span>`;
  row.innerHTML = `<div class="sessionMain">${
    children
      ? `<button type="button" class="slot identityButton" data-thread-icon-toggle aria-label="Expand" aria-expanded="${String(expanded)}">${identity}<span class="foldChevron" aria-hidden="true">${chevron}</span></button>`
      : `<span class="slot">${identity}</span>`
  }<span data-session-title class="title"><span class="titleText">Parent</span></span><span class="trailing"><span class="time">5分钟</span></span></div>${
    children && !expanded && style === "summary"
      ? '<button type="button" data-thread-summary aria-expanded="false">3 child sessions</button>'
      : ""
  }`;
  document.body.append(row);
  return row;
}

const must = <T>(value: T | null | undefined, label: string): T => {
  if (value === null || value === undefined) throw new Error(`Missing ${label}`);
  return value;
};

/** What a row's icon place shows: its agent icon or the arrow, one at a time. */
function shown(row: HTMLElement): "icon" | "arrow" {
  const icon = must(row.querySelector("[data-harness-id]"), "agent icon");
  const arrow = row.querySelector(".foldChevron");
  const arrowShown = arrow !== null && getComputedStyle(arrow).display !== "none";
  expect(getComputedStyle(icon).visibility === "hidden", "the icon hides for the arrow").toBe(
    arrowShown,
  );
  return arrowShown ? "arrow" : "icon";
}

/** Whether the compact style's ring around a collapsed parent's icon shows. */
function ringShown(row: HTMLElement): boolean {
  const ring = must(row.querySelector("[data-thread-ring]"), "ring");
  return getComputedStyle(ring).visibility !== "hidden" && getComputedStyle(ring).display !== "none";
}

/** jsdom matches :hover from the latest mouse event, and keeps styles until the DOM changes. */
function pointAt(target: Element, type: "mouseover" | "mouseout" = "mouseover"): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  document.body.toggleAttribute("data-pointer-moved");
}

/** Focus as Tab moves it, which shows as :focus-visible. */
function tabTo(target: HTMLElement): void {
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  target.focus();
  document.body.toggleAttribute("data-focus-moved");
}

const toggleOf = (row: HTMLElement) =>
  must(row.querySelector<HTMLElement>("[data-thread-icon-toggle]"), "icon button");
const titleOf = (row: HTMLElement) => must(row.querySelector("[data-session-title]"), "title");

describe("the agent icon of a parent on Web", () => {
  it("shows an expanded parent's icon at rest, and its arrow only under the pointer or keyboard focus", async () => {
    await useStyles();
    const row = webRow({ expanded: true });
    expect(shown(row)).toBe("icon");
    // Anywhere on the row, its icon button included.
    for (const target of [titleOf(row), toggleOf(row)]) {
      pointAt(target);
      expect(shown(row)).toBe("arrow");
      pointAt(document.body, "mouseout");
      expect(shown(row)).toBe("icon");
    }
    tabTo(toggleOf(row));
    expect(toggleOf(row).matches(":focus-visible")).toBe(true);
    expect(shown(row)).toBe("arrow");
    toggleOf(row).blur();
    document.body.toggleAttribute("data-focus-moved");
    expect(shown(row)).toBe("icon");
    // The arrow still says which way the row folds, and only the button folds it.
    expect(toggleOf(row).getAttribute("aria-expanded")).toBe("true");
  });

  it("turns a collapsed parent's icon into the arrow anywhere on its row, its summary line included", async () => {
    await useStyles();
    const row = webRow({ expanded: false });
    expect(shown(row)).toBe("icon");
    for (const target of [
      titleOf(row),
      must(row.querySelector("[data-thread-summary]"), "summary line"),
      toggleOf(row),
    ]) {
      pointAt(target);
      expect(shown(row)).toBe("arrow");
      pointAt(document.body, "mouseout");
      expect(shown(row)).toBe("icon");
    }
    tabTo(toggleOf(row));
    expect(shown(row)).toBe("arrow");
  });

  it("keeps the compact style's ring around a collapsed parent's icon, with the arrow too", async () => {
    await useStyles();
    const row = webRow({ expanded: false, style: "ring" });
    expect(shown(row)).toBe("icon");
    expect(ringShown(row)).toBe(true);
    for (const target of [titleOf(row), toggleOf(row)]) {
      pointAt(target);
      expect(shown(row)).toBe("arrow");
      expect(ringShown(row)).toBe(true);
      pointAt(document.body, "mouseout");
    }
    tabTo(toggleOf(row));
    expect(shown(row)).toBe("arrow");
    expect(ringShown(row)).toBe(true);
    // Expanded, Web draws no ring; the icon shows at rest as in the summary style.
    const expanded = webRow({ expanded: true, style: "ring" });
    expect(expanded.querySelector("[data-thread-ring]")).toBeNull();
    expect(shown(expanded)).toBe("icon");
  });

  it("leaves a row without children as it is", async () => {
    await useStyles();
    const row = webRow({ children: false });
    expect(shown(row)).toBe("icon");
    pointAt(titleOf(row));
    expect(shown(row)).toBe("icon");
  });

  it("keeps Web's arrow on an expanded parent on screens without a fine pointer", async () => {
    await useStyles(false);
    expect(shown(webRow({ expanded: true }))).toBe("arrow");
    expect(shown(webRow({ expanded: false }))).toBe("icon");
  });

  it("leaves Web's look as it is where the arrow is not the button's empty decoration", async () => {
    await useStyles();
    // A later Web that drew its arrow with content of its own: the extension's rules step aside.
    const row = webRow({ expanded: true, chevron: "<svg></svg>" });
    expect(shown(row)).toBe("arrow");
    pointAt(titleOf(row));
    expect(shown(row)).toBe("arrow");
  });

  it("hooks only the tree's data and ARIA attributes, never Web's class names", async () => {
    const { readFileSync } = await vi.importActual<{
      readFileSync(path: URL, encoding: "utf8"): string;
    }>("node:fs");
    const { URL: NodeURL } = await vi.importActual<{ URL: typeof URL }>("node:url");
    const css = readFileSync(new NodeURL("../src/web/web.css", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\//gu,
      "",
    );
    const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/gu)]
      .map(([, selector = ""]) => selector.trim())
      .filter((selector) => selector.includes("data-thread-icon-toggle"));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector, selector).not.toMatch(/\.[a-zA-Z_]/u);
  });
});
