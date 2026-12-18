import type { EntityGroup } from "@/api/types";
import type {
  EntityFeatureProperties,
  EventFeatureProperties,
} from "@/components/map/layers";
import { ancestorIds, descendantIds } from "@/hooks/useGroups";

/** What the map shows for one project, kept per user (preference `map_layers`). Hidden sets
 * rather than shown sets, so a new group, entity, feature or event type appears until someone
 * hides it. */
export interface LayerChoices {
  hidden_groups: string[];
  hidden_entities: string[];
  features: boolean;
  hidden_feature_types: string[];
  hidden_features: string[];
  events: boolean;
  hidden_event_types: string[];
  /** The quiet event types a person switched on (decision D384); the others start hidden. */
  shown_event_types: string[];
  gateways: boolean;
  hidden_gateways: string[];
  /** The two groups of the gateway layer (Tim, 2026-09-19): the ones the network hears and
   * the ones it does not, each switched as a whole; absent in an older preference means on. */
  online_gateways?: boolean;
  offline_gateways?: boolean;
  coverage: boolean;
  coverage_hours: number;
  /** The paths of the uplinks (decision D368): a thin line from each heard position to every
   * gateway that received it; absent in an older preference means off. */
  coverage_lines?: boolean;
  /** Network locations (decisions D162 and D163): where the networks placed the devices, as
   * circles of their radius over the coverage period; a small field so the preference stays small. */
  network_locations?: boolean;
  /** The device layer (decision D113) is a shown set: every device is off until switched on. */
  shown_devices: string[];
  /** The gateway layer was switched on for the heard positions feature (Tim, 2026-11-08): the
   * lines and the toggled gateways mean little without the gateways on the map, so opening the
   * feature shows them and closing it hides them again, unless the person had them on. */
  gateways_for_heard?: boolean;
  /** Public observations of the species the project follows (phase 55, decision D491): off
   * until switched on, over the last year unless another period is chosen. */
  observations?: boolean;
  observations_period?: "month" | "year" | "five";
  /** The followed species switched off on the map: GBIF keys, at most the 50 a project follows. */
  observations_hidden?: number[];
  /** Public data (phase 56, decision D493), each off until switched on: fires over the last
   * days (one unless chosen), forest alerts over a period (a quarter unless chosen) and the
   * protected areas around the project. */
  fires?: boolean;
  fires_days?: 1 | 2 | 3 | 5;
  forest_alerts?: boolean;
  forest_period?: "month" | "quarter" | "year";
  protected_areas?: boolean;
  /** The designations of protected areas switched off ("Natura 2000" on, the management plans
   * off): their names as the source gives them, the empty name for areas without one. */
  protected_hidden?: string[];
}

export const UNGROUPED_LAYER = "ungrouped";
export const DEFAULT_LAYERS: LayerChoices = {
  hidden_groups: [],
  hidden_entities: [],
  features: true,
  hidden_feature_types: [],
  hidden_features: [],
  events: true,
  hidden_event_types: [],
  shown_event_types: [],
  gateways: true,
  hidden_gateways: [],
  online_gateways: true,
  offline_gateways: true,
  coverage: false,
  coverage_hours: 168,
  coverage_lines: false,
  network_locations: false,
  shown_devices: [],
};

export function isDeviceShown(
  deviceId: string,
  choices: LayerChoices,
): boolean {
  return choices.shown_devices.includes(deviceId);
}

export function toggleDevice(
  choices: LayerChoices,
  deviceId: string,
  show: boolean,
): LayerChoices {
  const rest = choices.shown_devices.filter((id) => id !== deviceId);
  return { ...choices, shown_devices: show ? [...rest, deviceId] : rest };
}

/** Every listed device on (the Devices tab's "Show all"); devices that arrive later stay off. */
export function showDevices(
  choices: LayerChoices,
  deviceIds: string[],
): LayerChoices {
  return {
    ...choices,
    shown_devices: [...new Set([...choices.shown_devices, ...deviceIds])],
  };
}

/** These devices off (a project row's switch in the all scope); the rest stay as they are. */
export function hideDevices(
  choices: LayerChoices,
  deviceIds: string[],
): LayerChoices {
  return {
    ...choices,
    shown_devices: choices.shown_devices.filter(
      (id) => !deviceIds.includes(id),
    ),
  };
}

export function hideAllDevices(choices: LayerChoices): LayerChoices {
  return { ...choices, shown_devices: [] };
}

/** The layer an entity sits in: its group, else the ungrouped layer; in the all scope the
 * ungrouped layer is per project (decision D117). */
