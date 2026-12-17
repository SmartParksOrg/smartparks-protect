import type { GeoJSONSource } from "maplibre-gl";
import { useEffect, useRef } from "react";

import {
  basemapsFor,
  basemapStyle,
  loadBasemap,
} from "@/components/map/basemap";
import { geometryBounds } from "@/components/map/fit";
import { useMap } from "@/components/map/useMap";
import { useTheme } from "@/hooks/useTheme";
import { FEATURE_FILL, FEATURE_LINE } from "@/lib/featureColors";

const SOURCE = "feature";

/**
 * One feature on a small map (Tim, 2026-12-17): its shape in its own colour (decision D487),
 * fitted to it. The map can be panned and zoomed; the page's editor is a dialog of its own.
 */
export function FeatureMap({
  geometry,
  color,
}: {
  geometry: GeoJSON.Geometry;
  color: string | null;
}) {
  const container = useRef<HTMLDivElement | null>(null);
  const { resolved } = useTheme();
  const { mapRef, ready } = useMap(
    container,
    basemapStyle(loadBasemap(), basemapsFor(null), resolved === "dark"),
    [31.5, -24.9],
    4,
  );
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry, properties: { color } }],
    };
    const source = map.getSource(SOURCE) as GeoJSONSource | undefined;
    if (source) source.setData(data);
    else {
      map.addSource(SOURCE, { type: "geojson", data });
      map.addLayer({
        id: `${SOURCE}-fill`,
        type: "fill",
        source: SOURCE,
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: {
          "fill-color": ["coalesce", ["get", "color"], FEATURE_FILL],
          "fill-opacity": 0.3,
        },
      });
      map.addLayer({
        id: `${SOURCE}-line`,
        type: "line",
        source: SOURCE,
        filter: ["!=", ["geometry-type"], "Point"],
        paint: {
          "line-color": ["coalesce", ["get", "color"], FEATURE_LINE],
          "line-width": 2,
          "line-dasharray": [2, 1],
        },
      });
      map.addLayer({
        id: `${SOURCE}-point`,
        type: "circle",
        source: SOURCE,
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": 7,
          "circle-color": ["coalesce", ["get", "color"], FEATURE_FILL],
          "circle-stroke-color": ["coalesce", ["get", "color"], FEATURE_LINE],
          "circle-stroke-width": 2,
        },
      });
    }
    const bounds = geometryBounds([
      {
        geometry: geometry as unknown as { type: string; coordinates: unknown },
      },
    ]);
    if (bounds)
      map.fitBounds(bounds, { padding: 40, duration: 0, maxZoom: 16 });
  }, [mapRef, ready, geometry, color]);
  return (
    <div
      ref={container}
      className="z-0 h-72 min-h-72 w-full rounded-md border sm:h-96"
    />
  );
}
