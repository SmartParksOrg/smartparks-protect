import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Info, Settings2 } from "lucide-react";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { DeviceBattery } from "@/api/types";
import { BatteryCurve } from "@/components/devices/BatteryCurve";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMutationToast } from "@/hooks/useMutationToast";
import { batterySourceLabel } from "@/lib/battery";
import { cn } from "@/lib/utils";

const DEFAULT = "__default__";

const TONE: Record<string, string> = {
  ok: "bg-emerald-600",
  warn: "bg-amber-500",
  critical: "bg-red-600",
};

/**
 * The battery this device carries (decision D248), kept to what a person looks for (Tim,
 * 2026-12-04): how the battery stands now and which type it is. A voltage means nothing
 * without the chemistry, so the type decides the thresholds and the share of charge; how
 * that works, with a picture of the chemistry's curve, is behind the info sign, and the
 * type is changed behind the settings sign.
 */
export function BatteryCard({
  deviceId,
  canEdit,
}: {
  deviceId: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const battery = useQuery({
    queryKey: queryKeys.deviceBattery(deviceId),
    queryFn: () =>
      api.get<DeviceBattery>(`/api/v1/devices/${deviceId}/battery`),
  });
  const save = useMutationToast({
    mutationFn: (key: string | null) =>
      api.put<DeviceBattery>(`/api/v1/devices/${deviceId}/battery`, {
        body: { battery_type: key },
      }),
    invalidate: [
      queryKeys.deviceBattery(deviceId),
      queryKeys.device(deviceId),
      ["devices"],
    ],
    success: (b) =>
      b.source === "device"
        ? t("Battery type saved")
        : t("The battery type is cleared; the device type decides again"),
  });
  const b = battery.data;
  const chosen = b?.types.find((type) => type.key === b.battery_type);
  const words: Record<string, string> = {
    ok: t("Good"),
    warn: t("Getting low"),
    critical: t("Nearly empty"),
  };
  return (
    <Card>
      <CardHeader className="flex flex-row items-center gap-1">
        <CardTitle className="flex-1">{t("Battery")}</CardTitle>
        {b && (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label={t("How the battery is judged")}
              >
                <Info className="size-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 space-y-2 text-sm">
              <p>
                {t(
                  "A voltage means little on its own: 3.60 V is a full primary lithium cell and a half-empty lithium-ion one. So the battery type decides what a reading means.",
                )}
              </p>
              {chosen ? (
                <>
                  <BatteryCurve
                    curve={(chosen.curve ?? []) as Array<[number, number]>}
                    warnV={chosen.warn_v}
                    criticalV={chosen.critical_v}
                    voltage={b.voltage ?? null}
                    percent={b.percent ?? null}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "The line is this type's voltage as it runs down. Amber starts below {{warn}} V, red below {{critical}} V. The dot is the last reading.",
                      {
                        warn: chosen.warn_v.toFixed(2),
                        critical: chosen.critical_v.toFixed(2),
                      },
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">{chosen.note}</p>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Without a battery type the voltage is judged by the driver's own thresholds, which fit one chemistry only.",
                  )}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {t("The type comes from: {{source}}.", {
                  source: batterySourceLabel(b.source, t),
                })}
              </p>
            </PopoverContent>
          </Popover>
        )}
        {b && canEdit && (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label={t("Change the battery type")}
              >
                <Settings2 className="size-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 space-y-2 text-sm">
              <p className="font-medium">{t("Battery type")}</p>
              <Select
                value={b.battery_type ?? DEFAULT}
                disabled={save.isPending}
                onValueChange={(v) => save.mutate(v === DEFAULT ? null : v)}
              >
                <SelectTrigger
                  className="w-full"
                  aria-label={t("Battery type")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT}>
                    {b.default_battery_type
                      ? t("Follow {{source}}", {
                          source: batterySourceLabel(b.default_source, t),
                        })
                      : t("Not known")}
                  </SelectItem>
                  {b.types.map((type) => (
                    <SelectItem key={type.key} value={type.key}>
                      {type.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t(
                  "The type sets the thresholds and the share of charge shown for this device.",
                )}
              </p>
            </PopoverContent>
          </Popover>
        )}
      </CardHeader>
      <CardContent className="space-y-1 text-sm">
        {!b ? (
          <p className="text-muted-foreground">{t("Loading…")}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {b.level && (
                <span
                  aria-hidden
                  className={cn("size-2.5 rounded-full", TONE[b.level])}
                />
              )}
              <span className="text-lg font-semibold tabular-nums">
                {b.voltage == null
                  ? t("No reading yet")
                  : b.percent == null
                    ? `${b.voltage.toFixed(2)} V`
                    : t("{{percent}}%", { percent: b.percent })}
              </span>
              {b.voltage != null && b.percent != null && (
                <span className="text-muted-foreground tabular-nums">
                  {b.voltage.toFixed(2)} V
                </span>
              )}
              {b.level && <span>{words[b.level]}</span>}
            </div>
            <p className="text-muted-foreground">
              {chosen ? chosen.label : t("Battery type not known")}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
