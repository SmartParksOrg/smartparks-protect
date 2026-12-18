/**
 * Public data beside a project's own (phase 56, decision D493): fires from NASA FIRMS, forest
 * alerts from Global Forest Watch and protected areas from Protected Planet. A project switches
 * each on in its settings; the map reads them for the ground around the project's public data
 * areas alone, which the server gives as `bounds`.
 */
import type { components } from "@/api/schema";

export type PublicData = components["schemas"]["PublicDataRead"];

export const SOURCES_KEY = "public_sources";
export const FIRES = "fires";
export const FOREST = "forest_alerts";
export const PROTECTED = "protected_areas";
export const PUBLIC_SOURCES = [FIRES, FOREST, PROTECTED] as const;
export type PublicSource = (typeof PUBLIC_SOURCES)[number];

/** The sources a project switched on; none when the setting is absent. */
export function sourcesOf(settings: unknown): string[] {
  const raw = (settings as Record<string, unknown> | null | undefined)?.[
    SOURCES_KEY
  ];
  return Array.isArray(raw) ? (raw as string[]) : [];
}

/** The list after one source is switched, in the listed order. */
export function switchSource(
  named: string[],
  source: PublicSource,
  on: boolean,
): string[] {
  return PUBLIC_SOURCES.filter((id) =>
    id === source ? on : named.includes(id),
  );
}

/** The sources the map can show: switched on by the project and readable by this server. */
export function shownSources(data: PublicData | undefined): string[] {
  if (!data?.bounds) return [];
  return data.sources.filter((s) => s.on && s.available).map((s) => s.id);
}

/** How many days back fires are read: what the source takes, five at most. */
export const FIRE_DAYS = [1, 2, 3, 5] as const;

export type ForestPeriod = "month" | "quarter" | "year";
export const FOREST_PERIODS: ForestPeriod[] = ["month", "quarter", "year"];
const FOREST_DAYS: Record<ForestPeriod, number> = {
  month: 30,
  quarter: 90,
  year: 365,
};

/** The tile address of the forest alerts over a period ending today, in whole days so a day's
 * tiles ask the same question and the server's cache answers. */
export function forestTiles(
  origin: string,
  projectId: string,
  period: ForestPeriod,
  now: Date = new Date(),
): string {
  const to = now.toISOString().slice(0, 10);
  const from = new Date(now.getTime() - FOREST_DAYS[period] * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return `${origin}/api/v1/projects/${projectId}/public/forest/tiles/{z}/{x}/{y}.png?from=${from}&to=${to}`;
}

/** A fire as the map's click hands it over. */
export interface FireProperties {
  time: string;
  satellite: string;
  confidence: string;
  frp: number | null;
  day: boolean;
}

/** A protected area as the map's click hands it over. */
export interface ProtectedProperties {
  site_id: number;
  name: string;
  designation: string | null;
  iucn_category: string | null;
  year: number | null;
  governance: string | null;
  country: string | null;
  conserved: boolean;
  url: string;
}
