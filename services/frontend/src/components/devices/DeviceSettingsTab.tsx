import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Bluetooth, Check, Pencil, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type {
  ActionAvailability,
  CommandItem,
  DeviceSetting,
  DeviceSettings,
  RouteOption,
  SettingBatch,
} from "@/api/types";
import { Callout } from "@/components/common/Callout";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import {
  DownlinkPreview,
  ProfileText,
} from "@/components/control/DownlinkPreview";
import { Field } from "@/components/common/FormField";
import { SettingsFilesCard } from "@/components/devices/SettingsFilesCard";
import { SettingsOnTheirWay } from "@/components/devices/SettingsOnTheirWay";
import {
  type PanelWork,
  SettingsPanels,
} from "@/components/devices/SettingsPanels";
import {
  type ReviewChange,
  SettingsReviewDialog,
} from "@/components/devices/SettingsReviewDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useCommandPreview } from "@/hooks/useCommandPreview";
import { useMutationToast } from "@/hooks/useMutationToast";
import { useWebBle } from "@/hooks/useWebBle";
import { formatAgo } from "@/lib/format";
import { t } from "@/lib/i18nMark";
import { engine, panels } from "@/vendor/ble-settings-app";
import {
  buildPanels,
  displayName,
  type FieldRow,
  type PanelView,
  type Row,
  settingsOfFirmware,
} from "@/lib/settingsPanels";
import { ITEM_STATES } from "@/lib/settingStates";
import { type DraftValue, useSettingDraftStore } from "@/stores/settingDraft";

const NO_DRAFT: Record<string, DraftValue> = {};

/** The names an action offers for its `setting` parameter on this device (decision D455). */
function namesOf(action: ActionAvailability | undefined): Set<string> {
  const properties = (action?.parameters_schema.properties ?? {}) as Record<
    string,
    { oneOf?: Array<{ const: string }> }
  >;
  return new Set((properties.setting?.oneOf ?? []).map((c) => c.const));
}

/** Every field row of the topics, groups opened. */
function fieldRows(views: PanelView[]): FieldRow[] {
  const found: FieldRow[] = [];
  const walk = (rows: Row[]) => {
    for (const row of rows)
      if (row.kind === "field") found.push(row);
      else if (row.kind === "group") walk(row.rows);
  };
  for (const view of views) walk(view.rows);
  return found;
}

const SOURCE_LABELS: Record<string, string> = {
  frame: t("the device reported it"),
  ble: t("read over Bluetooth"),
  command: t("sent by Protect"),
  manual: t("entered by a person"),
  file: t("from a settings file"),
};

/** A setting's value as words, with its unit. */
function showValue(s: DeviceSetting, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (s.type === "bool") return value ? "on" : "off";
  if (s.type === "byte_array" || s.type === "string") return String(value);
  const n = Number(value);
  if (s.unit === "s" && n >= 3600 && n % 3600 === 0) return `${n / 3600} h`;
  if (s.unit === "s" && n >= 60 && n % 60 === 0) return `${n / 60} min`;
  return s.unit ? `${n} ${s.unit}` : String(n);
}

/**
 * The Settings tab of a device (decisions D228 to D231): every setting of the type's
 * catalogue, grouped, with the value Protect knows, where it came from and when; unknown
 * ones greyed. "Request all settings" asks the device to report them, "Set" sends a new
 * value through the command pipeline, "Record" keeps a value a person knows without sending.
 */
