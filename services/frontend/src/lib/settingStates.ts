/** Small shared pieces of the Settings tab's work in the topics (phase 53). */
import { t } from "@/lib/i18nMark";

/** An item's state in words, for a change and for a question. */
export const ITEM_STATES: Record<string, string> = {
  waiting: t("waits its turn"),
  queued: t("waits for the device's next message"),
  sent: t("sent to the device"),
  confirmed: t("confirmed by the device"),
  differs: t("the device has another value"),
  failed: t("failed"),
  withdrawn: t("withdrawn"),
};

/** The seconds of a duration as the largest unit that divides it, for the two inputs. */
export function splitDuration(seconds: number): {
  amount: number;
  unit: number;
} {
  for (const unit of [3600, 60])
    if (seconds >= unit && seconds % unit === 0)
      return { amount: seconds / unit, unit };
  return { amount: seconds, unit: 1 };
}

const UNIT_WORDS: Record<number, [string, string]> = {
  1: [t("second"), t("seconds")],
  60: [t("minute"), t("minutes")],
  3600: [t("hour"), t("hours")],
};

/** A duration as an amount and the key of its unit's word: 172800 is 48 and "hours", 3600
 * is 1 and "hour". */
export function durationWords(seconds: number): {
  amount: number;
  unit: string;
} {
  const { amount, unit } = splitDuration(seconds);
  return { amount, unit: UNIT_WORDS[unit][amount === 1 ? 0 : 1] };
}
