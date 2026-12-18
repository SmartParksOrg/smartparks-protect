import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Binoculars, ExternalLink } from "lucide-react";

import { api } from "@/api/client";
import type { components } from "@/api/schema";
import { MapPanel } from "@/components/map/MapObjectPanel";
import { RedListBadge } from "@/components/biodiversity/RedListBadge";

type Record = components["schemas"]["RecordRead"];

/**
 * The public observations near a click on the map (phase 55, decision D491): what was seen,
 * when, and from which dataset under which licence, each with its page on GBIF. Who saw it is
 * never shown.
 */
export function ObservationsPanel({
  projectId,
  lon,
  lat,
  radius,
  from,
  to,
  taxa = null,
  onClose,
}: {
  projectId: string;
  lon: number;
  lat: number;
  radius: number;
  from: string;
  to: string;
  /** The species shown on the map, when some are switched off; null for the whole list. */
  taxa?: number[] | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const records = useQuery({
    queryKey: [
      "projects",
      projectId,
      "observations-near",
      lon,
      lat,
      radius,
      from,
      to,
      taxa,
    ],
    queryFn: () =>
      api.get<Record[]>(`/api/v1/projects/${projectId}/biodiversity/near`, {
        query: {
          lon,
          lat,
          radius_m: radius,
          from,
          to,
          ...(taxa ? { taxa: taxa.map(String) } : {}),
        },
      }),
  });
  const rows = records.data ?? [];
  return (
    <MapPanel
      title={t("Observations")}
      subtitle={t("GBIF.org, within {{radius}} m", { radius })}
      picture={
        <span className="flex size-9 items-center justify-center rounded-md bg-muted">
          <Binoculars className="size-5 text-primary" />
        </span>
      }
      summary={
        records.isPending
          ? t("Loading…")
          : t("{{count}} records", { count: rows.length })
      }
      onClose={onClose}
    >
      {records.isPending && (
        <p className="text-sm text-muted-foreground">{t("Loading…")}</p>
      )}
      {records.isError && (
        <p className="text-sm text-destructive">{records.error.message}</p>
      )}
      {records.isSuccess && rows.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("Nothing here.")}</p>
      )}
      <ul className="max-h-72 divide-y overflow-y-auto text-sm">
        {rows.map((r) => (
          <li key={r.key} className="flex items-start gap-2 py-1.5">
            <div className="min-w-0 flex-1">
              <span className="flex items-center gap-1 font-medium">
                <span className="truncate">{r.name}</span>
                <RedListBadge code={r.red_list ?? null} />
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {[r.event_date, r.dataset, r.licence]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            <a
              href={r.url}
              target="_blank"
              rel="noreferrer"
              className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground"
              aria-label={t("Open on GBIF")}
              title={t("Open on GBIF")}
            >
              <ExternalLink className="size-4" />
            </a>
          </li>
        ))}
      </ul>
    </MapPanel>
  );
}
