import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import type { Alert } from "@/api/types";
import { formatAgo } from "@/lib/format";

/** How many alerts are named before the rest is a count. */
const SHOWN = 5;

/**
 * The open system alerts by name, each a link to itself on the System alerts page, and the way
 * to that page (Tim, 2026-12-19: the health dot said "1 system alert open" and neither the dot
 * nor System health said which one, or where to find it).
 */
export function OpenSystemAlerts({ alerts }: { alerts: Alert[] }) {
  const { t } = useTranslation();
  if (alerts.length === 0) return null;
  return (
    <div className="space-y-1">
      <ul className="space-y-1">
        {alerts.slice(0, SHOWN).map((alert) => (
          <li key={alert.id} className="flex items-baseline gap-2">
            <Link
              className="min-w-0 underline underline-offset-2"
              to={`/admin/alerts?status=open&event=${alert.event_id}`}
            >
              {alert.title}
            </Link>
            <span className="shrink-0 text-xs text-muted-foreground">
              {formatAgo(alert.created_at)}
            </span>
          </li>
        ))}
      </ul>
      <Link className="block underline underline-offset-2" to="/admin/alerts">
        {alerts.length > SHOWN
          ? t("All {{count}} system alerts", { count: alerts.length })
          : t("System alerts")}
      </Link>
    </div>
  );
}
