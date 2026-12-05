import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { CommandItem, DeviceSettings } from "@/api/types";
import { stageOf } from "@/lib/commandStage";
import { formatTime } from "@/lib/format";
import { settingInWords, valueFromHex } from "@/lib/settingWords";
import { cn } from "@/lib/utils";

const SETTING_ACTIONS = ["REQUEST_SETTING", "SET_SETTING"];

const TONE = {
  waiting: "border-amber-500/50 bg-amber-500/10",
  sent: "border-sky-500/50 bg-sky-500/10",
  done: "border-emerald-600/50 bg-emerald-600/10",
  failed: "border-destructive/50 bg-destructive/10",
};

/**
 * What a command came to, in words (Tim, 2026-12-05, decision D475: the dialog showed the
 * device's answer as bytes in a JSON block). For a setting: its name as the Settings tab
 * has it and the value the device answered or confirmed, "Fix interval, 5 minutes". For
 * every other command one sentence. The bytes and the stages stay under "Technical details".
 */
export function CommandOutcome({ command }: { command: CommandItem }) {
  const { t } = useTranslation();
  const isSetting = SETTING_ACTIONS.includes(command.action_key);
  const key = String(command.parameters.setting ?? "");
  const settings = useQuery({
    queryKey: queryKeys.deviceSettings(command.device_id),
    queryFn: () =>
      api.get<DeviceSettings>(`/api/v1/devices/${command.device_id}/settings`),
    enabled: isSetting && key !== "",
  });
  const stage = stageOf(command.status);
  const at = formatTime(command.confirmed_at ?? command.updated_at);
  if (!isSetting || key === "") {
    const line =
      stage === "done"
        ? t("The device confirmed this, {{time}}.", { time: at })
        : stage === "sent"
          ? t("Sent to the device. Its confirmation has not come yet.")
          : stage === "waiting"
            ? t("Waiting until the device listens.")
            : command.status === "expired"
              ? t("The device did not answer in time.")
              : t("This did not reach the device.");
    return (
      <div className={cn("rounded-md border px-3 py-2", TONE[stage])}>
        {line}
      </div>
    );
  }
  const result = command.result as Record<string, unknown>;
  const item = settings.data?.items.find((x) => x.key === key);
  // an answer stored before the server read it into a value is read from its bytes here
  const fromBytes = (hex: unknown) =>
    item && typeof hex === "string" ? valueFromHex(item.type, hex) : null;
  const write = command.action_key === "SET_SETTING";
  const answered =
    result.value ?? fromBytes(result.hex) ?? (write ? null : undefined);
  const reported = result.reported_value ?? fromBytes(result.reported_hex);
  const shown =
    stage === "done"
      ? (answered ?? (write ? command.parameters.value : null))
      : write
        ? command.parameters.value
        : null;
  const words = settingInWords(settings.data, key, shown);
  const other =
    reported !== null && reported !== undefined
      ? settingInWords(settings.data, key, reported).value
      : null;
  const line = write
    ? stage === "done"
      ? t("The device confirmed the new value, {{time}}.", { time: at })
      : stage === "failed" && other
        ? t("Not changed: the device still reports {{value}}.", {
            value: other,
          })
        : command.status === "expired"
          ? t("The device did not confirm the new value in time.")
          : stage === "failed"
            ? t("The new value did not reach the device.")
            : stage === "sent"
              ? t("Sent to the device. Its confirmation has not come yet.")
              : t("The new value waits until the device listens.")
    : stage === "done"
      ? t("The device answered, {{time}}.", { time: at })
      : command.status === "expired"
        ? t("The device did not answer in time.")
        : stage === "failed"
          ? t("The question did not reach the device.")
          : stage === "sent"
            ? t("Asked. The device's answer has not come yet.")
            : t("The question waits until the device listens.");
  return (
    <div className={cn("rounded-md border px-3 py-2", TONE[stage])}>
      <div className="text-xs text-muted-foreground">{words.label}</div>
      {words.value !== null && (
        <div className="text-lg leading-tight font-semibold">
          {write && stage !== "done" && (
            <span className="text-sm font-normal text-muted-foreground">
              {t("New value")}:{" "}
            </span>
          )}
          {words.value}
        </div>
      )}
      <div className="mt-0.5 text-sm">{line}</div>
    </div>
  );
}
