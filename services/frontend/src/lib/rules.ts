/** Helpers for the rule builder and the event screens: constants that mirror the backend
 * schema (`shared/rules/schema.py`), the flat form model and its conversion to a document. */

export type Scope = string; // a project id, or "server" for system events and server-level targets

export const scopeBase = (scope: Scope) =>
  scope === "server" ? "/api/v1/admin" : `/api/v1/projects/${scope}`;

export const SEVERITIES = ["info", "warning", "critical"] as const;
export const OPERATORS = ["<", "<=", ">", ">=", "==", "!="] as const;
export const TRIGGER_KINDS = [
  {
    value: "position",
    label: "Position",
    hint: t("Every new position of a subject"),
  },
  {
    value: "measurement",
    label: "Measurement",
    hint: t("Every new value of a metric"),
  },
  {
    value: "state",
    label: t("Device state"),
    hint: t("Numeric entries of a device state change"),
  },
  {
    value: "schedule",
    label: "Schedule",
    hint: t("Checked on a timer, for no-data and window rules"),
  },
] as const;
export const CONDITION_TYPES = [
  { value: "threshold", label: "Threshold" },
  { value: "spatial", label: t("Geofence or area") },
  { value: "near", label: t("Near a feature or entity") },
  { value: "far", label: t("Far from every feature") },
  { value: "no_data", label: t("No data") },
  { value: "window", label: t("Window aggregate") },
] as const;
export const RELATIONS = ["enter", "exit", "inside", "outside"] as const;
export const FEATURE_TYPES = [
  "geofence",
  "zone",
  "site",
  "route",
  "fence",
] as const;
export const AGGREGATES = ["avg", "min", "max", "sum", "count"] as const;
export const DERIVED_METRICS = [
  "speed_kmh",
  "speed_mps",
  "altitude_m",
] as const;

export interface FormCondition {
  type: string;
  metric: string;
  op: string;
  value: number;
  relation: string;
  feature_type: string;
  feature_ids: string[];
  for_seconds: number;
  aggregate: string;
  seconds: number;
  /** The proximity condition (decision D140): within this many metres of the features or the entities. */
  meters: number;
  entity_ids: string[];
  /** Near an area from outside only: the approach, not living in it (Tim, 2026-12-17). */
  outside_only: boolean;
}

export interface RuleFormValues {
  trigger_kind: string;
  metric_key: string;
  every_seconds: number;
  entity_ids: string[];
  /** The scope by entity type (phase 37): a type takes its sub-types on the server. */
  entity_type_ids: string[];
  conditions: FormCondition[];
  for_seconds: number;
  cooldown_seconds: number;
  event_type: string;
  severity: string;
  title: string;
  description: string;
  create_alert: boolean;
  /** How sure a position must be (decision D489): a fixed margin in metres, or null for each
   * fix's own accuracy; the margin for a fix without one; sure fixes before a change counts. */
  margin_m: number | null;
  fallback_margin_m: number;
  confirm_fixes: number;
}

/** The position check of a rule that names none (decision D489). */
export const POSITION_CHECK = {
  margin_m: null,
  fallback_margin_m: 25,
  confirm_fixes: 2,
} as const;

/** Whether a rule judges positions against features or distances, so the check applies. */
export function judgesPositions(conditions: { type: string }[]): boolean {
  return conditions.some((c) => ["spatial", "near", "far"].includes(c.type));
}

export const emptyCondition = (type = "threshold"): FormCondition => ({
  type,
  metric: "battery_voltage",
  op: "<",
  value: 3.2,
  relation: "exit",
  feature_type: "geofence",
  feature_ids: [],
  for_seconds: 43200,
  aggregate: "avg",
  seconds: 21600,
  meters: 200,
  entity_ids: [],
  outside_only: false,
});

export const defaultForm = (): RuleFormValues => ({
  trigger_kind: "measurement",
  metric_key: "battery_voltage",
  every_seconds: 300,
  entity_ids: [],
  entity_type_ids: [],
  conditions: [emptyCondition()],
  for_seconds: 0,
  cooldown_seconds: 0,
  event_type: "BATTERY_LOW",
  severity: "warning",
  title: "{entity} battery at {value} V",
  description: "",
  create_alert: true,
  ...POSITION_CHECK,
});

type Doc = Record<string, unknown>;

