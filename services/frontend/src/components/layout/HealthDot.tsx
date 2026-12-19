import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";

import { api } from "@/api/client";
import { OpenSystemAlerts } from "@/components/admin/OpenSystemAlerts";
import { useOpenSystemAlerts } from "@/hooks/useOpenSystemAlerts";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  ACTIVITY_POLL_BUSY_MS,
  ACTIVITY_POLL_IDLE_MS,
  activityLine,
  isBusy,
  type ActivitySummary,
} from "@/lib/activity";
import { dotLevel, type StatusSummary } from "@/lib/health";
import { useJustChanged } from "@/lib/motion";
import { useAuthStore } from "@/stores/auth";

const COLOUR = {
  ok: "bg-emerald-500",
  degraded: "bg-amber-500",
  down: "bg-red-500",
  unknown: "bg-muted-foreground/40",
};

/**
 * The small system health dot (decision D181): green while everything reports, amber when the
 * server's summary says a worker or a system alert lingers, red only after two
 * polls in a row without any answer. A click tells why, and server admins get the open system
 * alerts by name with the way to System alerts and System health.
 *
 * A slow ring around the dot says the server is working on something (phase 54): messages
 * waiting for the decoder, an import, an export. The colour stays the health's; busy is not
 * a fault. The popover lists the work.
 */
export function HealthDot({ className = "" }: { className?: string }) {
  const { t } = useTranslation();
  const admin = useAuthStore((s) => Boolean(s.user?.is_superuser));
  const status = useQuery({
    queryKey: ["system", "status"],
    queryFn: () => api.get<StatusSummary>("/api/v1/system/status"),
    refetchInterval: 60_000,
    retry: false,
  });
  const activity = useQuery({
    queryKey: ["system", "activity"],
    queryFn: () => api.get<ActivitySummary>("/api/v1/system/activity"),
    // a count that falls is worth watching; an idle server is asked once a minute
    refetchInterval: (query) =>
      isBusy(query.state.data) ? ACTIVITY_POLL_BUSY_MS : ACTIVITY_POLL_IDLE_MS,
    retry: false,
  });
  // a server admin gets the open system alerts by name under the reasons, each a link
  const alerts = useOpenSystemAlerts(admin);
  const busy = isBusy(activity.data);
  // failureCount counts the failed polls since the last answer; two in a row means red
  const level = dotLevel(status.data, status.failureCount);
  // one beat when the state changes, never while it stays (decision D390)
  const beat = useJustChanged(level);
  const label =
    level === "ok"
      ? t("All systems working")
      : level === "degraded"
        ? t("Something needs a look")
        : level === "down"
          ? t("No answer from the server")
          : t("Checking the system");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`relative flex size-4 items-center justify-center rounded-full ${className}`}
          aria-label={
            busy
              ? t("System health: {{state}}, work in progress", {
                  state: label,
                })
              : t("System health: {{state}}", { state: label })
          }
          title={busy ? `${label}. ${t("Work in progress")}` : label}
        >
          {busy && (
            <span
              aria-hidden="true"
              data-testid="activity-ring"
              className="absolute inset-0 animate-[spin_2.4s_linear_infinite] rounded-full border-[1.5px] border-muted-foreground/70 border-t-transparent"
            />
          )}
          {beat && (
            <span
              aria-hidden="true"
              className={`absolute inline-flex size-2.5 animate-ping rounded-full ${COLOUR[level]}`}
            />
          )}
          <span
            className={`relative block size-2.5 rounded-full ${COLOUR[level]}`}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 text-sm">
        <div className="flex items-center gap-2 font-medium">
          <span className={`block size-2.5 rounded-full ${COLOUR[level]}`} />
          {label}
        </div>
        {level === "degraded" && status.data && (
          <ul className="mt-2 list-disc space-y-1 pl-4 text-muted-foreground">
            {status.data.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}
        {admin && level !== "down" && alerts.data && (
          <div className="mt-2">
            <OpenSystemAlerts alerts={alerts.data.items} />
          </div>
        )}
        {level === "down" && (
          <p className="mt-2 text-muted-foreground">
            {t(
              "No answer from the server for two polls in a row. The page keeps trying every minute.",
            )}
          </p>
        )}
        {level === "ok" && (
          <p className="mt-2 text-muted-foreground">
            {t("Every worker reports and no system alert is open.")}
          </p>
        )}
        {busy && activity.data && (
          <div className="mt-3 border-t pt-2">
            <div className="font-medium">{t("Work in progress")}</div>
            <ul className="mt-1 space-y-1 text-muted-foreground">
              {activity.data.items.map((item) => (
                <li key={item.kind}>{activityLine(t, item)}</li>
              ))}
            </ul>
          </div>
        )}
        {admin && (
          <Link className="mt-2 block underline" to="/admin/health">
            {t("System health")}
          </Link>
        )}
      </PopoverContent>
    </Popover>
  );
}
