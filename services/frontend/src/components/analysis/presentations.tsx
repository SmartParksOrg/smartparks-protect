import type { ReactNode } from "react";

import type { AnalysisRun } from "@/api/types";
import { AreaCards } from "@/components/analysis/AreaCards";
import { CardiacCharts } from "@/components/analysis/CardiacCharts";
import { CardiacSummary } from "@/components/analysis/CardiacSummary";
import { ContactSummary } from "@/components/analysis/ContactSummary";
import {
  DeviceSections,
  FleetTable,
  LevelDefaults,
} from "@/components/analysis/FleetTable";
import {
  CardiacLimitations,
  ContactTracingLimitations,
  DevicePerformanceLimitations,
  GrazingLimitations,
  HabitatLimitations,
  MotionLimitations,
  MovementLimitations,
  VehicleLimitations,
} from "@/components/analysis/Limitations";
import { MotionCharts } from "@/components/analysis/MotionCharts";
import { MotionSummary } from "@/components/analysis/MotionSummary";
import { MotionTables } from "@/components/analysis/MotionTables";
import { RestStrip } from "@/components/analysis/RestStrip";
import { ResultMap } from "@/components/analysis/ResultMap";
import { ResultTable } from "@/components/analysis/ResultTable";
import { SubjectCards } from "@/components/analysis/SubjectCards";
import { TripsTable } from "@/components/analysis/TripsTable";
import { VehicleCharts } from "@/components/analysis/VehicleCharts";
import type { ResultDocument } from "@/lib/analyses";

type Translate = (k: string) => string;

/** How a module's results read: the human names of its keys and the blocks of its own (a
 * summary in place of the flat list, a map beside it, what comes after the tables). */
export interface Presentation {
  labels: Record<string, string>;
  render: {
    summary: (
      document: ResultDocument,
      run: AnalysisRun,
      colors: Record<string, string>,
    ) => ReactNode;
    map: (
      document: ResultDocument,
      run: AnalysisRun,
      colors: Record<string, string>,
    ) => ReactNode;
    after: (document: ResultDocument, run: AnalysisRun) => ReactNode;
    /** In place of the generic chart grid and table list, when the module lays them out
     * itself (device performance folds them per device). */
    charts?: (
      document: ResultDocument,
      run: AnalysisRun,
      colors: Record<string, string>,
    ) => ReactNode;
    tables?: (
      document: ResultDocument,
      run: AnalysisRun,
      colors: Record<string, string>,
    ) => ReactNode;
  };
}

/** The figures on a movement subject's card, with their unit. */
export const MOVEMENT_CARD_METRICS: [string, string][] = [
  ["distance_km", "km"],
  ["daily_distance_km", "km/day"],
  ["median_speed_mps", "m/s"],
  ["stationary_share", "%"],
  ["mcp95_ha", "ha"],
  ["kde95_ha", "ha"],
  ["akde95_ha", "ha"],
  ["strategy", ""],
  ["fixes", ""],
];

export function movementPresentation(
  t: Translate,
  projectId: string,
): Presentation {
  const labels = movementLabels(t);
  return {
    labels,
    render: {
      summary: (document, _run, colors) => (
        <SubjectCards
          document={document}
          labels={labels}
          metrics={MOVEMENT_CARD_METRICS}
          colors={colors}
        />
      ),
      map: (document, run, colors) => (
        <ResultMap
          projectId={projectId}
          runId={run.id}
          document={document}
          labels={labels}
          colors={colors}
        />
      ),
      after: () => <MovementLimitations />,
    },
  };
}

export function grazingPresentation(
  t: Translate,
  projectId: string,
): Presentation {
  const labels = grazingLabels(t);
  return {
    labels,
    render: {
      summary: (document) => <AreaCards document={document} labels={labels} />,
      map: (document, run, colors) => (
        <ResultMap
          projectId={projectId}
          runId={run.id}
          document={document}
          labels={labels}
          colors={colors}
        />
      ),
      after: (document, run) => (
        <>
          <RestStrip
            document={document}
            restThreshold={Number(
              (run.parameters as { rest_threshold_hours?: number })
                .rest_threshold_hours ?? 0,
            )}
          />
          <GrazingLimitations />
        </>
      ),
    },
  };
}

