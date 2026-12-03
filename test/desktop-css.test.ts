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

describe("desktop handoff fold pill CSS", () => {
  it("stays clickable inside a native pointer-events:none row and stops breathing under reduced motion", () => {
    const css = readFileSync(new URL("../src/desktop.css", import.meta.url), "utf8");
    const pillRule = css.match(/\.cxh-handoff-pill\s*\{([\s\S]*?)\}/u)?.[1];

    expect(pillRule).toContain("all: unset;");
    expect(pillRule).toContain("pointer-events: auto;");
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.cxh-handoff-dot\[data-dot-state="running"\][\s\S]*?animation:\s*none;/u,
    );
  });
});
