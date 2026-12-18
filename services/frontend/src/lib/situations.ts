/**
 * Rules as situations (Tim, 2026-12-17: the rule page was technical; "visual and step by
 * step, keep it simple"). A situation is one of the shipped templates
 * (`shared/rules/templates.py`) seen as what a person wants to know: what it is about, the one
 * value to set and the target to pick, how it builds a rule document, and how it recognises a
 * stored one. A document is recognised when the situation reads its settings and builds the
 * same document again; anything else opens in the technical editor, so saving from the steps
 * never changes what the steps do not show.
 */

type Doc = Record<string, unknown>;

export type SituationKey =
  | "exit"
  | "enter"
  | "near"
  | "away"
  | "off_road"
  | "speed_in_area"
  | "speeding"
  | "not_moving"
  | "battery_low"
  | "no_data"
  | "fence_down"
  | "fence_silent"
  | "trap_closed"
  | "station_no_card";

export type Group = "place" | "movement" | "device" | "infrastructure";

/** What a situation is about on the map: an area, a point, a line, any feature, the roads. */
export type Target = "area" | "point" | "line" | "feature" | "route";

export type Unit = "m" | "kmh" | "V" | "kV" | "h";

export interface ValueSpec {
  unit: Unit;
  /** The values the slider steps through, in the stored unit (volt for kV). */
  steps: number[];
  default: number;
}

export interface Params {
  /** One feature, or null for every feature of `featureType`. */
  featureId: string | null;
  featureType: string | null;
  value: number | null;
  /** A near rule on an area is the approach from outside (`outside_only`). */
  outsideOnly: boolean;
}

export type Report = "note" | "warn" | "alarm";

export interface Situation {
  key: SituationKey;
  group: Group;
  target: Target | null;
  /** The feature type meant when no feature is picked. */
  defaultType: string | null;
  value: ValueSpec | null;
  /** The entity type the rule is usually for (a fence monitor, a trap, a station). */
  scopeTypeKey: string | null;
  /** How it reports unless the person says otherwise. */
  report: Report;
  build: (p: Params) => Doc;
  read: (doc: Doc) => Params | null;
}

const METRES = [
  10, 20, 30, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000,
  3000, 5000, 10000,
];
const KMH = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 120];
const HOURS = [1, 2, 3, 4, 6, 8, 12, 18, 24, 36, 48, 72, 96, 168];
const VOLT = [2.8, 2.9, 3.0, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6];
const FENCE_VOLT = [
  500, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 7000, 8000,
];

const position = { kind: "position" };
const measurement = (metric: string) => ({
  kind: "measurement",
  metric_key: metric,
});
const schedule = (seconds: number) => ({
  kind: "schedule",
  every_seconds: seconds,
});

function targetOf(p: Params, fallbackType: string): Doc {
  return p.featureId
    ? { feature_ids: [p.featureId] }
    : { feature_type: p.featureType ?? fallbackType };
}

function leaf(doc: Doc): Doc | null {
  const c = doc.conditions as Doc | undefined;
  return c && typeof c === "object" && !Array.isArray(c.all) && !c.any && !c.not
    ? c
    : null;
}

function allOf(doc: Doc): Doc[] | null {
  const c = doc.conditions as Doc | undefined;
  return c && Array.isArray(c.all) ? (c.all as Doc[]) : null;
}

/** The one feature a condition names, or its type: null when it names several. */
function readTarget(c: Doc): Pick<Params, "featureId" | "featureType"> | null {
  const ids = (c.feature_ids as string[] | undefined) ?? [];
  if (ids.length > 1) return null;
  return {
    featureId: ids[0] ?? null,
    featureType:
      ids.length === 0
        ? ((c.feature_type as string | undefined) ?? null)
        : null,
  };
}

const NONE: Params = {
  featureId: null,
  featureType: null,
  value: null,
  outsideOnly: false,
};

function spatial(
  relation: "exit" | "enter",
): Pick<Situation, "build" | "read"> {
  return {
    build: (p) => ({
      trigger: position,
      conditions: { type: "spatial", relation, ...targetOf(p, "geofence") },
      event:
        relation === "exit"
          ? { event_type: "GEOFENCE_EXIT", title: "{entity} left {feature}" }
          : {
              event_type: "GEOFENCE_ENTER",
              title: "{entity} entered {feature}",
            },
    }),
    read: (doc) => {
      const c = leaf(doc);
      if (!c || c.type !== "spatial" || c.relation !== relation) return null;
      const target = readTarget(c);
      return target ? { ...NONE, ...target } : null;
    },
  };
}