export function contactTracingPresentation(
  t: Translate,
  projectId: string,
): Presentation {
  const labels = contactTracingLabels(t);
  return {
    labels,
    render: {
      summary: (document) => <ContactSummary document={document} />,
      map: (document, run, colors) => (
        <ResultMap
          projectId={projectId}
          runId={run.id}
          document={document}
          labels={labels}
          colors={colors}
        />
      ),
      after: () => <ContactTracingLimitations />,
    },
  };
}

/** The figures on a vehicle's card, with their unit (phase 39). */
export const VEHICLE_CARD_METRICS: [string, string][] = [
  ["trips", ""],
  ["distance_km", "km"],
  ["driving_h", "h"],
  ["mean_speed_kmh", "km/h"],
  ["top_speed_kmh", "km/h"],
  ["speeding_episodes", ""],
  ["paused_min", "min"],
  ["fixes", ""],
];

/** Vehicle use (docs/analytics/vehicle-use.md): a card per vehicle, the map of the trips
 * with the speeding points, the charts, and the summary, trips, per day and speeding tables. */
export function vehiclePresentation(
  t: Translate,
  projectId: string,
): Presentation {
  const labels = vehicleLabels(t);
  return {
    labels,
    render: {
      summary: (document, _run, colors) => (
        <SubjectCards
          document={document}
          labels={labels}
          metrics={VEHICLE_CARD_METRICS}
          colors={colors}
        />
      ),
      map: (document, run, colors) => (
        <ResultMap
          projectId={projectId}
          runId={run.id}
          document={document}
          labels={labels}
          colors={colors}
        />
      ),
      charts: (document, _run, colors) => (
        <VehicleCharts document={document} labels={labels} colors={colors} />
      ),
      // the trips table is linked to the map; the others are plain
      tables: (document) => (
        <>
          {document.tables
            .filter((table) => table.rows.length > 0)
            .map((table) => (
              <div key={table.key} className="space-y-2">
                <h2 className="text-base font-medium">
                  {labels[table.key] ?? table.key}
                </h2>
                {table.key === "trips" ? (
                  <TripsTable
                    table={table}
                    document={document}
                    labels={labels}
                  />
                ) : (
                  <ResultTable table={table} labels={labels} />
                )}
              </div>
            ))}
        </>
      ),
      after: () => <VehicleLimitations />,
    },
  };
}

/** The figures on an animal's card in a habitat run, with their unit (phase 41). */
export const HABITAT_CARD_METRICS: [string, string][] = [
  ["fixes", ""],
  ["domain_ha", "ha"],
  ["boyce", ""],
  ["excluded_fixes", ""],
];

/** Habitat selection (docs/analytics/habitat-selection.md): a card per animal, the map with
 * the selection surface and the available areas, the estimates and the Boyce curves, and
 * the summary, coefficient, validation and layer tables. */
export function habitatPresentation(
  t: Translate,
  projectId: string,
): Presentation {
  const labels = habitatLabels(t);
  return {
    labels,
    render: {
      summary: (document, _run, colors) => (
        <SubjectCards
          document={document}
          labels={labels}
          metrics={HABITAT_CARD_METRICS}
          colors={colors}
        />
      ),
      map: (document, run, colors) => (
        <ResultMap
          projectId={projectId}
          runId={run.id}
          document={document}
          labels={labels}
          colors={colors}
        />
      ),
      after: () => <HabitatLimitations />,
    },
  };
}

/** The cardiac study (docs/analytics/cardiac.md): a card per subject, the charts a metric to
 * a row (decision D290), the tables, and no map at all, because a heart rate has no place on
 * one. */
export function cardiacPresentation(t: Translate): Presentation {
  const labels = cardiacLabels(t);
  return {
    labels,
    render: {
      summary: (document) => <CardiacSummary document={document} />,
      map: () => null,
      charts: (document, _run, colors) => (
        <CardiacCharts document={document} labels={labels} colors={colors} />
      ),
      after: () => <CardiacLimitations />,
    },
  };
}

