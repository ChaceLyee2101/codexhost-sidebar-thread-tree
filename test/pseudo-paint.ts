/**
 * What a stylesheet paints in an element's ::before or ::after, as a browser cascades it.
 *
 * jsdom computes no pseudo-element styles. `usePseudoPaint` puts the stylesheet in the document
 * with every `::before` and `::after` turned into a child element of its own and every
 * `background` into a custom property, so jsdom's own cascade picks the winning background by
 * specificity and order. Turning a pseudo-element into a child adds the same specificity to every
 * rule that draws one, so their order is kept; custom properties a rule sets on a pseudo-element
 * stay on that child, as they stay on the pseudo-element. The `var()`s of the winning background
 * are then filled in from the custom properties the pseudo-element sees, the color picked in the
 * settings and the share of the dimmed color included.
 */

const PROBE = "data-pseudo-probe";
const PAINT = "--probe-paint";

export type Pseudo = "before" | "after";

/** A color or a background, without the spaces browsers and jsdom write differently. */
export function normalized(value: string): string {
  return value
    .replace(/\s+/gu, " ")
    .replace(/\s*([(),/])\s*/gu, "$1")
    .trim();
}

/** The index of the parenthesis that closes the one opened just before `start`. */
function closing(text: string, start: number): number {
  let depth = 1;
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")" && (depth -= 1) === 0) return index;
  }
  return text.length;
}

/** The first comma of `text` outside parentheses, or -1. */
function topLevelComma(text: string): number {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")") depth -= 1;
    else if (text[index] === "," && depth === 0) return index;
  }
  return -1;
}

/**
 * `value` with every `var()` filled in from what `element` sees. One that is not set and has no
 * fallback leaves nothing, where a browser would drop the whole declaration.
 */
function resolve(value: string, element: Element, depth = 0): string {
  if (depth > 16) throw new Error(`var() nests too deep in ${value}`);
  let result = "";
  let rest = value;
  for (let at = rest.indexOf("var("); at >= 0; at = rest.indexOf("var(")) {
    const end = closing(rest, at + 4);
    const inside = rest.slice(at + 4, end);
    const comma = topLevelComma(inside);
    const name = (comma < 0 ? inside : inside.slice(0, comma)).trim();
    const fallback = comma < 0 ? undefined : inside.slice(comma + 1);
    const own = getComputedStyle(element).getPropertyValue(name).trim();
    const filled = own !== "" ? own : (fallback ?? "");
    result += rest.slice(0, at) + resolve(filled, element, depth + 1);
    rest = rest.slice(end + 1);
  }
  return normalized(result + rest);
}

/** The selectors of a selector list: its commas outside parentheses separate them. */
function selectorsOf(list: string): string[] {
  const selectors: string[] = [];
  let rest = list;
  for (let comma = topLevelComma(rest); comma >= 0; comma = topLevelComma(rest)) {
    selectors.push(rest.slice(0, comma));
    rest = rest.slice(comma + 1);
  }
  return [...selectors, rest].map((selector) => selector.trim()).filter(Boolean);
}

/**
 * The stylesheet with its pseudo-elements turned into children and its backgrounds into a custom
 * property. A browser weighs every selector of a list on its own; jsdom weighs a rule by the
 * heaviest selector of its list, so every selector gets a rule of its own.
 */
export function probedStylesheet(css: string): string {
  const rules = css
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/([^{}]+)\{([^{}]*)\}/gu, (_, list: string, body: string) =>
      selectorsOf(list)
        .map((selector) => `${selector} {${body}}`)
        .join("\n"),
    );
  return [
    // A child that no rule paints inherits nothing: its pseudo-element is drawn by no rule.
    `[${PROBE}] { ${PAINT}: none; }`,
    rules
      .replace(/::(before|after)\b/gu, (_, pseudo: string) => ` > [${PROBE}="${pseudo}"]`)
      .replace(/(?<![-\w])background\s*:/gu, `${PAINT}:`),
  ].join("\n");
}

/**
 * Puts `css` in the document, cascaded for its pseudo-elements, until `remove` is called.
 * `paint(element, pseudo)` is the background the browser gives that pseudo-element of `element`,
 * with every `var()` filled in, or `none` when no rule draws it.
 */
export function usePseudoPaint(css: string): {
  paint(element: Element, pseudo: Pseudo): string;
  remove(): void;
} {
  const style = document.createElement("style");
  style.setAttribute("data-pseudo-paint", "");
  style.textContent = probedStylesheet(css);
  document.head.append(style);
  return {
    paint(element, pseudo) {
      const probe = document.createElement("i");
      probe.setAttribute(PROBE, pseudo);
      element.append(probe);
      try {
        return resolve(getComputedStyle(probe).getPropertyValue(PAINT), probe);
      } finally {
        probe.remove();
      }
    },
    remove: () => style.remove(),
  };
}
