import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Binoculars, ChevronDown, ChevronRight, Plus, X } from "lucide-react";
import { useState } from "react";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { components } from "@/api/schema";
import type { Feature, Page, Project } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useMutationToast } from "@/hooks/useMutationToast";
import { useProject } from "@/hooks/useProjects";
import { t } from "@/lib/i18nMark";
import {
  PUBLIC_SOURCES,
  type PublicData,
  type PublicSource,
  SOURCES_KEY,
  sourcesOf,
  switchSource,
} from "@/lib/publicData";
import {
  AREAS_KEY,
  areasOf,
  gbifOn,
  OFF_KEY,
  isArea,
  MAX_AREAS,
  MAX_TAXA,
  type Taxon,
  TAXA_KEY,
  taxaOf,
} from "@/lib/biodiversity";

type Hit = components["schemas"]["SpeciesHitRead"];

/** The other public sources as the card names them: what it is, and whose it is. */
const SOURCE_NAMES: Record<PublicSource, { name: string; detail: string }> = {
  fires: { name: t("Fires"), detail: t("NASA FIRMS, the last days") },
  forest_alerts: {
    name: t("Forest alerts"),
    detail: t("Global Forest Watch, tree cover disturbance in the tropics"),
  },
  protected_areas: {
    name: t("Protected areas"),
    detail: t("Protected Planet, shown on the map alone"),
  },
};

/**
 * The public sources a project uses, a row each (Tim, 2026-12-18): a switch per project, a
 * line of what is set, and the source's settings behind the fold. GBIF is the one there is
 * (phase 55, decisions D491 and D492): the species the project follows, found by a Dutch,
 * English or scientific name or picked from what was seen most around its features, and the
 * zones the map shows them in. Switched off, the list and the zones stay and nothing shows.
 */
export function PublicDataCard({ projectId }: { projectId: string }) {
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
  const on = gbifOn(project?.settings);
  const [open, setOpen] = useState(false);
  // fires, forest alerts and protected areas (phase 56): on when named in the settings
  const named = sourcesOf(project?.settings);
  const publicData = useQuery({
    queryKey: ["projects", projectId, "public-sources", "settings"],
    queryFn: () =>
      api.get<PublicData>(`/api/v1/projects/${projectId}/public/sources`),
  });
  const saveSources = useMutationToast({
    mutationFn: (next: string[]) =>
      api.patch<Project>(`/api/v1/projects/${projectId}`, {
        body: {
          settings: { ...(project?.settings ?? {}), [SOURCES_KEY]: next },
        },
      }),
    invalidate: [
      queryKeys.project(projectId),
      queryKeys.projects,
      ["projects", projectId, "public-sources"],
    ],
  });
  const switchGbif = useMutationToast({
    mutationFn: (next: boolean) =>
      api.patch<Project>(`/api/v1/projects/${projectId}`, {
        body: { settings: { ...(project?.settings ?? {}), [OFF_KEY]: !next } },
      }),
    invalidate: [queryKeys.project(projectId), queryKeys.projects],
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Binoculars className="size-4" /> {t("Public data")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {/* the ground every source is read for: observations inside these zones, the other
            layers ten kilometres around them as well */}
        <div className="space-y-1">
          <span className="text-xs text-muted-foreground">
            {t("Areas the map shows public data for")}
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
        {/* a row per source */}
        <div className="rounded-md border">
          <div className="flex items-center gap-2 p-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 shrink-0"
              aria-expanded={open}
              aria-label={open ? t("Collapse") : t("Expand")}
              onClick={() => setOpen(!open)}
            >
              {open ? (
                <ChevronDown className="size-4" />
              ) : (
                <ChevronRight className="size-4" />
              )}
            </Button>
            <button
              type="button"
              className="min-w-0 flex-1 text-left"
              onClick={() => setOpen(!open)}
            >
              <span className="block font-medium">{t("GBIF")}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {t("{{count}} species followed", { count: taxa.length })}
              </span>
            </button>
            <Switch
              checked={on}
              disabled={switchGbif.isPending}
              aria-label={t("Use {{name}}", { name: "GBIF" })}
              onCheckedChange={(next) => switchGbif.mutate(next)}
            />
          </div>
          {open && (
            <div className="space-y-3 border-t p-3">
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
                    <span className="text-muted-foreground">
                      {t("Loading…")}
                    </span>
                  )}
                  {found.isError && (
                    <span className="text-destructive">
                      {found.error.message}
                    </span>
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
            </div>
          )}
          {PUBLIC_SOURCES.map((source) => {
            const state = publicData.data?.sources.find((x) => x.id === source);
            const unavailable = state ? !state.available : false;
            return (
              <div
                key={source}
                className="flex items-center gap-2 border-t p-2"
              >
                <span className="size-7 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">
                    {t(SOURCE_NAMES[source].name)}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {unavailable
                      ? t("Not set up on this server")
                      : t(SOURCE_NAMES[source].detail)}
                  </span>
                </span>
                <Switch
                  checked={named.includes(source) && !unavailable}
                  disabled={unavailable || saveSources.isPending}
                  aria-label={t("Use {{name}}", {
                    name: t(SOURCE_NAMES[source].name),
                  })}
                  onCheckedChange={(next) =>
                    saveSources.mutate(switchSource(named, source, next))
                  }
                />
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
