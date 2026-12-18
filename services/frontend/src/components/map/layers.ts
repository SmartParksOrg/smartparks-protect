import type {
  ExpressionSpecification,
  FilterSpecification,
  GeoJSONSource,
  Map as MapLibreMap,
  MapLayerMouseEvent,
} from "maplibre-gl";

import { FEATURE_FILL, FEATURE_LINE } from "@/lib/featureColors";
import {
  ensureMarkerImage,
  type MarkerState,
} from "@/components/icons/markers";
import { intensityFor, radiusExpression } from "@/components/map/heat";
import { circlePolygon } from "@/components/map/networkLocations";
import {
  glideKey,
  glidedCoordinates,
  type LngLat,
} from "@/components/map/motion";
import { imprecise } from "@/lib/accuracy";
import { FENCE_COLORS } from "@/lib/fence";

export const SOURCES = {
  entities: "entities",
  devices: "devices",
  track: "track",
  features: "features",
  events: "events",
  gateways: "gateways",
  coverage: "coverage",
  heat: "heat",
  network_locations: "network-locations",
  entity_accuracy: "entity-accuracy",
  device_accuracy: "device-accuracy",
  observations: "observations",
  fires: "public-fires",
  forest: "public-forest",
  protectedAreas: "public-protected",
} as const;

/** Source ids a base map style brings along; ours must never collide with them, or an ensure
 * function skips its own source and the next `setData` hits a raster source (the blank page
 * of 2026-09-11: MapTiler's hybrid style has a raster source named `satellite`). */
export const BASEMAP_SOURCE_IDS = [
  "satellite",
  "maptiler_planet",
  "openmaptiles",
  "terrain",
  "hillshade",
];

/** Glyphs the OpenFreeMap styles serve; the MapLibre default (Open Sans) is not among them. */
const FONT = ["Noto Sans Regular"];

export interface EntityFeatureProperties {
  entity_id: string;
  /** The entity's project; in the all scope (decision D117) it names the project and links. */
  project_id?: string;
  name: string;
  status: string;
  entity_type: string;
  /** "Vehicles · 4x4": the type and the sub-type by label (decision D166), for the panel. */
  entity_type_label?: string;
  group: string;
  group_id?: string | null;
  icon_key: string;
  /** Set when the entity has a profile picture (decision D110); its version for the cache. */
  picture_updated_at?: string | null;
  device_id: string | null;
  /** When the device tracking the entity today was assigned to it (track settings). */
  assigned_since?: string | null;
  last_seen_at: string | null;
  position_time: string | null;
  /** device or network: what the position shown is (decision D164). */
  position_kind?: string | null;
  /** Accuracy in metres of the position shown, when the source gave one (D193). */
  accuracy_m?: number | null;
  active_alert_count: number;
  health_level?: string | null;
  battery_voltage?: number | null;
  /** The share of charge the device's battery type makes of the voltage (decision D248). */
  battery_percent?: number | null;
  battery_type?: string | null;
  /** Bluetooth sightings of the last 24 hours, and the newest (Tim, 2026-09-18). Absent for a
   * device that reports no scans, so the panel keeps quiet about a device that never listens. */
  heard_by?: string | null;
  heard_by_name?: string | null;
  contacts_24h?: number | null;
  last_contact_at?: string | null;
  /** The last status message whose accelerometer changed (Tim, 2026-09-14), and the newest
   * change itself; absent for a device that reports no accelerometer. The newest valid fix
   * beyond the jitter bar from the one before it is the fixes' word on movement (D363). */
  last_movement_at?: string | null;
  last_fix_movement_at?: string | null;
  activity?: number | null;
  /** The uptime in seconds and the last reboot the uptime showed (Tim, 2026-09-14). */
  uptime?: number | null;
  /** The fence port (phase 32): the wire's newest voltage in volts and pulses, and whether
   * the trap door reads closed. */
  fence_voltage?: number | null;
  fence_pulses?: number | null;
  trap_closed?: number | null;
  /** The cardiac tag (phase 34): the newest heart rate in bpm a collar relayed. */
  heart_rate?: number | null;
  /** The speed in m/s and the course in degrees the newest fix carried (phase 37); absent
   * when the fix reports none, and the course absent at a standstill. */
  speed?: number | null;
  heading?: number | null;
  last_reset_at?: string | null;
  last_status_at?: string | null;
  device_last_seen_at?: string | null;
}

/** A device on the device layer (decision D111): assigned to the project today, with or
 * without an entity; `project_since` starts the "since assignment" track length. */
export interface DeviceFeatureProperties {
  device_id: string;
  project_id?: string;
  name: string;
  serial_number: string | null;
  status: string;
  device_type: string;
  device_type_label?: string;
  icon_key: string;
  entity_id: string | null;
  entity_name: string | null;
  group_id: string | null;
  project_since: string | null;
  last_seen_at: string | null;
  position_time: string | null;
  /** device or network: what the position shown is (decision D164). */
  position_kind?: string | null;
  /** Accuracy in metres of the position shown, when the source gave one (D193). */
  accuracy_m?: number | null;
  health_level?: string | null;
  battery_voltage?: number | null;
  /** The share of charge the device's battery type makes of the voltage (decision D248). */
  battery_percent?: number | null;
  battery_type?: string | null;
  /** Bluetooth sightings of the last 24 hours, and the newest (Tim, 2026-09-18). Absent for a
   * device that reports no scans, so the panel keeps quiet about a device that never listens. */
  heard_by?: string | null;
  heard_by_name?: string | null;
  contacts_24h?: number | null;
  last_contact_at?: string | null;
  /** The last status message whose accelerometer changed (Tim, 2026-09-14), and the newest
   * change itself; absent for a device that reports no accelerometer. The newest valid fix
   * beyond the jitter bar from the one before it is the fixes' word on movement (D363). */
  last_movement_at?: string | null;
  last_fix_movement_at?: string | null;
  activity?: number | null;
  /** The uptime in seconds and the last reboot the uptime showed (Tim, 2026-09-14). */
  uptime?: number | null;
  /** The fence port (phase 32): the wire's newest voltage in volts and pulses, and whether
   * the trap door reads closed. */
  fence_voltage?: number | null;
  fence_pulses?: number | null;
  trap_closed?: number | null;
  /** The cardiac tag (phase 34): the newest heart rate in bpm a collar relayed. */
  heart_rate?: number | null;
  /** The speed in m/s and the course in degrees the newest fix carried (phase 37). */
  speed?: number | null;
  heading?: number | null;
  last_reset_at?: string | null;
  last_status_at?: string | null;
  picture_updated_at?: string | null;
}

const OFFLINE_AFTER_MS = 24 * 3600_000;

/** A marker ages (decision D385): full colour for a fix under an hour old, then a continuous
 * fade to pale by 24 hours, where the offline grey takes over; the selected marker never
 * fades. `nowS` is baked into the expression, so the caller re-applies it on the minute. */
