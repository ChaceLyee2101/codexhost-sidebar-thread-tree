/**
 * The color the tree of the open Thread is drawn in, picked in the extension's settings: at full
 * strength along the way from the tree's root to the open Thread and below it, dimmed in the rest
 * of the tree. Desktop and Web read the same setting and draw the same colors, all defined here:
 * each end puts the stylesheet `pathColorStyle` writes in its document, and marks the document
 * with the color picked.
 */

/** The setting, declared in manifest.json's `settingsSchema`, that picks the color. */
export const PATH_COLOR_SETTING = "pathColor";

/**
 * The colors the settings offer, in their order. `neutral`, the default, is the guides' own text
 * color and needs no mark; `accent` is the theme's accent color on each end.
 */
export const PATH_COLORS = [
  "neutral",
  "accent",
  "purple",
  "blue",
  "cyan",
  "green",
  "amber",
  "rose",
] as const;
export type PathColor = (typeof PATH_COLORS)[number];
/** A color drawn under a mark on the document. */
export type MarkedPathColor = Exclude<PathColor, "neutral">;

/**
 * The colors that are not the theme's, each for light themes and for dark ones. The light purple
 * is the purple of the owner's Desktop appearance; the others are the matching shades of a common
 * palette, a lighter one on dark backgrounds.
 */
export const PATH_COLOR_VALUES = {
  purple: ["#751ed9", "#b377f8"],
  blue: ["#2563eb", "#60a5fa"],
  cyan: ["#0e7490", "#22d3ee"],
  green: ["#15803d", "#4ade80"],
  amber: ["#b45309", "#fbbf24"],
  rose: ["#e11d48", "#fb7185"],
} as const satisfies Record<
  Exclude<MarkedPathColor, "accent">,
  readonly [light: string, dark: string]
>;

/**
 * How much of the color the rest of the open Thread's tree is drawn with, in percent: the color
 * mixed with transparent at this share, darker on dark themes and lighter on light ones.
 */
export const PATH_DIM_SHARE = 35;

/** The color the settings pick; the default for anything this version does not know. */
export function pathColorOf(values: unknown): PathColor {
  const value =
    typeof values === "object" && values !== null
      ? (values as Record<string, unknown>)[PATH_COLOR_SETTING]
      : undefined;
  return PATH_COLORS.find((color) => color === value) ?? "neutral";
}

/**
 * The stylesheet that gives the open Thread's tree its color: on an element with the attribute
 * `attribute` names for a color, `--cxh-path-color` takes that color, `accent` for the theme's
 * accent. The browser picks the light or the dark value through `light-dark()`, by the color
 * scheme where the color is drawn. The whole document gets `--cxh-path-dim-share`, the share of
 * the color the rest of the tree is drawn with.
 */
export function pathColorStyle(
  attribute: (color: MarkedPathColor) => string,
  accent: string,
): string {
  return [
    `:root {\n  --cxh-path-dim-share: ${String(PATH_DIM_SHARE)}%;\n}\n`,
    ...PATH_COLORS.flatMap((color) => {
      if (color === "neutral") return [];
      const value =
        color === "accent"
          ? accent
          : `light-dark(${PATH_COLOR_VALUES[color][0]}, ${PATH_COLOR_VALUES[color][1]})`;
      return [`[${attribute(color)}] {\n  --cxh-path-color: ${value};\n}\n`];
    }),
  ].join("\n");
}