/** The motion study (docs/analytics/motion.md): a card per subject with what the device sent
 * first, the actogram and the charts by question, the tables with their moments and figures
 * in words, and no map: motion from an accelerometer has no place on one. */
export function motionPresentation(t: Translate): Presentation {
  const labels = motionLabels(t);
  return {
    labels,
    render: {
      summary: (document) => <MotionSummary document={document} />,
      map: () => null,
      charts: (document, _run, colors) => (
        <MotionCharts document={document} labels={labels} colors={colors} />
      ),
      tables: (document) => (
        <MotionTables document={document} labels={labels} />
      ),
      after: () => <MotionLimitations />,
    },
  };
}

/** The document tables drawn as plain tables under the map; the others live in the cards. */
const TABLES_SHOWN = new Set(["errors", "reboots"]);

export function devicePerformancePresentation(
  t: Translate,
  projectId: string,
): Presentation {
  const labels = devicePerformanceLabels(t);
  return {
    labels,
    render: {
      summary: (document, _run, colors) => (
        <>
          {document.subjects.length > 1 && (
            <FleetTable document={document} labels={labels} colors={colors} />
          )}
          <DeviceSections document={document} labels={labels} colors={colors} />
        </>
      ),
      map: (document, run, colors) => (
        <ResultMap
          projectId={projectId}
          runId={run.id}
          document={document}
          labels={labels}
          colors={colors}
        />
      ),
      // the charts live in the device sections; the fleet table is the summary block
      charts: () => null,
      // the area tables repeat the cards, so under the map come the details table (a row
      // per device with the headline figure of each area, decision D234), the error flags
      // and the reboots
      tables: (document, _run, colors) => (
        <>
          <FleetTable
            document={document}
            labels={labels}
            colors={colors}
            tableKey="details"
          />
          {document.tables
            .filter(
              (table) => TABLES_SHOWN.has(table.key) && table.rows.length > 0,
            )
            .map((table) => (
              <div key={table.key} className="space-y-2">
                <h2 className="text-base font-medium">
                  {labels[table.key] ?? table.key}
                </h2>
                <ResultTable table={table} labels={labels} />
              </div>
            ))}
        </>
      ),
      after: (document) => (
        <>
          <LevelDefaults document={document} labels={labels} />
          <DevicePerformanceLimitations />
        </>
      ),
    },
  };
}

