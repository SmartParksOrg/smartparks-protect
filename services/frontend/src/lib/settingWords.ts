/**
 * One setting and a value of it as a person reads them (decision D475): the name and the
 * words of the topics of the Settings tab where one row stands for the setting ("Fix
 * interval", "5 minutes"), else the setting's display name and the value with its unit.
 */
import type { DeviceSetting, DeviceSettings } from "@/api/types";
import {
  buildPanels,
  displayName,
  type FieldRow,
  type Row,
  settingsOfFirmware,
} from "@/lib/settingsPanels";

export interface SettingWords {
  label: string;
  /** Null when no value is known; a key or a code is never shown. */
  value: string | null;
}

function fieldRows(rows: Row[]): FieldRow[] {
  return rows.flatMap((row) =>
    row.kind === "field"
      ? [row]
      : row.kind === "group"
        ? fieldRows(row.rows)
        : [],
  );
}

/** A value with its unit, a duration in the unit that reads best. */
function plain(item: DeviceSetting | undefined, value: unknown): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  const n = Number(value);
  if (!item || typeof value === "string" || !Number.isFinite(n))
    return String(value);
  if (item.unit === "s" && n >= 3600 && n % 3600 === 0) return `${n / 3600} h`;
  if (item.unit === "s" && n >= 60 && n % 60 === 0) return `${n / 60} min`;
  return item.unit ? `${n} ${item.unit}` : String(n);
}

/** A whole number or a switch out of the bytes a device sent, least significant first: for
 * an answer stored before the server decoded it. Null for every other type. */
export function valueFromHex(
  type: string,
  hex: string,
): number | boolean | null {
  if (!/^([0-9a-f]{2})+$/i.test(hex)) return null;
  const bytes = (hex.match(/.{2}/g) ?? []).map((pair) => parseInt(pair, 16));
  if (type === "bool") return bytes[0] !== 0;
  const match = /^(u?)int(8|16|32)$/.exec(type);
  if (!match || bytes.length !== Number(match[2]) / 8) return null;
  let n = 0;
  for (let i = bytes.length - 1; i >= 0; i--) n = n * 256 + bytes[i];
  const bits = Number(match[2]);
  return match[1] === "" && n >= 2 ** (bits - 1) ? n - 2 ** bits : n;
}

export function settingInWords(
  settings: DeviceSettings | undefined,
  key: string,
  value: unknown,
): SettingWords {
  const known = value !== null && value !== undefined;
  const item = settings?.items.find((x) => x.key === key);
  if (!settings || settings.driver_key !== "opencollar")
    return { label: key, value: known ? plain(item, value) : null };
  // the topics with this value in the setting's place: the row words it as the tab does
  const rows = buildPanels({
    settings: settingsOfFirmware(
      settings.items,
      settings.device_firmware ?? null,
    ).map((x) => (known && x.key === key ? { ...x, value } : x)),
    families: settings.families ?? false,
    ports: settings.ports ?? {},
    firmware: settings.device_firmware ?? null,
  }).flatMap((view) => fieldRows(view.rows));
  const own = rows.filter((r) => r.keys.length === 1 && r.keys[0] === key);
  const row = own.length === 1 ? own[0] : null;
  if (
    row?.edit?.secret ||
    rows.some((r) => r.keys.includes(key) && r.edit?.secret)
  )
    return {
      label: row?.label ?? displayName(key),
      value: known ? "•••" : null,
    };
  if (row) return { label: row.label, value: known ? row.value : null };
  return { label: displayName(key), value: known ? plain(item, value) : null };
}
