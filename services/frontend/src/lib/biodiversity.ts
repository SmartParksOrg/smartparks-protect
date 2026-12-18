/**
 * Public species observations from GBIF (phase 55, decision D491): the taxa a project follows,
 * kept in its settings by a project admin, and the periods the map layer and an area's card
 * look back over.
 */

export const TAXA_KEY = "gbif_taxa";
/** The most taxa a project follows, as the server enforces. */
export const MAX_TAXA = 50;

export interface Taxon {
  key: number;
  name: string;
  scientific_name: string;
  rank: string;
}

/** A followed taxon as the map's layer panel lists it: named in the reader's language, under
 * the group people know it by (the server's `sort`). */
export interface TaxonRow extends Taxon {
  sort: string;
}

/** The groups in the order the panel shows them; a group without taxa is left out. */
export const GROUPS = [
  "birds",
  "mammals",
  "reptiles",
  "amphibians",
  "fish",
  "insects",
  "plants",
  "fungi",
  "other",
] as const;

/** The rows under their groups, in the groups' order; an unknown group counts as other. */
export function groupedTaxa(rows: TaxonRow[]): [string, TaxonRow[]][] {
  const known = new Set<string>(GROUPS);
  return GROUPS.map(
    (group) =>
      [
        group,
        rows.filter(
          (row) => (known.has(row.sort) ? row.sort : "other") === group,
        ),
      ] as [string, TaxonRow[]],
  ).filter(([, members]) => members.length > 0);
}

/** The layer's state after some taxa are switched on or off. While the layer is off every
 * taxon counts as off, so ticking a group shows that group alone; the last one off switches
 * the layer off and forgets the list, so the next tick of the layer shows everything. */
export function switchTaxa(
  all: number[],
  state: { observations?: boolean; observations_hidden?: number[] },
  keys: number[],
  on: boolean,
): { observations: boolean; observations_hidden: number[] } {
  const off = new Set(state.observations ? state.observations_hidden : all);
  for (const key of keys) {
    if (on) off.delete(key);
    else off.add(key);
  }
  const hidden = all.filter((key) => off.has(key));
  return hidden.length === all.length
    ? { observations: false, observations_hidden: [] }
    : { observations: true, observations_hidden: hidden };
}

/** Where a project switches GBIF off without losing its list: true is off, absent is on. */
export const OFF_KEY = "gbif_off";

export function gbifOn(settings: unknown): boolean {
  return (
    (settings as Record<string, unknown> | null | undefined)?.[OFF_KEY] !== true
  );
}

/** The taxa the map and the areas' cards show: the project's list, or none while the project
 * has GBIF off. */
export function followedOf(settings: unknown): Taxon[] {
  return gbifOn(settings) ? taxaOf(settings) : [];
}

/** The taxa a project follows, in its order; none when the setting is absent. */
export function taxaOf(settings: unknown): Taxon[] {
  const raw = (settings as Record<string, unknown> | null | undefined)?.[
    TAXA_KEY
  ];
  return Array.isArray(raw) ? (raw as Taxon[]) : [];
}

/** Where a project keeps the areas its map shows the observations in: ids of its zones and
 * geofences. Outside them nothing is asked of GBIF (Tim, 2026-12-18). */
export const AREAS_KEY = "gbif_areas";
export const MAX_AREAS = 20;

export function areasOf(settings: unknown): string[] {
  const raw = (settings as Record<string, unknown> | null | undefined)?.[
    AREAS_KEY
  ];
  return Array.isArray(raw) ? (raw as string[]) : [];
}

/** Whether a feature can be such an area: a shape with ground inside it. */
export function isArea(feature: { geometry?: unknown }): boolean {
  const type = (feature.geometry as { type?: unknown } | null | undefined)
    ?.type;
  return type === "Polygon" || type === "MultiPolygon";
}

export type Period = "month" | "year" | "five";

export const PERIODS: Period[] = ["month", "year", "five"];

const DAYS: Record<Period, number> = { month: 30, year: 365, five: 1825 };

/** A period as the two dates the server takes, ending today. Whole days, so every tile and
 * read of a day asks the same question and the server's cache answers. */
export function periodRange(
  period: Period,
  now: Date = new Date(),
): { from: string; to: string } {
  const to = now.toISOString().slice(0, 10);
  const from = new Date(now.getTime() - DAYS[period] * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { from, to };
}

/** The tile address of a project's observations over a period, for a MapLibre source. */
export function observationTiles(
  origin: string,
  projectId: string,
  period: Period,
  now: Date = new Date(),
  only: number[] | null = null,
): string {
  const { from, to } = periodRange(period, now);
  // the species shown, when some of the followed ones are switched off in the layer panel
  const taxa = (only ?? []).map((key) => `&taxa=${key}`).join("");
  return `${origin}/api/v1/projects/${projectId}/biodiversity/tiles/{z}/{x}/{y}.mvt?from=${from}&to=${to}${taxa}`;
}

/** The followed taxa the map shows: all but the ones switched off, or null when none is off
 * (the server then takes the project's whole list, and the address stays the same). */
export function shownTaxa(
  taxa: Taxon[],
  hidden: number[] = [],
): number[] | null {
  const off = new Set(hidden);
  const shown = taxa.filter((taxon) => !off.has(taxon.key)).map((x) => x.key);
  return shown.length === taxa.length ? null : shown;
}

/** How far around a click records are listed: wider when the map shows more ground. */
export function clickRadius(zoom: number): number {
  if (zoom >= 14) return 100;
  if (zoom >= 12) return 300;
  if (zoom >= 10) return 1000;
  return 3000;
}
