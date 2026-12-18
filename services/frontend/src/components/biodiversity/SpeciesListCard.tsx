import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Binoculars, Plus, X } from "lucide-react";
import { useState } from "react";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { components } from "@/api/schema";
import type { Feature, Page, Project } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useMutationToast } from "@/hooks/useMutationToast";
import { useProject } from "@/hooks/useProjects";
import {
  AREAS_KEY,
  areasOf,
  isArea,
  MAX_AREAS,
  MAX_TAXA,
  type Taxon,
  TAXA_KEY,
  taxaOf,
} from "@/lib/biodiversity";

type Hit = components["schemas"]["SpeciesHitRead"];

/**
 * The species a project follows in GBIF's public observations (phase 55, decision D491): the
 * list behind the map's layer and an area's "Observed species". A species or a group is found
 * by its Dutch, English or scientific name, or picked from what was seen most around the
 * project's features. An empty list leaves the layer and the card off.
 */
export function SpeciesListCard({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const { project } = useProject(projectId);
  const taxa = taxaOf(project?.settings);
  const [q, setQ] = useState("");
  const term = useDebouncedValue(q.trim(), 400);
  const base = `/api/v1/projects/${projectId}/biodiversity`;
  const found = useQuery({
    queryKey: ["projects", projectId, "species-search", term],
    queryFn: () =>
      api.get<Hit[]>(`${base}/species-search`, { query: { q: term } }),
    enabled: term.length >= 2,
  });
  const seen = useQuery({
    queryKey: ["projects", projectId, "species-suggestions"],
    queryFn: () => api.get<Hit[]>(`${base}/suggestions`),
    staleTime: 3_600_000,
  });
  const save = useMutationToast({
    mutationFn: (next: Taxon[]) =>
      api.patch<Project>(`/api/v1/projects/${projectId}`, {
        body: { settings: { ...(project?.settings ?? {}), [TAXA_KEY]: next } },
      }),
    invalidate: [queryKeys.project(projectId), queryKeys.projects],
  });
  // the zones and geofences the map shows the observations in: nothing is asked outside them
  const features = useQuery({
    queryKey: queryKeys.features(projectId),
    queryFn: () =>
      api.get<Page<Feature>>(`/api/v1/projects/${projectId}/features`, {
        query: { limit: 500 },
      }),
  });
  const zones = (features.data?.items ?? []).filter(isArea);
  const areas = areasOf(project?.settings).filter((id) =>
    zones.some((zone) => zone.id === id),
  );
  const saveAreas = useMutationToast({
    mutationFn: (next: string[]) =>
      api.patch<Project>(`/api/v1/projects/${projectId}`, {
        body: { settings: { ...(project?.settings ?? {}), [AREAS_KEY]: next } },
      }),
    invalidate: [queryKeys.project(projectId), queryKeys.projects],
  });
  const followed = new Set(taxa.map((x) => x.key));
  const add = (hit: Hit) => {
    if (followed.has(hit.key) || taxa.length >= MAX_TAXA) return;
    save.mutate([
      ...taxa,
      {
        key: hit.key,
        name: hit.name,
        scientific_name: hit.scientific_name,
        rank: hit.rank,
      },
    ]);
  };
  const offer = (hits: Hit[]) =>
    hits
      .filter((hit) => !followed.has(hit.key))
      .map((hit) => (
        <Button
          key={hit.key}
          type="button"
          size="sm"
          variant="outline"
          className="h-auto gap-1 py-1"
          disabled={save.isPending || taxa.length >= MAX_TAXA}
          title={hit.scientific_name}
          onClick={() => add(hit)}
        >
          <Plus className="size-3" />
          {hit.name}
          {hit.count != null && (
            <span className="text-xs text-muted-foreground">{hit.count}</span>
          )}
        </Button>
      ));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Binoculars className="size-4" /> {t("Public observations")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          {t(
            "The species this project follows in GBIF's public records: a layer on the live map and a list per area.",
          )}
        </p>
        {taxa.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {taxa.map((taxon) => (
              <span
                key={taxon.key}
                className="inline-flex items-center gap-1 rounded-md border bg-muted px-2 py-1"
                title={taxon.scientific_name}
              >
                {taxon.name}
                <button
                  type="button"
                  aria-label={t("Remove {{name}}", { name: taxon.name })}
                  disabled={save.isPending}
                  onClick={() =>
                    save.mutate(taxa.filter((x) => x.key !== taxon.key))
                  }
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <Input
          value={q}
          placeholder={t("Search a species or a group")}
          aria-label={t("Search a species or a group")}
          onChange={(e) => setQ(e.target.value)}
        />
        {term.length >= 2 && (
          <div className="flex flex-wrap gap-1">
            {found.isPending && (
              <span className="text-muted-foreground">{t("Loading…")}</span>
            )}
            {found.isError && (
              <span className="text-destructive">{found.error.message}</span>
            )}
            {found.data && offer(found.data)}
            {found.data && found.data.length === 0 && (
              <span className="text-muted-foreground">
                {t("Nothing found; try the scientific name.")}
              </span>
            )}
          </div>
        )}
        {term.length < 2 && seen.data && seen.data.length > 0 && (
          <div className="space-y-1">
            <span className="text-xs text-muted-foreground">
              {t("Seen most around this project, last two years")}
            </span>
            <div className="flex max-h-40 flex-wrap gap-1 overflow-y-auto">
              {offer(seen.data)}
            </div>
          </div>
        )}
        <div className="space-y-1 border-t pt-3">
          <span className="text-xs text-muted-foreground">
            {t("On the map inside these areas")}
          </span>
          {zones.length === 0 ? (
            <p className="text-muted-foreground">
              {t("Draw or import a zone first.")}
            </p>
          ) : (
            <div className="flex max-h-40 flex-wrap gap-1 overflow-y-auto">
              {zones.map((zone) => {
                const on = areas.includes(zone.id);
                return (
                  <Button
                    key={zone.id}
                    type="button"
                    size="sm"
                    variant={on ? "default" : "outline"}
                    className="h-auto py-1"
                    aria-pressed={on}
                    disabled={
                      saveAreas.isPending || (!on && areas.length >= MAX_AREAS)
                    }
                    onClick={() =>
                      saveAreas.mutate(
                        on
                          ? areas.filter((id) => id !== zone.id)
                          : [...areas, zone.id],
                      )
                    }
                  >
                    {zone.name}
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
