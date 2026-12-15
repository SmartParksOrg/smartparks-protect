/**
 * Work in progress on the server (phase 54): what `/system/activity` counts per kind, said in
 * one line each for the health dot's popover.
 */
import type { TFunction } from "i18next";

export interface ActivityItem {
  kind: string;
  count: number;
  done?: number | null;
  total?: number | null;
  oldest_at?: string | null;
}

export interface ActivitySummary {
  items: ActivityItem[];
  checked_at: string;
}

/** Poll every ten seconds while something is in progress, every minute otherwise. */
export const ACTIVITY_POLL_BUSY_MS = 10_000;
export const ACTIVITY_POLL_IDLE_MS = 60_000;

export function isBusy(summary: ActivitySummary | undefined): boolean {
  return Boolean(summary && summary.items.length > 0);
}

/** One line for one kind; a kind this build does not know is named as the server names it. */
export function activityLine(t: TFunction, item: ActivityItem): string {
  const count = item.count;
  switch (item.kind) {
    case "decoding":
      return t("Decoding {{count}} messages", { count });
    case "reprocessing":
      return item.total
        ? t("Reading earlier messages again: {{done}} of {{total}}", {
            done: item.done ?? 0,
            total: item.total,
          })
        : t("Reading earlier messages again");
    case "history_import":
      return item.total
        ? t(
            "Bringing in history: {{count}} messages, {{done}} of {{total}} devices",
            { count, done: item.done ?? 0, total: item.total },
          )
        : t("Bringing in history");
    case "attribution":
      return t("Filing the records of {{count}} devices again", { count });
    case "log_files":
      return t("Reading {{count}} log files", { count });
    case "curation":
      return t("Applying {{count}} corrections", { count });
    case "exports":
      return t("Making {{count}} exports", { count });
    case "analysis":
      return t("Running {{count}} analyses", { count });
    case "map_extracts":
      return t("Cutting {{count}} offline maps", { count });
    case "deliveries":
      return t("Sending {{count}} records to integrations", { count });
    default:
      return `${item.kind}: ${count}`;
  }
}
