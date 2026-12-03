import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { ClockRepair, ClockRepairResult } from "@/api/types";
import { Callout } from "@/components/common/Callout";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { invalidateRecords } from "@/hooks/useCuration";
import { useMutationToast } from "@/hooks/useMutationToast";
import { clockBulkJobLink } from "@/lib/curation";
import { formatDuration, formatTime } from "@/lib/format";

/** The clock repair of one device (decisions D450 and D451): what Protect measured from the
 * records that arrived live, what the repair does with it, and one button that does it. The
 * device page's notice and the Curation page open it; nothing is typed. */
export function ClockRepairDialog({
  projectId,
  deviceId,
  deviceName,
  open,
  onOpenChange,
  onStarted,
}: {
  projectId: string;
  deviceId: string;
  deviceName?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted?: (result: ClockRepairResult) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [remember, setRemember] = useState(true);
  const base = `/api/v1/projects/${projectId}/curation`;
  const repair = useQuery({
    queryKey: queryKeys.clockRepair(projectId, deviceId),
    queryFn: () =>
      api.get<ClockRepair>(`${base}/clock-repair`, {
        query: { device_id: deviceId },
      }),
    enabled: open && Boolean(projectId) && Boolean(deviceId),
    // measured anew at every opening, and followed while a repair runs: a figure from
    // before the repair would offer the same records again
    staleTime: 0,
    gcTime: 0,
    refetchInterval: (q) =>
      q.state.data?.in_progress === "applying" ? 3_000 : false,
  });
  const start = useMutationToast({
    mutationFn: () =>
      api.post<ClockRepairResult>(`${base}/clock-repair`, {
        body: { device_id: deviceId, remember, comment: null },
      }),
    success: (r: ClockRepairResult) =>
      r.pending
        ? t("Repair proposed; it runs once another person approves it")
        : t("Repair started: {{count}} records move back and become valid", {
            count: r.jobs.reduce((sum, j) => sum + j.affected_count, 0),
          }),
    onSuccess: (r) => {
      void client.invalidateQueries({
        queryKey: ["projects", projectId, "curation"],
      });
      invalidateRecords(client, projectId);
      onStarted?.(r);
      onOpenChange(false);
    },
  });
  const data = repair.data;
  const held = (data?.positions ?? 0) + (data?.measurements ?? 0);
  const covered = (data?.stretches ?? []).reduce(
    (sum, s) => sum + s.positions + s.measurements,
    0,
  );
  const jobsLink = `/projects/${projectId}/analyze/curation?tab=jobs`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {deviceName
              ? t("Correct the clock of {{name}}", { name: deviceName })
              : t("Correct the device clock")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "A record that arrived live was made about when it arrived, so the gap between its device time and its arrival is the clock's error. The repair moves the records back by that error and makes them valid; every change stays on file and can be reverted.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {repair.isPending && (
            <p className="text-muted-foreground">{t("Measuring the clock…")}</p>
          )}
          {repair.error && (
            <Callout kind="error">{repair.error.message}</Callout>
          )}
          {data?.in_progress && (
            <Callout kind="info">
              {data.in_progress === "pending"
                ? t(
                    "A repair of this device waits for another person's approval.",
                  )
                : t(
                    "A repair of this device is running. The notice goes when it is done.",
                  )}{" "}
              <Link className="underline" to={jobsLink}>
                {t("Open the bulk jobs")}
              </Link>
            </Callout>
          )}
          {data && held === 0 && !data.in_progress && (
            <p className="text-muted-foreground">
              {t("No record of this device is held for a clock ahead.")}
            </p>
          )}
          {data?.stretches.map((s) => (
            <div
              key={s.time_from}
              className="space-y-1 rounded-md border px-3 py-2"
            >
              <p className="font-medium">
                {t("The clock ran {{error}} ahead", {
                  error: formatDuration(s.offset_seconds),
                })}
              </p>
              <p>
                {t(
                  "{{count}} records dated {{from}} to {{to}} move to {{newFrom}} to {{newTo}}.",
                  {
                    count: s.positions + s.measurements,
                    from: formatTime(s.time_from),
                    to: formatTime(s.time_to),
                    newFrom: formatTime(s.corrected_from),
                    newTo: formatTime(s.corrected_to),
                  },
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  "{{positions}} positions, {{measurements}} measurements. Measured on {{count}} records that arrived live; they agree within {{spread}}.",
                  {
                    positions: s.positions,
                    measurements: s.measurements,
                    count: s.measured,
                    spread: formatDuration(s.spread_seconds),
                  },
                )}
              </p>
            </div>
          ))}
          {data && held > 0 && data.stretches.length === 0 && (
            <Callout kind="warning">
              {t(
                "None of the {{count}} held records arrived live, so there is no arrival to measure the clock against. A bulk job with a time offset you choose can still move them.",
                { count: held },
              )}{" "}
              <Link
                className="underline"
                to={clockBulkJobLink(projectId, deviceId, data.until)}
              >
                {t("Open a bulk job for this device")}
              </Link>
            </Callout>
          )}
          {data && data.stretches.length > 0 && held > covered && (
            <p className="text-xs text-muted-foreground">
              {t(
                "{{count}} more records have no live arrival near them and are left as they are.",
                { count: held - covered },
              )}{" "}
              <Link
                className="underline"
                to={clockBulkJobLink(projectId, deviceId, data.until)}
              >
                {t("Open a bulk job for this device")}
              </Link>
            </p>
          )}
          {data && data.stretches.length > 0 && !data.in_progress && (
            <div className="flex items-start gap-2">
              <Switch
                id="clock-remember"
                className="mt-0.5"
                checked={remember}
                onCheckedChange={setRemember}
              />
              <label htmlFor="clock-remember">
                {t("Correct new records as they arrive")}
                <span className="block text-xs text-muted-foreground">
                  {t(
                    "The newest error is kept as the device's known clock error. A record that arrives live with that same error is corrected at once, so the device stays on the map; a record with another error is held as before.",
                  )}
                </span>
              </label>
            </div>
          )}
          {data?.requires_approval && data.stretches.length > 0 && (
            <Callout kind="info">
              {t(
                "This project requires approval: the repair is proposed and runs once another person approves it.",
              )}
            </Callout>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("Cancel")}
          </Button>
          <Button
            disabled={
              !data ||
              data.stretches.length === 0 ||
              Boolean(data.in_progress) ||
              start.isPending
            }
            onClick={() => start.mutate()}
          >
            {data?.requires_approval
              ? t("Propose the repair")
              : t("Correct {{count}} records", { count: covered })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