/** The human names of the device performance result's keys (plan, sections 4 and 6). */
export const devicePerformanceLabels = (
  t: Translate,
): Record<string, string> => ({
  device: t("Device"),
  period: t("Period"),
  main: t("This period"),
  previous: t("The period before"),
  comparison: t("Before"),
  level: t("Level"),
  source: t("Data source"),
  channel: t("Channel"),
  flag: t("Error flag"),
  time: t("Time"),
  reason: t("Reason"),
  share: t("Share"),
  sources: t("Data sources"),
  statuses: t("Statuses"),
  battery_v: t("Battery (V)"),
  battery_min_v: t("Lowest battery (V)"),
  battery_trend: t("Battery trend"),
  battery_slope_mv_day: t("Battery slope (mV/day)"),
  days_to_critical: t("Days to critical"),
  falling: t("falling"),
  rising: t("rising"),
  steady: t("steady"),
  expected_fixes: t("Fixes expected"),
  missed_fix_network_share: t("Missed fixes, lost on the network"),
  missed_fix_device_share: t("Missed fixes, not made by the device"),
  details: t("Details per device"),
  charging_days: t("Charging days"),
  temperature_min_c: t("Lowest temperature (°C)"),
  temperature_median_c: t("Median temperature (°C)"),
  temperature_max_c: t("Highest temperature (°C)"),
  hot_hours: t("Hours above the warn temperature"),
  reboots: t("Reboots"),
  reboots_per_week: t("Reboots per week"),
  uptime_max_d: t("Longest uptime (days)"),
  error_share: t("Statuses with an error"),
  flash_used_percent: t("Flash used (%)"),
  moving_share: t("Statuses with movement"),
  firmware: t("Firmware"),
  expected_fix_s: t("Fix interval expected (s)"),
  expected_fix_source: t("Expected interval from"),
  fix_regular_share: t("Regular fixes"),
  declared_fix_s: t("Fix interval set, stale (s)"),
  expected_status_source: t("Status interval from"),
  override: t("set by a person"),
  settings_frame: t("the device's settings"),
  command: t("an acknowledged command"),
  type_default: t("the device type"),
  learned: t("learned from the fixes"),
  unknown: t("unknown"),
  expected_status_s: t("Status interval set (s)"),
  fixes: t("Fixes"),
  observed_fix_median_s: t("Fix interval seen (s)"),
  observed_fix_p90_s: t("Fix interval, 90th percentile (s)"),
  missed_fix_share: t("Missed fixes"),
  observed_status_median_s: t("Status interval seen (s)"),
  missed_status_share: t("Missed statuses"),
  silences: t("Silences"),
  longest_silence_h: t("Longest silence (h)"),
  longest_silence_ended: t("Longest silence ended"),
  messages: t("Messages"),
  invalid_records: t("Records held invalid"),
  invalid_share: t("Share held invalid"),
  attempts: t("GNSS attempts"),
  fix_success: t("Fix success"),
  ttf_median_s: t("Time to fix (s)"),
  ttf_p90_s: t("Time to fix, 90th percentile (s)"),
  satellites_median: t("Satellites"),
  few_satellites_share: t("Fixes under four satellites"),
  accuracy_median_m: t("Accuracy (m)"),
  accuracy_p90_m: t("Accuracy, 90th percentile (m)"),
  poor_accuracy_share: t("Fixes above the warn accuracy"),
  pdop_median: t("PDOP"),
  rejected_fixes: t("Rejected fixes"),
  rejected_share: t("Rejected fixes share"),
  fixes_per_day: t("Fixes per day"),
  per_day: t("Messages per day"),
  lost_uplinks_share: t("Lost uplinks"),
  gateways: t("Gateways"),
  best_gateway: t("Best gateway"),
  best_gateway_share: t("Best gateway's share"),
  rssi_median_dbm: t("RSSI (dBm)"),
  rssi_p10_dbm: t("RSSI, 10th percentile (dBm)"),
  snr_median_db: t("SNR (dB)"),
  snr_p10_db: t("SNR, 10th percentile (dB)"),
  joins: t("Joins"),
  joins_per_day: t("Joins per day"),
  sessions: t("Satellite sessions"),
  missed_sessions_share: t("Missed sessions"),
  failed_sessions_share: t("Failed sessions"),
  redeliveries: t("Redeliveries"),
  bytes: t("Bytes"),
  fleet: t("Fleet"),
  health: t("Health"),
  reporting: t("Reporting"),
  gnss: t("GNSS"),
  network: t("Network"),
  errors: t("Error flags"),
  battery: t("Battery"),
  temperature: t("Highest temperature per day"),
  time_to_fix: t("Time to fix"),
  accuracy: t("Accuracy of the fixes"),
  satellites: t("Satellites per fix"),
  uplinks_per_day: t("Messages per day"),
  rssi_per_day: t("RSSI per day"),
  sessions_per_day: t("Satellite sessions per day"),
});

