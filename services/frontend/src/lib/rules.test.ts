import { describe, expect, it } from "vitest";

import { documentToForm, formToDocument, judgesPositions } from "@/lib/rules";

const SPEEDING = {
  trigger: { kind: "position" },
  conditions: { type: "threshold", metric: "speed_kmh", op: ">", value: 60 },
  cooldown_seconds: 600,
  scope: { entity_type_ids: ["11111111-1111-1111-1111-111111111111"] },
  event: {
    event_type: "SPEED_LIMIT_VIOLATION",
    severity: "warning",
    title: "{entity} at {value} km/h",
    create_alert: true,
  },
};

describe("the rule form's scope by entity type (phase 37)", () => {
  it("round-trips a document scoped to a type", () => {
    const form = documentToForm(SPEEDING);
    expect(form).not.toBeNull();
    expect(form!.entity_type_ids).toEqual([
      "11111111-1111-1111-1111-111111111111",
    ]);
    expect(form!.entity_ids).toEqual([]);
    const doc = formToDocument(form!);
    expect(doc.scope).toEqual({
      entity_type_ids: ["11111111-1111-1111-1111-111111111111"],
    });
    expect(doc.cooldown_seconds).toBe(600);
  });

  it("writes no scope when nothing is chosen and still hands a device scope to JSON", () => {
    const form = documentToForm({ ...SPEEDING, scope: {} });
    expect(formToDocument(form!).scope).toBeUndefined();
    expect(
      documentToForm({ ...SPEEDING, scope: { device_ids: ["x"] } }),
    ).toBeNull();
  });
});

describe("the position check (D489)", () => {
  const exit = {
    trigger: { kind: "position" },
    conditions: { type: "spatial", relation: "exit", feature_type: "zone" },
    event: { event_type: "GEOFENCE_EXIT", title: "{entity} left {feature}" },
  };

  it("takes the defaults when a document names none, and writes none back", () => {
    const form = documentToForm(exit);
    expect(form?.margin_m).toBeNull();
    expect(form?.confirm_fixes).toBe(2);
    expect(formToDocument(form!).position_check).toBeUndefined();
  });

  it("round-trips a fixed margin and one fix, the exact edge", () => {
    const form = documentToForm({
      ...exit,
      position_check: { margin_m: 0, confirm_fixes: 1 },
    });
    expect(form?.margin_m).toBe(0);
    expect(formToDocument(form!).position_check).toEqual({
      margin_m: 0,
      confirm_fixes: 1,
    });
  });

  it("applies to rules on areas and distances only", () => {
    expect(judgesPositions([{ type: "spatial" }])).toBe(true);
    expect(judgesPositions([{ type: "threshold" }, { type: "far" }])).toBe(
      true,
    );
    expect(judgesPositions([{ type: "threshold" }])).toBe(false);
  });
});

describe("near from outside only", () => {
  it("round-trips, and is written only when on", () => {
    const doc = {
      trigger: { kind: "position" },
      conditions: {
        type: "near",
        meters: 500,
        feature_ids: ["f"],
        outside_only: true,
      },
      event: { event_type: "PROXIMITY", title: "{entity} near {feature}" },
    };
    const form = documentToForm(doc);
    expect(form?.conditions[0].outside_only).toBe(true);
    expect(formToDocument(form!).conditions).toEqual(doc.conditions);
    form!.conditions[0].outside_only = false;
    expect(formToDocument(form!).conditions).toEqual({
      type: "near",
      meters: 500,
      feature_ids: ["f"],
    });
  });
});