export const layerOf = (
  props: EntityFeatureProperties,
  perProject = false,
): string =>
  props.group_id ??
  (perProject && props.project_id
    ? ungroupedLayerOf(props.project_id)
    : UNGROUPED_LAYER);

export const projectLayerOf = (projectId: string): string =>
  `project:${projectId}`;
export const ungroupedLayerOf = (projectId: string): string =>
  `ungrouped:${projectId}`;

/** The project a layer belongs to, when the layer is a group or a per-project ungrouped layer. */
export function projectOfLayer(
  id: string,
  groups: EntityGroup[] | undefined,
): string | null {
  if (id.startsWith("ungrouped:")) return id.slice("ungrouped:".length);
  if (id.startsWith("project:")) return id.slice("project:".length);
  return groups?.find((g) => g.id === id)?.project_id ?? null;
}

/** Showing a layer inside a hidden project shows the project as well. */
export function withProjectShown(
  choices: LayerChoices,
  id: string,
  groups: EntityGroup[] | undefined,
): LayerChoices {
  const project = projectOfLayer(id, groups);
  if (!project) return choices;
  return {
    ...choices,
    hidden_groups: choices.hidden_groups.filter(
      (g) => g !== projectLayerOf(project),
    ),
  };
}

/** A group shows unless it or a group above it is hidden. */
export function isGroupShown(
  id: string,
  choices: LayerChoices,
  groups: EntityGroup[] | undefined,
): boolean {
  if (choices.hidden_groups.includes(id)) return false;
  const project = projectOfLayer(id, groups);
  if (project && choices.hidden_groups.includes(projectLayerOf(project)))
    return false;
  return !ancestorIds(groups, id).some((a) =>
    choices.hidden_groups.includes(a),
  );
}

/** A feature shows unless its entity or its group (or one above it) is hidden. */
export function isVisible(
  props: EntityFeatureProperties,
  choices: LayerChoices,
  groups: EntityGroup[] | undefined,
  perProject = false,
): boolean {
  if (choices.hidden_entities.includes(props.entity_id)) return false;
  return isGroupShown(layerOf(props, perProject), choices, groups);
}

export function isFeatureVisible(
  feature: { id: string; feature_type: string },
  choices: LayerChoices,
): boolean {
  return (
    choices.features &&
    !choices.hidden_feature_types.includes(feature.feature_type) &&
    !choices.hidden_features.includes(feature.id)
  );
}

/** Which of the two gateway groups a gateway belongs to: the network hears it, or it does not
 * (offline, or never seen at all). */
export function gatewayGroup(
  status: string | null | undefined,
): "online" | "offline" {
  return status === "online" ? "online" : "offline";
}

export function isGatewayVisible(
  gatewayId: string,
  choices: LayerChoices,
  status: string | null | undefined = "online",
): boolean {
  const group =
    gatewayGroup(status) === "online"
      ? (choices.online_gateways ?? true)
      : (choices.offline_gateways ?? true);
  return (
    choices.gateways && group && !choices.hidden_gateways.includes(gatewayId)
  );
}

/** The device's own reports, a flag on a status frame or a reboot, start hidden on the map
 * (decision D384, Tim, 2026-11-07: 21 AWT tags repeating their service coverage flag put 82
 * events on Okonjima's map in a day and said nothing the health rows did not); the feed, the
 * Events page and the health rows keep them, and the layers panel switches them on. */
export const QUIET_EVENT_TYPES = ["device_error", "device_reset"];

/** Whether an event type is on: the layer on, the type not hidden, and a quiet type switched
 * on by the person. */
export function isEventTypeOn(choices: LayerChoices, type: string): boolean {
  return (
    choices.events &&
    !choices.hidden_event_types.includes(type) &&
    (!QUIET_EVENT_TYPES.includes(type) ||
      choices.shown_event_types.includes(type))
  );
}

export function isEventVisible(
  props: EventFeatureProperties,
  choices: LayerChoices,
): boolean {
  return isEventTypeOn(choices, props.event_type);
}

export function hideEventType(
  choices: LayerChoices,
  type: string,
): LayerChoices {
  return {
    ...choices,
    hidden_event_types: withAll(choices.hidden_event_types, [type]),
    shown_event_types: without(choices.shown_event_types, [type]),
  };
}

const without = (list: string[], ids: string[]) =>
  list.filter((id) => !ids.includes(id));
const withAll = (list: string[], ids: string[]) => [
  ...new Set([...list, ...ids]),
];