export function markerAgeOpacity(nowS: number): ExpressionSpecification {
  return [
    "case",
    ["in", ":selected", ["get", "marker"]],
    1,
    [
      "interpolate",
      ["linear"],
      ["-", nowS, ["coalesce", ["get", "seen_s"], nowS]],
      3600,
      1,
      86400,
      0.35,
    ],
  ];
}

/** Re-applies the markers' age to both marker layers; called every minute. */
export function setMarkerAge(map: MapLibreMap, nowMs: number): void {
  const opacity = markerAgeOpacity(Math.floor(nowMs / 1000));
  for (const id of ["entity-markers", "device-markers"]) {
    if (map.getLayer(id)) map.setPaintProperty(id, "icon-opacity", opacity);
  }
}

/** The moment a feature was last seen, in epoch seconds, for the age expression. */
function seenSeconds(at: string | null | undefined): number | null {
  if (!at) return null;
  const ms = new Date(at).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** The icon size of a layer: the selected marker, whose image carries a halo, a fifth larger
 * than the rest so it is the one the eye finds (Tim, 2026-09-21). */
const SELECTED_SIZE = (size: number): ExpressionSpecification => [
  "case",
  ["in", ":selected", ["get", "marker"]],
  Math.round(size * 1.2 * 100) / 100,
  size,
];

export function stateFor(
  props: EntityFeatureProperties,
  selectedId: string | null,
): MarkerState {
  if (props.entity_id === selectedId) return "selected";
  if (props.active_alert_count > 0) return "critical";
  if (
    props.last_seen_at &&
    Date.now() - new Date(props.last_seen_at).getTime() > OFFLINE_AFTER_MS
  )
    return "offline";
  return "normal";
}

/** How near two markers must stand, in pixels, before they become one cluster. A marker is
 * 29 px wide, so at 48 px animals a marker's width apart were already one circle with a
 * number, long before they touched (Tim, 2026-09-29: the icons group too early). At 28 px
 * they group when they would overlap, and the devices follow the same rule. */
export const CLUSTER_RADIUS_PX = 28;

/** Add the entity source and layers once; features are pushed with `setEntities`. Click
 * handlers are not bound here: the map outlives a project change on the same page, so a handler
 * registered once would keep the callbacks of the first project. Use `bindEntityClicks` from an
 * effect and call the returned function in its cleanup. */
export function ensureEntityLayers(map: MapLibreMap): void {
  if (map.getSource(SOURCES.entities)) return;
  ensureAccuracyLayers(map, SOURCES.entity_accuracy);
  map.addSource(SOURCES.entities, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    cluster: true,
    clusterRadius: CLUSTER_RADIUS_PX,
    clusterMaxZoom: 14,
    promoteId: "entity_id",
  });
  map.addLayer({
    id: "entity-clusters",
    type: "circle",
    source: SOURCES.entities,
    filter: ["has", "point_count"],
    paint: {
      "circle-color": "#52735E",
      "circle-radius": ["step", ["get", "point_count"], 16, 10, 20, 50, 26],
      "circle-stroke-width": 3,
      "circle-stroke-color": "#ffffff",
    },
  });
  map.addLayer({
    id: "entity-cluster-count",
    type: "symbol",
    source: SOURCES.entities,
    filter: ["has", "point_count"],
    layout: {
      "text-field": ["get", "point_count_abbreviated"],
      "text-size": 12,
      "text-font": FONT,
    },
    paint: { "text-color": "#ffffff" },
  });
  map.addLayer({
    id: "entity-markers",
    type: "symbol",
    source: SOURCES.entities,
    filter: ["!", ["has", "point_count"]],
    layout: {
      "icon-image": ["get", "marker"],
      "icon-size": SELECTED_SIZE(0.9),
      "icon-allow-overlap": true,
      "text-field": ["get", "name"],
      "text-size": 11,
      "text-font": FONT,
      "text-offset": [0, 1.8],
      "text-anchor": "top",
      "text-optional": true,
    },
    paint: {
      "icon-opacity": markerAgeOpacity(Math.floor(Date.now() / 1000)),
      "text-color": "#1f2a24",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.2,
    },
  });
  for (const layer of ["entity-markers", "entity-clusters"]) {
    map.on(
      "mouseenter",
      layer,
      () => (map.getCanvas().style.cursor = "pointer"),
    );
    map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
  }
}

/** Who a click belongs to when several things lie under it, the first rank first.
 *
 * MapLibre calls the handler of every layer with something under the cursor, whatever the
 * drawing order, and the handler bound last decided what the page showed. So a click on an
 * animal that stands where its alert was raised opened the alert, and with the gateways on
 * and one under both, the gateway (Tim, 2026-09-29). The ranks follow the drawing order, so
 * what a person sees on top is what the click takes: the entity before its device, both
 * before an event, an event before the point of a track it was raised at, the network under
 * those, and an area last, since it is the largest thing on the map and the last one a person
 * means to click. A new clickable layer takes its place here. */
export const CLICK_RANKS: readonly (readonly string[])[] = [
  ["entity-markers", "entity-clusters"],
  ["device-markers", "device-clusters"],
  ["event-markers"],
  ["track-point-selected", "track-points"],
  ["gateway-markers"],
  // a fire or a public observation inside an area is what was meant, not the area around it
  ["public-fires"],
  ["observations"],
  ["features-fill", "features-line", "features-point"],
  // a protected area lies under everything of the project's own
  ["public-protected-fill"],
];

/** Whether the click on `layer` belongs to something of a higher rank under the same point. */
export function yieldsClick(
  map: MapLibreMap,
  point: MapLayerMouseEvent["point"] | undefined,
  layer: string,
): boolean {
  const rank = CLICK_RANKS.findIndex((layers) => layers.includes(layer));
  if (rank <= 0 || !point) return false;
  // only the layers this style has: queryRenderedFeatures refuses an id it does not know
  const above = CLICK_RANKS.slice(0, rank)
    .flat()
    .filter((id) => map.getLayer(id));
  return (
    above.length > 0 &&
    map.queryRenderedFeatures(point, { layers: above }).length > 0
  );
}

/** Bind the entity and cluster clicks; the returned function unbinds them. */
export function bindEntityClicks(
  map: MapLibreMap,
  onClick: (props: EntityFeatureProperties) => void,
  onClusterClick: (lngLat: [number, number], clusterId: number) => void,
): () => void {
  const onMarker = (e: MapLayerMouseEvent) => {
    const feature = e.features?.[0];
    if (feature)
      onClick(feature.properties as unknown as EntityFeatureProperties);
  };
  const onCluster = (e: MapLayerMouseEvent) => {
    const feature = e.features?.[0];
    if (!feature) return;
    const geometry = feature.geometry as GeoJSON.Point;
    onClusterClick(
      geometry.coordinates as [number, number],
      feature.properties?.cluster_id as number,
    );
  };
  map.on("click", "entity-markers", onMarker);
  map.on("click", "entity-clusters", onCluster);
  return () => {
    map.off("click", "entity-markers", onMarker);
    map.off("click", "entity-clusters", onCluster);
  };
}

