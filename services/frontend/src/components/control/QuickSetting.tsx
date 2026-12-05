import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type {
  ActionAvailability,
  DeviceSettings,
  SettingBatch,
  SettingBatchPreview,
} from "@/api/types";
import { SettingValueControl } from "@/components/devices/SettingValueControl";
import { useHold } from "@/hooks/useHold";
import { useMutationToast } from "@/hooks/useMutationToast";
import { type Entered, validEntry } from "@/lib/settingEntry";
import {
  buildPanels,
  type FieldRow,
  type PanelView,
  type Row,
  settingsOfFirmware,
  type Write,
} from "@/lib/settingsPanels";
import { settingNames } from "@/lib/quickSetting";
import { durationWords } from "@/lib/settingStates";
import { cn } from "@/lib/utils";
import { engine, panels } from "@/vendor/ble-settings-app";

function fieldRows(rows: Row[]): FieldRow[] {
  return rows.flatMap((row) =>
    row.kind === "field"
      ? [row]
      : row.kind === "group"
        ? fieldRows(row.rows)
        : [],
  );
}

type Step =
  | { at: "topics" }
  | { at: "rows"; topic: string }
  | { at: "what"; topic: string; row: string }
  | { at: "value"; topic: string; row: string };

const ROW =
  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/60 disabled:opacity-40 disabled:hover:bg-transparent";

/**
 * One setting from the live map (Tim, 2026-12-05), inside the command sheet and no larger
 * than it: a topic, a setting of it, then ask the device what it has or change it, and for
 * a change the new value in the topic's own control, sent by pressing and holding. One step
 * shows at a time. What needs more than that (the typed name of a risky change, a choice of
 * network, several changes at once) stays on the device's Settings tab, which the last step
 * links to.
 */
