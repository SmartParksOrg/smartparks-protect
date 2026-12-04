import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type {
  RouteOption,
  SettingBatch,
  SettingBatchPreview,
} from "@/api/types";
import { Callout } from "@/components/common/Callout";
import { Field } from "@/components/common/FormField";
import { ProfileText } from "@/components/control/DownlinkPreview";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useMutationToast } from "@/hooks/useMutationToast";
import { durationWords } from "@/lib/settingStates";
import type { DraftValue } from "@/stores/settingDraft";

/** One change as the topics word it. */
export interface ReviewChange {
  key: string;
  label: string;
  before: string | null;
  after: string | null;
  value: DraftValue;
  warnings: string[];
}

/**
 * The changes of a draft before they leave (phase 53): each one in words, what the gate and
 * the device's firmware say about it, the network with what it does and how long it takes,
 * and the bytes for who wants them. Nothing is sent before "Send".
 */
export function SettingsReviewDialog({
  deviceId,
  changes,
  open,
  onClose,
  onSent,
}: {
  deviceId: string;
  changes: ReviewChange[];
  open: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const { t } = useTranslation();
  const [route, setRoute] = useState("");
  const [readBack, setReadBack] = useState<boolean | null>(null);
  const [typedName, setTypedName] = useState("");
  const routes = useQuery({
    queryKey: queryKeys.deviceRoutes(deviceId),
    queryFn: () => api.get<RouteOption[]>(`/api/v1/devices/${deviceId}/routes`),
    enabled: open,
    // a device that joined another network since the page loaded
    staleTime: 0,
  });
  // the browser's own route writes at once and is not a batch's
  const options = (routes.data ?? []).filter(
    (r) => r.available && !r.requires_client,
  );
  const chosen =
    options.find((r) => r.data_source_id === route) ??
    options.find((r) => r.default) ??
    options[0];
  const body = {
    items: changes.map((c) => ({
      kind: "write",
      setting: c.key,
      value: c.value,
    })),
    route_data_source_id: chosen?.data_source_id ?? null,
    read_back: readBack,
    typed_name: typedName || null,
  };
  const preview = useQuery({
    queryKey: [...queryKeys.settingBatch(deviceId), "preview", body],
    queryFn: () =>
      api.post<SettingBatchPreview>(
        `/api/v1/devices/${deviceId}/setting-batches/preview`,
        { body },
      ),
    enabled: open && changes.length > 0 && routes.isSuccess,
  });
  const send = useMutationToast({
    mutationFn: () =>
      api.post<SettingBatch>(`/api/v1/devices/${deviceId}/setting-batches`, {
        body,
      }),
    success: t(
      "Sent; the changes go to the device a few at a time and show here as they arrive",
    ),
    invalidate: [
      queryKeys.settingBatch(deviceId),
      queryKeys.deviceSettings(deviceId),
      queryKeys.deviceCommands(deviceId),
    ],
    onSuccess: onSent,
  });
  const span = (seconds: number) => {
    const words = durationWords(Math.round(seconds));
    return `${words.amount} ${t(words.unit)}`;
  };
  const p = preview.data;
  const judged = new Map((p?.items ?? []).map((i) => [i.setting, i]));
  const asksName = (p?.items ?? []).some((i) => i.typed_name);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("Send {{count}} changes to the device", {
              count: changes.length,
            })}
          </DialogTitle>
          <DialogDescription>
            {t(
              "Read them once more. Nothing leaves before you press Send, and what waits its turn can still be withdrawn.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <ul className="divide-y rounded-md border">
            {changes.map((change) => {
              const item = judged.get(change.key);
              return (
                <li key={change.key} className="space-y-1 px-3 py-2">
                  <div className="font-medium">{change.label}</div>
                  <div>
                    <span className="text-muted-foreground line-through">
                      {change.before ?? t("unknown")}
                    </span>{" "}
                    → {change.after}
                  </div>
                  {change.warnings.map((warning) => (
                    <Callout key={warning} kind="warning">
                      {warning}
                    </Callout>
                  ))}
                  {item && !item.allowed && item.reason && (
                    <Callout kind="error">
                      {t("Cannot be sent: {{reason}}.", {
                        reason: item.reason.replace(/\.$/, ""),
                      })}
                    </Callout>
                  )}
                  {item?.allowed && item.risk && item.risk !== "safe" && (
                    <p className="text-xs text-muted-foreground">
                      {item.risk_why}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {p?.reason && (
            <Callout kind="error">
              {t("Cannot be sent: {{reason}}.", {
                reason: p.reason.replace(/\.$/, ""),
              })}
            </Callout>
          )}
          {options.length > 1 ? (
            <Field label={t("Network")} htmlFor="batch-route">
              <Select
                value={chosen?.data_source_id ?? ""}
                onValueChange={setRoute}
              >
                <SelectTrigger id="batch-route">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map((r) => (
                    <SelectItem key={r.data_source_id} value={r.data_source_id}>
                      {r.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : (
            chosen && (
              <div className="text-xs font-medium">
                {t("Sent over {{route}}", { route: chosen.name })}
              </div>
            )
          )}
          <ProfileText profile={chosen?.profile} />
          {p && p.windows > 0 && (
            <p>
              {p.interval_seconds
                ? t(
                    "This device sends a message about every {{interval}}. The {{count}} changes take about {{windows}} of its messages, so expect about {{wait}}.",
                    {
                      interval: span(p.interval_seconds),
                      count: changes.length,
                      windows: p.windows,
                      wait: span(p.interval_seconds * p.windows),
                    },
                  )
                : t(
                    "The {{count}} changes take about {{windows}} of the device's messages. How often it sends one is not known.",
                    { count: changes.length, windows: p.windows },
                  )}
            </p>
          )}
          <label className="flex items-start gap-2">
            <Switch
              checked={p?.read_back ?? readBack ?? true}
              onCheckedChange={setReadBack}
            />
            <span>
              {t("Check each change with the device afterwards")}
              <span className="block text-xs text-muted-foreground">
                {t(
                  "The change then ends as confirmed by the device. It costs one more message each way.",
                )}
              </span>
            </span>
          </label>
          {asksName && (
            <Field
              label={t("Type the device's name to send this")}
              htmlFor="batch-typed-name"
            >
              <Input
                id="batch-typed-name"
                value={typedName}
                onChange={(e) => setTypedName(e.target.value)}
              />
            </Field>
          )}
          {p && (
            <details className="rounded-md border px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium">
                {t("Technical details")}
              </summary>
              <div className="space-y-1 pt-2 text-xs">
                {p.table_release && (
                  <div className="text-muted-foreground">
                    {t("Encoded from the table of firmware {{release}}", {
                      release: p.table_release,
                    })}
                  </div>
                )}
                {p.items.map((item) => (
                  <div key={item.setting} className="font-mono break-all">
                    {item.setting}
                    {item.payload_hex &&
                      ` · ${t("port")} ${item.f_port}: ${item.payload_hex}`}
                  </div>
                ))}
                <div className="text-muted-foreground">
                  {t("{{count}} downlinks in all", { count: p.downlinks })}
                </div>
              </div>
            </details>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("Back")}
          </Button>
          <Button
            disabled={send.isPending || !p?.allowed}
            onClick={() => send.mutate()}
          >
            {send.isPending ? t("Sending…") : t("Send")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
