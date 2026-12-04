import { useTranslation } from "react-i18next";
import {
  Check,
  ChevronDown,
  Info,
  Minus,
  Pencil,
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
import type {
  FieldRow,
  GroupRow,
  MatrixRow,
  PanelView,
  Row,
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
  /** The raw value and the range of a setting, for its input. */
  fact: (key: string) => {
    value: unknown;
    min: number | null;
    max: number | null;
  };
  /** How a change or question of this setting stands, in words; null when none is on its way. */
  onItsWay: (key: string) => string | null;
  canAsk: (key: string) => boolean;
  canChange: (key: string) => boolean;
  onDraft: (key: string, value: DraftValue | undefined) => void;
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

/** "Ask the device for this topic": the settings Protect does not know yet, or all of them
 * when it knows every one, with what that costs the device. */
function AskTopic({ rows }: { rows: Row[] }) {
  const { t } = useTranslation();
  const work = useContext(WorkContext);
  if (!work) return null;
  const askable = keysOf(rows).filter(work.canAsk);
  if (askable.length === 0) return null;
  const unknown = askable.filter((key) => work.origin(key) === null);
  const keys = unknown.length > 0 ? unknown : askable;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t pt-3">
      <Button
        size="sm"
        variant="outline"
        disabled={work.asking}
        onClick={() => work.onAsk(keys)}
      >
        <RefreshCw className="size-4" />{" "}
        {unknown.length > 0
          ? t("Ask the device for what is not known ({{count}})", {
              count: keys.length,
            })
          : t("Ask the device for this topic again ({{count}})", {
              count: keys.length,
            })}
      </Button>
      <span className="text-xs text-muted-foreground">
        {t(
          "One short message per setting, three per message the device sends: about {{count}} of its messages.",
          { count: Math.ceil(keys.length / 3) },
        )}
      </span>
    </div>
  );
}

/**
 * A device's settings by topic (decision D432): the guided panels of the Smart Parks settings
 * app, read against what Protect knows. A topic is one line with its sentence; a click opens
 * its settings in plain words, one topic at a time. The texts of the panels are the app's own
 * and stay English (phase 50, "Not in this phase").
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
                  <AskTopic rows={view.rows} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </WorkContext.Provider>
  );
}

function Rows({ rows }: { rows: Row[] }) {
  return (
    <div className="space-y-3">
      {rows.map((row) =>
        row.kind === "group" ? (
          <Group key={row.id} group={row} />
        ) : row.kind === "matrix" ? (
          <Matrix key={row.id} matrix={row} />
        ) : (
          <Field key={row.id} row={row} />
        ),
      )}
    </div>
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
  const key = row.keys.length === 1 ? row.keys[0] : null;
  const [editing, setEditing] = useState<DraftValue | null | undefined>(
    undefined,
  );
  const edit = row.edit;
  const drafted = key !== null && work !== null && key in work.draft;
  const origin = key && work ? work.origin(key) : null;
  const way = key && work ? work.onItsWay(key) : null;
  const mayChange = Boolean(
    work && edit && !row.inactive && work.canChange(edit.key),
  );
  const mayAsk = Boolean(work && key && work.canAsk(key));
  const fact = work && edit ? work.fact(edit.key) : null;
  function start() {
    if (!work || !edit || !fact) return;
    const current = drafted ? work.draft[edit.key] : fact.value;
    setEditing(
      typeof current === "boolean" || typeof current === "number"
        ? current
        : edit.control === "toggle"
          ? false
          : null,
    );
  }
  return (
    <div>
      <div
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]",
          row.inactive && "text-muted-foreground",
        )}
      >
        <div className="flex items-center gap-1.5">
          <span title={row.keys.join(", ")}>{row.label}</span>
          <Help label={row.label} text={row.help} />
        </div>
        <div className="col-start-1 row-start-2 min-w-0 sm:col-start-2 sm:row-start-1">
          <div
            className={cn(
              "break-words tabular-nums",
              !row.inactive && row.value !== null && "font-medium",
            )}
          >
            {drafted && work && (
              <span className="mr-1 font-normal text-muted-foreground line-through">
                {work.before.get(row.id) ?? t("unknown")}
              </span>
            )}
            {row.value ?? (
              <span className="text-muted-foreground">{t("unknown")}</span>
            )}
            {drafted && (
              <Badge variant="outline" className="ml-2 font-normal">
                {t("draft")}
              </Badge>
            )}
          </div>
          {work && key && !drafted && (way ?? origin) && (
            <div className="text-xs font-normal text-muted-foreground">
              {way ?? origin}
            </div>
          )}
        </div>
        {work && (
          // the cell is kept when a row has no button, so the values stand in one column
          <div className="col-start-2 row-span-2 row-start-1 flex min-w-[4.5rem] items-start justify-end gap-0.5 sm:col-start-3 sm:row-span-1">
            {drafted && key && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={t("Undo the change of {{name}}", {
                  name: row.label,
                })}
                onClick={() => work.onDraft(key, undefined)}
              >
                <Undo2 className="size-4" />
              </Button>
            )}
            {mayChange && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={t("Change {{setting}}", { setting: row.label })}
                onClick={start}
              >
                <Pencil className="size-4" />
              </Button>
            )}
            {mayAsk && key && (
              <Button
                size="sm"
                variant="ghost"
                disabled={work.asking}
                aria-label={t("Ask the device for {{name}}", {
                  name: row.label,
                })}
                title={t("Ask the device for its value")}
                onClick={() => work.onAsk([key])}
              >
                <RefreshCw className="size-4" />
              </Button>
            )}
          </div>
        )}
      </div>
      {work && edit && fact && editing !== undefined && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-md border bg-background px-3 py-2">
          <SettingValueControl
            id={`change-${edit.key}`}
            edit={edit}
            value={editing}
            min={fact.min}
            max={fact.max}
            onChange={setEditing}
          />
          <div className="ml-auto flex gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditing(undefined)}
            >
              {t("Cancel")}
            </Button>
            <Button
              size="sm"
              disabled={
                editing === null ||
                (typeof editing === "number" &&
                  ((fact.min !== null && editing < fact.min) ||
                    (fact.max !== null && editing > fact.max)))
              }
              onClick={() => {
                if (editing === null || editing === undefined) return;
                // back to what the device has is no change
                work.onDraft(
                  edit.key,
                  editing === fact.value ? undefined : editing,
                );
                setEditing(undefined);
              }}
            >
              {t("Add to the changes")}
            </Button>
          </div>
        </div>
      )}
      {work &&
        !edit &&
        !row.inactive &&
        row.keys.some((k) => work.canChange(k)) && (
          <p className="text-xs text-muted-foreground">
            {t("Changed under All settings, below.")}
          </p>
        )}
      {row.inactive && row.reason && (
        <p className="text-xs text-muted-foreground">{row.reason}</p>
      )}
      {row.warnings.map((warning) => (
        <Callout key={warning} kind="warning" className="mt-1">
          {warning}
        </Callout>
      ))}
    </div>
  );
}

function Group({ group }: { group: GroupRow }) {
  const body = (
    <div className="space-y-3 pt-2">
      {group.summary && <p className="text-sm">{group.summary}</p>}
      {group.help && (
        <p className="text-xs text-muted-foreground">{group.help}</p>
      )}
      <Rows rows={group.rows} />
    </div>
  );
  if (group.advanced)
    return (
      <details className="rounded-md border bg-background px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium">
          {group.title}
        </summary>
        {body}
      </details>
    );
  return (
    <div className="rounded-md border bg-background px-3 py-2">
      <div className="text-sm font-medium">{group.title}</div>
      {body}
    </div>
  );
}

function Matrix({ matrix }: { matrix: MatrixRow }) {
  const { t } = useTranslation();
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
              {port.set.map((set, index) => (
                <td key={matrix.columns[index].key} className="px-2 py-1">
                  {!matrix.columns[index].known ? (
                    <span className="block text-center text-xs text-muted-foreground">
                      ?
                    </span>
                  ) : set ? (
                    <Check
                      className="mx-auto size-4 text-primary"
                      aria-label={t("yes")}
                    />
                  ) : (
                    <Minus
                      className="mx-auto size-3 text-muted-foreground/50"
                      aria-label={t("no")}
                    />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