function leafToForm(leaf: Doc): FormCondition | null {
  const base = emptyCondition(String(leaf.type));
  switch (leaf.type) {
    case "threshold":
      return {
        ...base,
        metric: String(leaf.metric),
        op: String(leaf.op),
        value: Number(leaf.value),
      };
    case "spatial":
      return {
        ...base,
        relation: String(leaf.relation),
        feature_type: String(leaf.feature_type ?? ""),
        feature_ids: (leaf.feature_ids as string[] | undefined) ?? [],
      };
    case "near":
      return {
        ...base,
        meters: Number(leaf.meters),
        feature_type: String(leaf.feature_type ?? ""),
        feature_ids: (leaf.feature_ids as string[] | undefined) ?? [],
        entity_ids: (leaf.entity_ids as string[] | undefined) ?? [],
        outside_only: Boolean(leaf.outside_only),
      };
    case "far":
      return {
        ...base,
        meters: Number(leaf.meters),
        feature_type: String(leaf.feature_type ?? ""),
        feature_ids: (leaf.feature_ids as string[] | undefined) ?? [],
      };
    case "no_data":
      return { ...base, for_seconds: Number(leaf.for_seconds) };
    case "window":
      return {
        ...base,
        metric: String(leaf.metric),
        aggregate: String(leaf.aggregate),
        seconds: Number(leaf.seconds),
        op: String(leaf.op),
        value: Number(leaf.value),
      };
    default:
      return null;
  }
}

/** A document the form can show: one leaf, or an `all` of leaves. Anything else returns null
 * and the editor falls back to JSON. */
export function documentToForm(doc: Doc): RuleFormValues | null {
  const trigger = (doc.trigger ?? {}) as Doc;
  const scope = (doc.scope ?? {}) as Doc;
  const event = (doc.event ?? {}) as Doc;
  const check = (doc.position_check ?? {}) as Doc;
  const conditions = doc.conditions as Doc;
  const leaves = Array.isArray(conditions?.all)
    ? (conditions.all as Doc[])
    : [conditions];
  const formConditions: FormCondition[] = [];
  for (const leaf of leaves) {
    const converted =
      leaf && typeof leaf === "object" ? leafToForm(leaf) : null;
    if (!converted) return null;
    formConditions.push(converted);
  }
  if ((scope.device_ids as unknown[] | undefined)?.length) return null;
  return {
    trigger_kind: String(trigger.kind ?? "measurement"),
    metric_key: String(trigger.metric_key ?? ""),
    every_seconds: Number(trigger.every_seconds ?? 300),
    entity_ids: ((scope.entity_ids as string[] | undefined) ?? []).map(String),
    entity_type_ids: (
      (scope.entity_type_ids as string[] | undefined) ?? []
    ).map(String),
    conditions: formConditions,
    for_seconds: Number(doc.for_seconds ?? 0),
    cooldown_seconds: Number(doc.cooldown_seconds ?? 0),
    event_type: String(event.event_type ?? ""),
    severity: String(event.severity ?? "warning"),
    title: String(event.title ?? ""),
    description: String(event.description ?? ""),
    create_alert: Boolean(event.create_alert ?? true),
    margin_m:
      check.margin_m === undefined || check.margin_m === null
        ? null
        : Number(check.margin_m),
    fallback_margin_m: Number(
      check.fallback_margin_m ?? POSITION_CHECK.fallback_margin_m,
    ),
    confirm_fixes: Number(check.confirm_fixes ?? POSITION_CHECK.confirm_fixes),
  };
}

function formLeaf(c: FormCondition): Doc {
  switch (c.type) {
    case "threshold":
      return { type: "threshold", metric: c.metric, op: c.op, value: c.value };
    case "spatial":
      return c.feature_ids.length > 0
        ? { type: "spatial", relation: c.relation, feature_ids: c.feature_ids }
        : {
            type: "spatial",
            relation: c.relation,
            feature_type: c.feature_type,
          };
    case "near": {
      const leaf: Doc = { type: "near", meters: c.meters };
      if (c.feature_ids.length > 0) leaf.feature_ids = c.feature_ids;
      else if (c.feature_type) leaf.feature_type = c.feature_type;
      if (c.entity_ids.length > 0) leaf.entity_ids = c.entity_ids;
      if (c.outside_only) leaf.outside_only = true;
      return leaf;
    }
    case "far": {
      const leaf: Doc = { type: "far", meters: c.meters };
      if (c.feature_ids.length > 0) leaf.feature_ids = c.feature_ids;
      else leaf.feature_type = c.feature_type || "route";
      return leaf;
    }
    case "no_data":
      return { type: "no_data", for_seconds: c.for_seconds };
    case "window":
      return {
        type: "window",
        metric: c.metric,
        aggregate: c.aggregate,
        seconds: c.seconds,
        op: c.op,
        value: c.value,
      };
    default:
      return { type: c.type };
  }
}

