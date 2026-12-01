import { ResultTable } from "@/components/analysis/ResultTable";
import type { ResultDocument, ResultTable as Table } from "@/lib/analyses";
import { CLOCK } from "@/lib/format";

/** The unit behind each figure of the event and comparison tables. */
const UNITS: Record<string, string> = {
  mean: "m/s²",
  active_share: "%",
  longest_still: "h",
};

/** A moment with its date, also today: a stretch that ended this morning still needs one. */
function moment(value: unknown): string {
  return new Date(String(value)).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...CLOCK,
  });
}

/** A motion table as the page shows it: the moments of a still stretch as local times, and
 * the figures of the event and comparison tables by their names with their unit. */
function readable(table: Table, labels: Record<string, string>): Table {
  if (table.key === "still")
    return {
      ...table,
      rows: table.rows.map(([subject, from, to, ...rest]) => [
        subject,
        moment(from),
        moment(to),
        ...rest,
      ]),
    };
  if (table.key === "event" || table.key === "comparison")
    return {
      ...table,
      rows: table.rows.map(([subject, figure, ...rest]) => {
        const key = String(figure);
        return [
          subject,
          `${labels[key] ?? key} (${UNITS[key] ?? ""})`,
          ...rest,
        ];
      }),
    };
  return table;
}

/** The tables of a motion run under their headings; a table without rows is left out. */
export function MotionTables({
  document,
  labels,
}: {
  document: ResultDocument;
  labels: Record<string, string>;
}) {
  return (
    <>
      {document.tables
        .filter((table) => table.rows.length > 0)
        .map((table) => (
          <div key={table.key} className="space-y-2">
            <h2 className="text-base font-medium">
              {labels[table.key] ?? table.key}
            </h2>
            <ResultTable table={readable(table, labels)} labels={labels} />
          </div>
        ))}
    </>
  );
}
