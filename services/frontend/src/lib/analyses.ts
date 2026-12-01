import type { AnalysisRun, EntityGroup, Feature } from "@/api/types";
import {
  INTENSITY_STEPS,
  VEGETATION_STEPS,
} from "@/components/map/analysisLayers";
import { PALETTE } from "@/lib/chartStyle";
import type { ExportPreset } from "@/lib/exports";

/** The analysis pages' shared pieces (docs/ANALYTICS_PHASE1_PLAN.md, sections 8 and 9): the
 * result document as the frontend reads it, the run states, and the form state in the URL. */

export interface ResultSubject {
  id: string;
  name: string;
  type?: string | null;
  /** Entities unless the module is about devices (decision D214). */
  kind?: "entity" | "device";
  /** A device subject: the entity it tracked in the period, when it tracked one. */
  tracked?: string | null;
}
export interface ResultPeriod {
  key: "main" | "comparison";
  time_from: string;
  time_to: string;
}
export interface ResultWarning {
  code: string;
  level: "notice" | "warning";
  subject_id?: string | null;
  text: string;
}
export interface ResultTable {
  key: string;
  columns: string[];
  rows: unknown[][];
}
export interface ResultNetworkNode {
  id: string;
  name: string;
  contacts: number;
  type?: string | null;
}
export interface ResultNetworkEdge {
  source: string;
  target: string;
  contacts: number;
  hours: number;
  evidence: string;
}
export interface ResultChartSeries {
  subject?: string;
  period?: string;
  name?: string;
  /** Movement: a fitted curve over the subject's own series, drawn dashed in its colour. */
  fit?: boolean;
  /** Grazing: the area the series belongs to, and the herd when two are compared. */
  area?: string;
  herd?: string;
  /** Cardiac: the part of the day a daily series is (day or night); a night is dashed. */
  part?: string;
  /** A value per x, or for a box plot the five numbers low, q1, median, q3 and high. */
  data?: [number | string, number | number[] | null][];
  /** Contact tracing: a network has nodes and edges where every other chart has points. */
  nodes?: ResultNetworkNode[];
  edges?: ResultNetworkEdge[];
  /** A heat grid (decision D437): the names along both sides and a row of values per `y`,
   * null for a cell without one. The motion module's actogram: hours across, dates down. */
  x?: string[];
  y?: string[];
  rows?: (number | null)[][];
}
export interface ResultChartMark {
  /** Epoch milliseconds on the time axis. */
  at: number;
  label: string;
}
/** A value marked across a chart: a speed limit the line is read against (decision D307). */
export interface ResultChartLimit {
  value: number;
  /** A key of the labels (the run's own limit) or a name (the rule that judges by it). */
  label: string;
  source: "run" | "rule";
  /** The limit holds inside an area only. */
  zone?: boolean;
}
export interface ResultChart {
  key: string;
  kind: "line" | "bar" | "rose" | "stacked" | "network" | "box" | "heat";
  unit?: string | null;
  series: ResultChartSeries[];
  /** Moments marked on a time axis, such as the event a cardiac run is read around. */
  marks?: ResultChartMark[];
  /** Values marked on the value axis: the speed limits of a vehicle run. */
  limits?: ResultChartLimit[];
  /** A missing value breaks the line: a silence in the record is not a value. */
  breaks?: boolean;
}

const DAY_MS = 86_400_000;

/** The days of a bar chart whose bars are days, as epoch milliseconds, or null when the chart
 * is something else. Bars of days stand on a category axis, a bar to a day with its date
 * under it: on a time axis a period of one day drew one bar as wide as the chart over the
 * hours of a clock (found on dev, 2026-09-29). It holds when every series has the same days,
 * each the midnight the module writes a day as; series of different days keep the time axis,
 * where each bar finds its own place. */
export function barDays(chart: ResultChart): number[] | null {
  if (chart.kind !== "bar" && chart.kind !== "stacked") return null;
  const first = (chart.series[0]?.data ?? []).map((d) => d[0]);
  if (first.length === 0) return null;
  const days: number[] = [];
  for (const x of first) {
    if (typeof x !== "number" || x < 1e11 || x % DAY_MS !== 0) return null;
    days.push(x);
  }
  for (const s of chart.series) {
    const xs = s.data ?? [];
    if (xs.length !== days.length) return null;
    if (xs.some((d, i) => d[0] !== days[i])) return null;
  }
  return days;
}

/** A day under its bar: the day and a short month, in the reader's language. The module
 * writes a day of the project's calendar as that date's midnight in UTC, so UTC reads it. */