export const SITUATIONS: Situation[] = [
  {
    key: "exit",
    group: "place",
    target: "area",
    defaultType: "geofence",
    value: null,
    scopeTypeKey: null,
    report: "warn",
    ...spatial("exit"),
  },
  {
    key: "enter",
    group: "place",
    target: "area",
    defaultType: "geofence",
    value: null,
    scopeTypeKey: null,
    report: "note",
    ...spatial("enter"),
  },
  {
    key: "near",
    group: "place",
    target: "feature",
    defaultType: "site",
    value: { unit: "m", steps: METRES, default: 200 },
    scopeTypeKey: null,
    report: "warn",
    build: (p) => ({
      trigger: position,
      conditions: {
        type: "near",
        meters: p.value ?? 200,
        ...targetOf(p, "site"),
        ...(p.outsideOnly ? { outside_only: true } : {}),
      },
      // the approach from outside is one notice; near a point or a line reminds hourly
      ...(p.outsideOnly ? {} : { cooldown_seconds: 3600 }),
      event: {
        event_type: "PROXIMITY",
        title: "{entity} within {value} m of {feature}",
      },
    }),
    read: (doc) => {
      const c = leaf(doc);
      if (
        !c ||
        c.type !== "near" ||
        ((c.entity_ids as unknown[]) ?? []).length > 0
      )
        return null;
      const target = readTarget(c);
      return target
        ? {
            ...target,
            value: Number(c.meters),
            outsideOnly: c.outside_only === true,
          }
        : null;
    },
  },
  {
    key: "away",
    group: "place",
    target: "point",
    defaultType: "site",
    value: { unit: "m", steps: METRES, default: 500 },
    scopeTypeKey: null,
    report: "warn",
    build: (p) => ({
      trigger: position,
      conditions: {
        type: "far",
        meters: p.value ?? 500,
        feature_ids: p.featureId ? [p.featureId] : [],
        feature_type: p.featureId ? null : "site",
      },
      cooldown_seconds: 3600,
      event: {
        event_type: "AWAY_FROM_SITE",
        title: "{entity} {value} m from {feature}",
      },
    }),
    read: (doc) => {
      const c = leaf(doc);
      if (!c || c.type !== "far") return null;
      const target = readTarget(c);
      return target?.featureId
        ? { ...NONE, ...target, value: Number(c.meters) }
        : null;
    },
  },
  {
    key: "off_road",
    group: "place",
    target: "route",
    defaultType: "route",
    value: { unit: "m", steps: METRES, default: 50 },
    scopeTypeKey: null,
    report: "warn",
    build: (p) => ({
      trigger: position,
      conditions: {
        type: "far",
        meters: p.value ?? 50,
        ...(p.featureId
          ? { feature_ids: [p.featureId], feature_type: null }
          : { feature_type: p.featureType ?? "route" }),
      },
      // one fix beside the road is not leaving it
      for_seconds: 120,
      cooldown_seconds: 1800,
      event: {
        event_type: "OFF_ROAD",
        title: "{entity} {value} m from the nearest road",
      },
    }),
    read: (doc) => {
      const c = leaf(doc);
      if (!c || c.type !== "far") return null;
      const target = readTarget(c);
      return target ? { ...NONE, ...target, value: Number(c.meters) } : null;
    },
  },
  {
    key: "speed_in_area",
    group: "place",
    target: "area",
    defaultType: "zone",
    value: { unit: "kmh", steps: KMH, default: 40 },
    scopeTypeKey: null,
    report: "warn",
    build: (p) => ({
      trigger: position,
      conditions: {
        all: [
          {
            type: "threshold",
            metric: "speed_kmh",
            op: ">",
            value: p.value ?? 40,
          },
          { type: "spatial", relation: "inside", ...targetOf(p, "zone") },
        ],
      },
      for_seconds: 30,
      cooldown_seconds: 600,
      event: {
        event_type: "SPEED_LIMIT_VIOLATION",
        title: "{entity} at {value} km/h inside {feature}",
      },
    }),
    read: (doc) => {
      const parts = allOf(doc);
      if (!parts || parts.length !== 2) return null;
      const [speed, area] = parts;
      if (speed.type !== "threshold" || area.type !== "spatial") return null;
      const target = readTarget(area);
      return target ? { ...NONE, ...target, value: Number(speed.value) } : null;
    },
  },
  {
    key: "speeding",
    group: "movement",
    target: null,
    defaultType: null,
    value: { unit: "kmh", steps: KMH, default: 60 },
    scopeTypeKey: null,
    report: "warn",
    build: (p) => ({
      trigger: position,
      conditions: {
        type: "threshold",
        metric: "speed_kmh",
        op: ">",
        value: p.value ?? 60,
      },
      cooldown_seconds: 600,
      event: {
        event_type: "SPEED_LIMIT_VIOLATION",
        title: "{entity} at {value} km/h",
      },
    }),
    read: (doc) => {
      const c = leaf(doc);
      return c && c.type === "threshold" && c.metric === "speed_kmh"
        ? { ...NONE, value: Number(c.value) }
        : null;
    },
  },
  {
    key: "not_moving",
    group: "movement",
    target: null,
    defaultType: null,
    value: { unit: "h", steps: HOURS, default: 12 },
    scopeTypeKey: null,
    report: "alarm",
    build: (p) => {
      const seconds = (p.value ?? 12) * 3600;
      return {
        trigger: schedule(3600),
        conditions: {
          all: [
            {
              type: "window",
              metric: "activity",
              aggregate: "max",
              seconds,
              op: "<",
              value: 1,
            },
            {
              type: "window",
              metric: "activity",
              aggregate: "count",
              seconds,
              op: ">=",
              value: 3,
            },
            {
              type: "threshold",
              metric: "battery_voltage",
              op: ">",
              value: 3.2,
            },
          ],
        },
        cooldown_seconds: seconds,
        event: {
          event_type: "POSSIBLE_IMMOBILITY",
          title: "{entity} has not moved for a while",
        },
      };
    },
    read: (doc) => {
      const parts = allOf(doc);
      const first = parts?.[0];
      return parts?.length === 3 &&
        first?.type === "window" &&
        first.metric === "activity"
        ? { ...NONE, value: Number(first.seconds) / 3600 }
        : null;
    },
  },
  {
    key: "battery_low",
    group: "device",
    target: null,
    defaultType: null,
    value: { unit: "V", steps: VOLT, default: 3.2 },
    scopeTypeKey: null,
    report: "warn",
    build: (p) => ({
      trigger: measurement("battery_voltage"),
      conditions: {
        type: "threshold",
        metric: "battery_voltage",
        op: "<",
        value: p.value ?? 3.2,
      },
      cooldown_seconds: 86400,
      event: {
        event_type: "BATTERY_LOW",
        title: "{entity} battery at {value} V",
      },
    }),
    read: (doc) => {
      const c = leaf(doc);
      return c && c.type === "threshold" && c.metric === "battery_voltage"
        ? { ...NONE, value: Number(c.value) }
        : null;
    },
  },
  {
    key: "no_data",
    group: "device",
    target: null,
    defaultType: null,
    value: { unit: "h", steps: HOURS, default: 12 },
    scopeTypeKey: null,
    report: "warn",
    ...silence("NO_DATA", 12),
  },
  {
    key: "fence_down",
    group: "infrastructure",
    target: null,
    defaultType: null,
    value: { unit: "kV", steps: FENCE_VOLT, default: 2000 },
    scopeTypeKey: "fence_monitor",
    report: "alarm",
    build: (p) => ({
      trigger: measurement("fence_voltage"),
      conditions: {
        type: "threshold",
        metric: "fence_voltage",
        op: "<",
        value: p.value ?? 2000,
      },
      cooldown_seconds: 86400,
      event: {
        event_type: "FENCE_DOWN",
        title: "{entity} reads {value} V on the fence",
      },
    }),
    read: (doc) => {
      const c = leaf(doc);
      return c && c.type === "threshold" && c.metric === "fence_voltage"
        ? { ...NONE, value: Number(c.value) }
        : null;
    },
  },
  {
    key: "fence_silent",
    group: "infrastructure",
    target: null,
    defaultType: null,
    value: { unit: "h", steps: HOURS, default: 6 },
    scopeTypeKey: "fence_monitor",
    report: "warn",
    ...silence("FENCE_MONITOR_SILENT", 6),
  },
  {
    key: "trap_closed",
    group: "infrastructure",
    target: null,
    defaultType: null,
    value: null,
    scopeTypeKey: "trap",
    report: "alarm",
    ...flag("trap_triggered", ">=", "TRAP_SHUT", "{entity} is shut"),
  },
  {
    key: "station_no_card",
    group: "infrastructure",
    target: null,
    defaultType: null,
    value: null,
    scopeTypeKey: "offload_station",
    report: "alarm",
    ...flag(
      "lp0_sd_card_ok",
      "<",
      "OFFLOAD_STATION_NO_CARD",
      "{entity} has no usable SD card",
    ),
  },
];