/** A point where its glide has it at `now` (decision D380); any other geometry as it is. */
function gliding(
  geometry: GeoJSON.Geometry,
  key: string,
  now: number,
): GeoJSON.Geometry {
  if (geometry.type !== "Point") return geometry;
  const to = geometry.coordinates as LngLat;
  const at = glidedCoordinates(key, to, now);
  return at === to ? geometry : { type: "Point", coordinates: at };
}

export async function setEntities(
  map: MapLibreMap,
  features: GeoJSON.Feature[],
  selectedId: string | null,
): Promise<void> {
  const source = map.getSource(SOURCES.entities) as GeoJSONSource | undefined;
  if (!source) return;
  const now = performance.now();
  const withMarkers: GeoJSON.Feature[] = [];
  for (const feature of features) {
    const props = feature.properties as unknown as EntityFeatureProperties;
    const state = stateFor(props, selectedId);
    const marker = await ensureMarkerImage(map, props.icon_key, state);
    withMarkers.push({
      ...feature,
      geometry: gliding(
        feature.geometry,
        glideKey("entity", props.entity_id),
        now,
      ),
      properties: {
        ...feature.properties,
        marker,
        seen_s: seenSeconds(props.last_seen_at),
      },
    });
  }
  source.setData({ type: "FeatureCollection", features: withMarkers });
  // the disc for the selected entity only (Tim, 2026-09-13): a map full of discs reads as noise
  setAccuracyCircles(
    map,
    SOURCES.entity_accuracy,
    features.filter(
      (f) =>
        (f.properties as { entity_id?: string } | null)?.entity_id ===
        selectedId,
    ),
  );
}

export function deviceStateFor(
  props: DeviceFeatureProperties,
  selectedId: string | null,
): MarkerState {
  if (props.device_id === selectedId) return "selected";
  if (props.health_level === "critical") return "critical";
  if (
    props.last_seen_at &&
    Date.now() - new Date(props.last_seen_at).getTime() > OFFLINE_AFTER_MS
  )
    return "offline";
  return "normal";
}

/** The device layer (decision D112): square markers under the entities, so a device and its
 * animal stay apart. No clustering: the layer is opt-in per device. Add after the entity
 * layers, which it sits beneath. */
export function ensureDeviceLayers(map: MapLibreMap): void {
  if (map.getSource(SOURCES.devices)) return;
  ensureAccuracyLayers(map, SOURCES.device_accuracy);
  // clustered like the entities; a device cluster is the inverse of an entity cluster
  // (white with a green ring) and sits a little down and right of it, so a device cluster
  // and its animals' cluster over the same ground both stay visible
  map.addSource(SOURCES.devices, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    cluster: true,
    clusterRadius: CLUSTER_RADIUS_PX,
    clusterMaxZoom: 14,
    promoteId: "device_id",
  });
  map.addLayer(
    {
      id: "device-clusters",
      type: "circle",
      source: SOURCES.devices,
      filter: ["has", "point_count"],
      paint: {
        "circle-color": "#ffffff",
        "circle-radius": ["step", ["get", "point_count"], 14, 10, 18, 50, 24],
        "circle-stroke-width": 3,
        "circle-stroke-color": "#52735E",
      },
    },
    "entity-clusters",
  );
  map.addLayer(
    {
      id: "device-cluster-count",
      type: "symbol",
      source: SOURCES.devices,
      filter: ["has", "point_count"],
      layout: {
        "text-field": ["get", "point_count_abbreviated"],
        "text-size": 11,
        "text-font": FONT,
        "text-allow-overlap": true,
      },
      paint: { "text-color": "#2F4A3A" },
    },
    "entity-clusters",
  );
  map.addLayer(
    {
      id: "device-markers",
      type: "symbol",
      source: SOURCES.devices,
      filter: ["!", ["has", "point_count"]],
      layout: {
        "icon-image": ["get", "marker"],
        "icon-size": SELECTED_SIZE(0.75),
        // on its position like an entity (Tim, 2026-09-15); the entity layers sit above the
        // device layers, so an animal and its device at one place show the animal
        "icon-allow-overlap": true,
        "text-field": ["get", "name"],
        "text-size": 10,
        "text-font": FONT,
        "text-offset": [0, 1.4],
        "text-anchor": "top",
        "text-optional": true,
      },
      paint: {
        "icon-opacity": markerAgeOpacity(Math.floor(Date.now() / 1000)),
        "text-color": "#2F4A3A",
        "text-halo-color": "#ffffff",
        "text-halo-width": 1.2,
      },
    },
    "entity-clusters",
  );
  for (const layer of ["device-markers", "device-clusters"]) {
    map.on(
      "mouseenter",
      layer,
      () => (map.getCanvas().style.cursor = "pointer"),
    );
    map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
  }
}

/** Bind the device marker click; the returned function unbinds it. */
export function bindDeviceClicks(
  map: MapLibreMap,
  onClick: (props: DeviceFeatureProperties) => void,
  onClusterClick: (lngLat: [number, number], clusterId: number) => void,
): () => void {
  const onMarker = (e: MapLayerMouseEvent) => {
    if (yieldsClick(map, e.point, "device-markers")) return;
    const feature = e.features?.[0];
    if (feature)
      onClick(feature.properties as unknown as DeviceFeatureProperties);
  };
  const onCluster = (e: MapLayerMouseEvent) => {
    if (yieldsClick(map, e.point, "device-clusters")) return;
    const feature = e.features?.[0];
    if (!feature) return;
    const geometry = feature.geometry as GeoJSON.Point;
    onClusterClick(
      geometry.coordinates as [number, number],
      feature.properties?.cluster_id as number,
    );
  };
  map.on("click", "device-markers", onMarker);
  map.on("click", "device-clusters", onCluster);
  return () => {
    map.off("click", "device-markers", onMarker);
    map.off("click", "device-clusters", onCluster);
  };
}

export async function setDevices(
  map: MapLibreMap,
  features: GeoJSON.Feature[],
  selectedId: string | null,
): Promise<void> {
  const source = map.getSource(SOURCES.devices) as GeoJSONSource | undefined;
  if (!source) return;
  const now = performance.now();
  const withMarkers: GeoJSON.Feature[] = [];
  for (const feature of features) {
    const props = feature.properties as unknown as DeviceFeatureProperties;
    const marker = await ensureMarkerImage(
      map,
      props.icon_key,
      deviceStateFor(props, selectedId),
    );
    withMarkers.push({
      ...feature,
      geometry: gliding(
        feature.geometry,
        glideKey("device", props.device_id),
        now,
      ),
      properties: {
        ...feature.properties,
        marker,
        seen_s: seenSeconds(props.last_seen_at),
      },
    });
  }
  source.setData({ type: "FeatureCollection", features: withMarkers });
  setAccuracyCircles(
    map,
    SOURCES.device_accuracy,
    features.filter(
      (f) =>
        (f.properties as { device_id?: string } | null)?.device_id ===
        selectedId,
    ),
  );
}

