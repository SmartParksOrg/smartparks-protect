import { describe, expect, it } from "vitest";

import { circlesOf, coversType, namesFeature } from "@/lib/featureRules";

const ID = "64b0b457-b49f-4bd2-906a-1f0d567ab5f3";

describe("the rules of a feature", () => {
  it("finds the rules naming the feature, and those covering its whole type", () => {
    const mine = {
      conditions: {
        all: [{ type: "threshold" }, { type: "spatial", feature_ids: [ID] }],
      },
    };
    const allZones = {
      conditions: { type: "spatial", relation: "exit", feature_type: "zone" },
    };
    const other = { conditions: { type: "near", feature_ids: ["x"] } };
    expect(namesFeature(mine, ID)).toBe(true);
    expect(namesFeature(allZones, ID)).toBe(false);
    expect(namesFeature(other, ID)).toBe(false);
    expect(coversType(allZones, "zone")).toBe(true);
    expect(coversType(mine, "zone")).toBe(false);
  });

  it("draws a distance for every near or far rule naming it", () => {
    const rules = [
      {
        enabled: true,
        document: {
          conditions: { type: "near", meters: 200, feature_ids: [ID] },
        },
      },
      {
        enabled: false,
        document: {
          conditions: { type: "far", meters: 500, feature_ids: [ID] },
        },
      },
      {
        enabled: true,
        document: {
          conditions: { type: "near", meters: 50, feature_type: "site" },
        },
      },
    ];
    expect(circlesOf(rules, ID)).toEqual([
      { meters: 200, enabled: true },
      { meters: 500, enabled: false },
    ]);
  });
});
