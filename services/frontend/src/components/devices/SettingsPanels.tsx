import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  Info,
  RefreshCw,
  Undo2,
} from "lucide-react";
import { createContext, useContext, useState } from "react";

import { Callout } from "@/components/common/Callout";
import { SettingValueControl } from "@/components/devices/SettingValueControl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { type Entered, validEntry } from "@/lib/settingEntry";
import type {
  FieldRow,
  GroupRow,
  MatrixRow,
  PanelView,
  Row,
  Write,
} from "@/lib/settingsPanels";
import { cn } from "@/lib/utils";
import type { DraftValue } from "@/stores/settingDraft";

/**
 * What the topics need to be worked in (phase 53): the draft, what is on its way, and what
 * this person may ask or change on this device. Without it the topics are read only.
 */
export interface PanelWork {
  /** The row's value in words before the draft, by row id. */
  before: Map<string, string | null>;
  draft: Record<string, DraftValue>;
  /** Where a known value came from and how old it is, in a line; null when unknown. */
  origin: (key: string) => string | null;
  /** The range of a setting, for its input. */
  fact: (key: string) => { min: number | null; max: number | null };
  /** How a change or question of this setting stands, in words; null when none is on its way. */
  onItsWay: (key: string) => string | null;
  canAsk: (key: string) => boolean;
  canChange: (key: string) => boolean;
  /** Put these changes in the draft; one that equals what the device has leaves it. */
  onDraft: (writes: Write[]) => void;
  onUndo: (keys: string[]) => void;
  onAsk: (keys: string[]) => void;
  asking: boolean;
}

const WorkContext = createContext<PanelWork | null>(null);

/** Every setting behind the rows of a topic. */
function keysOf(rows: Row[]): string[] {
  const keys = new Set<string>();
  for (const row of rows) {
    if (row.kind === "group") for (const key of keysOf(row.rows)) keys.add(key);
    else if (row.kind === "matrix")
      for (const column of row.columns) keys.add(column.key);
    else for (const key of row.keys) keys.add(key);
  }
  return [...keys];
}

/** The rows of a level that have no meaning in the device's present choices. */
function split(rows: Row[]): { active: Row[]; idle: FieldRow[] } {
  const active: Row[] = [];
  const idle: FieldRow[] = [];
  for (const row of rows)
    if (row.kind === "field" && row.inactive) idle.push(row);
    else active.push(row);
  return { active, idle };
}

/**
 * A device's settings by topic (decision D432): the guided panels of the Smart Parks settings
 * app, read against what Protect knows. A topic is one line with its sentence; a click opens
 * it as a form: every row is changed where it stands, what does not apply now is folded under
 * one line with the reason, and one button asks the device for what is not known. The texts
 * of the panels are the app's own and stay English (phase 50, "Not in this phase").
 */