/** The accuracy circle (decision D193): around the selected position, when its accuracy is
 * known and above the warning threshold, a translucent disc of that radius in the brand green
 * under the markers, so an imprecise location (a network estimate, a fix taken under a poor
 * sky) never looks as sharp as a good one. One source per marker layer, holding the disc of
 * the selected object only. */
export function ensureAccuracyLayers(map: MapLibreMap, sourceId: string): void {
  if (map.getSource(sourceId)) return;
  map.addSource(sourceId, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  const before = map.getLayer("entity-clusters")
    ? "entity-clusters"
    : undefined;
  map.addLayer(
    {
      id: `${sourceId}-fill`,
      type: "fill",
      source: sourceId,
      paint: { "fill-color": "#52735E", "fill-opacity": 0.14 },
    },
    before,
  );
  map.addLayer(
    {
      id: `${sourceId}-line`,
      type: "line",
      source: sourceId,
      paint: {
        "line-color": "#52735E",
        "line-width": 2,
        "line-opacity": 0.9,
        "line-dasharray": [3, 2],
      },
    },
    before,
  );
}

export function setAccuracyCircles(
  map: MapLibreMap,
  sourceId: string,
  features: GeoJSON.Feature[],
): void {
  const source = map.getSource(sourceId) as GeoJSONSource | undefined;
  if (!source) return;
  source.setData({
    type: "FeatureCollection",
    features: accuracyCircles(features),
  });
}

/** The discs for the features that deserve one; exported for its test. */
export function accuracyCircles(
  features: GeoJSON.Feature[],
): GeoJSON.Feature[] {
  const out: GeoJSON.Feature[] = [];
  for (const feature of features) {
    const props = feature.properties as { accuracy_m?: number | null } | null;
    const radius = props?.accuracy_m;
    if (!imprecise(radius) || feature.geometry?.type !== "Point") continue;
    const [lon, lat] = feature.geometry.coordinates;
    out.push({
      type: "Feature",
      geometry: circlePolygon(lat, lon, radius as number),
      properties: { accuracy_m: radius },
    });
  }
  return out;
}

const TRACK_COLORS = [
  "#2F4A3A",
  "#b45309",
  "#1d4ed8",
  "#be185d",
  "#0f766e",
  "#6d28d9",
  "#a16207",
  "#374151",
];

/** The colour an entity would take on its own: a steady pick from the palette by its id. */
export function trackColor(entityId: string): string {
  let hash = 0;
  for (const c of entityId) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return TRACK_COLORS[hash % TRACK_COLORS.length];
}

/** A colour past the palette: hues spread by the golden angle so the ninth track and every
 * one after it still differs from its neighbours. */
function extraTrackColor(index: number): string {
  const hue = Math.round((index * 137.508) % 360);
  return `hsl(${hue} 60% 38%)`;
}

/** What each track showed last time, so a track keeps its colour while others come and go. */
const rememberedColors = new Map<string, string>();

/** Distinct colours for the tracks shown together (Tim, 2026-09-21: two of four tracks in
 * the same colour cannot be told apart). A track keeps the colour it had, its own hashed
 * colour when that is free, and the first free colour of the palette otherwise; beyond
 * eight tracks the palette is extended. Tracks whose colour the caller chose keep it. */
export function assignTrackColors(
  tracks: readonly { entityId: string; color?: string }[],
): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  const claim = (id: string, color: string) => {
    out.set(id, color);
    taken.add(color);
    rememberedColors.set(id, color);
  };
  for (const track of tracks)
    if (track.color && !out.has(track.entityId))
      claim(track.entityId, track.color);
  // first the colours already on the map, then each track's own colour, so a track that was
  // shown alone does not change when a second one arrives
  for (const track of tracks) {
    if (out.has(track.entityId)) continue;
    const kept = rememberedColors.get(track.entityId);
    if (kept && !taken.has(kept)) claim(track.entityId, kept);
  }
  for (const track of tracks) {
    if (out.has(track.entityId)) continue;
    const own = trackColor(track.entityId);
    if (!taken.has(own)) claim(track.entityId, own);
  }
  for (const track of tracks) {
    if (out.has(track.entityId)) continue;
    const free = TRACK_COLORS.find((c) => !taken.has(c));
    if (free) {
      claim(track.entityId, free);
      continue;
    }
    let index = 0;
    while (taken.has(extraTrackColor(index))) index++;
    claim(track.entityId, extraTrackColor(index));
  }
  return out;
}

/** A track carries its time (decision D386): each step of the line is a feature with `t`
 * from 0 at the oldest fix to 1 at the newest, so the line is faint where it is old and full
 * and a touch thicker at its newest end. A line of one point gives no step. */
export function trackSegments(
  coordinates: GeoJSON.Position[],
): { coordinates: [GeoJSON.Position, GeoJSON.Position]; t: number }[] {
  const steps = coordinates.length - 1;
  if (steps < 1) return [];
  return coordinates.slice(1).map((end, i) => ({
    coordinates: [coordinates[i], end],
    t: steps === 1 ? 1 : i / (steps - 1),
  }));
}

const TRACK_T: ExpressionSpecification = ["coalesce", ["get", "t"], 1];
const TRACK_OPACITY: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  TRACK_T,
  0,
  0.2,
  1,
  0.9,
];
const trackWidth = (thin: number, thick: number): ExpressionSpecification => [
  "interpolate",
  ["linear"],
  TRACK_T,
  0,
  thin,
  0.85,
  thin + (thick - thin) * 0.3,
  1,
  thick,
];

export function ensureTrackLayers(map: MapLibreMap): void {
  if (map.getSource(SOURCES.track)) return;
  map.addSource(SOURCES.track, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer(
    {
      id: "track-line",
      type: "line",
      source: SOURCES.track,
      filter: [
        "all",
        ["==", ["geometry-type"], "LineString"],
        ["!=", ["get", "kind"], "device"],
      ],
      paint: {
        "line-color": ["coalesce", ["get", "color"], "#2F4A3A"],
        "line-width": trackWidth(2, 4),
        "line-opacity": TRACK_OPACITY,
      },
    },
    "entity-clusters",
  );
  // device tracks are dashed (decision D114), so a device's path and its animal's stay apart
  map.addLayer(
    {
      id: "track-line-device",
      type: "line",
      source: SOURCES.track,
      filter: [
        "all",
        ["==", ["geometry-type"], "LineString"],
        ["==", ["get", "kind"], "device"],
      ],
      paint: {
        "line-color": ["coalesce", ["get", "color"], "#2F4A3A"],
        "line-width": trackWidth(1.8, 3),
        "line-opacity": TRACK_OPACITY,
        "line-dasharray": [2, 1.5],
      },
    },
    "entity-clusters",
  );
  map.addLayer(
    {
      id: "track-points",
      type: "circle",
      source: SOURCES.track,
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": 3,
        "circle-color": "#ffffff",
        "circle-stroke-color": ["coalesce", ["get", "color"], "#2F4A3A"],
        "circle-stroke-width": 1.5,
      },
    },
    "entity-clusters",
  );
  // the point a person clicked (phase 19): a larger ring on top, filtered to one key
  map.addLayer(
    {
      id: "track-point-selected",
      type: "circle",
      source: SOURCES.track,
      filter: ["==", ["get", "key"], ""],
      paint: {
        "circle-radius": 7,
        "circle-color": ["coalesce", ["get", "color"], "#2F4A3A"],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 2,
      },
    },
    "entity-clusters",
  );
  for (const layer of ["track-points", "track-point-selected"]) {
    map.on(
      "mouseenter",
      layer,
      () => (map.getCanvas().style.cursor = "pointer"),
    );
    map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
  }
}

