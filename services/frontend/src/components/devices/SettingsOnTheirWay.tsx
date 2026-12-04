import { useTranslation } from "react-i18next";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { SettingBatch } from "@/api/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useMutationToast } from "@/hooks/useMutationToast";
import { formatAgo } from "@/lib/format";
import { ITEM_STATES } from "@/lib/settingStates";

const TONE: Record<string, string> = {
  confirmed: "border-primary/40 text-primary",
  differs: "border-destructive/40 text-destructive",
  failed: "border-destructive/40 text-destructive",
};

/**
 * The changes and questions Protect is feeding to the device (phase 53): one line each with
 * how it stands, and what a person can still do: withdraw what has not left, or send the
 * rest on after a change failed.
 */
export function SettingsOnTheirWay({
  deviceId,
  batch,
  label,
  words,
  canAct,
}: {
  deviceId: string;
  batch: SettingBatch;
  /** A setting's name for a person. */
  label: (key: string) => string;
  /** A value of a setting in words. */
  words: (key: string, value: unknown) => string;
  canAct: boolean;
}) {
  const { t } = useTranslation();
  const invalidate = [
    queryKeys.settingBatch(deviceId),
    queryKeys.deviceCommands(deviceId),
  ];
  const withdraw = useMutationToast({
    mutationFn: () =>
      api.post<SettingBatch>(
        `/api/v1/devices/${deviceId}/setting-batches/${batch.id}/withdraw`,
      ),
    success: t("Withdrawn; what was with the network already still arrives"),
    invalidate,
  });
  const resume = useMutationToast({
    mutationFn: () =>
      api.post<SettingBatch>(
        `/api/v1/devices/${deviceId}/setting-batches/${batch.id}/resume`,
      ),
    success: t("The rest is sent on"),
    invalidate,
  });
  const waiting = batch.items.filter((i) => i.state === "waiting").length;
  const open = batch.status === "active" || batch.status === "stopped";
  return (
    <div className="rounded-md border">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-sm font-medium">
        {open ? t("On their way to the device") : t("The last send")}
        <span className="font-normal text-muted-foreground">
          {batch.route_name && t("over {{route}}", { route: batch.route_name })}{" "}
          · {formatAgo(batch.created_at)}
        </span>
        {canAct && waiting > 0 && (
          <span className="ml-auto flex gap-2">
            {batch.status === "stopped" && (
              <Button
                size="sm"
                variant="outline"
                disabled={resume.isPending}
                onClick={() => resume.mutate()}
              >
                {t("Send the rest")}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={withdraw.isPending}
              onClick={() => withdraw.mutate()}
            >
              {t("Withdraw the rest ({{count}})", { count: waiting })}
            </Button>
          </span>
        )}
      </div>
      {batch.status === "stopped" && (
        <p className="border-b px-3 py-2 text-sm text-destructive">
          {t(
            "A change failed, so the rest was not sent. Send the rest on, or withdraw it.",
          )}
        </p>
      )}
      <ul className="divide-y text-sm">
        {batch.items.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5"
          >
            <span className="min-w-0">
              {item.kind === "write"
                ? t("{{name}} to {{value}}", {
                    name: label(item.setting),
                    value: words(item.setting, item.value),
                  })
                : t("Asked: {{name}}", { name: label(item.setting) })}
            </span>
            <Badge
              variant="outline"
              className={`ml-auto font-normal ${TONE[item.state] ?? ""}`}
            >
              {t(ITEM_STATES[item.state] ?? item.state)}
            </Badge>
            {/* the badge says "another value"; the bytes of it are under the command */}
            {item.detail && item.state === "failed" && (
              <span className="w-full text-xs text-muted-foreground">
                {item.detail}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
