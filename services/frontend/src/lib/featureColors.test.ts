import { describe, expect, it } from "vitest";

import {
  FEATURE_LINE,
  featureColor,
  hslToHex,
  randomFeatureColor,
} from "@/lib/featureColors";

describe("feature colours (D487)", () => {
  it("turns HSL into the #rrggbb the API stores", () => {
    expect(hslToHex(0, 1, 0.5)).toBe("#ff0000");
    expect(hslToHex(120, 1, 0.25)).toBe("#008000");
    expect(hslToHex(240, 1, 0.5)).toBe("#0000ff");
  });

  it("gives a random colour of any hue, in the stored form", () => {
    expect(randomFeatureColor(() => 0)).toBe(hslToHex(0, 0.65, 0.45));
    expect(randomFeatureColor(() => 0.5)).toBe(hslToHex(180, 0.65, 0.45));
    expect(randomFeatureColor()).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("falls back to the usual green", () => {
    expect(featureColor(null)).toBe(FEATURE_LINE);
    expect(featureColor("#c0392b")).toBe("#c0392b");
  });
});