export function QuickSetting({
  deviceId,
  projectId,
  actions,
  onBack,
  onDone,
}: {
  deviceId: string;
  projectId?: string;
  actions: ActionAvailability[];
  /** Back from the first step: to the commands. */
  onBack: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>({ at: "topics" });
  const [entered, setEntered] = useState<Entered>(null);
  const settings = useQuery({
    queryKey: queryKeys.deviceSettings(deviceId),
    queryFn: () =>
      api.get<DeviceSettings>(`/api/v1/devices/${deviceId}/settings`),
  });
  const s = settings.data;
  const find = (key: string) => actions.find((a) => a.key === key);
  const writable = settingNames(find("SET_SETTING"));
  const askable = settingNames(find("REQUEST_SETTING"));
  const byKey = new Map((s?.items ?? []).map((item) => [item.key, item]));
  const build = (over: Record<string, Write["value"]>): PanelView[] =>
    !s || s.driver_key !== "opencollar"
      ? []
      : buildPanels({
          settings: settingsOfFirmware(s.items, s.device_firmware ?? null).map(
            (item) =>
              item.key in over ? { ...item, value: over[item.key] } : item,
          ),
          families: s.families ?? false,
          ports: s.ports ?? {},
          firmware: s.device_firmware ?? null,
          remembered: Object.fromEntries(
            s.items
              .filter((item) => item.value !== null && item.value !== undefined)
              .map((item) => [item.key, item.value]),
          ),
        });
  const canAsk = (row: FieldRow) => row.keys.some((key) => askable.has(key));
  const canChange = (row: FieldRow) =>
    row.edit !== undefined && !row.inactive && writable.has(row.edit.key);
  // a topic with the rows a person can do something with from here
  const topics = build({})
    .map((view) => ({
      view,
      rows: fieldRows(view.rows).filter((r) => canAsk(r) || canChange(r)),
    }))
    .filter((x) => x.rows.length > 0);
  const topic =
    step.at === "topics"
      ? undefined
      : topics.find((x) => x.view.id === step.topic);
  const row =
    step.at === "what" || step.at === "value"
      ? topic?.rows.find((r) => r.id === step.row)
      : undefined;
  const edit = row?.edit;
  const fact = edit ? byKey.get(edit.key) : undefined;
  const min = typeof fact?.min === "number" ? fact.min : null;
  const max = typeof fact?.max === "number" ? fact.max : null;
  // the settings the entered value changes, without those the device already has so, in
  // the order the device should get them
  const changeOf = (): Write[] => {
    if (step.at !== "value" || !edit || entered === null) return [];
    if (!validEntry(edit, entered, min, max)) return [];
    const changed = edit.writes(entered).filter((write) => {
      const has = byKey.get(write.key)?.value;
      return (
        has === null ||
        has === undefined ||
        String(has).toLowerCase() !== String(write.value).toLowerCase()
      );
    });
    return engine.planWriteOrder(changed, panels);
  };
  const writes = changeOf();
  const writesKey = JSON.stringify(writes);
  // what the row reads with the change, in the topic's own words
  const after =
    writes.length === 0 || !row
      ? null
      : (build(Object.fromEntries(writes.map((w) => [w.key, w.value])))
          .flatMap((view) => fieldRows(view.rows))
          .find((r) => r.id === row.id) ?? null);
  // the server's word on the change, asked once the typing rests
  const [askedKey, setAskedKey] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAskedKey(writesKey), 400);
    return () => clearTimeout(timer);
  }, [writesKey]);
  const rested = askedKey === writesKey && writes.length > 0;
  const body = (list: Write[], route: string | null = null) => ({
    items: list.map((w) => ({ kind: "write", setting: w.key, value: w.value })),
    route_data_source_id: route,
    read_back: null,
    typed_name: null,
  });
  const preview = useQuery({
    queryKey: [...queryKeys.settingBatch(deviceId), "preview", body(writes)],
    queryFn: () =>
      api.post<SettingBatchPreview>(
        `/api/v1/devices/${deviceId}/setting-batches/preview`,
        { body: body(writes) },
      ),
    enabled: rested,
  });
  const p = rested ? preview.data : undefined;
  const typedName = (p?.items ?? []).some((i) => i.typed_name);
  const refusal =
    p?.reason ?? (p?.items ?? []).find((i) => !i.allowed)?.reason ?? null;
  const invalidate = [
    queryKeys.settingBatch(deviceId),
    queryKeys.deviceSettings(deviceId),
    queryKeys.deviceCommands(deviceId),
  ];
  const ask = useMutationToast({
    mutationFn: (keys: string[]) =>
      api.post<SettingBatch>(`/api/v1/devices/${deviceId}/setting-batches`, {
        body: { items: keys.map((key) => ({ kind: "read", setting: key })) },
      }),
    success: t("Asked; the value shows when the device answers"),
    invalidate,
    onSuccess: onDone,
  });
  const send = useMutationToast({
    mutationFn: () =>
      api.post<SettingBatch>(`/api/v1/devices/${deviceId}/setting-batches`, {
        body: body(writes, p?.route_data_source_id ?? null),
      }),
    success: t("Sent; the device gets it at its next message"),
    invalidate,
    onSuccess: onDone,
  });
  const ready =
    p !== undefined && p.allowed && !refusal && !typedName && !send.isPending;
  const hold = useHold(() => send.mutate(), !ready);
  const settingsTab = projectId
    ? `/projects/${projectId}/devices/${deviceId}?tab=settings`
    : null;
  const back = () => {
    if (step.at === "topics") onBack();
    else if (step.at === "rows") setStep({ at: "topics" });
    else if (step.at === "what") setStep({ at: "rows", topic: step.topic });
    else setStep({ at: "what", topic: step.topic, row: step.row });
  };
  const crumbs = [t("Setting"), topic?.view.title, row?.label].filter(Boolean);
  const wait =
    p && p.interval_seconds && p.windows > 0
      ? durationWords(Math.round(p.interval_seconds * p.windows))
      : null;
  return (
    <div className="text-sm">
      <div className="mb-1 flex items-center gap-1">
        <button
          type="button"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-muted/60"
          aria-label={t("Back")}
          title={t("Back")}
          onClick={back}
        >
          <ChevronLeft className="size-4" />
        </button>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {crumbs.slice(0, -1).map((c) => `${c} › `)}
          <span className="font-medium text-foreground">{crumbs.at(-1)}</span>
        </span>
        {settingsTab && (
          <Link
            to={settingsTab}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/60"
            aria-label={t("All settings of this device")}
            title={t("All settings of this device")}
          >
            <ArrowUpRight className="size-4" />
          </Link>
        )}
      </div>
      <div className="max-h-52 overflow-y-auto">
        {settings.isPending && (
          <div className="px-2 py-3 text-xs text-muted-foreground">
            {t("Loading…")}
          </div>
        )}
        {s && topics.length === 0 && (
          <div className="px-2 py-3 text-xs text-muted-foreground">
            {t("No setting of this device can be asked or changed from here.")}
          </div>
        )}
        {step.at === "topics" &&
          topics.map(({ view, rows }) => (
            <button
              key={view.id}
              type="button"
              className={ROW}
              onClick={() => setStep({ at: "rows", topic: view.id })}
            >
              <span className="min-w-0 flex-1 truncate">{view.title}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {rows.length}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          ))}
        {step.at === "rows" &&
          topic?.rows.map((r) => (
            <button
              key={r.id}
              type="button"
              className={ROW}
              title={r.help || undefined}
              onClick={() =>
                setStep({ at: "what", topic: step.topic, row: r.id })
              }
            >
              <span className="min-w-0 flex-1 truncate">{r.label}</span>
              <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                {r.edit?.secret ? "•••" : (r.value ?? t("unknown"))}
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          ))}
        {step.at === "what" && row && (
          <div className="space-y-1.5 px-1 pb-1">
            <div className="px-1 text-xs text-muted-foreground">
              {t("Now")}:{" "}
              <span className="text-foreground">
                {row.edit?.secret ? "•••" : (row.value ?? t("unknown"))}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                className="rounded-md border px-2 py-2 text-center hover:bg-muted/60 disabled:opacity-40"
                disabled={!canAsk(row) || ask.isPending}
                onClick={() =>
                  ask.mutate(row.keys.filter((key) => askable.has(key)))
                }
              >
                {t("Ask the device")}
              </button>
              <button
                type="button"
                className="rounded-md border border-primary px-2 py-2 text-center text-primary hover:bg-primary/10 disabled:opacity-40"
                disabled={!canChange(row)}
                title={row.inactive ? row.reason : undefined}
                onClick={() => {
                  setEntered(
                    row.edit?.secret ? null : (row.edit?.current ?? null),
                  );
                  setStep({ at: "value", topic: step.topic, row: row.id });
                }}
              >
                {t("Change")}
              </button>
            </div>
          </div>
        )}
        {step.at === "value" && row && edit && (
          <div className="space-y-2 px-1 pb-1">
            {row.help && (
              <p className="text-xs text-muted-foreground">{row.help}</p>
            )}
            <SettingValueControl
              id={`quick-${row.id}`}
              edit={edit}
              value={entered}
              min={min}
              max={max}
              onChange={setEntered}
            />
            {writes.length > 0 && !edit.secret && (
              <div className="text-xs">
                <span className="text-muted-foreground line-through">
                  {row.value ?? t("unknown")}
                </span>{" "}
                → {after?.value ?? ""}
              </div>
            )}
            {(after?.warnings ?? []).map((warning) => (
              <p key={warning} className="text-xs text-amber-700">
                {warning}
              </p>
            ))}
            {refusal && (
              <p className="text-xs text-destructive">
                {t("Cannot be sent: {{reason}}.", {
                  reason: refusal.replace(/\.$/, ""),
                })}
              </p>
            )}
            {!refusal && typedName && (
              <p className="text-xs text-amber-700">
                {t(
                  "This change asks for the device's name typed out. Send it from the Settings tab.",
                )}
              </p>
            )}
            <button
              type="button"
              disabled={!ready}
              aria-label={t("Press and hold to send")}
              className={cn(
                "relative w-full touch-none overflow-hidden rounded-md border border-primary px-2 py-2 text-center text-primary select-none disabled:border-border disabled:text-muted-foreground disabled:opacity-60",
              )}
              {...hold.handlers}
            >
              <span
                aria-hidden
                className="absolute inset-y-0 left-0 bg-primary/20"
                style={{ width: `${hold.progress * 100}%` }}
              />
              <span className="relative">
                {t("Hold to send")}
                {ready && wait && (
                  <span className="text-xs opacity-70">
                    {" · "}
                    {t("about {{amount}} {{unit}}", {
                      amount: wait.amount,
                      unit: t(wait.unit),
                    })}
                  </span>
                )}
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
