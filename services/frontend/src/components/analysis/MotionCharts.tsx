import { useTranslation } from "react-i18next";
import { useState } from "react";

import { ResultChart } from "@/components/analysis/ResultChart";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  ResultChart as ResultChartData,
  ResultDocument,
} from "@/lib/analyses";

/** The charts in the order the page reads them: the hours of the day, day against night, then
 * the course over the dates. */
const SECTIONS: [string, string[]][] = [
  ["hours", ["rhythm_activity", "rhythm_active"]],
  ["day_night", ["parts_activity", "parts_active"]],
  ["dates", ["daily_activity", "daily_active", "daily_posture"]],
];

/** How tall the actogram stands for its number of dates: a row needs a few pixels to read. */
function gridHeight(dates: number): string {
  if (dates <= 14) return "h-64 w-full";
  if (dates <= 45) return "h-96 w-full";
  if (dates <= 120) return "h-[36rem] w-full";
  return "h-[48rem] w-full";
}

/** The motion charts: the actogram first, one animal at a time (decision D437), then the
 * rhythm over the hours, day against night and the course over the dates. */
export function MotionCharts({
  document,
  labels,
  colors,
}: {
  document: ResultDocument;
  labels: Record<string, string>;
  colors: Record<string, string>;
}) {
  const { t } = useTranslation();
  // a series names its subject by id; the legend says the animal's name
  const named: Record<string, string> = {
    ...labels,
    ...Object.fromEntries(document.subjects.map((s) => [s.id, s.name])),
  };
  const byKey = new Map(document.charts.map((c) => [c.key, c]));
  const actogram = byKey.get("actogram");
  const grids = actogram?.series ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const grid = grids.find((g) => g.subject === chosen) ?? grids[0];
  const card = (chart: ResultChartData) => (
    <Card key={chart.key} className="min-w-0">
      <CardHeader>
        <CardTitle className="text-sm">
          {labels[chart.key] ?? chart.key}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ResultChart
          chart={chart}
          labels={named}
          colorOf={(s) => (s.subject ? (colors[s.subject] ?? null) : null)}
        />
      </CardContent>
    </Card>
  );
  return (
    <div className="space-y-4">
      {actogram && grid && (
        <Card className="min-w-0">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm">{labels.actogram}</CardTitle>
            {grids.length > 1 && (
              <Select
                value={grid.subject ?? ""}
                onValueChange={(id) => setChosen(id)}
              >
                <SelectTrigger className="h-8 w-48" aria-label={t("Subject")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {grids.map((g) => (
                    <SelectItem key={g.subject} value={g.subject ?? ""}>
                      {named[g.subject ?? ""] ?? g.subject}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </CardHeader>
          <CardContent>
            <ResultChart
              chart={{ ...actogram, series: [grid] }}
              labels={named}
              className={gridHeight(grid.y?.length ?? 0)}
            />
            <p className="mt-2 text-xs text-muted-foreground">
              {t(
                "A row is a date, a column an hour of the day on the project's clock. A stronger colour is a larger change of the sample against the one before it; an empty cell had no sample.",
              )}
            </p>
          </CardContent>
        </Card>
      )}
      {SECTIONS.map(([section, keys]) => {
        const charts = keys
          .map((key) => byKey.get(key))
          .filter((c): c is ResultChartData => Boolean(c));
        if (charts.length === 0) return null;
        return (
          <section key={section} className="space-y-2">
            <h2 className="text-base font-medium">{labels[section]}</h2>
            <div className="grid gap-4 lg:grid-cols-3 [&>*]:min-w-0">
              {charts.map(card)}
            </div>
          </section>
        );
      })}
    </div>
  );
}
