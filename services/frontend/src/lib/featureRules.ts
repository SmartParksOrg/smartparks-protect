/**
 * Rules made from a feature's page (Tim, 2026-12-17): the situations a shape lends itself to,
 * each a complete rule document on this one feature, and the rules already naming it. The
 * documents follow the shipped templates (`shared/rules/templates.py`): geofence exit and
 * enter, near a site, off the roads.
 */

export type RuleKind = "exit" | "enter" | "near" | "far";

export interface RuleChoice {
  kind: RuleKind;
  /** A distance in metres to ask for, and its usual value; none for enter and exit. */
  meters: number | null;
  /** Whether the event raises an alert unless the person says otherwise. */
  alert: boolean;
}

const CHOICES: Record<RuleKind, RuleChoice> = {
  exit: { kind: "exit", meters: null, alert: true },
  enter: { kind: "enter", meters: null, alert: false },
  near: { kind: "near", meters: 200, alert: true },
  far: { kind: "far", meters: 50, alert: true },
};

/** What a shape lends itself to: an area is left, entered or approached; a line is left or
 * approached; a point is approached. */
export function choicesFor(geometryType: string): RuleChoice[] {
  if (geometryType === "Polygon" || geometryType === "MultiPolygon")
    return [CHOICES.exit, CHOICES.enter, CHOICES.near];
  if (geometryType === "LineString" || geometryType === "MultiLineString")
    return [CHOICES.far, CHOICES.near];
  return [CHOICES.near];
}

export interface RuleSettings {
  kind: RuleKind;
  featureId: string;
  meters: number | null;
  alert: boolean;
  /** Only entities of this type, or everyone when null. */
  entityTypeId: string | null;
}

/** The rule document for a choice on one feature. */
export function ruleDocument(s: RuleSettings): Record<string, unknown> {
  const scope = s.entityTypeId ? { entity_type_ids: [s.entityTypeId] } : {};
  const ids = [s.featureId];
  const base = { trigger: { kind: "position" }, scope };
  switch (s.kind) {
    case "exit":
      return {
        ...base,
        conditions: { type: "spatial", relation: "exit", feature_ids: ids },
        event: {
          event_type: "GEOFENCE_EXIT",
          severity: "warning",
          title: "{entity} left {feature}",
          create_alert: s.alert,
        },
      };
    case "enter":
      return {
        ...base,
        conditions: { type: "spatial", relation: "enter", feature_ids: ids },
        event: {
          event_type: "GEOFENCE_ENTER",
          severity: "info",
          title: "{entity} entered {feature}",
          create_alert: s.alert,
        },
      };
    case "near":
      return {
        ...base,
        conditions: { type: "near", meters: s.meters ?? 200, feature_ids: ids },
        cooldown_seconds: 3600,
        event: {
          event_type: "PROXIMITY",
          severity: "warning",
          title: "{entity} within {value} m of {feature}",
          create_alert: s.alert,
        },
      };
    case "far":
      return {
        ...base,
        conditions: {
          type: "far",
          meters: s.meters ?? 50,
          feature_ids: ids,
          feature_type: null,
        },
        // one fix beside the line is not leaving it
        for_seconds: 120,
        cooldown_seconds: 1800,
        event: {
          event_type: "OFF_ROUTE",
          severity: "warning",
          title: "{entity} {value} m from {feature}",
          create_alert: s.alert,
        },
      };
  }
}

/** Every condition of a document, through `all`, `any` and `not`. */
function conditionsOf(node: unknown): Record<string, unknown>[] {
  if (!node || typeof node !== "object") return [];
  const n = node as Record<string, unknown>;
  for (const key of ["all", "any"]) {
    if (Array.isArray(n[key]))
      return (n[key] as unknown[]).flatMap(conditionsOf);
  }
  if (n.not) return conditionsOf(n.not);
  return [n];
}

/** Whether a rule names the feature itself (not every feature of its type). */
export function namesFeature(
  document: Record<string, unknown> | undefined,
  featureId: string,
): boolean {
  return conditionsOf(document?.conditions).some(
    (c) => Array.isArray(c.feature_ids) && c.feature_ids.includes(featureId),
  );
}

/** Whether a rule covers every feature of the type, this one among them. */
export function coversType(
  document: Record<string, unknown> | undefined,
  featureType: string,
): boolean {
  return conditionsOf(document?.conditions).some(
    (c) =>
      c.feature_type === featureType &&
      (!Array.isArray(c.feature_ids) || c.feature_ids.length === 0),
  );
}
