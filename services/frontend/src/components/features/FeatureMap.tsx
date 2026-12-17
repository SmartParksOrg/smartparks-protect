import type { GeoJSONSource } from "maplibre-gl";
import { useEffect, useRef } from "react";

import {
  basemapsFor,
  basemapStyle,
  loadBasemap,
} from "@/components/map/basemap";
import { geometryBounds } from "@/components/map/fit";
import { circlePolygon } from "@/components/map/networkLocations";
import { useMap } from "@/components/map/useMap";
import { useTheme } from "@/hooks/useTheme";
import { FEATURE_FILL, FEATURE_LINE } from "@/lib/featureColors";

const SOURCE = "feature";
const RINGS = "feature-rings";

/** A circle around a point feature (Tim, 2026-12-17): a rule's distance, or the one being
 * set, which is drawn stronger. */
export interface Ring {
  meters: number;
  draft: boolean;
  enabled: boolean;
}

/**
 * One feature on a small map (Tim, 2026-12-17): its shape in its own colour (decision D487),
 * fitted to it. The map can be panned and zoomed; the page's editor is a dialog of its own.
 */
export function FeatureMap({
  geometry,
  color,
  rings = [],
}: {
  geometry: GeoJSON.Geometry;
  color: string | null;
  /** Circles around a point; ignored for any other shape. */
  rings?: Ring[];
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

  // the circles of a point: drawn under the point, the view opened to the largest
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || geometry.type !== "Point") return;
    const [lon, lat] = geometry.coordinates;
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: rings.map((ring) => ({
        type: "Feature",
        geometry: circlePolygon(lat, lon, ring.meters),
        properties: { draft: ring.draft, enabled: ring.enabled, color },
      })),
    };
    const source = map.getSource(RINGS) as GeoJSONSource | undefined;
    if (source) source.setData(data);
    else {
      map.addSource(RINGS, { type: "geojson", data });
      const before = map.getLayer(`${SOURCE}-point`)
        ? `${SOURCE}-point`
        : undefined;
      map.addLayer(
        {
          id: `${RINGS}-fill`,
          type: "fill",
          source: RINGS,
          filter: ["==", ["get", "draft"], true],
          paint: {
            "fill-color": ["coalesce", ["get", "color"], FEATURE_FILL],
            "fill-opacity": 0.18,
          },
        },
        before,
      );
      map.addLayer(
        {
          id: `${RINGS}-line`,
          type: "line",
          source: RINGS,
          paint: {
            "line-color": ["coalesce", ["get", "color"], FEATURE_LINE],
            "line-width": ["case", ["get", "draft"], 2.5, 1.5],
            "line-opacity": ["case", ["get", "enabled"], 1, 0.4],
            "line-dasharray": [3, 2],
          },
        },
        before,
      );
    }
    const largest = Math.max(0, ...rings.map((r) => r.meters));
    if (largest > 0) {
      const circle = circlePolygon(lat, lon, largest).coordinates[0];
      const lons = circle.map((c) => c[0]);
      const lats = circle.map((c) => c[1]);
      map.fitBounds(
        [
          [Math.min(...lons), Math.min(...lats)],
          [Math.max(...lons), Math.max(...lats)],
        ],
        { padding: 30, duration: 300, maxZoom: 16 },
      );
    }
  }, [mapRef, ready, geometry, color, rings]);
  return (
    <div
      ref={container}
      className="z-0 h-72 min-h-72 w-full rounded-md border sm:h-96"
    />
  );
}
