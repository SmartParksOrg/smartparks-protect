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

export type StepState = "done" | "current" | "todo" | "failed" | "expired";

export interface CommandStep {
  key: string;
  label: string;
  state: StepState;
}

/** The four steps of a command's way, each standing for the stages the networks report. */
const STEPS = [
  { key: "made", label: t("Made"), stages: ["created", "encoded"] },
  {
    key: "network",
    label: t("Network"),
    stages: ["submitted", "accepted_by_network", "queued", "scheduled"],
  },
  { key: "sent", label: t("Sent"), stages: ["transmitted", "acknowledged"] },
  { key: "confirmed", label: t("Confirmed"), stages: ["confirmed_by_device"] },
];

/** A command's way as connected steps. A network does not report every stage, so a step
 * counts as passed when a later one was reached; the step after the last one reached is
 * where the command waits now, or where it ended without an answer. */
export function stepsOf(
  reached: Iterable<string>,
  status: string,
): CommandStep[] {
  const seen = new Set(reached);
  let last = -1;
  STEPS.forEach((step, i) => {
    if (step.stages.some((s) => seen.has(s))) last = i;
  });
  const end: StepState | null =
    status === "expired" ? "expired" : status === "failed" ? "failed" : null;
  return STEPS.map((step, i) => ({
    key: step.key,
    label: step.label,
    state: i <= last ? "done" : i === last + 1 ? (end ?? "current") : "todo",
  }));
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

/** A command's name for a person where the driver's own label is not at hand (decision
 * D475): a question about a setting and a change of one in words, every other key as a
 * sentence ("Request position"). The result goes through the catalogue. */
export function commandName(key: string): string {
  if (key === "REQUEST_SETTING") return t("A setting asked");
  if (key === "SET_SETTING") return t("A setting changed");
  const words = key.toLowerCase().replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