/** The human names of the movement result's keys. */
export const movementLabels = (t: Translate): Record<string, string> => ({
  subject: t("Subject"),
  period: t("Period"),
  main: t("This period"),
  previous: t("The period before"),
  comparison: t("Before"),
  mean: t("Mean"),
  sd: t("Standard deviation"),
  fixes: t("Fixes"),
  days_with_data: t("Days with data"),
  median_interval_min: t("Sampling interval (min)"),
  distance_km: t("Distance (km)"),
  daily_distance_km: t("Daily distance (km)"),
  displacement_km: t("Displacement (km)"),
  max_displacement_km: t("Farthest from the start (km)"),
  mean_speed_mps: t("Mean speed (m/s)"),
  median_speed_mps: t("Median speed (m/s)"),
  p95_speed_mps: t("95th percentile speed (m/s)"),
  stationary_share: t("Stationary share"),
  moving_share: t("Moving share"),
  stationary_periods: t("Stationary periods"),
  day_distance_km: t("Distance by day (km)"),
  night_distance_km: t("Distance by night (km)"),
  mcp95_ha: t("MCP 95% (ha)"),
  kde50_ha: t("KDE 50% (ha)"),
  kde95_ha: t("KDE 95% (ha)"),
  kde_bandwidth_m: t("KDE bandwidth (m)"),
  akde50_ha: t("Corrected KDE 50% (ha)"),
  akde95_ha: t("Corrected KDE 95% (ha)"),
  akde_bandwidth_m: t("Corrected KDE bandwidth (m)"),
  autocorrelation_h: t("Autocorrelation time (h)"),
  effective_fixes: t("Effective fixes"),
  strategy: t("Strategy"),
  strategy_margin: t("Strategy margin (AICc)"),
  strategy_distance_km: t("Strategy distance (km)"),
  departure_day: t("Departure (day of period)"),
  return_day: t("Return (day of period)"),
  strategy_resident: t("Resident"),
  strategy_migratory: t("Migratory"),
  strategy_dispersal: t("Dispersal"),
  strategy_nomadic: t("Nomadic"),
  strategy_unclear: t("Unclear"),
  hotspot_count: t("Hotspots"),
  cluster_count: t("Clusters"),
  missing_share: t("Missing fixes share"),
  excluded_fixes: t("Excluded fixes"),
  folded_fixes: t("Fixes folded into a stop"),
  daily_distance: t("Daily distance"),
  speed_histogram: t("Speed"),
  hour_profile: t("Activity by hour"),
  turning: t("Turning angles"),
  nsd: t("Net squared displacement"),
  day_night: t("Day and night"),
  summary: t("Summary"),
});

/** The human names of the habitat selection result's keys (phase 41). */
export const habitatLabels = (t: Translate): Record<string, string> => ({
  subject: t("Animal"),
  period: t("Period"),
  main: t("This period"),
  previous: t("The period before"),
  mean: t("Mean"),
  fixes: t("Fixes"),
  domain_ha: t("Available area (ha)"),
  boyce: t("Boyce index"),
  excluded_fixes: t("Excluded fixes"),
  folded_fixes: t("Fixes folded into a stop"),
  median_interval_min: t("Sampling interval (min)"),
  missing_share: t("Missing fixes share"),
  summary: t("Summary"),
  coefficients: t("Coefficients (standardised scale)"),
  term: t("Term"),
  estimate: t("Estimate"),
  std_error: t("Standard error"),
  p_value: t("p value"),
  lower: t("Lower (95%)"),
  upper: t("Upper (95%)"),
  validation: t("Validation, one animal held out at a time"),
  test_fixes: t("Fixes of the held-out animal"),
  train_fixes: t("Fixes the model was fitted on"),
  error: t("Problem"),
  layers: t("Layers"),
  name: t("Name"),
  label: t("Layer"),
  source: t("Source"),
  resolution_m: t("Resolution (m)"),
  cells: t("Cells with a value"),
  spread: t("Spread"),
  cache: t("Read"),
  estimates: t("Selection coefficients"),
  const: t("constant"),
  domain: t("Available area (MCP)"),
  selection: t("Relative selection"),
});