export interface TrackPointProperties {
  /** The entity or device the track belongs to and which kind it is. */
  owner_id: string;
  kind: "entity" | "device";
  time: string;
  /** `owner_id|time`, the selection key of the point. */
  key: string;
  color: string;
}

export const trackPointKey = (ownerId: string, time: string): string =>
  `${ownerId}|${time}`;

/** Bind the track point click; the returned function unbinds it. */
export function bindTrackPointClicks(
  map: MapLibreMap,
  onClick: (props: TrackPointProperties) => void,
): () => void {
  const onPoint = (e: MapLayerMouseEvent) => {
    if (yieldsClick(map, e.point, "track-points")) return;
    const feature = e.features?.[0];
    if (feature) onClick(feature.properties as unknown as TrackPointProperties);
  };
  map.on("click", "track-points", onPoint);
  map.on("click", "track-point-selected", onPoint);
  return () => {
    map.off("click", "track-points", onPoint);
    map.off("click", "track-point-selected", onPoint);
  };
}

/** Highlight one track point, or none. */
export function setSelectedTrackPoint(
  map: MapLibreMap,
  key: string | null,
): void {
  if (!map.getLayer("track-point-selected")) return;
  map.setFilter("track-point-selected", ["==", ["get", "key"], key ?? ""]);
}

export interface TrackLayer {
  /** The entity or the device the track belongs to; the colour comes from it. */
  entityId: string;
  kind?: "entity" | "device";
  geometry: GeoJSON.Geometry;
  times: string[];
  /** A colour of the caller's choosing; the entity's hashed colour otherwise. */
  color?: string;
  /** The accuracy of each vertex in metres, when the caller wants the fixes coloured by it. */
  accuracies?: (number | null)[];
}

/** Every track shown at once, each in a colour of its own. */
export function setTracks(map: MapLibreMap, tracks: TrackLayer[]): void {
  const source = map.getSource(SOURCES.track) as GeoJSONSource | undefined;
  if (!source) return;
  const features: GeoJSON.Feature[] = [];
  const colors = assignTrackColors(tracks);
  for (const track of tracks) {
    const color = colors.get(track.entityId) ?? trackColor(track.entityId);
    const kind = track.kind ?? "entity";
    if (track.geometry.type === "LineString")
      for (const step of trackSegments(track.geometry.coordinates))
        features.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates: step.coordinates },
          properties: { color, entity_id: track.entityId, kind, t: step.t },
        });
    else
      features.push({
        type: "Feature",
        geometry: track.geometry,
        properties: { color, entity_id: track.entityId, kind },
      });
    const coordinates =
      track.geometry.type === "LineString"
        ? track.geometry.coordinates
        : track.geometry.type === "MultiPoint"
          ? track.geometry.coordinates
          : [];
    coordinates.forEach((c, i) =>
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: c },
        properties: {
          color,
          time: track.times[i],
          owner_id: track.entityId,
          kind,
          key: trackPointKey(track.entityId, track.times[i]),
        },
      }),
    );
  }
  source.setData({ type: "FeatureCollection", features });
}

export function ensureFeatureLayers(map: MapLibreMap): void {
  if (map.getSource(SOURCES.features)) return;
  map.addSource(SOURCES.features, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer(
    {
      id: "features-fill",
      type: "fill",
      source: SOURCES.features,
      filter: ["==", ["geometry-type"], "Polygon"],
      // a feature's own colour (decision D487), else the usual green
      paint: {
        "fill-color": ["coalesce", ["get", "color"], FEATURE_FILL],
        "fill-opacity": 0.2,
      },
    },
    "entity-clusters",
  );
  map.addLayer(
    {
      id: "features-line",
      type: "line",
      source: SOURCES.features,
      filter: [
        "any",
        ["==", ["geometry-type"], "Polygon"],
        ["==", ["geometry-type"], "LineString"],
      ],
      paint: {
        // a fence line in its level's colour (phase 32), every other feature as before
        "line-color": [
          "match",
          ["coalesce", ["get", "fence_level"], ""],
          "ok",
          FENCE_COLORS.ok,
          "low",
          FENCE_COLORS.low,
          "down",
          FENCE_COLORS.down,
          "unknown",
          FENCE_COLORS.unknown,
          ["coalesce", ["get", "color"], FEATURE_LINE],
        ],
        "line-width": ["case", ["has", "fence_level"], 4, 2],
        "line-dasharray": [2, 1],
      },
    },
    "entity-clusters",
  );
  map.addLayer(
    {
      id: "features-point",
      type: "circle",
      source: SOURCES.features,
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": 6,
        "circle-color": ["coalesce", ["get", "color"], FEATURE_FILL],
        "circle-stroke-color": ["coalesce", ["get", "color"], FEATURE_LINE],
        "circle-stroke-width": 2,
      },
    },
    "entity-clusters",
  );
  map.addLayer(
    {
      id: "features-label",
      type: "symbol",
      source: SOURCES.features,
      layout: {
        "text-field": ["get", "name"],
        "text-size": 11,
        "text-font": FONT,
        "symbol-placement": "point",
      },
      paint: {
        "text-color": "#52735E",
        "text-halo-color": "#ffffff",
        "text-halo-width": 1,
      },
    },
    "entity-clusters",
  );
}

export interface MapFeatureProperties {
  id: string;
  name: string;
  feature_type: string;
}

const FEATURE_CLICK_LAYERS = [
  "features-fill",
  "features-line",
  "features-point",
];

/** Bind the feature click (phase 19: a feature opens a panel); the returned function unbinds
 * it. The fill, the line and the point layers all answer, whichever is under the cursor, unless
 * something the person is likelier to have meant is under it too: an area is the last rank of
 * `CLICK_RANKS`, since an animal standing in a geofence opened the geofence (Tim, 2026-09-18). */
export function bindFeatureClicks(
  map: MapLibreMap,
  onClick: (props: MapFeatureProperties) => void,
): () => void {
  const handler = (e: MapLayerMouseEvent) => {
    if (yieldsClick(map, e.point, FEATURE_CLICK_LAYERS[0])) return;
    const feature = e.features?.[0];
    if (feature) onClick(feature.properties as unknown as MapFeatureProperties);
  };
  for (const layer of FEATURE_CLICK_LAYERS) map.on("click", layer, handler);
  return () => {
    for (const layer of FEATURE_CLICK_LAYERS) map.off("click", layer, handler);
  };
}

export function setFeatures(
  map: MapLibreMap,
  features: GeoJSON.Feature[],
): void {
  const source = map.getSource(SOURCES.features) as GeoJSONSource | undefined;
  source?.setData({ type: "FeatureCollection", features });
}

