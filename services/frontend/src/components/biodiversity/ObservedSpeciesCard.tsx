import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Binoculars, ExternalLink } from "lucide-react";
import { useState } from "react";

import { api } from "@/api/client";
import type { components } from "@/api/schema";
import { RedListBadge } from "@/components/biodiversity/RedListBadge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { type Period, periodRange, PERIODS } from "@/lib/biodiversity";

type AreaSpecies = components["schemas"]["AreaSpeciesRead"];

/**
 * The species the project follows that were seen in an area (phase 55, decision D491): a count
 * per species over a period, from GBIF's public records, with the datasets and their licences
 * named under it, since most ask for attribution. Shown when the project follows something.
 */
export function ObservedSpeciesCard({
  projectId,
  featureId,
}: {
  projectId: string;
  featureId: string;
}) {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<Period>("year");
  const range = periodRange(period);
  const species = useQuery({
    queryKey: [
      "projects",
      projectId,
      "features",
      featureId,
      "species",
      range.from,
      range.to,
    ],
    queryFn: () =>
      api.get<AreaSpecies>(
        `/api/v1/projects/${projectId}/features/${featureId}/species`,
        { query: range },
      ),
  });
  const labels: Record<Period, string> = {
    month: t("Month"),
    year: t("Year"),
    five: t("5 years"),
  };
  const data = species.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Binoculars className="size-4" /> {t("Observed species")}
          <span className="ml-auto flex gap-1">
            {PERIODS.map((p) => (
              <Button
                key={p}
                type="button"
                size="sm"
                variant={p === period ? "secondary" : "ghost"}
                className="h-7 px-2 text-xs"
                aria-pressed={p === period}
                onClick={() => setPeriod(p)}
              >
                {labels[p]}
              </Button>
            ))}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {species.isPending && (
          <p className="text-muted-foreground">{t("Loading…")}</p>
        )}
        {species.isError && (
          <p className="text-destructive">{species.error.message}</p>
        )}
        {data && data.species.length === 0 && (
          <p className="text-muted-foreground">{t("Nothing seen here.")}</p>
        )}
        {data && data.species.length > 0 && (
          <ul className="divide-y rounded-md border">
            {data.species.map((s) => (
              <li key={s.key} className="flex items-center gap-2 px-3 py-1.5">
                <div className="min-w-0 flex-1">
                  <span className="flex items-center gap-1">
                    <span className="truncate">{s.name}</span>
                    <RedListBadge code={s.red_list ?? null} />
                  </span>
                  {s.name !== s.scientific_name && (
                    <span className="block truncate text-xs italic text-muted-foreground">
                      {s.scientific_name}
                    </span>
                  )}
                </div>
                <span className="tabular-nums">{s.count}</span>
              </li>
            ))}
          </ul>
        )}
        {data && data.datasets.length > 0 && (
          <p className="text-xs text-muted-foreground">
            <a
              href={data.gbif_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:underline"
            >
              {data.attribution} <ExternalLink className="size-3" />
            </a>
            {": "}
            {data.datasets.map((d) => `${d.title} (${d.licence})`).join(" · ")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