export function formToDocument(v: RuleFormValues): Doc {
  const trigger: Doc = { kind: v.trigger_kind };
  if (v.trigger_kind === "measurement" && v.metric_key)
    trigger.metric_key = v.metric_key;
  if (v.trigger_kind === "schedule") trigger.every_seconds = v.every_seconds;
  const leaves = v.conditions.map(formLeaf);
  const event: Doc = {
    event_type: v.event_type,
    severity: v.severity,
    title: v.title,
    create_alert: v.create_alert,
  };
  if (v.description.trim()) event.description = v.description.trim();
  const doc: Doc = {
    trigger,
    conditions: leaves.length === 1 ? leaves[0] : { all: leaves },
    event,
  };
  const scope: Doc = {};
  if (v.entity_ids.length > 0) scope.entity_ids = v.entity_ids;
  if (v.entity_type_ids.length > 0) scope.entity_type_ids = v.entity_type_ids;
  if (Object.keys(scope).length > 0) doc.scope = scope;
  if (v.for_seconds > 0) doc.for_seconds = v.for_seconds;
  if (v.cooldown_seconds > 0) doc.cooldown_seconds = v.cooldown_seconds;
  // only what differs from the defaults, so a rule follows them unless it says otherwise
  const check: Doc = {};
  if (v.margin_m !== null) check.margin_m = v.margin_m;
  if (v.fallback_margin_m !== POSITION_CHECK.fallback_margin_m)
    check.fallback_margin_m = v.fallback_margin_m;
  if (v.confirm_fixes !== POSITION_CHECK.confirm_fixes)
    check.confirm_fixes = v.confirm_fixes;
  if (Object.keys(check).length > 0) doc.position_check = check;
  return doc;
}

export function describeDocument(doc: Doc): string {
  const trigger = (doc.trigger ?? {}) as Doc;
  const conditions = doc.conditions as Doc;
  const leaves = Array.isArray(conditions?.all)
    ? (conditions.all as Doc[])
    : Array.isArray(conditions?.any)
      ? (conditions.any as Doc[])
      : [conditions];
  const parts = leaves.map((l) => {
    switch (l?.type) {
      case "threshold":
        return `${String(l.metric)} ${String(l.op)} ${String(l.value)}`;
      case "spatial":
        return `${String(l.relation)} ${String(l.feature_type ?? "selected features")}`;
      case "near":
        return `within ${String(l.meters)} m of ${l.feature_type ? `any ${String(l.feature_type)}` : (l.feature_ids as unknown[] | undefined)?.length ? "selected features" : ""}${(l.entity_ids as unknown[] | undefined)?.length ? `${l.feature_type || (l.feature_ids as unknown[] | undefined)?.length ? " or " : ""}selected entities` : ""}`;
      case "far":
        return `farther than ${String(l.meters)} m from ${l.feature_type ? `every ${String(l.feature_type)}` : "the selected features"}`;
      case "no_data":
        return `no data for ${Math.round(Number(l.for_seconds) / 3600)} h`;
      case "window":
        return `${String(l.aggregate)}(${String(l.metric)}, ${Math.round(Number(l.seconds) / 3600)} h) ${String(l.op)} ${String(l.value)}`;
      default:
        return String(l?.type ?? "?");
    }
  });
  return `on ${String(trigger.kind)}${trigger.metric_key ? ` of ${String(trigger.metric_key)}` : ""}: ${parts.join(Array.isArray(conditions?.any) ? " or " : " and ")}`;
}

/** Marker icon for an event type, same mapping as the API's map layer. */
const EVENT_ICONS: Record<string, string> = {
  GEOFENCE_ENTER: "event.geofence_enter",
  GEOFENCE_EXIT: "event.geofence_exit",
  NO_DATA: "event.device_offline",
  SPECIES_DETECTION: "event.detection",
  SPEED_LIMIT_VIOLATION: "event.speeding",
  OFF_ROAD: "event.road_status",
  BATTERY_LOW: "event.low_battery",
  POSSIBLE_IMMOBILITY: "event.immobility",
  PROXIMITY: "event.proximity",
  FENCE_STATUS: "event.fence_breakage",
  FENCE_DOWN: "event.fence_breakage",
  FENCE_MONITOR_SILENT: "event.device_offline",
  TRAP_CLOSED: "event.trap",
  TRAP_OPENED: "event.trap",
  TRAP_SHUT: "event.trap",
  position_outlier: "event.unknown",
  position_jump_confirmed: "event.migration",
};

export function eventIcon(eventType: string): string {
  if (eventType.startsWith("GEOFENCE"))
    return EVENT_ICONS[eventType] ?? "event.geofence";
  if (eventType.startsWith("SYSTEM_")) return "event.device_offline";
  return EVENT_ICONS[eventType] ?? "event.alert";
}

export const hoursLabel = (seconds: number) =>
  seconds % 3600 === 0
    ? `${seconds / 3600} h`
    : seconds % 60 === 0
      ? `${seconds / 60} min`
      : `${seconds} s`;
import { t } from "@/lib/i18nMark";
