/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("desktop tree toggle CSS", () => {
  it("stays clickable inside a native pointer-events:none row", () => {
    const css = readFileSync(new URL("../src/desktop.css", import.meta.url), "utf8");
    const toggleRule = css.match(/\.cxh-tree-toggle\s*\{([\s\S]*?)\}/u)?.[1];

    expect(toggleRule).toContain("all: unset;");
    expect(toggleRule).toContain("pointer-events: auto;");
  });
});

describe("desktop summary CSS", () => {
  it("wraps a narrow summary between its segments, never inside one", () => {
    const css = readFileSync(new URL("../src/desktop.css", import.meta.url), "utf8");
    const partRule = css.match(/\.cxh-tree-summary-part\s*\{([\s\S]*?)\}/u)?.[1];

    expect(partRule).toContain("white-space: nowrap;");
  });

  it("keeps the segments that open a Thread clickable, and shows it on hover and focus", () => {
    const css = readFileSync(new URL("../src/desktop.css", import.meta.url), "utf8");
    const jumpRule = css.match(/\.cxh-tree-summary-jump\s*\{([\s\S]*?)\}/u)?.[1];

    expect(jumpRule).toContain("all: unset;");
    expect(jumpRule).toContain("pointer-events: auto;");
    expect(jumpRule).toContain("white-space: nowrap;");
    expect(css).toMatch(/\.cxh-tree-summary-jump:hover\s*\{/u);
    expect(css).toMatch(/\.cxh-tree-summary-jump:focus-visible\s*\{/u);
  });
});

describe("desktop handoff fold CSS", () => {
  it("keeps the line of a handoff chain clickable, in the look of the summary line", () => {
    const css = readFileSync(new URL("../src/desktop.css", import.meta.url), "utf8");
    const rule = (selector: string) =>
      css.match(new RegExp(`(?:^|\\n)${selector.replaceAll(".", "\\.")}\\s*\\{([\\s\\S]*?)\\}`, "u"))?.[1];
    const fold = rule(".cxh-tree-handoff-summary");

    expect(fold).toContain("all: unset;");
    expect(fold).toContain("pointer-events: auto;");
    // As the summary line: 11px text in the tertiary color, starting under the newest title.
    expect(fold).toContain("font-size: 11px;");
    expect(fold).toContain("line-height: 18px;");
    expect(fold).toMatch(/color:\s*var\(--color-text-tertiary/u);
    expect(fold).toContain(
      "margin-inline-start: calc(var(--cxh-summary-start, 46px) + var(--cxh-indent, 0px));",
    );
    expect(css).toMatch(/\.cxh-tree-handoff-summary:focus-visible\s*\{/u);
  });
});