function silence(
  eventType: string,
  hours: number,
): Pick<Situation, "build" | "read"> {
  return {
    build: (p) => ({
      trigger: schedule(300),
      conditions: { type: "no_data", for_seconds: (p.value ?? hours) * 3600 },
      cooldown_seconds: 86400,
      event: {
        event_type: eventType,
        title: "{entity} has not reported for a while",
      },
    }),
    read: (doc) => {
      const c = leaf(doc);
      return c && c.type === "no_data"
        ? { ...NONE, value: Number(c.for_seconds) / 3600 }
        : null;
    },
  };
}

function flag(
  metric: string,
  op: string,
  eventType: string,
  title: string,
): Pick<Situation, "build" | "read"> {
  return {
    build: () => ({
      trigger: measurement(metric),
      conditions: { type: "threshold", metric, op, value: 1 },
      cooldown_seconds: 86400,
      event: { event_type: eventType, title },
    }),
    read: (doc) => {
      const c = leaf(doc);
      return c && c.type === "threshold" && c.metric === metric
        ? { ...NONE }
        : null;
    },
  };
}

export const SITUATION_BY_KEY = Object.fromEntries(
  SITUATIONS.map((s) => [s.key, s]),
) as Record<SituationKey, Situation>;

/** The shipped template a link names (`?new=` from the map) as a situation. */
export const SITUATION_OF_TEMPLATE: Record<string, SituationKey> = {
  geofence_exit: "exit",
  geofence_enter: "enter",
  near_site: "near",
  off_road: "off_road",
  speed_limit: "speed_in_area",
  speeding: "speeding",
  possible_immobility: "not_moving",
  battery_low: "battery_low",
  no_data: "no_data",
  fence_down: "fence_down",
  fence_monitor_silent: "fence_silent",
  trap_closed: "trap_closed",
  offload_station_no_card: "station_no_card",
};

