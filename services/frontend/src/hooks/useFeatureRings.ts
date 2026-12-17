import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { Ring } from "@/components/features/FeatureMap";
import { circlePolygon } from "@/components/map/networkLocations";

export interface Distance {
  meters: number;
  draft: boolean;
  enabled: boolean;
}

/**
 * The areas within distances of a feature, to draw on its map (Tim, 2026-12-17): a circle
 * around a point, worked out here; a band around a zone or along a line from the server,
 * measured on the ground. The last answer stays drawn while the next distance is on its way;
 * at most ten distances, the first ones kept.
 */
export function useFeatureRings(
  projectId: string,
  featureId: string | null,
  geometry: GeoJSON.Geometry | null,
  distances: Distance[],
): Ring[] {
  const kept = distances.slice(0, 10);
  const isPoint = geometry?.type === "Point";
  const buffers = useQuery({
    queryKey: [
      ...queryKeys.features(projectId),
      featureId,
      "buffers",
      kept.map((d) => d.meters),
    ],
    queryFn: ({ signal }) =>
      api.get<GeoJSON.Geometry[]>(
        `/api/v1/projects/${projectId}/features/${featureId}/buffers`,
        { query: { m: kept.map((d) => String(d.meters)) }, signal },
      ),
    enabled:
      featureId !== null && geometry !== null && !isPoint && kept.length > 0,
    placeholderData: keepPreviousData,
  });
  const key = JSON.stringify(kept);
  return useMemo((): Ring[] => {
    const list = JSON.parse(key) as Distance[];
    if (!geometry || list.length === 0) return [];
    if (geometry.type === "Point") {
      const [lon, lat] = geometry.coordinates;
      return list.map((d) => ({
        geometry: circlePolygon(lat, lon, d.meters),
        draft: d.draft,
        enabled: d.enabled,
      }));
    }
    const answered = buffers.data ?? [];
    return list.flatMap((d, i) =>
      answered[i]
        ? [{ geometry: answered[i], draft: d.draft, enabled: d.enabled }]
        : [],
    );
  }, [geometry, key, buffers.data]);
}
