/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { desktopExtensionSettingFieldSchema } from "@codexhost/shared-contracts";
import {
  PATH_COLORS,
  PATH_COLOR_SETTING,
  PATH_COLOR_VALUES,
  PATH_DIM_SHARE,
  pathColorOf,
  pathColorStyle,
} from "../src/path-color.js";

/** A stylesheet of the extension, without comments. */
const stylesheet = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
const css = stylesheet("../src/desktop.css");
const webCss = stylesheet("../src/web/web.css");
const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8")) as {
  settingsSchema?: unknown;
};

/** Every rule of a stylesheet, on one line each, without the spaces its line breaks leave. */
const oneLine = (text: string) =>
  text.replace(/\s+/gu, " ").replace(/\( /gu, "(").replace(/ \)/gu, ")").trim();
const rulesOf = (text: string) =>
  [...text.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map(([, selector = "", body = ""]) => ({
    selector: oneLine(selector),
    body: oneLine(body),
  }));
const rules = rulesOf(css);

function pathColorField() {
  const fields = z.array(desktopExtensionSettingFieldSchema).max(32).parse(manifest.settingsSchema);
  expect(new Set(fields.map(({ key }) => key)).size).toBe(fields.length);
  const field = fields.find(({ key }) => key === PATH_COLOR_SETTING);
  if (field?.type !== "select") throw new Error("Expected a select setting for the path color");
  return field;
}

describe("the color of the way to the open Thread", () => {
  it("is a setting codexhost renders in the extension's settings, offering every color drawn", () => {
    const field = pathColorField();
    expect(field.default).toBe("neutral");
    expect(field.options.map(({ value }) => value)).toEqual([...PATH_COLORS]);
  });

  it("is described as the color of the open Thread's tree, on Desktop and on Web alike", () => {
    const { label, description } = pathColorField();
    expect(label).toEqual({
      en: "Lines of the open Thread's tree",
      "zh-CN": "当前树连线颜色",
    });
    expect(description).toEqual({
      en: "The color of the guides in the tree of the open Thread: full along the way to it, dimmer in the rest of that tree. On Desktop and on Web.",
      "zh-CN":
        "当前打开的会话所在的那棵树，连线用这个颜色：通向这个会话的那段保持原色，树里其余的连线调暗。桌面端和网页端都生效。",
    });
  });

  it("reads the picked color from the settings, and the default for anything else", () => {
    expect(pathColorOf({ pathColor: "purple" })).toBe("purple");
    for (const values of [{}, { pathColor: "magenta" }, { pathColor: 3 }, null, "purple"])
      expect(pathColorOf(values), JSON.stringify(values)).toBe("neutral");
  });

  it("gives every color but the default one value for light and one for dark themes", () => {
    const style = rulesOf(
      pathColorStyle((color) => `data-cx-sidebar-thread-tree-path-${color}`, "var(--color-accent)"),
    );
    // One rule for each color the document can be marked with; the default needs no mark.
    const colors = style.filter(({ selector }) => selector !== ":root");
    expect(colors.map(({ selector }) => selector)).toEqual(
      PATH_COLORS.filter((color) => color !== "neutral").map(
        (color) => `[data-cx-sidebar-thread-tree-path-${color}]`,
      ),
    );
    for (const { selector, body } of colors) {
      expect(body, selector).toMatch(/^--cxh-path-color: [^;]+;$/u);
      if (selector.endsWith("-accent]")) expect(body).toBe("--cxh-path-color: var(--color-accent);");
      else expect(body, selector).toMatch(/: light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\);$/u);
    }
    // The purple of the owner's Desktop appearance.
    expect(PATH_COLOR_VALUES.purple[0]).toBe("#751ed9");
  });

  it("defines the colors in one place, which neither end's stylesheet repeats", () => {
    for (const text of [css, webCss]) {
      expect(text).not.toMatch(/--cxh-path-color\s*:/u);
      for (const [light, dark] of Object.values(PATH_COLOR_VALUES)) {
        expect(text).not.toContain(light);
        expect(text).not.toContain(dark);
      }
    }
  });

  it("draws the open Thread's tree in the picked color, and otherwise in the guides' text color as before", () => {
    // Desktop reads the picked color in one place: the color of the open Thread's tree.
    const reading = rules.filter(({ body }) => body.includes("--cxh-path-color"));
    expect(reading).toHaveLength(1);
    expect(reading[0]?.body).toContain(
      "--cxh-path: var(--cxh-path-color, var(--color-text-tertiary, color-mix(in srgb, currentColor 60%, transparent)));",
    );
  });

  it("dims the rest of the open Thread's tree by one share of the color, defined once for both ends", () => {
    expect(PATH_DIM_SHARE).toBe(35);
    // The stylesheet both ends put in the document gives the share to the whole document.
    const style = rulesOf(pathColorStyle((color) => `data-path-${color}`, "var(--accent)"));
    expect(style.filter(({ selector }) => selector === ":root")).toEqual([
      { selector: ":root", body: "--cxh-path-dim-share: 35%;" },
    ]);
    // Each end mixes the path color with that share, and writes no share of its own.
    for (const text of [css, webCss]) {
      expect(text).toContain(
        "color-mix(in srgb, var(--cxh-path) var(--cxh-path-dim-share), transparent)",
      );
      expect(text).not.toMatch(/\b35\b/u);
    }
    // Nor does anything else in src.
    const sources = (dir: URL): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? sources(new URL(`${entry.name}/`, dir))
          : [new URL(entry.name, dir).pathname],
      );
    const writing = sources(new URL("../src/", import.meta.url)).filter((file) =>
      /\b35\b/u.test(readFileSync(file, "utf8")),
    );
    expect(writing.map((file) => file.replace(/^.*\/src\//u, "src/"))).toEqual([
      "src/path-color.ts",
    ]);
  });
});