/** The human names of the vehicle use result's keys (phase 39). */
export const vehicleLabels = (t: Translate): Record<string, string> => ({
  subject: t("Vehicle"),
  period: t("Period"),
  main: t("This period"),
  previous: t("The period before"),
  comparison: t("Before"),
  mean: t("Mean"),
  fixes: t("Fixes"),
  fixes_with_speed_share: t("Fixes with a reported speed"),
  days_active: t("Days on the move"),
  trips: t("Trips"),
  distance_km: t("Distance (km)"),
  driving_h: t("Driving time (h)"),
  mean_speed_kmh: t("Mean speed (km/h)"),
  top_speed_kmh: t("Top speed (km/h)"),
  longest_trip_km: t("Longest trip (km)"),
  paused_min: t("Paused inside trips (min)"),
  speeding_episodes: t("Speeding episodes"),
  speeding_minutes: t("Speeding (min)"),
  speeding_top_kmh: t("Fastest speeding (km/h)"),
  median_interval_min: t("Sampling interval (min)"),
  missing_share: t("Missing fixes share"),
  excluded_fixes: t("Excluded fixes"),
  folded_fixes: t("Fixes folded into a stop"),
  start: t("Start"),
  end: t("End"),
  duration_min: t("Duration (min)"),
  mean_kmh: t("Mean (km/h)"),
  top_kmh: t("Top (km/h)"),
  speed_source: t("Speed from"),
  from: t("From"),
  to: t("To"),
  ended_by: t("Ended by"),
  date: t("Date"),
  first_movement: t("First movement"),
  last_movement: t("Last movement"),
  where: t("Where"),
  speed_over_time: t("Speed over the period"),
  daily_distance: t("Distance per day"),
  daily_driving: t("Driving time per day"),
  hour_driving: t("Driving time by hour of the day"),
  hour_speed: t("Speed by hour of the day"),
  speed_bands: t("Time per speed band (from km/h)"),
  daily_speeding: t("Speeding per day"),
  typical: t("typical"),
  top: t("fastest"),
  run_limit: t("limit of this run"),
  // the charts of a run made before decision D308
  speed_histogram: t("Speed (km/h)"),
  hour_profile: t("Distance by hour of the day"),
  summary: t("Summary"),
  days: t("Per day"),
  speeding: t("Speeding"),
  trip: t("Trip"),
  trip_segment: t("Trips by speed"),
  trip_marker: t("Trip markers"),
});

/** The human names of the grazing result's keys; every header says use, not grazing. */
export const cardiacLabels = (t: Translate): Record<string, string> => ({
  cardiac: t("Heart"),
  coverage: t("What the device heard"),
  parts: t("Day, night and resting"),
  event: t("Before and after the event"),
  event_at: t("Event"),
  subject: t("Subject"),
  metric: t("Metric"),
  part: t("Part of the day"),
  readings: t("Readings"),
  median: t("Median"),
  q1: t("Lower quartile"),
  q3: t("Upper quartile"),
  before: t("Before"),
  after: t("After"),
  change: t("Difference"),
  rhythm: t("Heart rate by hour of the day"),
  heart_rate: t("Heart rate"),
  resting_heart_rate: t("Resting heart rate"),
  hrv: t("Heart rate variability"),
  activity: t("Activity"),
  temperature: t("Tag temperature"),
  tag_temperature: t("Tag temperature"),
  restless: t("Restless minutes per night"),
  day: t("Day"),
  night: t("Night"),
  resting: t("Resting"),
  rhythm_heart_rate: t("Heart rate by hour of the day"),
  rhythm_hrv: t("Heart rate variability by hour of the day"),
  rhythm_activity: t("Activity by hour of the day"),
  rhythm_temperature: t("Tag temperature by hour of the day"),
  parts_heart_rate: t("Heart rate by day, night and resting"),
  parts_hrv: t("Heart rate variability by day, night and resting"),
  parts_activity: t("Activity by day, night and resting"),
  parts_temperature: t("Tag temperature by day, night and resting"),
  daily_heart_rate: t("Heart rate per day, by day and by night"),
  daily_hrv: t("Heart rate variability per day, by day and by night"),
  daily_activity: t("Activity per day, by day and by night"),
  daily_temperature: t("Tag temperature per day, by day and by night"),
});