/** Show or hide a group; hiding takes everything below along. Showing a group under a hidden
 * one shows the chain above it and hides the other branches instead. */
export function toggleGroup(
  choices: LayerChoices,
  id: string,
  show: boolean,
  groups: EntityGroup[] | undefined,
): LayerChoices {
  const below = descendantIds(groups, id);
  if (!show)
    return {
      ...choices,
      hidden_groups: withAll(choices.hidden_groups, [id, ...below]),
    };
  let hidden = without(choices.hidden_groups, [id, ...below]);
  let child = id;
  for (const parent of ancestorIds(groups, id)) {
    if (hidden.includes(parent)) {
      const siblings = (groups ?? [])
        .filter((g) => g.parent_id === parent && g.id !== child)
        .map((g) => g.id);
      hidden = withAll(without(hidden, [parent]), siblings);
    }
    child = parent;
  }
  return { ...choices, hidden_groups: hidden };
}

/** Only this group (or only the ungrouped entities): everything else hidden, no entity hidden. */
export function onlyGroup(
  choices: LayerChoices,
  id: string,
  groups: EntityGroup[] | undefined,
): LayerChoices {
  const keep = new Set([
    id,
    ...ancestorIds(groups, id),
    ...descendantIds(groups, id),
  ]);
  const hidden = [UNGROUPED_LAYER, ...(groups ?? []).map((g) => g.id)].filter(
    (x) => !keep.has(x),
  );
  return { ...choices, hidden_groups: hidden, hidden_entities: [] };
}

export function toggleEntity(
  choices: LayerChoices,
  id: string,
  show: boolean,
): LayerChoices {
  return {
    ...choices,
    hidden_entities: show
      ? without(choices.hidden_entities, [id])
      : withAll(choices.hidden_entities, [id]),
  };
}

/** Every entity layer hidden (the panel's "Hide all"). */
export function hideAllEntities(
  choices: LayerChoices,
  groups: EntityGroup[] | undefined,
  projectIds: string[] = [],
): LayerChoices {
  // in the all scope the layers are per project: their rows and ungrouped layers go too
  const perProject = projectIds.flatMap((id) => [
    projectLayerOf(id),
    ungroupedLayerOf(id),
  ]);
  return {
    ...choices,
    hidden_groups: [
      UNGROUPED_LAYER,
      ...(groups ?? []).map((g) => g.id),
      ...perProject,
    ],
    hidden_entities: [],
  };
}

export function toggleInList(
  list: string[],
  id: string,
  show: boolean,
): string[] {
  return show ? without(list, [id]) : withAll(list, [id]);
}

/** Showing one row under a switched-off parent switches the parent on and hides the other rows
 * instead, so a click on a child always does what it says. */
function onlyThis(
  hidden: string[],
  id: string,
  siblings: string[],
  parentWasOn: boolean,
): string[] {
  const base = parentWasOn ? hidden : withAll(hidden, siblings);
  return without(base, [id]);
}

/** Show all and Hide all of a tab: the layer's switch with its hidden lists cleared, or the
 * switch off; ticking one item under a switched-off layer then shows only that item. */
export function showAllFeatures(choices: LayerChoices): LayerChoices {
  return {
    ...choices,
    features: true,
    hidden_feature_types: [],
    hidden_features: [],
  };
}

export function hideAllFeatures(choices: LayerChoices): LayerChoices {
  return { ...choices, features: false };
}

export function showAllEvents(choices: LayerChoices): LayerChoices {
  return {
    ...choices,
    events: true,
    hidden_event_types: [],
    shown_event_types: [...QUIET_EVENT_TYPES],
  };
}

export function hideAllEvents(choices: LayerChoices): LayerChoices {
  return { ...choices, events: false };
}

export function showAllGateways(choices: LayerChoices): LayerChoices {
  return { ...choices, gateways: true, hidden_gateways: [] };
}

export function hideAllGateways(choices: LayerChoices): LayerChoices {
  return { ...choices, gateways: false };
}

/** The heard positions feature opened: the gateways come on, remembered as lent when they
 * were off (Tim, 2026-11-08). */
export function lendGateways(choices: LayerChoices): LayerChoices {
  if (choices.gateways) return choices;
  return { ...choices, gateways: true, gateways_for_heard: true };
}

/** The heard positions feature closed: gateways that were lent go off again. */
export function returnGateways(choices: LayerChoices): LayerChoices {
  if (!choices.gateways_for_heard) return choices;
  return { ...choices, gateways: false, gateways_for_heard: false };
}