export function dayLabel(day: number, language?: string): string {
  return new Date(day).toLocaleDateString(language, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/** What a limit line says: its value, the rule or the run it comes from, and that it holds
 * inside an area when it does. The report's `limit_name` says the same in English. */
export function limitName(
  limit: ResultChartLimit,
  labels: Record<string, string>,
  unit: string | null | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const value = unit ? `${limit.value} ${unit}` : String(limit.value);
  const known = labels[limit.label] ?? limit.label;
  const name = known.length > 37 ? `${known.slice(0, 36)}…` : known;
  if (!name) return value;
  return limit.zone
    ? t("{{value}} · {{name}}, inside its area", { value, name })
    : t("{{value}} · {{name}}", { value, name });
}

/** Whether every value of a line sits so far above zero that an axis from zero would flatten
 * it, a body temperature for one; the report's `far_from_zero` in `report/charts.py` is the
 * same rule, so a chart reads the same on the page and on paper. */
export function farFromZero(chart: ResultChart): boolean {
  if (chart.kind !== "line") return false;
  const values = chart.series.flatMap((s) =>
    (s.data ?? [])
      .map((d) => d[1])
      .filter((v): v is number => typeof v === "number"),
  );
  if (values.length === 0) return false;
  const low = Math.min(...values);
  const high = Math.max(...values);
  return low > 0 && high - low < 0.25 * high;
}
export interface ResultDocument {
  version: number;
  module: string;
  method_version: string;
  subjects: ResultSubject[];
  periods: ResultPeriod[];
  summary: Record<string, unknown>;
  tables: ResultTable[];
  charts: ResultChart[];
  geometries: Record<string, number>;
  warnings: ResultWarning[];
  provenance: Record<string, unknown>;
}

export const ACTIVE_STATES = new Set(["queued", "running"]);
export const isActive = (status: string): boolean => ACTIVE_STATES.has(status);

/** The result document of a run, when it has one and it is the version this code reads. */
export function documentOf(
  run: AnalysisRun | undefined,
): ResultDocument | null {
  const doc = run?.result as ResultDocument | null | undefined;
  if (!doc || doc.version !== 1) return null;
  return doc;
}

/** The method options of the movement module (plan, section 8.1), as the URL carries them. */
export interface MethodOptions {
  /** Hours; an interval longer than this is a gap, not movement. */
  gap: number;
  /** Metres per second; a fix implying more is left out. */
  speed_max: number;
  /** Metres; the grid cell for residence and hotspots, and the cluster distance. */
  cell: number;
  methods: string[];
  /** Metres, or null for the reference bandwidth. */
  kde_bandwidth: number | null;
  /** Read the movement strategy off the net squared displacement (phase 2, section 4). */
  strategy: boolean;
  /** Metres; fixes within this radius of where a stop began are one place (decision D303). */
  stop_radius: number;
}

export const ALL_METHODS = ["mcp", "kde", "akde_like", "clusters"];
export const DEFAULT_METHOD: MethodOptions = {
  gap: 4,
  speed_max: 15,
  cell: 100,
  methods: ALL_METHODS,
  kde_bandwidth: null,
  strategy: true,
  stop_radius: 15,
};

/** The vehicle use page's own choices (phase 39, decision D304). */
export interface VehicleOptions {
  /** km/h; a reported speed above this is movement before the next fix arrives. */
  moving: number;
  /** Minutes standing still that end a trip; a shorter halt is a pause inside it. */
  stop: number;
  /** Metres; the stop rule's radius (decision D303). */
  radius: number;
  /** Metres; a trip starting or ending within this of a site is named after it. */
  siteRadius: number;
  /** km/h; the speed limit a speeding episode is judged against. */
  limit: number;
  /** Metres; a trip shorter than this is not a trip. */
  minTrip: number;
}

export const DEFAULT_VEHICLE: VehicleOptions = {
  moving: 5,
  stop: 20,
  radius: 15,
  siteRadius: 200,
  limit: 60,
  minTrip: 300,
};

/** The habitat selection page's own choices (phase 41, decisions D315 and D316): the layers
 * by name, the ones squared, and hrHSA's availability and sampling settings. */
export interface HabitatOptions {
  layers: string[];
  quadratic: string[];
  /** The quantile of the minimum convex polygon that is each animal's available area. */
  quantile: number;
  /** Available points sampled per used fix. */
  sampling: number;
  /** Hours between two fixes kept for the fit; null keeps every fix. */
  thin: number | null;
  /** Metres added around the animals' areas for the rasters. */
  buffer: number;
  /** Leave-one-individual-out validation. */
  loio: boolean;
  /** Metres; the stop rule's radius (decision D303), off at zero. */
  stopRadius: number;
}

export const DEFAULT_HABITAT: HabitatOptions = {
  layers: [],
  quadratic: [],
  quantile: 0.95,
  sampling: 10,
  thin: 12,
  buffer: 1000,
  loio: true,
  stopRadius: 0,
};

/** The grazing page's own choices (plan, section 9.4): the areas, the weighting, the second
 * herd, and the visit and rest options. */
export interface GrazingOptions {
  areas: string[];
  weighting: "equal" | "attribute" | "metabolic";
  weight_key: string | null;
  /** The group of the second herd; its members become `herd_b_entity_ids`. */
  herd_b: string | null;
  seasons: boolean;
  /** The vegetation layer per area (decision D246); it asks a satellite provider and is the
   * slow part of the run, so it can be left out (Tim, 2026-09-18). */
  landscape: boolean;
  /** Hours away from an area before a new visit. */
  absence: number;
  /** Animal-hours at or below which a day counts as rest. */
  rest: number;
}

export const DEFAULT_GRAZING: GrazingOptions = {
  areas: [],
  weighting: "equal",
  weight_key: null,
  herd_b: null,
  seasons: false,
  landscape: true,
  absence: 6,
  rest: 0,
};

export interface ContactOptions {
  /** Both kinds of evidence are on by default (decision D255); either can be left out. */
  bluetooth: boolean;
  proximity: boolean;
  /** How close two fixes must be to count as a proximity, and how close in time. The two
   * limits Tim asked to be configurable. */
  distance: number;
  window: number;
  /** A floor on a sighting's signal, off by default; what it drops is reported, not lost. */
  rssi: number | null;
  /** Encounters shorter than this are left out. */
  shortest: number;
}

export interface CardiacOptions {
  /** The hours of the local day a resting heart rate is read from, inclusive, and they may
   * wrap past midnight, which is what they usually do. */
  quietFrom: number;
  quietTo: number;
  /** The low quantile of those hours that is called resting. Not the minimum: one bad
   * reading would then be the answer. */
  quantile: number;
  /** A moment inside the period to read every metric before and after (decision D289), as
   * the datetime-local text of the form; null for none. */
  event: string | null;
  /** Activity above this is a restless moment at night, on the implant's 0 to 255 scale. */
  restless: number;
}

export interface MotionOptions {
  /** A moment inside the period to read the motion before and after (decision D438), as the
   * datetime-local text of the form; null for none. */
  event: string | null;
  /** A stretch without motion shorter than this many hours is not listed. */
  still: number;
}

export const DEFAULT_MOTION: MotionOptions = { event: null, still: 6 };

export const DEFAULT_CARDIAC: CardiacOptions = {
  quietFrom: 0,
  quietTo: 5,
  quantile: 0.1,
  event: null,
  restless: 100,
};

export const DEFAULT_CONTACT: ContactOptions = {
  bluetooth: true,
  proximity: true,
  distance: 100,
  window: 600,
  rssi: null,
  shortest: 0,
};

/** The subjects and the period as the pages keep them in the URL. */
export interface FormState {
  entities: string[];
  /** Groups whose members (with the subgroups) join the subjects: entities, or the devices
   * tracking them (Tim, 2026-09-16). */
  groups: string[];
  type: string | null;
  /** Device performance (decision D214): devices by id, every device of a type, or all. */
  devices: string[];
  /** Device performance: narrows the chosen devices to one device type. */
  deviceType: string | null;
  allDevices: boolean;
  /** Device performance: the devices tracking an entity of these types (with the subtypes). */
  entityTypes: string[];
  range: string;
  from: string | null;
  to: string | null;
  compare: string | null;
  run: string | null;
  method: MethodOptions;
  grazing: GrazingOptions;
  contact: ContactOptions;
  cardiac: CardiacOptions;
  motion: MotionOptions;
  vehicle: VehicleOptions;
  habitat: HabitatOptions;
}

export const DEFAULT_RANGE = "30d";

function numberOr(value: string | null, fallback: number): number {
  const n = value === null ? NaN : Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** The same, for a value where zero is a real answer: midnight is hour 0. */
function numberOrZero(value: string | null, fallback: number): number {
  const n = value === null ? NaN : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function readFormState(params: URLSearchParams): FormState {
  const methods = params.get("methods");
  return {
    entities: params.getAll("entity"),
    groups: params.getAll("group"),
    type: params.get("type"),
    devices: params.getAll("device"),
    deviceType: params.get("device_type"),
    allDevices: params.get("all_devices") === "1",
    entityTypes: params.getAll("entity_type"),
    range: params.get("range") ?? DEFAULT_RANGE,
    from: params.get("from"),
    to: params.get("to"),
    compare: params.get("compare"),
    run: params.get("run"),
    cardiac: {
      quietFrom: numberOrZero(
        params.get("quiet_from"),
        DEFAULT_CARDIAC.quietFrom,
      ),
      quietTo: numberOrZero(params.get("quiet_to"), DEFAULT_CARDIAC.quietTo),
      quantile: numberOr(params.get("quantile"), DEFAULT_CARDIAC.quantile),
      event: params.get("event"),
      restless: numberOr(params.get("restless"), DEFAULT_CARDIAC.restless),
    },
    motion: {
      event: params.get("motion_event"),
      still: numberOr(params.get("still"), DEFAULT_MOTION.still),
    },
    contact: {
      bluetooth: params.get("bluetooth") !== "0",
      proximity: params.get("proximity") !== "0",
      distance: numberOr(params.get("distance"), DEFAULT_CONTACT.distance),
      window: numberOr(params.get("window"), DEFAULT_CONTACT.window),
      rssi: params.get("rssi") ? Number(params.get("rssi")) : null,
      shortest: Number(params.get("shortest") ?? 0) || 0,
    },
    method: {
      gap: numberOr(params.get("gap"), DEFAULT_METHOD.gap),
      speed_max: numberOr(params.get("speed_max"), DEFAULT_METHOD.speed_max),
      cell: numberOr(params.get("cell"), DEFAULT_METHOD.cell),
      methods:
        methods === null
          ? ALL_METHODS
          : methods.split(",").filter((m) => ALL_METHODS.includes(m)),
      kde_bandwidth: params.get("kde")
        ? numberOr(params.get("kde"), 0) || null
        : null,
      strategy: params.get("strategy") !== "0",
      stop_radius: numberOrZero(params.get("stop"), DEFAULT_METHOD.stop_radius),
    },
    vehicle: {
      moving: numberOr(params.get("moving"), DEFAULT_VEHICLE.moving),
      stop: numberOr(params.get("stop_min"), DEFAULT_VEHICLE.stop),
      radius: numberOrZero(params.get("radius"), DEFAULT_VEHICLE.radius),
      siteRadius: numberOr(
        params.get("site_radius"),
        DEFAULT_VEHICLE.siteRadius,
      ),
      limit: numberOr(params.get("limit"), DEFAULT_VEHICLE.limit),
      minTrip: numberOrZero(params.get("min_trip"), DEFAULT_VEHICLE.minTrip),
    },
    habitat: {
      layers: params.getAll("layer"),
      quadratic: params.getAll("squared"),
      quantile: numberOr(params.get("quantile_mcp"), DEFAULT_HABITAT.quantile),
      sampling: numberOr(params.get("sampling"), DEFAULT_HABITAT.sampling),
      thin:
        params.get("thin") === "0"
          ? null
          : numberOr(params.get("thin"), DEFAULT_HABITAT.thin ?? 12),
      buffer: numberOrZero(params.get("buffer"), DEFAULT_HABITAT.buffer),
      loio: params.get("loio") !== "0",
      stopRadius: numberOrZero(
        params.get("stop_habitat"),
        DEFAULT_HABITAT.stopRadius,
      ),
    },
    grazing: {
      areas: params.getAll("area"),
      weighting: (["equal", "attribute", "metabolic"] as const).includes(
        params.get("weighting") as "equal",
      )
        ? (params.get("weighting") as GrazingOptions["weighting"])
        : "equal",
      weight_key: params.get("weight_key"),
      herd_b: params.get("herd_b"),
      seasons: params.get("seasons") === "1",
      landscape: params.get("landscape") !== "0",
      absence: numberOr(params.get("absence"), DEFAULT_GRAZING.absence),
      rest: params.get("rest") === null ? 0 : numberOr(params.get("rest"), 0),
    },
  };
}

export function writeFormState(state: FormState): URLSearchParams {
  const params = new URLSearchParams();
  for (const id of state.entities) params.append("entity", id);
  for (const id of state.groups) params.append("group", id);
  if (state.type) params.set("type", state.type);
  for (const id of state.devices) params.append("device", id);
  if (state.deviceType) params.set("device_type", state.deviceType);
  if (state.allDevices) params.set("all_devices", "1");
  for (const id of state.entityTypes) params.append("entity_type", id);
  if (state.range !== DEFAULT_RANGE) params.set("range", state.range);
  if (state.range === "custom") {
    if (state.from) params.set("from", state.from);
    if (state.to) params.set("to", state.to);
  }
  if (state.compare) params.set("compare", state.compare);
  const m = state.method;
  if (m.gap !== DEFAULT_METHOD.gap) params.set("gap", String(m.gap));
  if (m.speed_max !== DEFAULT_METHOD.speed_max)
    params.set("speed_max", String(m.speed_max));
  if (m.cell !== DEFAULT_METHOD.cell) params.set("cell", String(m.cell));
  if (m.methods.join(",") !== ALL_METHODS.join(","))
    params.set("methods", m.methods.join(","));
  if (m.kde_bandwidth) params.set("kde", String(m.kde_bandwidth));
  if (!m.strategy) params.set("strategy", "0");
  if (m.stop_radius !== DEFAULT_METHOD.stop_radius)
    params.set("stop", String(m.stop_radius));
  const v = state.vehicle;
  if (v.moving !== DEFAULT_VEHICLE.moving)
    params.set("moving", String(v.moving));
  if (v.stop !== DEFAULT_VEHICLE.stop) params.set("stop_min", String(v.stop));
  if (v.radius !== DEFAULT_VEHICLE.radius)
    params.set("radius", String(v.radius));
  if (v.siteRadius !== DEFAULT_VEHICLE.siteRadius)
    params.set("site_radius", String(v.siteRadius));
  if (v.limit !== DEFAULT_VEHICLE.limit) params.set("limit", String(v.limit));
  if (v.minTrip !== DEFAULT_VEHICLE.minTrip)
    params.set("min_trip", String(v.minTrip));
  const hb = state.habitat;
  for (const name of hb.layers) params.append("layer", name);
  for (const name of hb.quadratic) params.append("squared", name);
  if (hb.quantile !== DEFAULT_HABITAT.quantile)
    params.set("quantile_mcp", String(hb.quantile));
  if (hb.sampling !== DEFAULT_HABITAT.sampling)
    params.set("sampling", String(hb.sampling));
  if (hb.thin !== DEFAULT_HABITAT.thin)
    params.set("thin", String(hb.thin ?? 0));
  if (hb.buffer !== DEFAULT_HABITAT.buffer)
    params.set("buffer", String(hb.buffer));
  if (!hb.loio) params.set("loio", "0");
  if (hb.stopRadius !== DEFAULT_HABITAT.stopRadius)
    params.set("stop_habitat", String(hb.stopRadius));
  const c = state.contact;
  if (!c.bluetooth) params.set("bluetooth", "0");
  if (!c.proximity) params.set("proximity", "0");
  if (c.distance !== DEFAULT_CONTACT.distance)
    params.set("distance", String(c.distance));
  if (c.window !== DEFAULT_CONTACT.window)
    params.set("window", String(c.window));
  if (c.rssi !== null) params.set("rssi", String(c.rssi));
  if (c.shortest) params.set("shortest", String(c.shortest));
  const cd = state.cardiac;
  if (cd.quietFrom !== DEFAULT_CARDIAC.quietFrom)
    params.set("quiet_from", String(cd.quietFrom));
  if (cd.quietTo !== DEFAULT_CARDIAC.quietTo)
    params.set("quiet_to", String(cd.quietTo));
  if (cd.quantile !== DEFAULT_CARDIAC.quantile)
    params.set("quantile", String(cd.quantile));
  if (cd.event) params.set("event", cd.event);
  if (cd.restless !== DEFAULT_CARDIAC.restless)
    params.set("restless", String(cd.restless));
  const mo = state.motion;
  if (mo.event) params.set("motion_event", mo.event);
  if (mo.still !== DEFAULT_MOTION.still) params.set("still", String(mo.still));
  const g = state.grazing;
  for (const id of g.areas) params.append("area", id);
  if (g.weighting !== "equal") params.set("weighting", g.weighting);
  if (g.weight_key) params.set("weight_key", g.weight_key);
  if (g.herd_b) params.set("herd_b", g.herd_b);
  if (g.seasons) params.set("seasons", "1");
  if (!g.landscape) params.set("landscape", "0");
  if (g.absence !== DEFAULT_GRAZING.absence)
    params.set("absence", String(g.absence));
  if (g.rest) params.set("rest", String(g.rest));
  if (state.run) params.set("run", state.run);
  return params;
}

/** The parameters the grazing module takes; null until subjects and areas are chosen. The
 * second herd's members come from the caller, who knows the entities of the group. */
export function grazingParameters(
  state: FormState,
  herdB: string[],
  now: Date = new Date(),
): Record<string, unknown> | null {
  const window = windowOf(state, now);
  if (
    !window ||
    state.entities.length === 0 ||
    state.grazing.areas.length === 0
  )
    return null;
  const comparison = comparisonOf(state, window);
  const g = state.grazing;
  return {
    entity_ids: state.entities,
    ...window,
    ...(comparison ? { comparison } : {}),
    feature_ids: g.areas,
    weighting: g.weighting,
    ...(g.weighting !== "equal" && g.weight_key
      ? { weight_key: g.weight_key }
      : {}),
    seasons: g.seasons,
    landscape: g.landscape,
    ...(herdB.length ? { herd_b_entity_ids: herdB } : {}),
    gap_hours: state.method.gap,
    min_absence_hours: g.absence,
    cell_m: state.method.cell,
    rest_threshold_hours: g.rest,
    max_speed_mps: state.method.speed_max,
  };
}

/** The parameters the movement module takes, from the form; null while the form is not
 * complete (no subjects, or a custom range without both dates). */
export function movementParameters(
  state: FormState,
  now: Date = new Date(),
): Record<string, unknown> | null {
  const window = windowOf(state, now);
  if (!window || state.entities.length === 0) return null;
  const comparison = comparisonOf(state, window);
  const m = state.method;
  return {
    entity_ids: state.entities,
    ...window,
    ...(comparison ? { comparison } : {}),
    gap_hours: m.gap,
    max_speed_mps: m.speed_max,
    cell_m: m.cell,
    methods: m.methods,
    ...(m.kde_bandwidth ? { kde_bandwidth_m: m.kde_bandwidth } : {}),
    strategy: m.strategy,
    stop_radius_m: m.stop_radius,
  };
}

/** The parameters the vehicle use module takes (decision D304): the vehicles, the period,
 * the gap, and how a trip, a stop, a site and speeding are read; null while no subject is
 * chosen or a custom range lacks a date. */
export function vehicleParameters(
  state: FormState,
  now: Date = new Date(),
): Record<string, unknown> | null {
  const window = windowOf(state, now);
  if (!window || state.entities.length === 0) return null;
  const comparison = comparisonOf(state, window);
  const v = state.vehicle;
  return {
    entity_ids: state.entities,
    ...window,
    ...(comparison ? { comparison } : {}),
    gap_hours: state.method.gap,
    moving_kmh: v.moving,
    stop_minutes: v.stop,
    stop_radius_m: v.radius,
    site_radius_m: v.siteRadius,
    limit_kmh: v.limit,
    min_trip_m: v.minTrip,
  };
}

/** The parameters the habitat selection module takes (phase 41): the animals, the period,
 * the layers and the method; null while no subject or no layer is chosen, or a custom range
 * lacks a date. A comparison period is not offered by the module. */
export function habitatParameters(
  state: FormState,
  now: Date = new Date(),
): Record<string, unknown> | null {
  const window = windowOf(state, now);
  if (!window || state.entities.length === 0) return null;
  const hb = state.habitat;
  if (hb.layers.length === 0) return null;
  return {
    entity_ids: state.entities,
    ...window,
    gap_hours: state.method.gap,
    max_speed_mps: state.method.speed_max,
    layers: hb.layers,
    quadratic: hb.quadratic.filter((name) => hb.layers.includes(name)),
    domain_quantile: hb.quantile,
    sampling_factor: hb.sampling,
    thin_hours: hb.thin,
    area_buffer_m: hb.buffer,
    loio: hb.loio,
    stop_radius_m: hb.stopRadius,
  };
}

/** The parameters the contact tracing module takes: the subjects, the period, which kinds of
 * evidence to use and the two limits a proximity is judged by; null while no subject is
 * chosen or a custom range lacks a date. */
export function contactTracingParameters(
  state: FormState,
  now: Date = new Date(),
): Record<string, unknown> | null {
  const window = windowOf(state, now);
  if (!window || state.entities.length === 0) return null;
  const comparison = comparisonOf(state, window);
  const c = state.contact;
  return {
    entity_ids: state.entities,
    ...window,
    ...(comparison ? { comparison } : {}),
    bluetooth: c.bluetooth,
    proximity: c.proximity,
    max_distance_m: c.distance,
    max_time_s: c.window,
    ...(c.rssi !== null ? { min_rssi_dbm: c.rssi } : {}),
    min_contact_s: c.shortest,
  };
}

/** Whether the cardiac form's event date falls inside the period, which the module requires
 * (decision D289); true when there is no event. */
export function eventInside(
  state: FormState,
  now: Date = new Date(),
  event: string | null = state.cardiac.event,
): boolean {
  const window = windowOf(state, now);
  if (!event || !window) return true;
  const at = new Date(event).getTime();
  return (
    at > new Date(window.time_from).getTime() &&
    at < new Date(window.time_to).getTime()
  );
}

/** The parameters the cardiac module takes (decisions D284 and D289): the subjects, the
 * period, how a resting heart rate is read, the event to compare around and what counts as a
 * restless night; null while no subject is chosen or a custom range lacks a date. */
export function cardiacParameters(
  state: FormState,
  now: Date = new Date(),
): Record<string, unknown> | null {
  const window = windowOf(state, now);
  if (!window || state.entities.length === 0) return null;
  const comparison = comparisonOf(state, window);
  const c = state.cardiac;
  return {
    entity_ids: state.entities,
    ...window,
    ...(comparison ? { comparison } : {}),
    quiet_from_hour: c.quietFrom,
    quiet_to_hour: c.quietTo,
    resting_quantile: c.quantile,
    ...(c.event ? { event_at: new Date(c.event).toISOString() } : {}),
    restless_activity: c.restless,
  };
}

/** The parameters the motion module takes (decisions D434 and D438): the subjects, the period,
 * the comparison period, the event to compare around and how long a still stretch must last;
 * null while no subject is chosen or a custom range lacks a date. */
export function motionParameters(
  state: FormState,
  now: Date = new Date(),
): Record<string, unknown> | null {
  const window = windowOf(state, now);
  if (!window || state.entities.length === 0) return null;
  const comparison = comparisonOf(state, window);
  const m = state.motion;
  return {
    entity_ids: state.entities,
    ...window,
    ...(comparison ? { comparison } : {}),
    ...(m.event ? { event_at: new Date(m.event).toISOString() } : {}),
    still_hours: m.still,
  };
}

/** The parameters the device performance module takes (decision D214): devices by id, by
 * type or every device, the period, the comparison and the impossible speed; null while no
 * subject is chosen or a custom range lacks a date. */
export function devicePerformanceParameters(
  state: FormState,
  now: Date = new Date(),
  resolved?: DeviceSelection,
): Record<string, unknown> | null {
  const window = windowOf(state, now);
  if (!window) return null;
  let selection: Record<string, unknown> | null;
  if (resolved) {
    // the form resolved the sources to devices; every device of one type stays the
    // server's to resolve, so a fleet beyond the bound is not cut here
    selection = state.allDevices
      ? state.deviceType
        ? { device_type_id: state.deviceType }
        : { all_devices: true }
      : resolved.hasSources
        ? resolved.ids.length
          ? { device_ids: resolved.ids }
          : null
        : state.deviceType
          ? { device_type_id: state.deviceType }
          : null;
  } else {
    selection = state.devices.length
      ? { device_ids: state.devices }
      : state.deviceType
        ? { device_type_id: state.deviceType }
        : state.allDevices
          ? { all_devices: true }
          : null;
  }
  if (!selection) return null;
  const comparison = comparisonOf(state, window);
  return {
    ...selection,
    ...window,
    ...(comparison ? { comparison } : {}),
    max_speed_mps: state.method.speed_max,
  };
}

/** The devices a device performance form has chosen, resolved on the client. */
export interface DeviceSelection {
  ids: string[];
  /** Whether any source (devices, entities, groups, entity types) is chosen at all. */
  hasSources: boolean;
  /** Devices the sources gave that the device type filter left out. */
  excludedByType: number;
}

/** Resolve the form's sources to devices (Tim, 2026-09-16): the devices picked by name, the
 * devices tracking the chosen entities, the devices tracking an entity of the chosen groups
 * (with subgroups) or of the chosen entity types (with subtypes), or every device; then the
 * device type filter narrows them, and the module's bound caps them. */
export function deviceSelection(
  state: FormState,
  devices: {
    id: string;
    device_type_id: string;
    entity_id?: string | null;
    group_id?: string | null;
  }[],
  entities: { id: string; entity_type_id: string }[],
  groups: EntityGroup[] | undefined,
  types: { id: string; parent_id?: string | null }[],
  max: number,
): DeviceSelection {
  const hasSources =
    state.devices.length > 0 ||
    state.entities.length > 0 ||
    state.groups.length > 0 ||
    state.entityTypes.length > 0;
  let ids: string[];
  if (state.allDevices) {
    ids = devices.map((d) => d.id);
  } else {
    const wantedTypes = new Set<string>();
    for (const id of state.entityTypes) {
      wantedTypes.add(id);
      for (const sub of types)
        if (sub.parent_id === id) wantedTypes.add(sub.id);
    }
    const typeOf = new Map(entities.map((e) => [e.id, e.entity_type_id]));
    const wantedEntities = new Set(state.entities);
    const byEntity = devices
      .filter(
        (d) =>
          d.entity_id &&
          (wantedEntities.has(d.entity_id) ||
            wantedTypes.has(typeOf.get(d.entity_id) ?? "")),
      )
      .map((d) => d.id);
    ids = withGroupMembers(
      [...state.devices, ...byEntity],
      devices,
      groups,
      state.groups,
      Number.MAX_SAFE_INTEGER,
    );
  }
  const before = ids.length;
  if (state.deviceType) {
    const typeById = new Map(devices.map((d) => [d.id, d.device_type_id]));
    ids = ids.filter((id) => typeById.get(id) === state.deviceType);
  }
  return {
    ids: ids.slice(0, max),
    hasSources,
    excludedByType: before - ids.length,
  };
}

/** The level of one indicator of one device in a result, when the summary carries levels. */
export function levelOf(
  document: ResultDocument,
  subjectId: string,
  key: string,
): "ok" | "warn" | "critical" | null {
  const levels = document.summary.levels as
    Record<string, Record<string, string>> | undefined;
  const level = levels?.[subjectId]?.[key];
  return level === "ok" || level === "warn" || level === "critical"
    ? level
    : null;
}

/** One brand colour per subject of a result, in the document's order, used alike on the
 * cards, the charts, the polygons and the track, so one animal has one colour everywhere. */
export function subjectPalette(
  document: ResultDocument,
): Record<string, string> {
  return Object.fromEntries(
    document.subjects.map((s, i) => [s.id, PALETTE[i % PALETTE.length]]),
  );
}

/** The per-subject figures of a period from a movement or grazing summary shaped
 * `{period: {subject: {metric: value}}}`, or null when the summary is flat. */
export function subjectSummary(
  document: ResultDocument,
  period: string,
  subjectId: string,
): Record<string, number | string | null> | null {
  const block = document.summary[period];
  if (!block || typeof block !== "object") return null;
  const row = (block as Record<string, unknown>)[subjectId];
  return row && typeof row === "object"
    ? (row as Record<string, number | string | null>)
    : null;
}

/** The window of a preset or custom range, anchored to the minute so a query key is stable. */
export function windowOf(
  state: FormState,
  now: Date = new Date(),
): { time_from: string; time_to: string } | null {
  const end = new Date(now);
  end.setSeconds(0, 0);
  // a day is the quick look that costs little (Tim, 2026-09-27); the forms offer it first
  const days: Record<string, number> = {
    "1d": 1,
    "7d": 7,
    "30d": 30,
    "90d": 90,
    "1y": 365,
  };
  if (state.range === "custom") {
    if (!state.from || !state.to) return null;
    return {
      time_from: new Date(state.from).toISOString(),
      time_to: new Date(state.to).toISOString(),
    };
  }
  const span = days[state.range] ?? 30;
  return {
    time_from: new Date(end.getTime() - span * 86_400_000).toISOString(),
    time_to: end.toISOString(),
  };
}

/** The comparison window: the same length right before the main one, or none. */
export function comparisonOf(
  state: FormState,
  window: { time_from: string; time_to: string } | null,
): { time_from: string; time_to: string } | null {
  if (!window || state.compare !== "previous") return null;
  const from = Date.parse(window.time_from);
  const to = Date.parse(window.time_to);
  return {
    time_from: new Date(from - (to - from)).toISOString(),
    time_to: new Date(from).toISOString(),
  };
}

/** The subjects a form sends: the ones picked by name and the members of the chosen groups
 * (with their subgroups), in that order, once each, capped at the module's bound. The items
 * are entities, or devices with the group of the entity each tracks. */
export function withGroupMembers(
  picked: string[],
  items: { id: string; group_id?: string | null }[],
  groups: EntityGroup[] | undefined,
  chosen: string[],
  max: number,
): string[] {
  const inside = new Set<string>();
  for (const id of chosen)
    for (const g of groupWithSubgroups(groups ?? [], id)) inside.add(g);
  const members = items
    .filter((x) => x.group_id && inside.has(x.group_id))
    .map((x) => x.id);
  return [...new Set([...picked, ...members])].slice(0, max);
}

/** The ids of a group and of every group under it, for the groups on a form. */
export function groupWithSubgroups(
  groups: EntityGroup[],
  groupId: string,
): Set<string> {
  const ids = new Set([groupId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const g of groups) {
      if (g.parent_id && ids.has(g.parent_id) && !ids.has(g.id)) {
        ids.add(g.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** The export dialog's preset for the raw fixes behind a result: the subjects over the main
 * period, as GeoJSON for QGIS, R or Python (plan, section 8.9). */
export function fixesPreset(document: ResultDocument): ExportPreset {
  const main = document.periods.find((p) => p.key === "main");
  const devices = document.subjects.some((s) => s.kind === "device");
  return {
    dataset: "positions",
    format: "geojson",
    ...(devices
      ? { deviceIds: document.subjects.map((s) => s.id) }
      : { entityIds: document.subjects.map((s) => s.id) }),
    from: main?.time_from,
    to: main?.time_to,
  };
}

/** Whether a feature is marked as a management unit by the optional convention
 * (`attributes.management.unit`), so "All management units" can pick them at once. */
export function isManagementUnit(feature: Feature): boolean {
  const management = (feature.attributes as Record<string, unknown> | null)
    ?.management;
  return (
    typeof management === "object" &&
    management !== null &&
    (management as { unit?: unknown }).unit === true
  );
}

/** The grazing use intensity as the document carries it: a local metric grid and, per area,
 * its cells with their animal-hours. */
export interface IntensityGrid {
  origin_lat: number;
  origin_lon: number;
  cell_m: number;
  m_per_deg_lon: number;
  areas: Record<string, [number, number, number][]>;
}

const M_PER_DEG_LAT = 111_320;

/** The intensity cells as square features with their hours and their share of the busiest
 * cell, for a choropleth of use inside the areas (the convention of grazing distribution
 * maps: time per cell over the paddock). */
/** The vegetation mosaic as the document carries it (Tim, 2026-09-18): the same grid shape as
 * the use intensity, with the mean index per cell instead of animal-hours, so the two layers
 * line up cell for cell.
 *
 * The colours divide the cells evenly by rank, not by value. A landscape is not spread evenly
 * over its range: a run over Horsterwold read 0.40 to 0.90, but nine in ten cells sat above
 * 0.86, so a scale drawn straight from lowest to highest put almost everything in one green and
 * looked as uniform as the flat colour it replaced. Ranking gives each colour a fifth of the
 * cells, which is what makes the poorer ground inside an area visible; the legend carries the
 * value each colour starts at, and a click gives the cell's own index, so nothing is hidden. */
export function vegetationFeatures(
  document: ResultDocument,
): GeoJSON.Feature[] {
  const grid = document.summary.vegetation as IntensityGrid | undefined;
  if (!grid || !grid.areas) return [];
  const cells = Object.entries(grid.areas).flatMap(([area, list]) =>
    list.map(([ix, iy, ndvi]) => ({ area, ix, iy, ndvi })),
  );
  if (cells.length === 0) return [];
  const sorted = [...cells.map((c) => c.ndvi)].sort((a, b) => a - b);
  const last = Math.max(1, sorted.length - 1);
  /** The cell's place among the others, 0 to 1; equal values share the lower place. */
  const rankOf = (value: number): number => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < value) lo = mid + 1;
      else hi = mid;
    }
    return lo / last;
  };
  const dx = grid.cell_m / grid.m_per_deg_lon;
  const dy = grid.cell_m / M_PER_DEG_LAT;
  return cells.map((c) => {
    const x0 = grid.origin_lon + c.ix * dx;
    const y0 = grid.origin_lat + c.iy * dy;
    return {
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [x0, y0],
            [x0 + dx, y0],
            [x0 + dx, y0 + dy],
            [x0, y0 + dy],
            [x0, y0],
          ],
        ],
      },
      properties: {
        kind: "vegetation",
        area_id: c.area,
        ndvi_mean: c.ndvi,
        level: rankOf(c.ndvi),
      },
    } satisfies GeoJSON.Feature;
  });
}

/** The hours each colour of the use intensity starts at, lowest first, for the legend under the
 * map. The layer steps on a cell's share of the busiest cell, so the hours are those shares of
 * the longest-used cell; a legend that says only "less" and "more" leaves the reader guessing
 * whether more means an hour or a week. */
export function intensityBreaks(document: ResultDocument): number[] | null {
  const grid = document.summary.intensity as IntensityGrid | undefined;
  const hours = Object.values(grid?.areas ?? {}).flatMap((list) =>
    list.map(([, , value]) => value),
  );
  if (hours.length === 0) return null;
  const max = Math.max(...hours);
  return INTENSITY_STEPS.map((share) => share * max);
}

/** The index each colour of the mosaic starts at, lowest first, for the legend under the map:
 * five values, since the colours divide the cells into fifths by rank. */
export function vegetationBreaks(document: ResultDocument): number[] | null {
  const grid = document.summary.vegetation as IntensityGrid | undefined;
  const values = Object.values(grid?.areas ?? {})
    .flatMap((list) => list.map(([, , ndvi]) => ndvi))
    .sort((a, b) => a - b);
  if (values.length === 0) return null;
  // the first cell of each fifth, by the same rank the features are coloured on
  const last = values.length - 1;
  return VEGETATION_STEPS.map(
    (share) => values[Math.min(last, Math.ceil(share * last))],
  );
}

export function intensityFeatures(document: ResultDocument): GeoJSON.Feature[] {
  const grid = document.summary.intensity as IntensityGrid | undefined;
  if (!grid || !grid.areas) return [];
  const cells = Object.entries(grid.areas).flatMap(([area, list]) =>
    list.map(([ix, iy, hours]) => ({ area, ix, iy, hours })),
  );
  const max = Math.max(0, ...cells.map((c) => c.hours));
  const dx = grid.cell_m / grid.m_per_deg_lon;
  const dy = grid.cell_m / M_PER_DEG_LAT;
  return cells.map((c) => {
    const x0 = grid.origin_lon + c.ix * dx;
    const y0 = grid.origin_lat + c.iy * dy;
    return {
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [x0, y0],
            [x0 + dx, y0],
            [x0 + dx, y0 + dy],
            [x0, y0 + dy],
            [x0, y0],
          ],
        ],
      },
      properties: {
        kind: "intensity",
        area_id: c.area,
        hours: c.hours,
        share: max > 0 ? c.hours / max : 0,
      },
    };
  });
}