/** The human names of the motion result's keys; the report's `MOTION_LABELS` in English. */
export const motionLabels = (t: Translate): Record<string, string> => ({
  motion: t("Motion"),
  coverage: t("What the device sent"),
  still: t("Still stretches"),
  event: t("Before and after the event"),
  comparison: t("Against the period before"),
  event_at: t("Event"),
  subject: t("Subject"),
  figure: t("Figure"),
  mean: t("Mean activity"),
  active_share: t("Active"),
  longest_still: t("Longest still stretch"),
  pitch: t("Pitch"),
  roll: t("Roll"),
  day: t("Day"),
  night: t("Night"),
  from: t("From"),
  to: t("To"),
  hours: t("Hours"),
  samples: t("Samples"),
  before: t("Before"),
  after: t("After"),
  main: t("This period"),
  previous: t("The period before"),
  change: t("Difference"),
  day_night: t("Day against night"),
  dates: t("Over the dates"),
  rhythm_activity: t("Activity by hour of the day"),
  rhythm_active: t("Active share by hour of the day"),
  parts_activity: t("Activity by day and by night"),
  parts_active: t("Active share by day and by night"),
  daily_activity: t("Activity per day"),
  daily_active: t("Active share per day"),
  daily_posture: t("Posture per day"),
  actogram: t("Activity by date and hour"),
  // the columns of the tables the module writes in words
  Subject: t("Subject"),
  Samples: t("Samples"),
  Pairs: t("Pairs"),
  Expected: t("Expected"),
  Devices: t("Devices"),
  "Mean activity (m/s²)": t("Mean activity (m/s²)"),
  "Median activity (m/s²)": t("Median activity (m/s²)"),
  "High activity (p90, m/s²)": t("High activity (p90, m/s²)"),
  "Active (%)": t("Active (%)"),
  "Active by day (%)": t("Active by day (%)"),
  "Active by night (%)": t("Active by night (%)"),
  "Active hours per day": t("Active hours per day"),
  "Pitch (°)": t("Pitch (°)"),
  "Roll (°)": t("Roll (°)"),
  "Longest still stretch (hours)": t("Longest still stretch (hours)"),
  "Usual interval (minutes)": t("Usual interval (minutes)"),
  "Share received (%)": t("Share received (%)"),
  "Longest silence (hours)": t("Longest silence (hours)"),
});

export const contactTracingLabels = (t: Translate): Record<string, string> => ({
  pairs: t("Pairs"),
  subjects: t("Subjects"),
  pair: t("Pair"),
  period: t("Period"),
  contacts: t("Contacts"),
  hours: t("Hours"),
  evidence: t("Evidence"),
  sightings: t("Sightings"),
  signal: t("Signal"),
  closest_m: t("Closest (m)"),
  first: t("First"),
  last: t("Last"),
  others_met: t("Others met"),
  subject: t("Subject"),
  contacts_per_day: t("Contacts per day"),
  contacts_by_hour: t("Contacts by hour of day"),
  network: t("Contact network"),
  main: t("This period"),
  previous: t("The period before"),
  comparison: t("Before"),
});

export const grazingLabels = (t: Translate): Record<string, string> => ({
  area: t("Area"),
  period: t("Period"),
  herd: t("Herd"),
  animal: t("Animal"),
  metric: t("Figure"),
  main: t("This period"),
  previous: t("The period before"),
  comparison: t("Before"),
  change_percent: t("Change (%)"),
  area_a: t("Area"),
  area_b: t("Overlaps with"),
  hectares: t("Hectares"),
  animal_hours: t("Animal-hours"),
  animal_days: t("Animal-days"),
  animal_hours_per_ha: t("Use (animal-hours per ha)"),
  animal_days_per_ha: t("Use (animal-days per ha)"),
  weighted_animal_days_per_ha: t("Weighted use (per ha)"),
  relative_pressure: t("Relative pressure"),
  pressure_rank: t("Rank"),
  vegetation: t("Use against vegetation"),
  ndvi_mean: t("Vegetation index (NDVI)"),
  ndvi_change: t("Vegetation change"),
  ndvi_valid_share: t("Weeks with a clear view"),
  ndvi_level: t("Level"),
  ndvi_weekly: t("Vegetation index by week"),
  share_of_herd_time: t("Share of herd time"),
  animals_used: t("Animals that used it"),
  visits: t("Visits"),
  mean_visit_hours: t("Mean visit (hours)"),
  use_days: t("Use days"),
  rest_days: t("Rest days"),
  longest_rest_days: t("Longest rest (days)"),
  last_use: t("Last use"),
  hours_since_last_use: t("Hours since last use"),
  hotspot_count: t("Hotspots"),
  hours: t("Hours"),
  weighted_hours: t("Weighted hours"),
  first_use: t("First use"),
  days_used: t("Days used"),
  areas: t("Areas"),
  animals: t("Animals"),
  overlaps: t("Overlaps"),
  changes: t("Change against the period before"),
  timeline: t("Daily animal-hours"),
  pressure: t("Use per hectare"),
  summary: t("Summary"),
});