export function showGateway(
  choices: LayerChoices,
  id: string,
  all: string[],
  status: string | null | undefined = "online",
): LayerChoices {
  return {
    ...choices,
    gateways: true,
    ...groupOn(status),
    hidden_gateways: onlyThis(
      choices.hidden_gateways,
      id,
      all,
      choices.gateways,
    ),
  };
}

/** Switching a gateway on switches its group on as well, or the tick would show nothing. */
function groupOn(status: string | null | undefined): Partial<LayerChoices> {
  return gatewayGroup(status) === "online"
    ? { online_gateways: true }
    : { offline_gateways: true };
}

export function showFeatureType(
  choices: LayerChoices,
  type: string,
  allTypes: string[],
): LayerChoices {
  return {
    ...choices,
    features: true,
    hidden_feature_types: onlyThis(
      choices.hidden_feature_types,
      type,
      allTypes,
      choices.features,
    ),
  };
}

export function showFeature(
  choices: LayerChoices,
  feature: { id: string; feature_type: string },
  allOfType: string[],
  allTypes: string[],
): LayerChoices {
  const typeOn =
    choices.features &&
    !choices.hidden_feature_types.includes(feature.feature_type);
  const next = typeOn
    ? choices
    : showFeatureType(choices, feature.feature_type, allTypes);
  return {
    ...next,
    hidden_features: onlyThis(
      choices.hidden_features,
      feature.id,
      allOfType,
      typeOn,
    ),
  };
}

export function showEventType(
  choices: LayerChoices,
  type: string,
  allTypes: string[],
): LayerChoices {
  return {
    ...choices,
    events: true,
    hidden_event_types: onlyThis(
      choices.hidden_event_types,
      type,
      allTypes,
      choices.events,
    ),
    shown_event_types: withAll(choices.shown_event_types, [type]),
  };
}

/** Show one entity: its group chain comes on (other branches hidden) and, when the group was
 * hidden, the other entities of that group stay hidden. */
export function showEntity(
  choices: LayerChoices,
  props: EntityFeatureProperties,
  groups: EntityGroup[] | undefined,
  siblings: string[],
): LayerChoices {
  const layer = layerOf(props);
  const groupWasOn = isGroupShown(layer, choices, groups);
  const next = groupWasOn ? choices : toggleGroup(choices, layer, true, groups);
  return {
    ...next,
    hidden_entities: onlyThis(
      choices.hidden_entities,
      props.entity_id,
      siblings,
      groupWasOn,
    ),
  };
}

/** A "show on map" link must land on a visible object (phase 19): the object and the layers
 * above it are switched on and the choice is kept, so the person sees what they asked for and
 * the panel can say it was hidden. In the all scope the project row and the per-project
 * ungrouped layer count as layers above an entity (decision D117). */
export function revealEntity(
  choices: LayerChoices,
  props: EntityFeatureProperties,
  groups: EntityGroup[] | undefined,
  perProject = false,
): LayerChoices {
  const layer = layerOf(props, perProject);
  const above = [layer, ...ancestorIds(groups, layer)];
  if (perProject && props.project_id)
    above.push(projectLayerOf(props.project_id));
  return {
    ...choices,
    hidden_groups: without(choices.hidden_groups, above),
    hidden_entities: without(choices.hidden_entities, [props.entity_id]),
  };
}

export function revealDevice(
  choices: LayerChoices,
  deviceId: string,
): LayerChoices {
  return toggleDevice(choices, deviceId, true);
}

export function revealGateway(
  choices: LayerChoices,
  gatewayId: string,
  status: string | null | undefined = "online",
): LayerChoices {
  return {
    ...choices,
    gateways: true,
    ...groupOn(status),
    hidden_gateways: without(choices.hidden_gateways, [gatewayId]),
  };
}

export function revealFeature(
  choices: LayerChoices,
  feature: { id: string; feature_type: string },
): LayerChoices {
  return {
    ...choices,
    features: true,
    hidden_feature_types: without(choices.hidden_feature_types, [
      feature.feature_type,
    ]),
    hidden_features: without(choices.hidden_features, [feature.id]),
  };
}

/** The gateway ids the "everything in view" coverage read filters on: every ticked gateway,
 * or nothing (every gateway) when none is hidden. One gateway alone is a toggle in the URL
 * (decision D373), not a layer choice. */
export function coverageGatewayIds(
  choices: LayerChoices,
  all: string[],
): string[] | undefined {
  if (choices.hidden_gateways.length === 0) return undefined;
  return all.filter((id) => !choices.hidden_gateways.includes(id));
}