export interface EventFeatureProperties {
  event_id: string;
  event_type: string;
  severity: string;
  title: string;
  time: string;
  entity_id: string | null;
  alert_id: string | null;
  alert_status: string | null;
  icon_key: string;
}

/** Recent events use the event marker family (diamond), so a wolf detection never looks like a
 * tracked wolf (architecture 24.5). Placed under the entity layers so entities stay on top.
 * Clicks are bound with `bindEventClicks`, for the reason given at `ensureEntityLayers`. */
export function ensureEventLayers(map: MapLibreMap): void {
  if (map.getSource(SOURCES.events)) return;
  map.addSource(SOURCES.events, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    promoteId: "event_id",
  });
  map.addLayer(
    {
      id: "event-markers",
      type: "symbol",
      source: SOURCES.events,
      layout: {
        "icon-image": ["get", "marker"],
        "icon-size": 0.7,
        "icon-allow-overlap": true,
      },
      paint: { "icon-opacity": 0.95 },
    },
    "entity-clusters",
  );
  map.on(
    "mouseenter",
    "event-markers",
    () => (map.getCanvas().style.cursor = "pointer"),
  );
  map.on(
    "mouseleave",
    "event-markers",
    () => (map.getCanvas().style.cursor = ""),
  );
}

/** Bind the event marker click; the returned function unbinds it. */
export function bindEventClicks(
  map: MapLibreMap,
  onClick: (props: EventFeatureProperties) => void,
): () => void {
  const onMarker = (e: MapLayerMouseEvent) => {
    if (yieldsClick(map, e.point, "event-markers")) return;
    const feature = e.features?.[0];
    if (feature)
      onClick(feature.properties as unknown as EventFeatureProperties);
  };
  map.on("click", "event-markers", onMarker);
  return () => map.off("click", "event-markers", onMarker);
}

export async function setEvents(
  map: MapLibreMap,
  features: GeoJSON.Feature[],
): Promise<void> {
  const source = map.getSource(SOURCES.events) as GeoJSONSource | undefined;
  if (!source) return;
  const withMarkers: GeoJSON.Feature[] = [];
  for (const feature of features) {
    const props = feature.properties as unknown as EventFeatureProperties;
    const state: MarkerState =
      props.alert_status === "open"
        ? "critical"
        : props.severity === "warning"
          ? "warning"
          : "normal";
    const marker = await ensureMarkerImage(map, props.icon_key, state);
    withMarkers.push({
      ...feature,
      properties: { ...feature.properties, marker },
    });
  }
  source.setData({ type: "FeatureCollection", features: withMarkers });
}

export interface GatewayFeatureProperties {
  gateway_id: string;
  name: string;
  last_seen_at: string | null;
  /** The network's word for it: online, offline or unknown (never seen). */
  status: string;
}

/** A gateway's colour by its state: a live one in the map's dark green, an offline one in the
 * red a critical marker uses, because an offline gateway is the thing a person opening the map
 * needs to see first (Tim, 2026-09-19); one the network has never seen in grey. */
export const GATEWAY_COLORS: Record<string, string> = {
  online: "#2F4A3A",
  offline: "#A13D2D",
  // seen, but not for a day (decision D370): the sand of a warning, not the red of offline
  silent: "#B8923F",
  unknown: "#8A9590",
};

const gatewayColor = [
  "match",
  ["get", "status"],
  "offline",
  GATEWAY_COLORS.offline,
  "silent",
  GATEWAY_COLORS.silent,
  "unknown",
  GATEWAY_COLORS.unknown,
  GATEWAY_COLORS.online,
];

/** Gateways as small squares under the entities: the network, not the animals. The coverage
 * analysis of decision D107 will draw on the same source later. */
export function ensureGatewayLayers(map: MapLibreMap): void {
  if (map.getSource(SOURCES.gateways)) return;
  map.addSource(SOURCES.gateways, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    promoteId: "gateway_id",
  });
  map.addLayer(
    {
      id: "gateway-markers",
      type: "circle",
      source: SOURCES.gateways,
      paint: {
        "circle-radius": 6,
        "circle-color": gatewayColor as unknown as string,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 2,
        "circle-opacity": 0.9,
      },
    },
    "entity-clusters",
  );
  map.addLayer(
    {
      id: "gateway-labels",
      type: "symbol",
      source: SOURCES.gateways,
      minzoom: 9,
      layout: {
        "text-field": ["get", "name"],
        "text-size": 10,
        "text-font": FONT,
        "text-offset": [0, 1.2],
        "text-anchor": "top",
        "text-optional": true,
      },
      paint: {
        "text-color": gatewayColor as unknown as string,
        "text-halo-color": "#ffffff",
        "text-halo-width": 1,
      },
    },
    "entity-clusters",
  );
  map.on(
    "mouseenter",
    "gateway-markers",
    () => (map.getCanvas().style.cursor = "pointer"),
  );
  map.on(
    "mouseleave",
    "gateway-markers",
    () => (map.getCanvas().style.cursor = ""),
  );
}

/** Bind the gateway marker click (phase 19); the returned function unbinds it. */
export function bindGatewayClicks(
  map: MapLibreMap,
  onClick: (props: GatewayFeatureProperties) => void,
): () => void {
  const onMarker = (e: MapLayerMouseEvent) => {
    if (yieldsClick(map, e.point, "gateway-markers")) return;
    const feature = e.features?.[0];
    if (feature)
      onClick(feature.properties as unknown as GatewayFeatureProperties);
  };
  map.on("click", "gateway-markers", onMarker);
  return () => map.off("click", "gateway-markers", onMarker);
}

export function setGateways(
  map: MapLibreMap,
  features: GeoJSON.Feature[],
): void {
  const source = map.getSource(SOURCES.gateways) as GeoJSONSource | undefined;
  source?.setData({ type: "FeatureCollection", features });
}

/** Signal colour: red at -120 dBm, amber around -105, green from -80 (a ttnmapper-like scale). */
const RSSI_COLOR: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  ["coalesce", ["get", "best_rssi"], -125],
  -125,
  "#b91c1c",
  -110,
  "#f59e0b",
  -95,
  "#a3c14a",
  -80,
  "#15803d",
];

/** Where devices were heard (decision D107): hexagons with the count and best signal when zoomed
 * out, the heard positions themselves when zoomed in. Under the gateways and entities. */
