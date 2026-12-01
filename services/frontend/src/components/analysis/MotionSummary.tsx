import { useTranslation } from "react-i18next";

import type { ResultDocument } from "@/lib/analyses";

interface Coverage {
  samples?: number;
  pairs?: number;
  interval_minutes?: number | null;
  expected?: number | null;
  longest_gap_hours?: number | null;
  devices?: number;
}

interface Side {
  mean?: number | null;
  active_share?: number | null;
}

interface Figures {
  coverage?: Coverage;
  activity?: { mean?: number | null; median?: number | null } | null;
  active_share?: number | null;
  active_hours_per_day?: number | null;
  parts?: Record<string, Side>;
  posture?: { pitch?: number | null; roll?: number | null };
  still?: { longest_hours?: number | null; count?: number };
  event?: {
    before?: Side | null;
    after?: Side | null;
    difference?: Side | null;
  };
  day_night_from?: string;
}

/** A card per subject: what the device sent first, then what it says.
 *
 * The order is the point, as on the cardiac page: a quiet hour and a missing hour look the
 * same in a chart, so the samples and their interval stand above the figures. With a
 * comparison period its figure follows in brackets. */
export function MotionSummary({ document }: { document: ResultDocument }) {
  const { t } = useTranslation();
  const summary = document.summary as {
    subjects?: Record<string, Figures>;
    comparison?: Record<string, Figures>;
    settings?: {
      active_alone_mps2?: number;
      active_in_a_row_mps2?: number;
      gap_hours?: number;
      still_hours?: number;
    };
  };
  const per = summary.subjects ?? {};
  const before = summary.comparison ?? {};
  const settings = summary.settings ?? {};
  const percent = (value: number | null | undefined) =>
    value != null ? `${value}%` : "–";
  const signed = (value: number) => `${value > 0 ? "+" : ""}${value}`;
  // the main figure with the comparison period's behind it, when the run has one
  const beside = (now: string, then: string | null) =>
    then === null ? now : `${now} (${then})`;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {document.subjects.map((subject) => {
          const figures = per[subject.id] ?? {};
          const other: Figures | null = before[subject.id] ?? null;
          const seen = figures.coverage ?? {};
          const none = !seen.samples;
          const lines: [string, string][] = [
            [
              t("Samples"),
              seen.expected
                ? t("{{samples}} of about {{expected}}", {
                    samples: seen.samples ?? 0,
                    expected: seen.expected,
                  })
                : String(seen.samples ?? 0),
            ],
            [
              t("Usual interval"),
              seen.interval_minutes != null
                ? t("{{minutes}} min", { minutes: seen.interval_minutes })
                : "–",
            ],
            [
              t("Longest silence"),
              seen.longest_gap_hours != null
                ? t("{{hours}} hours", { hours: seen.longest_gap_hours })
                : "–",
            ],
          ];
          if (!none)
            lines.push(
              [
                t("Active"),
                beside(
                  percent(figures.active_share),
                  other ? percent(other.active_share) : null,
                ),
              ],
              [
                t("Active by day and by night"),
                `${percent(figures.parts?.day?.active_share)} / ${percent(figures.parts?.night?.active_share)}`,
              ],
              [
                t("Active hours per day"),
                figures.active_hours_per_day != null
                  ? t("about {{hours}}", {
                      hours: figures.active_hours_per_day,
                    })
                  : "–",
              ],
              [
                t("Mean activity"),
                beside(
                  figures.activity?.mean != null
                    ? `${figures.activity.mean} m/s²`
                    : "–",
                  other
                    ? other.activity?.mean != null
                      ? `${other.activity.mean} m/s²`
                      : "–"
                    : null,
                ),
              ],
              [
                t("Longest still stretch"),
                figures.still?.longest_hours != null
                  ? t("{{hours}} hours", { hours: figures.still.longest_hours })
                  : t("none of {{hours}} hours or more", {
                      hours: settings.still_hours ?? 6,
                    }),
              ],
              [
                t("Pitch and roll"),
                figures.posture?.pitch != null && figures.posture.roll != null
                  ? `${figures.posture.pitch}° / ${figures.posture.roll}°`
                  : "–",
              ],
            );
          const change = figures.event?.difference;
          return (
            <div key={subject.id} className="min-w-0 rounded-md border p-3">
              <p className="truncate text-sm font-medium">{subject.name}</p>
              <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm">
                {lines.map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="text-right font-medium">{value}</dd>
                  </div>
                ))}
              </dl>
              {change && (
                <>
                  <p className="mt-3 text-xs font-medium text-muted-foreground">
                    {t("After the event, against before")}
                  </p>
                  <dl className="mt-1 grid grid-cols-1 gap-y-1 text-sm">
                    {change.active_share != null && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">{t("Active")}</dt>
                        <dd className="font-medium">
                          {t("{{change}} points", {
                            change: signed(change.active_share),
                          })}
                        </dd>
                      </div>
                    )}
                    {change.mean != null && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">
                          {t("Mean activity")}
                        </dt>
                        <dd className="font-medium">
                          {`${signed(change.mean)} m/s²`}
                        </dd>
                      </div>
                    )}
                  </dl>
                </>
              )}
              {!none && figures.day_night_from === "fixed hours" && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {t(
                    "No position to read the sun at: day and night by the clock, 06:00 to 18:00.",
                  )}
                </p>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          "Activity is the change of the accelerometer sample against the sample before it. A sample is active on a change of {{alone}} m/s² or more, or on the second of two changes in a row of {{row}} m/s² or more.",
          {
            alone: settings.active_alone_mps2 ?? 2,
            row: settings.active_in_a_row_mps2 ?? 1.4,
          },
        )}{" "}
        {t("Samples more than {{hours}} hours apart are not compared.", {
          hours: settings.gap_hours ?? 4,
        })}
        {Object.keys(before).length > 0 &&
          ` ${t("The figure in brackets is the period before.")}`}
      </p>
    </div>
  );
}
