import type { TFunction } from "i18next";
import {
  BatteryWarning,
  CircleSlash,
  DoorClosed,
  Gauge,
  HardDrive,
  LogIn,
  LogOut,
  Radar,
  Route as RouteIcon,
  Snail,
  SquareDashed,
  Unplug,
  WifiOff,
  ZapOff,
  type LucideIcon,
} from "lucide-react";

import {
  formatValue,
  type Group,
  type Params,
  type Report,
  type Situation,
  type SituationKey,
} from "@/lib/situations";

/** The words and icons of the rules as situations (Tim, 2026-12-17): the tiles, the groups,
 * the three ways to report and the rule as one sentence, shared by the steps and the list. */

const ICONS: Record<SituationKey, LucideIcon> = {
  exit: LogOut,
  enter: LogIn,
  near: Radar,
  away: CircleSlash,
  off_road: RouteIcon,
  speed_in_area: SquareDashed,
  speeding: Gauge,
  not_moving: Snail,
  battery_low: BatteryWarning,
  no_data: WifiOff,
  fence_down: ZapOff,
  fence_silent: Unplug,
  trap_closed: DoorClosed,
  station_no_card: HardDrive,
};

/** The icon of a situation, for the rule list as well. */
export function situationIcon(key: SituationKey): LucideIcon {
  return ICONS[key];
}

export function situationLabel(key: SituationKey, t: TFunction): string {
  const labels: Record<SituationKey, string> = {
    exit: t("Leaves an area"),
    enter: t("Enters an area"),
    near: t("Comes near"),
    away: t("Goes away"),
    off_road: t("Off the road"),
    speed_in_area: t("Too fast in an area"),
    speeding: t("Too fast"),
    not_moving: t("Not moving"),
    battery_low: t("Battery low"),
    no_data: t("Sends nothing"),
    fence_down: t("Fence down"),
    fence_silent: t("Fence monitor silent"),
    trap_closed: t("Trap shut"),
    station_no_card: t("Station without card"),
  };
  return labels[key];
}

export function groupLabel(group: Group, t: TFunction): string {
  return {
    place: t("Place"),
    movement: t("Movement"),
    device: t("Device"),
    infrastructure: t("Fences, traps and stations"),
  }[group];
}

export function reportLabel(report: Report, t: TFunction): string {
  return { note: t("Note it"), warn: t("Warn"), alarm: t("Alarm") }[report];
}

/** The rule as a sentence: how it reports, who, what, where, how much. */
export function ruleSentence(
  t: TFunction,
  situation: Situation,
  params: Params,
  who: string,
  target: string,
  report: Report,
): string {
  const value =
    situation.value && params.value !== null
      ? formatValue(params.value, situation.value.unit)
      : "";
  const what: Record<SituationKey, string> = {
    exit: t("{{who}} leaves {{target}}", { who, target }),
    enter: t("{{who}} enters {{target}}", { who, target }),
    near: t("{{who}} comes within {{value}} of {{target}}", {
      who,
      value,
      target,
    }),
    away: t("{{who}} is more than {{value}} from {{target}}", {
      who,
      value,
      target,
    }),
    off_road: t("{{who}} is more than {{value}} off {{target}}", {
      who,
      value,
      target,
    }),
    speed_in_area: t("{{who}} goes faster than {{value}} in {{target}}", {
      who,
      value,
      target,
    }),
    speeding: t("{{who}} goes faster than {{value}}", { who, value }),
    not_moving: t("{{who}} has not moved for {{value}}", { who, value }),
    battery_low: t("the battery of {{who}} drops below {{value}}", {
      who,
      value,
    }),
    no_data: t("{{who}} sends nothing for {{value}}", { who, value }),
    fence_down: t("{{who}} reads below {{value}}", { who, value }),
    fence_silent: t("{{who}} sends nothing for {{value}}", { who, value }),
    trap_closed: t("{{who}} shuts", { who }),
    station_no_card: t("{{who}} has no usable SD card", { who }),
  };
  const lead = {
    note: t("Note when"),
    warn: t("Warn when"),
    alarm: t("Alarm when"),
  }[report];
  return `${lead} ${what[situation.key]}`;
}

/** Who a rule is for, in its sentence: the ones chosen, a kind, or when it is for everyone
 * the thing the situation is about (a fence monitor, a device) rather than "anyone". */
export function whoText(
  t: TFunction,
  situation: Situation,
  chosen: { kinds: string[]; names: string[]; everyone: boolean },
): string {
  if (chosen.names.length > 0) return chosen.names.join(", ");
  if (chosen.kinds.length > 0)
    return chosen.kinds
      .map((kind) => t("a {{kind}}", { kind }))
      .join(t(" or "));
  switch (situation.key) {
    case "fence_down":
    case "fence_silent":
      return t("a fence monitor");
    case "trap_closed":
      return t("a trap");
    case "station_no_card":
      return t("a station");
    case "battery_low":
    case "no_data":
      return t("a device");
    default:
      return t("anyone");
  }
}
