/** Labels and formatting for data curation (architecture 28). */
import { formatTime } from "@/lib/format";

/** A canonical record to curate: type, id and its original time (the key of the row). */
export interface CurationTarget { target_type: "position" | "measurement"; target_id: number; target_time: string }

export const FIELD_LABELS: Record<string, string> = { time: "time", coordinates: "coordinates", value: "value", valid: "validity" };
export const REASON_LABELS: Record<string, string> = {
  DEVICE_FIRMWARE_BUG: "device firmware bug",
  DEVICE_CLOCK_ERROR: "device clock error",
  TIMEZONE_ERROR: "timezone error",
  GPS_OUTLIER: "GPS outlier",
  OUTLIER_APPROVED: "outlier approved: the fix is real",
  CALIBRATION_ERROR: "calibration error",
  WRONG_ENTITY_ASSIGNMENT: "wrong entity assignment",
  WRONG_PROJECT_ASSIGNMENT: "wrong project assignment",
  CLASSIFICATION_CORRECTION: "classification correction",
  MANUAL_QC: "manual quality control",
  OTHER: "other",
};

export function formatValue(field: string, value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (field === "time") return formatTime(String(value));
  if (field === "coordinates" && typeof value === "object") { const v = value as { latitude: number; longitude: number }; return `${v.latitude.toFixed(6)}, ${v.longitude.toFixed(6)}`; }
  if (typeof value === "boolean") return value ? "valid" : "invalid";
  return String(value);
}

/** An ISO instant as the value of a `datetime-local` input with seconds, in the browser's zone. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** The Curation page with the clock repair of one device open (decision D450). */
export function clockRepairLink(projectId: string, deviceId: string): string {
  return `/projects/${projectId}/analyze/curation?tab=jobs&clock=${deviceId}`;
}

/** The Curation page with a new bulk job filled in for a device's clock-ahead records: the
 * device, the window from now to its furthest device time, a time shift and the reason. The
 * person types the hours alone. For records no live arrival measures. */
export function clockBulkJobLink(
  projectId: string,
  deviceId: string,
  until: string | null | undefined,
): string {
  const params = new URLSearchParams({ tab: "jobs", new: "clock", device: deviceId });
  if (until) params.set("until", until);
  return `/projects/${projectId}/analyze/curation?${params.toString()}`;
}