export function ensureCoverageLayers(map: MapLibreMap): void {
  if (map.getSource(SOURCES.coverage)) return;
  map.addSource(SOURCES.coverage, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  const before = map.getLayer("gateway-markers")
    ? "gateway-markers"
    : "entity-clusters";
  map.addLayer(
    {
      id: "coverage-hex",
      type: "fill",
      source: SOURCES.coverage,
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": RSSI_COLOR, "fill-opacity": 0.45 },
    },
    before,
  );
  map.addLayer(
    {
      id: "coverage-hex-line",
      type: "line",
      source: SOURCES.coverage,
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: {
        "line-color": "#ffffff",
        "line-width": 0.5,
        "line-opacity": 0.6,
      },
    },
    before,
  );
  // the path an uplink took (decision D368): a thin grey line from the heard position to each
  // gateway that received it, under the points so the dots stay readable
  map.addLayer(
    {
      id: "coverage-lines",
      type: "line",
      source: SOURCES.coverage,
      filter: ["==", ["geometry-type"], "LineString"],
      paint: {
        "line-color": "#6b7280",
        "line-width": 0.6,
        "line-opacity": 0.3,
      },
    },
    before,
  );
  map.addLayer(
    {
      id: "coverage-points",
      type: "circle",
      source: SOURCES.coverage,
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": 4,
        "circle-color": RSSI_COLOR,
        "circle-opacity": 0.85,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 0.5,
      },
    },
    before,
  );
}

/** Network locations (decisions D162 and D163): where a network placed a device (an Iridium
 * estimate, a LoRaWAN geolocation), an error circle in the sand tint with its centre, under the
 * coverage layer; never a device's own fix. */
