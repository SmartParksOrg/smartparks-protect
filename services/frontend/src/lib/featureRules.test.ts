import { describe, expect, it } from "vitest";

import {
  choicesFor,
  coversType,
  namesFeature,
  ruleDocument,
} from "@/lib/featureRules";

const ID = "64b0b457-b49f-4bd2-906a-1f0d567ab5f3";

describe("rules from a feature's page", () => {
  it("offers what a shape lends itself to", () => {
    expect(choicesFor("Polygon").map((c) => c.kind)).toEqual([
      "exit",
      "enter",
      "near",
    ]);
    expect(choicesFor("LineString").map((c) => c.kind)).toEqual([
      "far",
      "near",
    ]);
    expect(choicesFor("Point").map((c) => c.kind)).toEqual(["near"]);
  });

  it("writes a document on this one feature, scoped when a type is chosen", () => {
    const exit = ruleDocument({
      kind: "exit",
      featureId: ID,
      meters: null,
      alert: true,
      entityTypeId: "t1",
    });
    expect(exit.conditions).toEqual({
      type: "spatial",
      relation: "exit",
      feature_ids: [ID],
    });
    expect(exit.scope).toEqual({ entity_type_ids: ["t1"] });
    expect((exit.event as { create_alert: boolean }).create_alert).toBe(true);

    const near = ruleDocument({
      kind: "near",
      featureId: ID,
      meters: 350,
      alert: false,
      entityTypeId: null,
    });
    expect(near.conditions).toEqual({
      type: "near",
      meters: 350,
      feature_ids: [ID],
    });
    expect(near.scope).toEqual({});

    const far = ruleDocument({
      kind: "far",
      featureId: ID,
      meters: 80,
      alert: true,
      entityTypeId: null,
    });
    expect(far.conditions).toEqual({
      type: "far",
      meters: 80,
      feature_ids: [ID],
      feature_type: null,
    });
    expect(far.for_seconds).toBe(120);
  });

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
});
