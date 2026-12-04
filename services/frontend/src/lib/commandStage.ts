import { t } from "@/lib/i18nMark";

/** Where a command stands, in the four stages the live map shows (decision D463): it waits
 * for the device to listen, it went out, the device confirmed it, or it failed. */
export type CommandStage = "waiting" | "sent" | "done" | "failed";

export function stageOf(status: string): CommandStage {
  switch (status) {
    case "confirmed_by_device":
      return "done";
    case "failed":
    case "expired":
      return "failed";
    case "transmitted":
    case "acknowledged":
      return "sent";
    default:
      // created, encoded, submitted, accepted by the network, queued, scheduled
      return "waiting";
  }
}

/** The two words of each command on the map, as the drivers give them, marked here so the
 * catalogues hold them (the extractor reads `t(` alone). */
export const QUICK_LABELS = [
  t("New fix"),
  t("Last position"),
  t("New logs"),
  t("All logs"),
  t("Reset GPS"),
  t("Clear flash"),
  t("Reset device"),
  t("Command"),
];