/** The form filled from a run's stored parameters, so a person adjusts and runs again. The
 * period becomes a custom range with the run's dates; a comparison window is "the period
 * before" (what the form can express); a second herd is not recoverable as a group and is
 * left out. */
export function formStateOfRun(run: AnalysisRun, base: FormState): FormState {
  const p = run.parameters as Record<string, unknown>;
  const list = (key: string): string[] =>
    Array.isArray(p[key]) ? (p[key] as unknown[]).map(String) : [];
  const num = (key: string, fallback: number): number =>
    typeof p[key] === "number" ? (p[key] as number) : fallback;
  const seasons = p.seasons === true;
  return {
    ...base,
    entities: list("entity_ids"),
    groups: [],
    type: null,
    devices: list("device_ids"),
    deviceType: null,
    allDevices: false,
    entityTypes: [],
    range: "custom",
    from: typeof p.time_from === "string" ? p.time_from : null,
    to: typeof p.time_to === "string" ? p.time_to : null,
    compare: seasons ? "seasons" : p.comparison ? "previous" : null,
    method: {
      gap: num("gap_hours", DEFAULT_METHOD.gap),
      speed_max: num("max_speed_mps", DEFAULT_METHOD.speed_max),
      cell: num("cell_m", DEFAULT_METHOD.cell),
      methods: Array.isArray(p.methods)
        ? list("methods").filter((m) => ALL_METHODS.includes(m))
        : ALL_METHODS,
      kde_bandwidth:
        typeof p.kde_bandwidth_m === "number" ? p.kde_bandwidth_m : null,
      strategy: p.strategy !== false,
      stop_radius: num("stop_radius_m", DEFAULT_METHOD.stop_radius),
    },
    vehicle: {
      moving: num("moving_kmh", DEFAULT_VEHICLE.moving),
      stop: num("stop_minutes", DEFAULT_VEHICLE.stop),
      radius: num("stop_radius_m", DEFAULT_VEHICLE.radius),
      siteRadius: num("site_radius_m", DEFAULT_VEHICLE.siteRadius),
      limit: num("limit_kmh", DEFAULT_VEHICLE.limit),
      minTrip: num("min_trip_m", DEFAULT_VEHICLE.minTrip),
    },
    habitat: {
      layers: list("layers"),
      quadratic: list("quadratic"),
      quantile: num("domain_quantile", DEFAULT_HABITAT.quantile),
      sampling: num("sampling_factor", DEFAULT_HABITAT.sampling),
      thin: typeof p.thin_hours === "number" ? p.thin_hours : null,
      buffer: num("area_buffer_m", DEFAULT_HABITAT.buffer),
      loio: p.loio !== false,
      stopRadius: num("stop_radius_m", DEFAULT_HABITAT.stopRadius),
    },
    grazing: {
      areas: list("feature_ids"),
      weighting: (["equal", "attribute", "metabolic"] as const).includes(
        p.weighting as "equal",
      )
        ? (p.weighting as GrazingOptions["weighting"])
        : "equal",
      weight_key: typeof p.weight_key === "string" ? p.weight_key : null,
      herd_b: null,
      seasons,
      landscape: p.landscape !== false,
      absence: num("min_absence_hours", DEFAULT_GRAZING.absence),
      rest: num("rest_threshold_hours", 0),
    },
    cardiac: {
      quietFrom: num("quiet_from_hour", DEFAULT_CARDIAC.quietFrom),
      quietTo: num("quiet_to_hour", DEFAULT_CARDIAC.quietTo),
      quantile: num("resting_quantile", DEFAULT_CARDIAC.quantile),
      event: typeof p.event_at === "string" ? p.event_at : null,
      restless: num("restless_activity", DEFAULT_CARDIAC.restless),
    },
    motion: {
      event: typeof p.event_at === "string" ? p.event_at : null,
      still: num("still_hours", DEFAULT_MOTION.still),
    },
    contact: {
      bluetooth: p.bluetooth !== false,
      proximity: p.proximity !== false,
      distance: num("max_distance_m", DEFAULT_CONTACT.distance),
      window: num("max_time_s", DEFAULT_CONTACT.window),
      rssi: typeof p.min_rssi_dbm === "number" ? p.min_rssi_dbm : null,
      shortest: num("min_contact_s", 0),
    },
  };
}

/** Whether a URL names subjects or areas: a deep link that should open the dialog. */
export function hasFormInput(state: FormState): boolean {
  return (
    state.entities.length > 0 ||
    state.groups.length > 0 ||
    state.type !== null ||
    state.devices.length > 0 ||
    state.deviceType !== null ||
    state.allDevices ||
    state.entityTypes.length > 0 ||
    state.grazing.areas.length > 0
  );
}

/** Whole days until a moment, at least one, for "expires in N days". */
export function daysUntil(iso: string, now: number = Date.now()): number {
  return Math.max(1, Math.ceil((Date.parse(iso) - now) / 86_400_000));
}