export function SettingsPanels({
  views,
  work = null,
}: {
  views: PanelView[];
  /** Makes the topics the place to ask and change; read only without it. */
  work?: PanelWork | null;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <WorkContext.Provider value={work}>
      <div className="rounded-md border">
        {views.map((view) => {
          const isOpen = open === view.id;
          const drafted =
            work !== null && keysOf(view.rows).some((key) => key in work.draft);
          return (
            <div key={view.id} className="border-t first:border-t-0">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : view.id)}
                className="flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-muted/40"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {view.title}
                    {view.beta && <Badge variant="outline">{t("beta")}</Badge>}
                    {drafted && (
                      <Badge variant="outline" className="font-normal">
                        {t("draft")}
                      </Badge>
                    )}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {view.summary ||
                      (view.known === 0
                        ? t("Not known yet")
                        : view.known < view.total
                          ? t("{{known}} of {{total}} settings known", {
                              known: view.known,
                              total: view.total,
                            })
                          : view.description)}
                  </div>
                </div>
                <ChevronDown
                  className={cn(
                    "mt-1 size-4 shrink-0 text-muted-foreground transition-transform",
                    isOpen && "rotate-180",
                  )}
                />
              </button>
              {isOpen && (
                <div className="space-y-3 border-t bg-muted/20 px-3 py-3">
                  {view.summary && view.description && (
                    <p className="text-xs text-muted-foreground">
                      {view.description}
                    </p>
                  )}
                  <Rows rows={view.rows} />
                  <TopicFoot view={view} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </WorkContext.Provider>
  );
}

/** How much of the topic Protect knows, and the one button that asks the device for the
 * rest (or for all of it again). */
function TopicFoot({ view }: { view: PanelView }) {
  const { t } = useTranslation();
  const work = useContext(WorkContext);
  const askable = work ? keysOf(view.rows).filter(work.canAsk) : [];
  const unknown = work
    ? askable.filter((key) => work.origin(key) === null)
    : [];
  const keys = unknown.length > 0 ? unknown : askable;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t pt-3 text-xs text-muted-foreground">
      <span>
        {t("{{known}} of {{total}} settings known", {
          known: view.known,
          total: view.total,
        })}
      </span>
      {work && keys.length > 0 && (
        <Button
          size="sm"
          variant="outline"
          className="ml-auto"
          disabled={work.asking}
          onClick={() => work.onAsk(keys)}
        >
          <RefreshCw className="size-4" />{" "}
          {unknown.length > 0
            ? t("Ask the device for the rest ({{count}})", {
                count: keys.length,
              })
            : t("Ask the device again ({{count}})", { count: keys.length })}
        </Button>
      )}
    </div>
  );
}

function Rows({ rows }: { rows: Row[] }) {
  const { active, idle } = split(rows);
  return (
    <div className="space-y-1">
      {active.map((row) =>
        row.kind === "group" ? (
          <Group key={row.id} group={row} />
        ) : row.kind === "matrix" ? (
          <Matrix key={row.id} matrix={row} />
        ) : (
          <Field key={row.id} row={row} />
        ),
      )}
      <Idle rows={idle} />
    </div>
  );
}

/** The rows that do not apply now, under one line, each reason said once. */
function Idle({ rows }: { rows: FieldRow[] }) {
  const { t } = useTranslation();
  if (rows.length === 0) return null;
  const reasons = [...new Set(rows.map((row) => row.reason))];
  return (
    <details className="group/idle px-2 py-1.5 text-sm text-muted-foreground">
      <summary className="flex cursor-pointer list-none items-center gap-1.5">
        <ChevronRight className="size-4 transition-transform group-open/idle:rotate-90" />
        {t("{{count}} settings not in use now", { count: rows.length })}
      </summary>
      <div className="space-y-2 pt-2 pl-5">
        {reasons.map((reason) => (
          <div key={reason}>
            {reason && <p className="text-xs">{reason}</p>}
            <ul className="text-sm">
              {rows
                .filter((row) => row.reason === reason)
                .map((row) => (
                  <li
                    key={row.id}
                    className="flex flex-wrap justify-between gap-x-4"
                  >
                    <span>{row.label}</span>
                    <span className="tabular-nums">
                      {row.value ?? t("unknown")}
                    </span>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

function Help({ label, text }: { label: string; text: string }) {
  const { t } = useTranslation();
  if (!text) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("About {{name}}", { name: label })}
          onClick={(e) => e.stopPropagation()}
          className="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
        >
          <Info className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="max-w-xs text-sm">{text}</PopoverContent>
    </Popover>
  );
}

function Field({ row }: { row: FieldRow }) {
  const { t } = useTranslation();
  const work = useContext(WorkContext);
  const [entered, setEntered] = useState<Entered | undefined>(undefined);
  const edit = row.edit;
  const key = edit?.key ?? row.keys[0];
  const mayChange = Boolean(
    work && edit && row.keys.every((k) => work.canChange(k)),
  );
  // a row on several settings (a main switch, a choice) is drafted when what it says
  // changed, not when a setting it shares with another row did
  const drafted =
    work !== null &&
    row.keys.some((k) => k in work.draft) &&
    (row.keys.length === 1 || row.value !== (work.before.get(row.id) ?? null));
  const way =
    work && row.keys.map((k) => work.onItsWay(k)).find((w) => w !== null);
  // where a value came from is said for a row that is one setting; a main switch or a
  // choice stands on several
  const origin = work && row.keys.length === 1 ? work.origin(key) : null;
  const range = work ? work.fact(key) : { min: null, max: null };
  // a switch whose state is known is flipped where it stands; everything else opens
  const direct = mayChange && edit?.input === "toggle" && edit.current !== null;
  const editing = entered !== undefined;
  const open = () => {
    if (!mayChange || !edit || direct) return;
    setEntered(editing ? undefined : edit.secret ? "" : (edit.current ?? null));
  };
  return (
    <div
      className={cn(
        "rounded-md",
        editing && "border bg-background",
        drafted && !editing && "bg-primary/5",
      )}
    >
      <div
        role={mayChange && !direct ? "button" : undefined}
        tabIndex={mayChange && !direct ? 0 : undefined}
        aria-expanded={mayChange && !direct ? editing : undefined}
        aria-label={
          mayChange && !direct
            ? t("Change {{setting}}", { setting: row.label })
            : undefined
        }
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open();
          }
        }}
        className={cn(
          "grid grid-cols-1 gap-x-4 gap-y-0.5 px-2 py-1.5 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]",
          mayChange && !direct && "cursor-pointer hover:bg-muted/50",
        )}
      >
        <div className="flex items-center gap-1.5">
          <span title={row.keys.join(", ")}>{row.label}</span>
          <Help label={row.label} text={row.help} />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {direct && edit ? (
              <label className="flex items-center gap-2">
                <Switch
                  aria-label={row.label}
                  checked={edit.current === true}
                  onCheckedChange={(on) => work?.onDraft(edit.writes(on))}
                />
                <span className="font-medium">{row.value}</span>
              </label>
            ) : (
              <span
                className={cn(
                  "break-words tabular-nums",
                  row.value !== null ? "font-medium" : "text-muted-foreground",
                )}
              >
                {row.value ?? t("not known yet")}
              </span>
            )}
            {drafted && work && (
              <>
                <span className="text-xs text-muted-foreground">
                  {t("was {{value}}", {
                    value: work.before.get(row.id) ?? t("unknown"),
                  })}
                </span>
                <Badge variant="outline" className="font-normal">
                  {t("draft")}
                </Badge>
                <button
                  type="button"
                  aria-label={t("Undo the change of {{name}}", {
                    name: row.label,
                  })}
                  className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                  onClick={(e) => {
                    e.stopPropagation();
                    work.onUndo(row.keys.filter((k) => k in work.draft));
                  }}
                >
                  <Undo2 className="size-4" />
                </button>
              </>
            )}
          </div>
          {work && !drafted && (way ?? origin) && (
            <div className="text-xs text-muted-foreground">{way ?? origin}</div>
          )}
        </div>
      </div>
      {work && edit && editing && (
        <div className="space-y-2 border-t px-3 py-2">
          <SettingValueControl
            id={`change-${row.id}`}
            edit={edit}
            value={entered}
            min={range.min}
            max={range.max}
            onChange={setEntered}
          />
          <div className="flex flex-wrap items-center gap-2">
            {work.canAsk(key) && (
              <Button
                size="sm"
                variant="ghost"
                className="-ml-2"
                disabled={work.asking}
                onClick={() => {
                  work.onAsk([key]);
                  setEntered(undefined);
                }}
              >
                <RefreshCw className="size-4" />{" "}
                {t("Ask the device for its value")}
              </Button>
            )}
            <span className="ml-auto flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEntered(undefined)}
              >
                {t("Cancel")}
              </Button>
              <Button
                size="sm"
                disabled={!validEntry(edit, entered, range.min, range.max)}
                onClick={() => {
                  if (entered === null) return;
                  work.onDraft(edit.writes(entered));
                  setEntered(undefined);
                }}
              >
                {t("Add to the changes")}
              </Button>
            </span>
          </div>
        </div>
      )}
      {row.warnings.map((warning) => (
        <Callout key={warning} kind="warning" className="mx-2 mb-1.5">
          {warning}
        </Callout>
      ))}
    </div>
  );
}

/** A part of a topic with a title of its own, folded: its first row says how it stands. */
function Group({ group }: { group: GroupRow }) {
  const { t } = useTranslation();
  const work = useContext(WorkContext);
  const [open, setOpen] = useState(false);
  const first = group.rows.find((row) => row.kind === "field");
  const state = group.summary || (first?.kind === "field" ? first.value : null);
  const drafted =
    work !== null && keysOf(group.rows).some((key) => key in work.draft);
  return (
    <div className="rounded-md border bg-background">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm hover:bg-muted/40"
      >
        <ChevronRight
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
        <span className="font-medium">{group.title}</span>
        {group.advanced && (
          <span className="text-xs text-muted-foreground">{t("advanced")}</span>
        )}
        {drafted && (
          <Badge variant="outline" className="font-normal">
            {t("draft")}
          </Badge>
        )}
        {!open && state && (
          <span className="ml-auto truncate pl-2 text-muted-foreground">
            {state}
          </span>
        )}
      </button>
      {open && (
        <div className="space-y-2 border-t px-1 py-2">
          {group.summary && <p className="px-2 text-sm">{group.summary}</p>}
          {group.help && (
            <p className="px-2 text-xs text-muted-foreground">{group.help}</p>
          )}
          <Rows rows={group.rows} />
        </div>
      )}
    </div>
  );
}

function Matrix({ matrix }: { matrix: MatrixRow }) {
  const { t } = useTranslation();
  const work = useContext(WorkContext);
  return (
    <div className="overflow-x-auto rounded-md border bg-background">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/40 text-xs">
            <th className="px-3 py-1.5 text-left font-medium">
              {matrix.label}
            </th>
            {matrix.columns.map((column) => (
              <th key={column.key} className="px-2 py-1.5 font-medium">
                {column.label}
                {work && column.key in work.draft && (
                  <Badge variant="outline" className="ml-1 font-normal">
                    {t("draft")}
                  </Badge>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.ports.map((port) => (
            <tr key={port.number} className="border-t first:border-t-0">
              <td className="px-3 py-1">
                {port.label}{" "}
                <span className="text-xs text-muted-foreground">
                  {t("port {{n}}", { n: port.number })}
                </span>
              </td>
              {port.set.map((set, index) => {
                const column = matrix.columns[index];
                return (
                  <td key={column.key} className="px-2 py-1 text-center">
                    {!column.known ? (
                      <span className="text-xs text-muted-foreground">?</span>
                    ) : (
                      <input
                        type="checkbox"
                        className="accent-primary"
                        aria-label={`${port.label}: ${column.label}`}
                        checked={set}
                        disabled={!work?.canChange(column.key)}
                        onChange={(e) =>
                          work?.onDraft(
                            matrix.toggle(
                              column.key,
                              port.number,
                              e.target.checked,
                            ),
                          )
                        }
                      />
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
