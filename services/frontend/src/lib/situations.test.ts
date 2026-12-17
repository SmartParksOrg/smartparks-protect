import { describe, expect, it } from "vitest";

import stored from "./__fixtures__/stored-rules.json";
import {
  formatValue,
  recognise,
  ruleDocument,
  SITUATION_BY_KEY,
  SITUATION_OF_TEMPLATE,
  situationsForFeature,
  stepIndex,
} from "@/lib/situations";

/** Documents as the server stores them, every default written out: the 13 shipped templates
 * and what the feature page makes (written by Python's `RuleDocument`, the fixture's source). */
const templates = stored.templates as Record<string, Record<string, unknown>>;
const featurePage = stored.feature_page as Record<
  string,
  Record<string, unknown>
>;
const FENCE_TYPE = "22222222-2222-4222-8222-222222222222";
const typeIdOf = (key: string) =>
  key === "fence_monitor" ? FENCE_TYPE : undefined;

describe("situations (rules in steps)", () => {
  it("recognise every shipped template as its situation", () => {
    for (const [template, key] of Object.entries(SITUATION_OF_TEMPLATE)) {
      const doc = templates[template];
      const scoped =
        key === "fence_silent"
          ? { ...doc, scope: { entity_type_ids: [FENCE_TYPE] } }
          : doc;
      expect(recognise(scoped, typeIdOf)?.situation.key, template).toBe(key);
    }
  });

  it("read the settings back: distances, speeds, hours, volts", () => {
    expect(recognise(templates.off_road, typeIdOf)?.params.value).toBe(50);
    expect(recognise(templates.no_data, typeIdOf)?.params.value).toBe(12);
    expect(recognise(templates.battery_low, typeIdOf)?.params.value).toBe(3.2);
    expect(recognise(templates.speed_limit, typeIdOf)?.params).toMatchObject({
      value: 40,
      featureType: "zone",
    });
    // a silence rule not for fence monitors is the plain one
    expect(
      recognise(templates.fence_monitor_silent, typeIdOf)?.situation.key,
    ).toBe("no_data");
  });

  it("recognise what the feature page makes, and leave a rule of two conditions alone", () => {
    expect(recognise(featurePage.exit, typeIdOf)).toMatchObject({
      situation: { key: "exit" },
      params: { featureId: "64b0b457-b49f-4bd2-906a-1f0d567ab5f3" },
      who: { entityTypeIds: ["11111111-1111-4111-8111-111111111111"] },
      report: "warn",
    });
    expect(recognise(featurePage.near_area, typeIdOf)?.params).toMatchObject({
      value: 500,
      outsideOnly: true,
    });
    expect(recognise(featurePage.near_point, typeIdOf)?.situation.key).toBe(
      "near",
    );
    expect(recognise(featurePage.away, typeIdOf)?.situation.key).toBe("away");
    expect(recognise(featurePage.off_line, typeIdOf)?.situation.key).toBe(
      "off_road",
    );
    expect(recognise(featurePage.two_conditions, typeIdOf)).toBeNull();
  });

  it("build a document the server takes, keeping an edited rule's own event", () => {
    const doc = ruleDocument(
      SITUATION_BY_KEY.exit,
      { featureId: "f", featureType: null, value: null, outsideOnly: false },
      { entityIds: [], entityTypeIds: ["t"] },
      "alarm",
      { event: { event_type: "MY_EXIT", title: "{entity} out" } },
    );
    expect(doc.conditions).toEqual({
      type: "spatial",
      relation: "exit",
      feature_ids: ["f"],
    });
    expect(doc.scope).toEqual({ entity_type_ids: ["t"] });
    expect(doc.event).toEqual({
      event_type: "MY_EXIT",
      title: "{entity} out",
      severity: "critical",
      create_alert: true,
    });
  });

  it("show values in their unit and step the slider to the nearest", () => {
    expect(formatValue(500, "m")).toBe("500 m");
    expect(formatValue(1500, "m")).toBe("1.5 km");
    expect(formatValue(2000, "kV")).toBe("2 kV");
    expect(formatValue(72, "h")).toBe("3 d");
    expect(formatValue(3.2, "V")).toBe("3.2 V");
    expect(stepIndex([10, 20, 50], 22)).toBe(1);
  });
});

describe("the tiles of a feature", () => {
  it("offer what its shape lends itself to, and leave a fence line to its own page", () => {
    expect(situationsForFeature("zone")).toEqual([
      "exit",
      "enter",
      "near",
      "speed_in_area",
    ]);
    expect(situationsForFeature("site")).toEqual(["near", "away"]);
    expect(situationsForFeature("route")).toEqual(["off_road", "near"]);
    expect(situationsForFeature("fence")).toEqual([]);
  });
});