export function DeviceSettingsTab({
  deviceId,
  canControl,
  canRecord,
  settingsFiles,
}: {
  deviceId: string;
  canControl: boolean;
  canRecord: boolean;
  /** The type's driver has settings files (OpenCollar: the ble-settings-app's format). */
  settingsFiles: boolean;
}) {
  const { t } = useTranslation();
  const settings = useQuery({
    queryKey: queryKeys.deviceSettings(deviceId),
    queryFn: () =>
      api.get<DeviceSettings>(`/api/v1/devices/${deviceId}/settings`),
    refetchInterval: 30_000,
  });
  const actions = useQuery({
    queryKey: queryKeys.deviceActions(deviceId),
    queryFn: () =>
      api.get<ActionAvailability[]>(`/api/v1/devices/${deviceId}/actions`),
    enabled: canControl,
  });
  const [filter, setFilter] = useState("");
  const [unknownToo, setUnknownToo] = useState(true);
  const [editing, setEditing] = useState<DeviceSetting | null>(null);
  const [allOpen, setAllOpen] = useState(false);
  // a device connected in this browser reports its whole table over Bluetooth for free;
  // over LoRaWAN or satellite a full report costs power and arrives in one part only
  const ble = useWebBle(deviceId);
  const readAll = useMutationToast({
    mutationFn: async () => {
      const session = ble.session;
      if (!session)
        throw new Error(t("The device is not connected over Bluetooth"));
      const read = await ble.readSettings(session);
      return read?.values.size ?? 0;
    },
    success: (n: number) =>
      t("{{count}} settings read over Bluetooth", { count: n }),
    invalidate: [queryKeys.deviceSettings(deviceId)],
  });
  const request = useMutationToast({
    mutationFn: () =>
      api.post<CommandItem>(`/api/v1/devices/${deviceId}/commands`, {
        body: {
          action_key: "REQUEST_SETTINGS",
          parameters: {},
          confirmed: true,
        },
      }),
    success: t(
      "The device is asked for its settings; they fill in as they arrive.",
    ),
    invalidate: [queryKeys.deviceCommands(deviceId)],
  });
  const available = new Set(
    (actions.data ?? []).filter((a) => a.available).map((a) => a.key),
  );
  const s = settings.data;
  // the topics, names and rules are those of the Smart Parks settings app, which knows
  // OpenCollar devices alone (decision D432)
  const named = s?.driver_key === "opencollar";
  const draft = useSettingDraftStore((d) => d.drafts[deviceId]) ?? NO_DRAFT;
  const setDraft = useSettingDraftStore((d) => d.set);
  const removeDraft = useSettingDraftStore((d) => d.remove);
  const clearDraft = useSettingDraftStore((d) => d.clear);
  const [reviewing, setReviewing] = useState(false);
  // asking for much at once costs the device airtime and power: a person says yes first
  const [confirmAll, setConfirmAll] = useState(false);
  const [confirmAsk, setConfirmAsk] = useState<string[] | null>(null);
  // the topics as the device has them, and as they would be with the draft: a row that
  // depends on a drafted one follows it
  const [plain, topics] = useMemo(() => {
    if (!s || !named) return [[], []];
    const build = (over: Record<string, DraftValue>) =>
      buildPanels({
        settings: settingsOfFirmware(s.items, s.device_firmware ?? null).map(
          (item) =>
            item.key in over ? { ...item, value: over[item.key] } : item,
        ),
        families: s.families ?? false,
        ports: s.ports ?? {},
        firmware: s.device_firmware ?? null,
        // what a main switch that is turned on again goes back to
        remembered: Object.fromEntries(
          s.items
            .filter((item) => item.value !== null && item.value !== undefined)
            .map((item) => [item.key, item.value]),
        ),
      });
    const base = build({});
    return [base, Object.keys(draft).length > 0 ? build(draft) : base];
  }, [s, named, draft]);
  const batch = useQuery({
    queryKey: queryKeys.settingBatch(deviceId),
    queryFn: () =>
      api.get<SettingBatch | null>(
        `/api/v1/devices/${deviceId}/setting-batches/current`,
      ),
    enabled: named,
    refetchInterval: (query) =>
      ["active", "stopped"].includes(query.state.data?.status ?? "")
        ? 15_000
        : 60_000,
  });
  const askFor = useMutationToast({
    mutationFn: (keys: string[]) =>
      api.post<SettingBatch>(`/api/v1/devices/${deviceId}/setting-batches`, {
        body: { items: keys.map((key) => ({ kind: "read", setting: key })) },
      }),
    success: t("Asked; the value shows here when the device answers"),
    invalidate: [
      queryKeys.settingBatch(deviceId),
      queryKeys.deviceCommands(deviceId),
    ],
  });
  const byKey = useMemo(
    () => new Map((s?.items ?? []).map((item) => [item.key, item])),
    [s],
  );
  const find = (key: string) => (actions.data ?? []).find((a) => a.key === key);
  const writable = namesOf(find("SET_SETTING"));
  const askable = namesOf(find("REQUEST_SETTING"));
  const maySend = canControl && available.has("SET_SETTING");
  const mayAsk = canControl && available.has("REQUEST_SETTING");
  const whyNot = canControl
    ? ((find("SET_SETTING")?.available === false
        ? find("SET_SETTING")?.reason
        : null) ?? null)
    : null;
  const before = useMemo(
    () => new Map(fieldRows(plain).map((row) => [row.id, row.value])),
    [plain],
  );
  // the newest item per setting of a send that is still under way
  const under = new Map<string, string>();
  if (["active", "stopped"].includes(batch.data?.status ?? ""))
    for (const item of batch.data?.items ?? [])
      if (!["confirmed", "withdrawn"].includes(item.state))
        under.set(item.setting, item.state);
  const work: PanelWork | null =
    named && (maySend || mayAsk)
      ? {
          before,
          draft,
          origin: (key) => {
            const item = byKey.get(key);
            if (!item || item.value === null || item.value === undefined)
              return null;
            return [
              t(SOURCE_LABELS[item.source ?? ""] ?? item.source ?? ""),
              item.status === "sent" ? t("not yet confirmed") : "",
              item.observed_at ? formatAgo(item.observed_at) : "",
            ]
              .filter(Boolean)
              .join(" · ");
          },
          fact: (key) => {
            const item = byKey.get(key);
            return {
              min: typeof item?.min === "number" ? item.min : null,
              max: typeof item?.max === "number" ? item.max : null,
            };
          },
          onItsWay: (key) =>
            under.has(key) ? t(ITEM_STATES[under.get(key) ?? ""] ?? "") : null,
          canAsk: (key) => mayAsk && askable.has(key),
          canChange: (key) => maySend && writable.has(key),
          onDraft: (writes) => {
            for (const write of writes) {
              const has = byKey.get(write.key)?.value;
              // back to what the device has is no change
              if (
                has !== null &&
                has !== undefined &&
                String(has).toLowerCase() === String(write.value).toLowerCase()
              )
                removeDraft(deviceId, write.key);
              else setDraft(deviceId, write.key, write.value);
            }
          },
          onUndo: (keys) => keys.forEach((key) => removeDraft(deviceId, key)),
          // one setting is one short message; a topic's worth is asked about first
          onAsk: (keys) =>
            keys.length > 1 ? setConfirmAsk(keys) : askFor.mutate(keys),
          asking: askFor.isPending,
        }
      : null;
  // one line per changed setting, in the order the device should get them (the app's own
  // rule: a switch that enables comes after what it enables, one that disables before)
  const drafted = fieldRows(topics);
  const changes: ReviewChange[] = engine
    .planWriteOrder(
      Object.entries(draft).map(([key, value]) => ({ key, value })),
      panels,
    )
    .map(({ key, value }) => {
      const item = byKey.get(key);
      // a row that is this setting alone, and the only row of it, says it in its own words;
      // a setting several rows share (a switch and its interval, the bytes of one value)
      // is said by its own name and value
      const rowsOf = drafted.filter((r) => r.keys.includes(key));
      const single = rowsOf.filter((r) => r.keys.length === 1);
      const row = single.length === 1 ? single[0] : null;
      const own = row !== null;
      const words = (v: unknown) =>
        item ? showValue(item, v) : String(v ?? "");
      const secret = rowsOf.some((r) => r.edit?.secret);
      return {
        key,
        label: row && own ? row.label : named ? displayName(key) : key,
        before: secret
          ? null
          : row && own
            ? (before.get(row.id) ?? null)
            : item?.value === null || item?.value === undefined
              ? null
              : words(item.value),
        after: secret
          ? t("a new value")
          : row && own
            ? row.value
            : words(value),
        value,
        warnings: [
          ...new Set(
            drafted
              .filter((r) => r.keys.includes(key))
              .flatMap((r) => r.warnings),
          ),
        ],
      };
    });
  const rows = (s?.items ?? []).filter(
    (row) =>
      (unknownToo || row.value !== null) &&
      (!filter ||
        row.key.includes(filter.toLowerCase()) ||
        (named &&
          displayName(row.key).toLowerCase().includes(filter.toLowerCase())) ||
        (row.description ?? "").toLowerCase().includes(filter.toLowerCase()) ||
        (row.group ?? "").toLowerCase().includes(filter.toLowerCase())),
  );
  const groups = [...new Set(rows.map((r) => r.group ?? t("Other")))].sort();
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {s &&
            t(
              "{{known}} of {{total}} known; catalogue of firmware {{firmware}}",
              {
                known: s.known,
                total: s.items.length,
                firmware: s.firmware ?? "?",
              },
            )}
          {s?.device_firmware &&
            ` · ${t("device firmware {{v}}", { v: s.device_firmware })}`}
        </span>
        {ble.session ? (
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            disabled={readAll.isPending}
            onClick={() => readAll.mutate()}
          >
            <Bluetooth className="size-4" />{" "}
            {t("Read all settings over Bluetooth")}
          </Button>
        ) : (
          canControl &&
          available.has("REQUEST_SETTINGS") && (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              disabled={request.isPending}
              title={t(
                "Over LoRaWAN or satellite a full report costs the device power and only the first part arrives; connect it over Bluetooth on the Data tab to read everything, or ask for one setting at a time with the pencil.",
              )}
              onClick={() => setConfirmAll(true)}
            >
              <RefreshCw className="size-4" /> {t("Request all settings")}
            </Button>
          )
        )}
      </div>
      {!ble.session && (
        <p className="text-xs text-muted-foreground">
          {work
            ? t(
                "Open a topic to ask the device for a value or to change it. Changes collect below and leave together when you send them. A device connected over Bluetooth (Data tab) reports its whole table at no cost.",
              )
            : t(
                "A device connected over Bluetooth (Data tab) reports its whole table at no cost.",
              )}
        </p>
      )}
      {named && canControl && whyNot && (
        <Callout kind="info">
          {t("Settings cannot be changed from here: {{reason}}.", {
            reason: whyNot.replace(/\.$/, ""),
          })}
        </Callout>
      )}
      {batch.data && (
        <SettingsOnTheirWay
          deviceId={deviceId}
          batch={batch.data}
          label={(key) => (named ? displayName(key) : key)}
          words={(key, value) => {
            const item = byKey.get(key);
            return item ? showValue(item, value) : String(value);
          }}
          canAct={canControl}
        />
      )}
      {settings.isError && (
        <Callout kind="error">{settings.error.message}</Callout>
      )}
      {topics.length > 0 && <SettingsPanels views={topics} work={work} />}
      {changes.length > 0 && (
        <div className="sticky bottom-2 z-10 flex flex-wrap items-center gap-2 rounded-md border bg-background px-3 py-2 shadow-md">
          <span className="text-sm font-medium">
            {t("{{count}} changes ready", { count: changes.length })}
          </span>
          <span className="ml-auto flex gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => clearDraft(deviceId)}
            >
              {t("Discard")}
            </Button>
            <Button size="sm" onClick={() => setReviewing(true)}>
              {t("Review and send")}
            </Button>
          </span>
        </div>
      )}
      <ConfirmDialog
        open={confirmAll}
        onOpenChange={setConfirmAll}
        title={t("Ask the device for all its settings?")}
        description={t(
          "Over LoRaWAN or satellite this is heavy for the device: it answers with several long messages, which costs airtime and battery, and over a satellite also credits. Often only the first part arrives. Asking for one setting or one topic is much lighter, and over Bluetooth (Data tab) the whole table comes at no cost.",
        )}
        confirmLabel={t("Ask for all settings anyway")}
        pending={request.isPending}
        onConfirm={() => {
          request.mutate();
          setConfirmAll(false);
        }}
      />
      <ConfirmDialog
        open={confirmAsk !== null}
        onOpenChange={(open) => !open && setConfirmAsk(null)}
        title={t("Ask the device for {{count}} settings?", {
          count: confirmAsk?.length ?? 0,
        })}
        description={t(
          "Each setting is one short message to the device and one answer back: {{count}} messages each way, spread over about {{windows}} of the device's own messages. That costs airtime and battery, and over a satellite also credits.",
          {
            count: confirmAsk?.length ?? 0,
            windows: Math.ceil((confirmAsk?.length ?? 0) / 3),
          },
        )}
        confirmLabel={t("Ask for them")}
        destructive={false}
        pending={askFor.isPending}
        onConfirm={() => {
          if (confirmAsk) askFor.mutate(confirmAsk);
          setConfirmAsk(null);
        }}
      />
      <SettingsReviewDialog
        deviceId={deviceId}
        changes={changes}
        open={reviewing && changes.length > 0}
        onClose={() => setReviewing(false)}
        onSent={() => {
          clearDraft(deviceId);
          setReviewing(false);
        }}
      />
      {settingsFiles && (
        <SettingsFilesCard deviceId={deviceId} settings={s?.items ?? []} />
      )}
      {s && s.items.length === 0 && (
        <Callout kind="info">
          {t("This device type's driver publishes no settings catalogue.")}
        </Callout>
      )}
      {s && s.items.length > 0 && (
        <details
          className="group/all space-y-3"
          open={topics.length === 0 || allOpen}
          onToggle={(e) => setAllOpen(e.currentTarget.open)}
        >
          <summary className="cursor-pointer text-sm font-medium">
            {t("All settings")}
            <span className="ml-2 font-normal text-muted-foreground">
              {t(
                "every setting by its firmware name, with where its value came from; change one with the pencil",
              )}
            </span>
          </summary>
          <div className="flex flex-wrap items-center gap-2 pt-3">
            <Input
              placeholder={t("Filter settings")}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="h-8 max-w-xs"
            />
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={unknownToo} onCheckedChange={setUnknownToo} />
              {t("Show unknown settings")}
            </label>
          </div>
          {groups.map((group) => (
            <div key={group} className="rounded-md border">
              <div className="border-b bg-muted/40 px-3 py-1.5 text-sm font-medium">
                {group}
              </div>
              <div className="text-sm">
                {rows
                  .filter((r) => (r.group ?? t("Other")) === group)
                  .map((row) => {
                    const known = row.value !== null && row.value !== undefined;
                    return (
                      <div
                        key={row.key}
                        className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-t px-3 py-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.6fr)_auto] sm:items-start ${known ? "" : "text-muted-foreground"}`}
                      >
                        <div className="min-w-0 sm:col-start-1 sm:row-start-1">
                          {named && <div>{displayName(row.key)}</div>}
                          <div className="font-mono text-xs break-all">
                            {row.key}
                          </div>
                          {row.description && (
                            <div className="text-xs text-muted-foreground">
                              {row.description}
                            </div>
                          )}
                        </div>
                        <div className="col-start-2 row-start-1 sm:col-start-4">
                          {(canControl || canRecord) && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setEditing(row)}
                              aria-label={t("Change {{setting}}", {
                                setting: row.key,
                              })}
                            >
                              <Pencil className="size-4" />
                            </Button>
                          )}
                        </div>
                        <div className="col-span-2 tabular-nums sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:pt-1">
                          {known ? (
                            <span
                              className={row.status === "sent" ? "italic" : ""}
                            >
                              {showValue(row, row.value)}
                            </span>
                          ) : (
                            <span className="text-xs">{t("unknown")}</span>
                          )}
                        </div>
                        <div className="col-span-2 text-xs text-muted-foreground sm:col-span-1 sm:col-start-3 sm:row-start-1 sm:pt-1">
                          {known ? (
                            <>
                              {t(
                                SOURCE_LABELS[row.source ?? ""] ??
                                  row.source ??
                                  "",
                              )}
                              {row.status === "sent" &&
                                ` · ${t("not yet confirmed")}`}
                              {row.observed_at &&
                                ` · ${formatAgo(row.observed_at)}`}
                            </>
                          ) : (
                            <>
                              {t("default {{value}}", {
                                value: showValue(row, row.default) || "–",
                              })}
                              {row.since_firmware &&
                                ` · ${t("since firmware {{v}}", { v: row.since_firmware })}`}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          ))}
        </details>
      )}
      <SettingDialog
        // a new setting starts with an empty value, the read-back as the route asks, no name
        key={editing?.key ?? "none"}
        deviceId={deviceId}
        setting={editing}
        canSend={canControl && available.has("SET_SETTING")}
        sendReason={
          canControl
            ? ((actions.data ?? []).find(
                (a) => a.key === "SET_SETTING" && !a.available,
              )?.reason ?? null)
            : null
        }
        canRequest={canControl && available.has("REQUEST_SETTING")}
        canRecord={canRecord}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

/** Set (a downlink through the command pipeline) or record (a person's knowledge) one value. */
function SettingDialog({
  deviceId,
  setting,
  canSend,
  sendReason,
  canRequest,
  canRecord,
  onClose,
}: {
  deviceId: string;
  setting: DeviceSetting | null;
  canSend: boolean;
  /** Why this person cannot send a setting to this device now, in the server's words. */
  sendReason: string | null;
  canRequest: boolean;
  canRecord: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [on, setOn] = useState(false);
  const [typedName, setTypedName] = useState("");
  // unset follows the route: asked back over LoRaWAN, not over the satellite, where the
  // answer costs a second message (decision D445)
  const [readBackChoice, setReadBack] = useState<boolean | null>(null);
  const routes = useQuery({
    queryKey: queryKeys.deviceRoutes(deviceId),
    queryFn: () => api.get<RouteOption[]>(`/api/v1/devices/${deviceId}/routes`),
    enabled: canSend && setting !== null,
  });
  const route = (routes.data ?? []).find((r) => r.default);
  const readBack = readBackChoice ?? route?.channel !== "iridium";
  const value =
    setting?.type === "bool"
      ? on
      : setting?.type === "string" || setting?.type === "byte_array"
        ? text
        : Number(text);
  const valid =
    setting !== null &&
    (setting.type === "bool" ||
      (text.trim() !== "" &&
        (setting.type === "string" ||
          setting.type === "byte_array" ||
          Number.isFinite(Number(text)))));
  const send = useMutationToast({
    mutationFn: () =>
      api.post<CommandItem>(`/api/v1/devices/${deviceId}/commands`, {
        body: {
          action_key: "SET_SETTING",
          parameters: { setting: setting?.key, value, read_back: readBack },
          confirmed: true,
          typed_name: typedName || null,
        },
      }),
    invalidate: [
      queryKeys.deviceSettings(deviceId),
      queryKeys.deviceCommands(deviceId),
    ],
    onSuccess: (command) => {
      // a command the gate or the network refused comes back as failed, with the reason
      if (command.status === "failed")
        toast.error(
          t("Not sent: {{reason}}.", {
            reason: (command.error_message ?? command.status).replace(
              /\.$/,
              "",
            ),
          }),
        );
      else {
        toast.success(
          readBack
            ? t(
                "Sent; the device is asked for the setting afterwards, and it shows as sent until it answers",
              )
            : t("Sent; the value shows as sent until the device reports it"),
        );
        onClose();
      }
    },
  });
  const preview = useCommandPreview(
    deviceId,
    canSend && valid && setting
      ? {
          action_key: "SET_SETTING",
          parameters: { setting: setting.key, value, read_back: readBack },
          typed_name: typedName || null,
        }
      : null,
  );
  const ask = useMutationToast({
    mutationFn: () =>
      api.post<CommandItem>(`/api/v1/devices/${deviceId}/commands`, {
        body: {
          action_key: "REQUEST_SETTING",
          parameters: { setting: setting?.key },
          confirmed: true,
        },
      }),
    success: t("Asked; the value shows here when the device answers"),
    invalidate: [queryKeys.deviceCommands(deviceId)],
    onSuccess: onClose,
  });
  const record = useMutationToast({
    mutationFn: () =>
      api.put<DeviceSetting>(
        `/api/v1/devices/${deviceId}/settings/${setting?.key}`,
        { body: { value } },
      ),
    success: t("Recorded as known"),
    invalidate: [queryKeys.deviceSettings(deviceId)],
    onSuccess: onClose,
  });
  return (
    <Dialog open={setting !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-mono">{setting?.key}</DialogTitle>
          <DialogDescription>
            {setting?.description ?? t("A setting of the device's firmware.")}{" "}
            {setting &&
              setting.type !== "bool" &&
              setting.min !== null &&
              setting.max !== null &&
              t("Range {{min}} to {{max}}{{unit}}.", {
                min: String(setting.min),
                max: String(setting.max),
                unit: setting.unit ? ` ${setting.unit}` : "",
              })}
          </DialogDescription>
        </DialogHeader>
        {setting && (
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              {setting.value !== null
                ? t("Known: {{value}} ({{source}})", {
                    value: showValue(setting, setting.value),
                    source: t(SOURCE_LABELS[setting.source ?? ""] ?? ""),
                  })
                : t("Not known yet; the default is {{value}}.", {
                    value: showValue(setting, setting.default) || "–",
                  })}
            </p>
            {setting.type === "bool" ? (
              <label className="flex items-center gap-2">
                <Switch checked={on} onCheckedChange={setOn} />
                {on ? t("on") : t("off")}
              </label>
            ) : (
              <Field
                label={
                  setting.unit
                    ? t("New value ({{unit}})", { unit: setting.unit })
                    : t("New value")
                }
                htmlFor="setting-value"
              >
                <Input
                  id="setting-value"
                  type={
                    setting.type === "string" || setting.type === "byte_array"
                      ? "text"
                      : "number"
                  }
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={
                    setting.type === "byte_array" ? t("hex bytes") : ""
                  }
                />
              </Field>
            )}
            {canSend && (
              <>
                <label className="flex items-start gap-2">
                  <Switch checked={readBack} onCheckedChange={setReadBack} />
                  <span>
                    {t("Ask the device for the setting afterwards")}
                    <span className="block text-xs text-muted-foreground">
                      {t(
                        "The change then ends as confirmed by the device. It costs one more message each way.",
                      )}
                    </span>
                  </span>
                </label>
                {route && (
                  <div>
                    <div className="text-xs font-medium">
                      {t("Sent over {{route}}", { route: route.name })}
                    </div>
                    <ProfileText profile={route.profile} />
                  </div>
                )}
                {valid && (
                  <DownlinkPreview
                    preview={preview.data}
                    typedName={typedName}
                    onTypedName={setTypedName}
                  />
                )}
              </>
            )}
            {!canSend && sendReason && (
              <Callout kind="info">
                {t("Cannot be sent: {{reason}}.", { reason: sendReason })}
              </Callout>
            )}
          </div>
        )}
        <DialogFooter className="sm:flex-wrap">
          <Button variant="outline" onClick={onClose}>
            {t("Cancel")}
          </Button>
          {canRequest && (
            <Button
              variant="outline"
              disabled={ask.isPending}
              onClick={() => ask.mutate()}
              title={t(
                "A few bytes each way: the way to read one setting over LoRaWAN or satellite",
              )}
            >
              <RefreshCw className="size-4" /> {t("Ask the device")}
            </Button>
          )}
          {canRecord && (
            <Button
              variant="outline"
              disabled={!valid || record.isPending}
              onClick={() => record.mutate()}
            >
              <Check className="size-4" /> {t("Record as known")}
            </Button>
          )}
          {canSend && (
            <Button
              disabled={
                !valid || send.isPending || preview.data?.allowed === false
              }
              onClick={() => send.mutate()}
            >
              {t("Send to the device")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
