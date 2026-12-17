/**
 * A feature's colour on the map (decision D487). A feature without its own colour keeps the
 * map's usual green: a light fill and a darker outline. A feature with one is filled and
 * outlined in it; a fence line keeps its level's colour whatever it says.
 */

export const FEATURE_FILL = "#90AE9B";
export const FEATURE_LINE = "#52735E";

/** `#rrggbb` in lower case, the form the API stores. */
function hex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** HSL to `#rrggbb`; hue in degrees, saturation and lightness from 0 to 1. */
export function hslToHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return hex(f(0), f(8), f(4));
}

/** A colour that reads on the light and the dark base map: any hue, saturated and of middle
 * lightness. `random` is there for the tests. */
export function randomFeatureColor(random: () => number = Math.random): string {
  return hslToHex(Math.floor(random() * 360), 0.65, 0.45);
}

/** The map's colour of a feature: its own, else the usual green. */
export function featureColor(color: string | null | undefined): string {
  return color ?? FEATURE_LINE;
}