export function ensureNetworkLocationLayers(map: MapLibreMap): void {
  if (map.getSource(SOURCES.network_locations)) return;
  map.addSource(SOURCES.network_locations, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  const before = map.getLayer("coverage-hex")
    ? "coverage-hex"
    : map.getLayer("gateway-markers")
      ? "gateway-markers"
      : "entity-clusters";
  map.addLayer(
    {
      id: "network-locations-circles",
      type: "fill",
      source: SOURCES.network_locations,
      filter: ["==", ["get", "kind"], "circle"],
      paint: { "fill-color": "#C6B187", "fill-opacity": 0.18 },
    },
    before,
  );
  map.addLayer(
    {
      id: "network-locations-circle-lines",
      type: "line",
      source: SOURCES.network_locations,
      filter: ["==", ["get", "kind"], "circle"],
      paint: { "line-color": "#C6B187", "line-width": 1, "line-opacity": 0.8 },
    },
    before,
  );
  map.addLayer(
    {
      id: "network-locations-centres",
      type: "circle",
      source: SOURCES.network_locations,
      filter: ["==", ["get", "kind"], "centre"],
      paint: {
        "circle-radius": 3,
        "circle-color": "#C6B187",
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1,
      },
    },
    before,
  );
}

export function setNetworkLocations(
  map: MapLibreMap,
  features: GeoJSON.Feature[],
): void {
  const source = map.getSource(SOURCES.network_locations) as
    GeoJSONSource | undefined;
  source?.setData({ type: "FeatureCollection", features });
}

export function setCoverage(
  map: MapLibreMap,
  features: GeoJSON.Feature[],
): void {
  const source = map.getSource(SOURCES.coverage) as GeoJSONSource | undefined;
  source?.setData({ type: "FeatureCollection", features });
}

/** The heatmap (decision D138): one MapLibre heatmap layer over the positions of the shown
 * entities and devices, under every marker layer. The radius and intensity are set with
 * `setHeatPaint` from the settings card. */
export function ensureHeatLayer(map: MapLibreMap): void {
  if (map.getSource(SOURCES.heat)) return;
  map.addSource(SOURCES.heat, {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  const before = map.getLayer("coverage-hex")
    ? "coverage-hex"
    : map.getLayer("gateway-markers")
      ? "gateway-markers"
      : "entity-clusters";
  map.addLayer(
    {
      id: "heat",
      type: "heatmap",
      source: SOURCES.heat,
      paint: {
        "heatmap-weight": 1,
        "heatmap-intensity": intensityFor(3),
        "heatmap-radius": radiusExpression(250, 0),
        "heatmap-opacity": 0.75,
        // transparent, then the brand greens, sand and coral, the destructive red at the top
        "heatmap-color": [
          "interpolate",
          ["linear"],
          ["heatmap-density"],
          0,
          "rgba(144, 174, 155, 0)",
          0.2,
          "rgba(144, 174, 155, 0.6)",
          0.45,
          "#52735E",
          0.7,
          "#C6B187",
          0.9,
          "#EDA08F",
          1,
          "#A13D2D",
        ],
      },
    },
    before,
  );
}

export function setHeatPoints(
  map: MapLibreMap,
  features: GeoJSON.Feature[],
): void {
  const source = map.getSource(SOURCES.heat) as GeoJSONSource | undefined;
  source?.setData({ type: "FeatureCollection", features });
}

export function setHeatPaint(
  map: MapLibreMap,
  radiusMetres: number,
  latitude: number,
  sensitivity: number,
): void {
  if (!map.getLayer("heat")) return;
  map.setPaintProperty(
    "heat",
    "heatmap-radius",
    radiusExpression(radiusMetres, latitude),
  );
  map.setPaintProperty("heat", "heatmap-intensity", intensityFor(sensitivity));
}

/** The marker layers of the entities and the devices, in the order they must stack. */
const MARKER_LAYERS = [
  "device-clusters",
  "device-cluster-count",
  "device-markers",
  "entity-clusters",
  "entity-cluster-count",
  "entity-markers",
] as const;

/** Bring the markers to the top after other layers were added (Tim, 2026-09-15): tracks,
 * heat, features, coverage, events and analysis polygons never cover an entity or a device,
 * so the markers stay clickable; the entities end above the devices. */
export function raiseMarkers(map: MapLibreMap): void {
  for (const id of MARKER_LAYERS) {
    if (map.getLayer(id)) map.moveLayer(id);
  }
}

/** Public observations of the species a project follows (phase 55, decision D491): GBIF's
 * records as this server's vector tiles, a circle per cell sized by how many records it holds.
 * `tiles` is the tile address, or null to take the layer off the map. The source names GBIF in
 * the map's attribution while it is there. `bounds` (west, south, east, north) is the ground of
 * the project's named areas: no tile outside it is even asked for. */
export function setObservationLayer(
  map: MapLibreMap,
  tiles: string | null,
  bounds: [number, number, number, number] | null = null,
): void {
  const existing = map.getSource(SOURCES.observations) as
    | (GeoJSONSource & {
        setTiles?: (tiles: string[]) => void;
        tiles?: string[];
      })
    | undefined;
  if (tiles === null) {
    if (map.getLayer("observations")) map.removeLayer("observations");
    if (existing) map.removeSource(SOURCES.observations);
    return;
  }
  if (existing) {
    if (existing.tiles?.[0] !== tiles) existing.setTiles?.([tiles]);
    return;
  }
  map.addSource(SOURCES.observations, {
    type: "vector",
    tiles: [tiles],
    minzoom: 0,
    maxzoom: 14,
    ...(bounds ? { bounds } : {}),
    attribution:
      '<a href="https://www.gbif.org" target="_blank" rel="noreferrer">GBIF.org</a>',
  });
  map.addLayer(
    {
      id: "observations",
      type: "circle",
      source: SOURCES.observations,
      "source-layer": "occurrence",
      paint: {
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["sqrt", ["coalesce", ["get", "total"], 1]],
          1,
          4,
          10,
          9,
          40,
          16,
        ],
        "circle-color": "#b45309",
        "circle-opacity": 0.55,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1,
      },
    },
    map.getLayer("entity-clusters") ? "entity-clusters" : undefined,
  );
}

type Collection = GeoJSON.FeatureCollection;

/** The layer the public layers go under, so the project's own markers stay on top. */
function underMarkers(map: MapLibreMap): string | undefined {
  return map.getLayer("entity-clusters") ? "entity-clusters" : undefined;
}

function drop(map: MapLibreMap, source: string, layers: string[]): void {
  for (const id of layers) if (map.getLayer(id)) map.removeLayer(id);
  if (map.getSource(source)) map.removeSource(source);
}

/** Fires satellites saw around the project (phase 56, decision D493): a dot per detection,
 * redder and larger with more confidence, fainter by night. `data` null takes the layer off. */
export function setFiresLayer(map: MapLibreMap, data: Collection | null): void {
  if (data === null) return drop(map, SOURCES.fires, ["public-fires"]);
  const existing = map.getSource(SOURCES.fires) as GeoJSONSource | undefined;
  if (existing) return void existing.setData(data);
  map.addSource(SOURCES.fires, {
    type: "geojson",
    data,
    attribution:
      '<a href="https://firms.modaps.eosdis.nasa.gov" target="_blank" rel="noreferrer">NASA FIRMS</a>',
  });
  map.addLayer(
    {
      id: "public-fires",
      type: "circle",
      source: SOURCES.fires,
      paint: {
        "circle-radius": [
          "match",
          ["get", "confidence"],
          "high",
          7,
          "low",
          4,
          5.5,
        ],
        "circle-color": [
          "match",
          ["get", "confidence"],
          "high",
          "#b91c1c",
          "low",
          "#f59e0b",
          "#ea580c",
        ],
        "circle-opacity": 0.85,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5,
      },
    },
    underMarkers(map),
  );
}

/** Forest alerts as the source draws them (phase 56): this server's raster tiles, asked for the
 * ground in `bounds` alone. `tiles` null takes the layer off; another address replaces it. */
export function setForestLayer(
  map: MapLibreMap,
  tiles: string | null,
  bounds: [number, number, number, number] | null = null,
): void {
  const existing = map.getSource(SOURCES.forest) as
    { tiles?: string[] } | undefined;
  if (existing && (tiles === null || existing.tiles?.[0] !== tiles))
    drop(map, SOURCES.forest, ["public-forest"]);
  if (tiles === null || map.getSource(SOURCES.forest)) return;
  map.addSource(SOURCES.forest, {
    type: "raster",
    tiles: [tiles],
    tileSize: 256,
    minzoom: 3,
    maxzoom: 14,
    ...(bounds ? { bounds } : {}),
    attribution:
      '<a href="https://www.globalforestwatch.org" target="_blank" rel="noreferrer">Integrated Deforestation Alerts, UMD/GLAD and WUR, Global Forest Watch</a>',
  });
  // under the project's features, so a zone's outline stays readable over the alerts
  const before = map.getLayer("features-fill")
    ? "features-fill"
    : underMarkers(map);
  map.addLayer(
    { id: "public-forest", type: "raster", source: SOURCES.forest },
    before,
  );
}

/** Protected and conserved areas around the project (phase 56): an outline and a faint fill,
 * under the project's own features. `data` null takes the layer off. `citation` is what the
 * source's terms ask to be visible with the data. */
export function setProtectedLayer(
  map: MapLibreMap,
  data: Collection | null,
  citation = "",
  hidden: string[] = [],
): void {
  const layers = ["public-protected-line", "public-protected-fill"];
  if (data === null) return drop(map, SOURCES.protectedAreas, layers);
  // the designations switched off in the layer panel; an area without one has the empty name
  const filter = [
    "!",
    ["in", ["coalesce", ["get", "designation"], ""], ["literal", hidden]],
  ] as unknown as FilterSpecification;
  const existing = map.getSource(SOURCES.protectedAreas) as
    GeoJSONSource | undefined;
  if (existing) {
    existing.setData(data);
    for (const id of layers) if (map.getLayer(id)) map.setFilter(id, filter);
    return;
  }
  map.addSource(SOURCES.protectedAreas, {
    type: "geojson",
    data,
    attribution: `<a href="https://www.protectedplanet.net" target="_blank" rel="noreferrer">${citation || "UNEP-WCMC and IUCN, Protected Planet"}</a>`,
  });
  const before = map.getLayer("features-fill")
    ? "features-fill"
    : underMarkers(map);
  map.addLayer(
    {
      id: "public-protected-fill",
      type: "fill",
      source: SOURCES.protectedAreas,
      filter,
      paint: { "fill-color": "#0f766e", "fill-opacity": 0.08 },
    },
    before,
  );
  map.addLayer(
    {
      id: "public-protected-line",
      type: "line",
      source: SOURCES.protectedAreas,
      filter,
      paint: {
        "line-color": "#0f766e",
        "line-width": 1.5,
        "line-dasharray": [1, 1.5],
      },
    },
    before,
  );
}

/** Whether a click picked something of a public layer: a fire or a protected area lies under
 * it and nothing of the project's own answers it. A click anywhere else ends the pick, so its
 * panel does not stay beside the zone or the animal picked next. */
export function picksPublic(
  map: MapLibreMap,
  point: MapLayerMouseEvent["point"],
): boolean {
  return (["public-fires", "public-protected-fill"] as const).some(
    (layer) =>
      map.getLayer(layer) &&
      map.queryRenderedFeatures(point, { layers: [layer] }).length > 0 &&
      !yieldsClick(map, point, layer),
  );
}

/** Bind the click on a fire or a protected area; the returned function unbinds it. A click
 * that something above it answers (an entity, a feature of the project) is left to that. */
export function bindPublicClicks(
  map: MapLibreMap,
  layer: "public-fires" | "public-protected-fill",
  onClick: (picked: { properties: Record<string, unknown> }[]) => void,
): () => void {
  const handler = (e: MapLayerMouseEvent) => {
    if (yieldsClick(map, e.point, layer)) return;
    // everything of the layer under the click: protected areas lie over one another
    const picked = (e.features ?? []).map((feature) => ({
      properties: (feature.properties ?? {}) as Record<string, unknown>,
    }));
    if (picked.length > 0) onClick(picked);
  };
  map.on("click", layer, handler);
  return () => {
    map.off("click", layer, handler);
  };
}

/** Bind the click on an observation cell; the returned function unbinds it. A click that
 * something of the project's own answers (an entity, a device) is left to that. */
export function bindObservationClicks(
  map: MapLibreMap,
  onClick: (lon: number, lat: number, total: number) => void,
): () => void {
  const handler = (e: MapLayerMouseEvent) => {
    if (yieldsClick(map, e.point, "observations")) return;
    const total = Number(e.features?.[0]?.properties?.total ?? 0);
    onClick(e.lngLat.lng, e.lngLat.lat, total);
  };
  map.on("click", "observations", handler);
  return () => {
    map.off("click", "observations", handler);
  };
}