export interface Who {
  entityIds: string[];
  entityTypeIds: string[];
}

const REPORTS: Record<Report, { severity: string; create_alert: boolean }> = {
  note: { severity: "info", create_alert: false },
  warn: { severity: "warning", create_alert: true },
  alarm: { severity: "critical", create_alert: true },
};

/** How a stored event reports, as one of the three choices. */
export function reportOf(event: Doc | undefined): Report {
  if (!event || event.create_alert === false) return "note";
  return event.severity === "critical" ? "alarm" : "warn";
}

/** The whole document: the situation's, who it is for, how it reports. An edited rule keeps
 * its own event type and title, and its position check. */
export function ruleDocument(
  situation: Situation,
  params: Params,
  who: Who,
  report: Report,
  original?: Doc,
): Doc {
  const built = situation.build(params);
  const scope: Doc = {};
  if (who.entityIds.length) scope.entity_ids = who.entityIds;
  if (who.entityTypeIds.length) scope.entity_type_ids = who.entityTypeIds;
  const own = (original?.event ?? {}) as Doc;
  const event = {
    ...(built.event as Doc),
    ...(own.event_type ? { event_type: own.event_type, title: own.title } : {}),
    ...(own.description ? { description: own.description } : {}),
    ...REPORTS[report],
  };
  return {
    ...built,
    ...(Object.keys(scope).length ? { scope } : {}),
    ...(original?.position_check
      ? { position_check: original.position_check }
      : {}),
    event,
  };
}

/** A document without what does not change its meaning: empty values, zero durations, the
 * schema version, the event (the steps keep it) and the position check (kept as it is). */
export function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    const doc = value as Doc;
    for (const [k, v] of Object.entries(doc)) {
      if (["schema_version", "event", "position_check"].includes(k)) continue;
      // the server stores a trigger's interval whatever its kind; it means something only on
      // a schedule
      if (k === "every_seconds" && "kind" in doc && doc.kind !== "schedule")
        continue;
      if ((k === "for_seconds" || k === "cooldown_seconds") && v === 0)
        continue;
      if (k === "outside_only" && v === false) continue;
      const n = normalize(v);
      if (n === null || n === undefined) continue;
      if (Array.isArray(n) && n.length === 0) continue;
      if (
        n &&
        typeof n === "object" &&
        !Array.isArray(n) &&
        Object.keys(n).length === 0
      )
        continue;
      out[k] = n;
    }
    return Object.fromEntries(
      Object.entries(out).sort(([a], [b]) => a.localeCompare(b)),
    );
  }
  return value;
}

export interface Recognised {
  situation: Situation;
  params: Params;
  who: Who;
  report: Report;
}

/** The situation a stored document is, with its settings, or null when the steps cannot show
 * it whole (several conditions of its own, a device scope, settings no step has).
 * `typeIdOf(key)` names an entity type, so a silence rule on fence monitors is the fence's. */
export function recognise(
  doc: Doc,
  typeIdOf: (key: string) => string | undefined,
): Recognised | null {
  const scope = (doc.scope ?? {}) as Doc;
  if (((scope.device_ids as unknown[]) ?? []).length > 0) return null;
  const who: Who = {
    entityIds: ((scope.entity_ids as string[]) ?? []).map(String),
    entityTypeIds: ((scope.entity_type_ids as string[]) ?? []).map(String),
  };
  const report = reportOf(doc.event as Doc | undefined);
  const target = JSON.stringify(normalize(doc));
  // the fence's silence first when the rule is for fence monitors, else the plain silence
  const fence = typeIdOf("fence_monitor");
  const order = [...SITUATIONS].sort((a, b) => {
    const forFence = fence !== undefined && who.entityTypeIds.includes(fence);
    const rank = (s: Situation) =>
      s.key === "fence_silent" ? (forFence ? 0 : 2) : 1;
    return rank(a) - rank(b);
  });
  for (const situation of order) {
    const params = situation.read(doc);
    if (!params) continue;
    const rebuilt = ruleDocument(situation, params, who, report, doc);
    if (JSON.stringify(normalize(rebuilt)) === target)
      return { situation, params, who, report };
  }
  return null;
}

/** A value with its unit, as the steps and the sentence show it. */
export function formatValue(value: number, unit: Unit): string {
  switch (unit) {
    case "m":
      return value >= 1000
        ? `${Number((value / 1000).toFixed(1))} km`
        : `${value} m`;
    case "kmh":
      return `${value} km/h`;
    case "V":
      return `${value.toFixed(1)} V`;
    case "kV":
      return `${Number((value / 1000).toFixed(1))} kV`;
    case "h":
      return value >= 48 && value % 24 === 0 ? `${value / 24} d` : `${value} h`;
  }
}

/** The slider's step for a value: the nearest one. */
export function stepIndex(steps: number[], value: number): number {
  let best = 0;
  steps.forEach((step, i) => {
    if (Math.abs(step - value) < Math.abs(steps[best] - value)) best = i;
  });
  return best;
}

/** The situations a feature lends itself to, as tiles on its own page: an area is left,
 * entered, approached or driven too fast in; a point is approached or gone away from; a road
 * is left or approached. A fence line's rules are on its own page. */
export function situationsForFeature(featureType: string): SituationKey[] {
  if (featureType === "zone" || featureType === "geofence")
    return ["exit", "enter", "near", "speed_in_area"];
  if (featureType === "site") return ["near", "away"];
  if (featureType === "route") return ["off_road", "near"];
  return [];
}

/** A fence line's own situations, on its page: its monitors read it down or fall silent,
 * and an animal comes near the line. */
export const FENCE_SITUATIONS: SituationKey[] = [
  "fence_down",
  "fence_silent",
  "near",
];
