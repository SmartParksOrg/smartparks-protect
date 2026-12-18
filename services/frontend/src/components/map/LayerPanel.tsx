import { useTranslation } from "react-i18next";
import {
  ArrowDownAZ,
  ArrowDownUp,
  ListFilter,
  ChevronDown,
  ChevronRight,
  Flame,
  LocateFixed,
  RadioTower,
  Route,
  Signal,
  X,
  Focus,
  Search,
  SearchX,
} from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { GATEWAY_COLORS } from "@/components/map/layers";
import type {
  CoverageResponse,
  EntityGroup,
  EntityType,
  Feature,
  Gateway,
  NetworkLocationsResponse,
  Page as PageType,
} from "@/api/types";
import { Icon } from "@/components/icons/Icon";
import {
  DEFAULT_LAYERS,
  hideAllDevices,
  hideAllEntities,
  hideDevices,
  isDeviceShown,
  isGroupShown,
  layerOf,
  onlyGroup,
  projectLayerOf,
  showDevices,
  showEntity,
  hideEventType,
  isEventTypeOn,
  showEventType,
  showFeature,
  showFeatureType,
  showGateway,
  toggleDevice,
  toggleEntity,
  toggleGroup,
  toggleInList,
  type LayerChoices,
  UNGROUPED_LAYER,
  ungroupedLayerOf,
  withProjectShown,
  hideAllEvents,
  hideAllFeatures,
  hideAllGateways,
  showAllEvents,
  showAllFeatures,
  showAllGateways,
  isGatewayVisible,
  gatewayGroup,
} from "@/components/map/layerChoices";
import type {
  DeviceFeatureProperties,
  EntityFeatureProperties,
  EventFeatureProperties,
} from "@/components/map/layers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18nMark";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { groupedTaxa, switchTaxa, type TaxonRow } from "@/lib/biodiversity";
import { ancestorIds, groupTree } from "@/hooks/useGroups";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useIsPhone } from "@/hooks/useMediaQuery";
import { usePreference } from "@/hooks/usePreference";
import { cn } from "@/lib/utils";
import { useNow } from "@/hooks/useNow";
import { ObjectPicture } from "@/components/common/ObjectPicture";
import { LoadingBar } from "@/components/common/LoadingBar";
import { formatAgo, formatTime } from "@/lib/format";

type Sort = "name" | "recent";
type Tab =
  "entities" | "devices" | "features" | "events" | "coverage" | "public";

type Grouping = "groups" | "flat" | "types" | "subtypes";
/** How the devices tab arranges its rows: by whether a device tracks an entity, in one
 * list, or by device type. */
type DeviceGrouping = "tracking" | "flat" | "types";

/** A type or sub-type header of the entities tab: its own entities and the sub-type rows. */
interface TypeRow {
  id: string;
  name: string;
  members: EntityFeatureProperties[];
  children: Map<string, TypeRow>;
}

interface GroupRow {
  id: string;
  name: string;
  depth: number;
  color: string | null;
  /** A project row of the all scope: no "only", its groups below it. */
  project?: boolean;
  /** The rows above this one (groups, and the project in the all scope): folding any of them
   * hides this row. */
  parents: string[];
  members: EntityFeatureProperties[];
  total: number;
}

const NO_TAXA: TaxonRow[] = [];
const NO_SOURCES: string[] = [];

/** The groups the followed species sit under on the Public tab. */
const GROUP_LABELS: Record<string, string> = {
  birds: t("Birds"),
  mammals: t("Mammals"),
  reptiles: t("Reptiles"),
  amphibians: t("Amphibians"),
  fish: t("Fish"),
  insects: t("Insects"),
  plants: t("Plants"),
  fungi: t("Fungi"),
  other: t("Other"),
};

/** What the search field says it searches, per tab. */
const SEARCH_LABELS: Record<Tab, string> = {
  entities: t("Search entities"),
  devices: t("Search devices"),
  features: t("Search features"),
  events: t("Search events"),
  coverage: t("Search gateways"),
  public: t("Search"),
};

const matches = (name: string, term: string) =>
  !term || name.toLowerCase().includes(term);

function Row({
  depth,
  children,
  header,
}: {
  depth: number;
  children: ReactNode;
  header?: boolean;
}) {
  return (
    <div
      className={`group relative flex h-9 items-center gap-2 overflow-x-auto rounded-md pr-1 [scrollbar-width:none] hover:bg-muted sm:overflow-visible ${header ? "bg-muted/40" : ""}`}
      style={{ paddingLeft: 6 + depth * 18 }}
    >
      {children}
    </div>
  );
}

/** With a mouse on a wider screen: out of the row until it is pointed at or holds the
 * focus, then over its end, so nothing in the row moves. */
const ON_HOVER =
  "[@media(hover:hover)]:sm:absolute [@media(hover:hover)]:sm:inset-y-0 [@media(hover:hover)]:sm:right-1 [@media(hover:hover)]:sm:hidden [@media(hover:hover)]:sm:rounded-md [@media(hover:hover)]:sm:bg-muted [@media(hover:hover)]:sm:pl-2 [@media(hover:hover)]:sm:group-hover:flex [@media(hover:hover)]:sm:group-focus-within:flex";

/** In a row with a toggle switched on: that toggle stays where it is, the others come
 * beside it when the row is pointed at or holds the focus. */
const ON_ONLY =
  "[@media(hover:hover)]:sm:[&>:not([aria-pressed=true])]:hidden [@media(hover:hover)]:sm:group-hover:[&>:not([aria-pressed=true])]:inline-flex [@media(hover:hover)]:sm:group-focus-within:[&>:not([aria-pressed=true])]:inline-flex";

/**
 * The small toggles at the end of an entity's or a device's row (Tim, 2026-12-04: on a
 * desktop the names could not be read, four buttons took the row). With a mouse they stay
 * out of the way until the row is pointed at, so the name has the row's width; a row with a
 * toggle that is on keeps that one in view, so what is switched on can be seen. On a touch
 * screen they are always there, as before.
 */
function RowActions({
  pinned,
  children,
}: {
  pinned: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={`flex shrink-0 items-center gap-2 ${pinned ? ON_ONLY : ON_HOVER}`}
    >
      {children}
    </span>
  );
}

function Check({
  checked,
  indeterminate = false,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  /** Some of the rows below are on: shown as a dash, a click switches all of them on. */
  indeterminate?: boolean;
  disabled?: boolean;
  label: string;
  onChange: (on: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate && !checked;
  }, [indeterminate, checked]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="size-4 shrink-0 accent-primary"
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

function Locate({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-7 shrink-0 text-muted-foreground"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <LocateFixed className="size-4" />
    </Button>
  );
}

/** The map's layers (decisions D98, D174): entities in their groups however deep, devices,
 * features, recent events and coverage, one tab each with search, show and hide per row, a fold
 * toggle and one show-or-hide toggle, and a way to the object on the map. */
export function LayerPanel({
  entities: allEntities,
  groups,
  features,
  events,
  gateways,
  coverage,
  networkLocations,
  coverageError,
  onRetryCoverage,
  coverageLoading = false,
  followedTaxa = NO_TAXA,
  observationAreas = 0,
  publicSources = NO_SOURCES,
  protectedDesignations,
  choices,
  focusName,
  onEndFocus,
  trackedIds,
  trackLabel,
  heatIds,
  heatDeviceIds,
  onToggleHeat,
  onToggleDeviceHeat,
  heardIds,
  heardDeviceIds,
  heardGatewayIds,
  onToggleHeard,
  onToggleDeviceHeard,
  onToggleGatewayHeard,
  devices: allDevices,
  activeOnly,
  onActiveOnly,
  trackedDeviceIds,
  projects,
  onChange,
  onClose,
  onPickEntity,
  onToggleTrack,
  onPickDevice,
  onToggleDeviceTrack,
  onPickFeature,
  onPickEvent,
  onPickGateway,
}: {
  entities: EntityFeatureProperties[];
  groups: EntityGroup[] | undefined;
  features: Feature[];
  events: EventFeatureProperties[];
  gateways: Gateway[];
  coverage: CoverageResponse | undefined;
  /** The network locations in view (decision D163), for the count on their row. */
  networkLocations?: NetworkLocationsResponse;
  /** Why the heard positions did not load, if they did not; the panel offers a retry. */
  coverageError?: string;
  onRetryCoverage?: () => void;
  /** The coverage read is under way: the bar shows, over the figures of the last answer. */
  coverageLoading?: boolean;
  /** The species the project follows (phase 55): the GBIF row shows when any, with its groups
   * (birds, mammals, ...) and a row per species under them, to switch a group or one off. */
  followedTaxa?: TaxonRow[];
  /** How many areas the project names for them: none leaves the row off with a hint. */
  observationAreas?: number;
  /** The public sources the map can show for this project (phase 56): a row each. */
  publicSources?: string[];
  /** The designations of the protected areas on the map with their counts, once they are
   * read: a row each under "Protected areas". */
  protectedDesignations?: { name: string; count: number }[];
  choices: LayerChoices;
  /** The object the map is focused on, empty without a focus: the ticks here say what shows
   * again when it ends, and any change in the panel ends it. */
  focusName: string;
  onEndFocus: () => void;
  trackedIds: string[];
  /** Entities and devices with a heatmap on (decision D138), toggled per row like the track. */
  heatIds: string[];
  heatDeviceIds: string[];
  onToggleHeat: (entityId: string) => void;
  onToggleDeviceHeat: (deviceId: string) => void;
  /** Entities, devices and gateways with their heard positions on (decision D373), toggled
   * per row like the track and the heatmap. */
  heardIds: string[];
  heardDeviceIds: string[];
  heardGatewayIds: string[];
  onToggleHeard: (entityId: string) => void;
  onToggleDeviceHeard: (deviceId: string) => void;
  onToggleGatewayHeard: (gatewayId: string) => void;
  /** The current track length, for the tooltip of the track button ("21 days"). */
  trackLabel: string;
  /** The device layer (decision D113): every device assigned to the project today. */
  devices: DeviceFeatureProperties[];
  /** Only what is in use (decision D469): entities and devices with the status active, in
   * the lists and on the map. On unless the person switched it off. */
  activeOnly: boolean;
  onActiveOnly: (next: boolean) => void;
  trackedDeviceIds: string[];
  /** In the all-projects scope (decision D117): the projects, each the top level of its
   * groups, entities and devices. */
  projects?: { id: string; name: string }[];
  onChange: (next: LayerChoices) => void;
  onClose: () => void;
  onPickEntity: (entityId: string) => void;
  onToggleTrack: (entityId: string) => void;
  onPickDevice: (deviceId: string) => void;
  onToggleDeviceTrack: (deviceId: string) => void;
  onPickFeature: (featureId: string) => void;
  onPickEvent: (eventId: string) => void;
  onPickGateway: (gatewayId: string) => void;
}) {
  const { t } = useTranslation();
  const now = useNow();
  const phone = useIsPhone();
  // a name gets two lines on a phone, where the row has no room for an ellipsis to mean much
  // on a phone a name stays on one line and the row scrolls sideways to show the rest (Tim,
  // 2026-09-13, over wrapping); on a wider screen the name truncates in the room it has
  const nameClass = phone
    ? "shrink-0 whitespace-nowrap"
    : "min-w-0 flex-1 truncate";
  const deviceNameClass = nameClass;
  const entities = useMemo(
    () =>
      activeOnly
        ? allEntities.filter((e) => e.status === "active")
        : allEntities,
    [allEntities, activeOnly],
  );
  const devices = useMemo(
    () =>
      activeOnly ? allDevices.filter((d) => d.status === "active") : allDevices,
    [allDevices, activeOnly],
  );
  const activeToggle = (
    <Button
      variant="outline"
      size="icon"
      className={cn(
        "size-8 shrink-0",
        activeOnly && "border-primary bg-primary/10 text-primary",
      )}
      aria-pressed={activeOnly}
      aria-label={t("Active only")}
      title={activeOnly ? t("Active only") : t("Inactive shown too")}
      onClick={() => onActiveOnly(!activeOnly)}
    >
      <ListFilter className="size-4" />
    </Button>
  );
  const [tab, setTab] = useState<Tab>("entities");
  const [q, setQ] = useState("");
  // the search is an icon in the panel's header until it is used
  const [searching, setSearching] = useState(false);
  const endSearch = () => {
    setQ("");
    setSearching(false);
  };
  const [sort, setSort] = useState<Sort>("recent");
  // how the entities tab arranges its rows (Tim, 2026-09-13): by the project's groups, flat,
  // by entity type, or by type and sub-type, so "Wildlife > Wolf" or "Vehicles" is one row
  const [grouping, setGrouping] = usePreference<Grouping>(
    "map_layers_grouping",
    "groups",
  );
  const grouped = grouping === "groups";
  const [deviceGrouping, setDeviceGrouping] = usePreference<DeviceGrouping>(
    "map_layers_device_grouping",
    "tracking",
  );
  const types = useQuery({
    queryKey: queryKeys.entityTypes,
    queryFn: () =>
      api.get<PageType<EntityType>>("/api/v1/entity-types", {
        query: { limit: 500 },
      }),
    staleTime: 5 * 60_000,
    enabled: grouping === "types" || grouping === "subtypes",
  });
  // every row starts folded; a search opens what it reaches
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const term = q.trim().toLowerCase();
  const order = (a: EntityFeatureProperties, b: EntityFeatureProperties) =>
    sort === "name"
      ? a.name.localeCompare(b.name)
      : (b.last_seen_at ?? "").localeCompare(a.last_seen_at ?? "") ||
        a.name.localeCompare(b.name);

  const perProject = Boolean(projects);
  const rows = useMemo<GroupRow[]>(() => {
    const byLayer = new Map<string, EntityFeatureProperties[]>();
    for (const f of entities)
      byLayer.set(layerOf(f, perProject), [
        ...(byLayer.get(layerOf(f, perProject)) ?? []),
        f,
      ]);
    const rowsOf = (
      scopeGroups: EntityGroup[] | undefined,
      depthOffset: number,
      ungroupedId: string,
      parent: string | null,
    ): GroupRow[] => {
      const tree = groupTree(scopeGroups);
      const above = parent ? [parent] : [];
      const out: GroupRow[] = tree.map(({ group, depth }) => {
        const members = [...(byLayer.get(group.id) ?? [])].sort(order);
        const total = groupTree(scopeGroups, group.id, 1).reduce(
          (n, r) => n + (byLayer.get(r.group.id)?.length ?? 0),
          members.length,
        );
        return {
          id: group.id,
          name: group.name,
          depth: depth + depthOffset,
          color: group.color ?? null,
          parents: [...above, ...ancestorIds(scopeGroups, group.id)],
          members,
          total,
        };
      });
      const loose = [...(byLayer.get(ungroupedId) ?? [])].sort(order);
      if (loose.length > 0 || out.length > 0)
        out.push({
          id: ungroupedId,
          name: t("Ungrouped"),
          depth: depthOffset,
          color: null,
          parents: above,
          members: loose,
          total: loose.length,
        });
      return out;
    };
    if (!projects) return rowsOf(groups, 0, UNGROUPED_LAYER, null);
    // the all scope: every project as the top level (decision D117), busiest first by count
    const out: GroupRow[] = [];
    for (const project of [...projects].sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const own = (groups ?? []).filter((g) => g.project_id === project.id);
      const below = rowsOf(
        own,
        1,
        ungroupedLayerOf(project.id),
        projectLayerOf(project.id),
      );
      const total = entities.filter((e) => e.project_id === project.id).length;
      if (total === 0 && below.length === 0) continue;
      out.push({
        id: projectLayerOf(project.id),
        name: project.name,
        depth: 0,
        color: null,
        project: true,
        parents: [],
        members: [],
        total,
      });
      out.push(...below);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entities, groups, projects, perProject, sort, t]);

  const typeRows = useMemo<TypeRow[]>(() => {
    if (grouping !== "types" && grouping !== "subtypes") return [];
    const byId = new Map((types.data?.items ?? []).map((x) => [x.id, x]));
    const byKey = new Map((types.data?.items ?? []).map((x) => [x.key, x]));
    const tops = new Map<string, TypeRow>();
    for (const f of entities) {
      const own = byKey.get(f.entity_type);
      const top = own?.parent_id ? byId.get(own.parent_id) : own;
      const topId = top?.id ?? `key:${f.entity_type}`;
      const topName = top?.label ?? f.entity_type_label ?? f.entity_type;
      const row = tops.get(topId) ?? {
        id: `type:${topId}`,
        name: topName,
        members: [],
        children: new Map<string, TypeRow>(),
      };
      tops.set(topId, row);
      const sub = own?.parent_id ? own : null;
      if (grouping === "subtypes" && sub) {
        const child = row.children.get(sub.id) ?? {
          id: `type:${sub.id}`,
          name: sub.label,
          members: [],
          children: new Map<string, TypeRow>(),
        };
        row.children.set(sub.id, child);
        child.members.push(f);
      } else row.members.push(f);
    }
    const finish = (r: TypeRow): TypeRow => ({
      ...r,
      members: [...r.members].sort(order),
      children: new Map(
        [...r.children.values()]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((c) => [c.id, finish(c)]),
      ),
    });
    return [...tops.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(finish);
    // the order function is stable per sort
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grouping, types.data, entities, sort]);
  const flip = (id: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  /** Fold or unfold every row of a tab at once. */
  const foldAll = (keys: string[]) => {
    const anyOpen = keys.some((k) => expanded.has(k));
    return (
      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs"
        disabled={keys.length === 0}
        onClick={() =>
          setExpanded((s) => {
            const next = new Set(s);
            for (const k of keys)
              if (anyOpen) next.delete(k);
              else next.add(k);
            return next;
          })
        }
      >
        {anyOpen ? t("Fold all") : t("Unfold all")}
      </Button>
    );
  };
  /** The footer every tab shares: what is shown, fold all, and one toggle that hides all
   * while anything is shown and shows all otherwise (Tim, 2026-09-12). */
  const footer = (
    keys: string[],
    shown: number,
    total: number,
    showAll: () => void,
    hideAll: () => void,
  ) => (
    <div className="flex items-center justify-between border-t px-1 pt-2 text-xs text-muted-foreground">
      <span>{t("{{shown}} of {{total}} shown", { shown, total })}</span>
      <span className="flex gap-1">
        {foldAll(keys)}
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={total === 0}
          onClick={shown > 0 ? hideAll : showAll}
        >
          {shown > 0 ? t("Hide all") : t("Show all")}
        </Button>
      </span>
    </div>
  );
  const shownCount = entities.filter(
    (f) =>
      isGroupShown(layerOf(f, perProject), choices, groups) &&
      !choices.hidden_entities.includes(f.entity_id),
  ).length;

  const siblingsOf = (m: EntityFeatureProperties) =>
    entities
      .filter(
        (e) =>
          layerOf(e, perProject) === layerOf(m, perProject) &&
          e.entity_id !== m.entity_id,
      )
      .map((e) => e.entity_id);
  const entityRow = (
    m: EntityFeatureProperties,
    depth: number,
    groupShown: boolean,
  ) => {
    const on = groupShown && !choices.hidden_entities.includes(m.entity_id);
    return (
      <Row key={m.entity_id} depth={depth}>
        <Check
          checked={on}
          label={m.name}
          onChange={(v) =>
            onChange(
              v
                ? showEntity(choices, m, groups, siblingsOf(m))
                : toggleEntity(choices, m.entity_id, false),
            )
          }
        />
        <Icon
          iconKey={m.icon_key}
          className={`size-5 shrink-0 ${on ? "text-primary" : "text-muted-foreground"}`}
        />
        <button
          type="button"
          className={`${nameClass} text-left ${on ? "" : "text-muted-foreground"}`}
          onClick={() => onPickEntity(m.entity_id)}
        >
          {m.name}
        </button>
        <span
          className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline"
          title={formatTime(m.last_seen_at)}
        >
          {formatAgo(m.last_seen_at, now)}
        </span>
        <RowActions
          pinned={
            trackedIds.includes(m.entity_id) ||
            heatIds.includes(m.entity_id) ||
            heardIds.includes(m.entity_id)
          }
        >
          <Button
            variant={trackedIds.includes(m.entity_id) ? "default" : "ghost"}
            size="icon"
            className={`size-7 shrink-0 ${trackedIds.includes(m.entity_id) ? "" : "text-muted-foreground"}`}
            aria-pressed={trackedIds.includes(m.entity_id)}
            aria-label={
              trackedIds.includes(m.entity_id)
                ? t("Hide the track")
                : t("Show the track")
            }
            title={
              trackedIds.includes(m.entity_id)
                ? t("Hide the track")
                : t("Show the track, {{length}}", { length: trackLabel })
            }
            onClick={() => onToggleTrack(m.entity_id)}
          >
            <Route className="size-4" />
          </Button>
          <Button
            variant={heatIds.includes(m.entity_id) ? "default" : "ghost"}
            size="icon"
            className={`size-7 shrink-0 ${heatIds.includes(m.entity_id) ? "" : "text-muted-foreground"}`}
            aria-pressed={heatIds.includes(m.entity_id)}
            aria-label={
              heatIds.includes(m.entity_id)
                ? t("Hide the heatmap")
                : t("Show the heatmap")
            }
            title={
              heatIds.includes(m.entity_id)
                ? t("Hide the heatmap")
                : t("Show the heatmap")
            }
            onClick={() => onToggleHeat(m.entity_id)}
          >
            <Flame className="size-4" />
          </Button>
          {m.device_id && (
            <Button
              variant={heardIds.includes(m.entity_id) ? "default" : "ghost"}
              size="icon"
              className={`size-7 shrink-0 ${heardIds.includes(m.entity_id) ? "" : "text-muted-foreground"}`}
              aria-pressed={heardIds.includes(m.entity_id)}
              aria-label={
                heardIds.includes(m.entity_id)
                  ? t("Hide the heard positions")
                  : t("Show the heard positions")
              }
              title={
                heardIds.includes(m.entity_id)
                  ? t("Hide the heard positions")
                  : t("Show the heard positions")
              }
              onClick={() => onToggleHeard(m.entity_id)}
            >
              <Signal className="size-4" />
            </Button>
          )}
          <Locate
            label={t("Show on map")}
            onClick={() => onPickEntity(m.entity_id)}
          />
        </RowActions>
      </Row>
    );
  };

  const membersBelow = (row: TypeRow): EntityFeatureProperties[] => [
    ...row.members,
    ...[...row.children.values()].flatMap(membersBelow),
  ];
  const entityShown = (m: EntityFeatureProperties) =>
    isGroupShown(layerOf(m, perProject), choices, groups) &&
    !choices.hidden_entities.includes(m.entity_id);
  const showMembers = (
    from: LayerChoices,
    members: EntityFeatureProperties[],
  ) => members.reduce((c, m) => showEntity(c, m, groups, siblingsOf(m)), from);
  const hideMembers = (
    from: LayerChoices,
    members: EntityFeatureProperties[],
  ) => members.reduce((c, m) => toggleEntity(c, m.entity_id, false), from);
  /** A type or sub-type as a folding header over its entities, with the checkbox switching
   * every entity below it and "only" leaving only those on. */
  const typeHeader = (row: TypeRow, depth: number): ReactNode => {
    const below = membersBelow(row);
    const nameMatch = matches(row.name, term);
    const members = nameMatch
      ? row.members
      : row.members.filter((m) => matches(m.name, term));
    const children = [...row.children.values()].filter(
      (c) =>
        nameMatch ||
        matches(c.name, term) ||
        membersBelow(c).some((m) => matches(m.name, term)),
    );
    if (term && !nameMatch && members.length === 0 && children.length === 0)
      return null;
    const shownBelow = below.filter(entityShown).length;
    const open = expanded.has(row.id) || Boolean(term);
    return (
      <div key={row.id}>
        <Row depth={depth} header>
          <Button
            variant="ghost"
            size="icon"
            className="size-6 shrink-0"
            aria-label={open ? t("Collapse") : t("Expand")}
            onClick={() => flip(row.id)}
          >
            {open ? (
              <ChevronDown className="size-4" />
            ) : (
              <ChevronRight className="size-4" />
            )}
          </Button>
          <Check
            checked={shownBelow === below.length && below.length > 0}
            indeterminate={shownBelow > 0 && shownBelow < below.length}
            label={row.name}
            onChange={(v) =>
              onChange(
                v ? showMembers(choices, below) : hideMembers(choices, below),
              )
            }
          />
          <span
            className={`${nameClass} font-semibold ${shownBelow > 0 ? "" : "text-muted-foreground"}`}
          >
            {row.name}
          </span>
          <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline">
            {below.length}
          </span>
          <Button
            variant="link"
            size="sm"
            className="h-auto shrink-0 p-0 text-xs opacity-0 group-hover:opacity-100 focus:opacity-100"
            onClick={() =>
              onChange(
                showMembers(
                  hideAllEntities(
                    choices,
                    groups,
                    projects?.map((p) => p.id) ?? [],
                  ),
                  below,
                ),
              )
            }
          >
            {t("only")}
          </Button>
        </Row>
        {open && children.map((c) => typeHeader(c, depth + 1))}
        {open &&
          members.map((m) =>
            entityRow(
              m,
              depth + 1,
              isGroupShown(layerOf(m, perProject), choices, groups),
            ),
          )}
      </div>
    );
  };
  const typeKeys = (rs: TypeRow[]): string[] =>
    rs.flatMap((r) => [r.id, ...typeKeys([...r.children.values()])]);
  const entitiesTab = (
    <>
      <div className="flex items-center gap-1.5 px-1 pb-2">
        {activeToggle}
        <Select
          value={grouping}
          onValueChange={(v) => setGrouping(v as Grouping)}
        >
          <SelectTrigger
            size="sm"
            className="min-w-0 flex-1 justify-between gap-1 px-2 text-xs"
            aria-label={t("Arrange the rows")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="groups">{t("Grouped")}</SelectItem>
            <SelectItem value="flat">{t("Ungrouped")}</SelectItem>
            <SelectItem value="types">{t("Per type")}</SelectItem>
            <SelectItem value="subtypes">
              {t("Per type and sub-type")}
            </SelectItem>
          </SelectContent>
        </Select>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label={
            sort === "name"
              ? t("Sorted by name, sort by last update")
              : t("Sorted by last update, sort by name")
          }
          title={sort === "name" ? t("By name") : t("By last update")}
          onClick={() => setSort((s) => (s === "name" ? "recent" : "name"))}
        >
          {sort === "name" ? (
            <ArrowDownAZ className="size-4" />
          ) : (
            <ArrowDownUp className="size-4" />
          )}
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto">
        {entities.length === 0 && (
          <div className="px-2 py-3 text-xs text-muted-foreground">
            {t("No entities with a position yet.")}
          </div>
        )}
        {grouping === "types" || grouping === "subtypes"
          ? typeRows.map((row) => typeHeader(row, 0))
          : grouped
            ? rows.map((row) => {
                const groupMatch = matches(row.name, term);
                const members = groupMatch
                  ? row.members
                  : row.members.filter((m) => matches(m.name, term));
                const belowMatch =
                  term &&
                  groupTree(groups, row.id, 1).some(
                    (r) =>
                      matches(r.group.name, term) ||
                      rows
                        .find((x) => x.id === r.group.id)
                        ?.members.some((m) => matches(m.name, term)),
                  );
                if (term && !groupMatch && members.length === 0 && !belowMatch)
                  return null;
                const shown = isGroupShown(row.id, choices, groups);
                const open = expanded.has(row.id) || Boolean(term);
                // folded above: the whole subtree goes, unless a search reaches into it
                if (!term && row.parents.some((p) => !expanded.has(p)))
                  return null;
                return (
                  <div key={row.id}>
                    <Row depth={row.depth} header>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-6 shrink-0"
                        aria-label={open ? t("Collapse") : t("Expand")}
                        onClick={() => flip(row.id)}
                      >
                        {open ? (
                          <ChevronDown className="size-4" />
                        ) : (
                          <ChevronRight className="size-4" />
                        )}
                      </Button>
                      <Check
                        checked={shown}
                        label={row.name}
                        onChange={(v) =>
                          onChange(
                            v
                              ? withProjectShown(
                                  toggleGroup(choices, row.id, v, groups),
                                  row.id,
                                  groups,
                                )
                              : toggleGroup(choices, row.id, v, groups),
                          )
                        }
                      />
                      {row.color && (
                        <span
                          className="inline-block size-2.5 shrink-0 rounded-full"
                          style={{ background: row.color }}
                        />
                      )}
                      <span
                        className={`${nameClass} font-semibold ${shown ? "" : "text-muted-foreground"}`}
                      >
                        {row.name}
                      </span>
                      <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline">
                        {row.total}
                      </span>
                      {!row.project && (
                        <Button
                          variant="link"
                          size="sm"
                          className="h-auto shrink-0 p-0 text-xs opacity-0 group-hover:opacity-100 focus:opacity-100"
                          onClick={() =>
                            onChange(onlyGroup(choices, row.id, groups))
                          }
                        >
                          {t("only")}
                        </Button>
                      )}
                    </Row>
                    {open &&
                      members.map((m) => entityRow(m, row.depth + 1, shown))}
                  </div>
                );
              })
            : [...entities]
                .filter((m) => matches(m.name, term))
                .sort(order)
                .map((m) =>
                  entityRow(
                    m,
                    0,
                    isGroupShown(layerOf(m, perProject), choices, groups),
                  ),
                )}
      </div>
      {footer(
        grouping === "types" || grouping === "subtypes"
          ? typeKeys(typeRows)
          : rows.map((r) => r.id),
        shownCount,
        entities.length,
        () => onChange({ ...choices, hidden_groups: [], hidden_entities: [] }),
        () =>
          onChange(
            hideAllEntities(choices, groups, projects?.map((p) => p.id) ?? []),
          ),
      )}
    </>
  );

  // what others recorded, apart from the project's own layers (Tim, 2026-12-18): GBIF's
  // records of the followed species, inside the areas the project names
  const hiddenTaxa = new Set(choices.observations_hidden ?? []);
  const publicTab = (
    <div className="flex-1 overflow-y-auto">
      {followedTaxa.length > 0 && (
        <>
          <Row depth={0} header>
            <Check
              disabled={observationAreas === 0}
              checked={Boolean(choices.observations) && hiddenTaxa.size === 0}
              indeterminate={
                Boolean(choices.observations) && hiddenTaxa.size > 0
              }
              label={t("GBIF")}
              onChange={(v) =>
                // on means every species: also from the dash of some switched off
                onChange({
                  ...choices,
                  observations: v,
                  observations_hidden: [],
                })
              }
            />
            {/* the name gives way, so the period stays inside the panel on a phone */}
            <span className="min-w-0 flex-1 truncate font-semibold">
              {t("GBIF")}
            </span>
            {choices.observations && (
              <select
                className="h-7 shrink-0 rounded-md border bg-transparent px-1 text-xs"
                aria-label={t("Period")}
                value={choices.observations_period ?? "year"}
                onChange={(e) =>
                  onChange({
                    ...choices,
                    observations_period: e.target.value as
                      "month" | "year" | "five",
                  })
                }
              >
                <option value="month">{t("Last month")}</option>
                <option value="year">{t("Last year")}</option>
                <option value="five">{t("Last 5 years")}</option>
              </select>
            )}
          </Row>
          {observationAreas > 0 &&
            groupedTaxa(followedTaxa).map(([group, members]) => {
              const keys = members.map((taxon) => taxon.key);
              const shown = choices.observations
                ? keys.filter((key) => !hiddenTaxa.has(key)).length
                : 0;
              const tick = (which: number[], on: boolean) =>
                onChange({
                  ...choices,
                  ...switchTaxa(
                    followedTaxa.map((taxon) => taxon.key),
                    choices,
                    which,
                    on,
                  ),
                });
              // folded at first, as the rows of the other tabs are
              const open = expanded.has(`gb:${group}`);
              return (
                <Fragment key={group}>
                  <Row depth={1}>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-6 shrink-0"
                      aria-label={open ? t("Collapse") : t("Expand")}
                      onClick={() => flip(`gb:${group}`)}
                    >
                      {open ? (
                        <ChevronDown className="size-4" />
                      ) : (
                        <ChevronRight className="size-4" />
                      )}
                    </Button>
                    <Check
                      checked={shown === keys.length}
                      indeterminate={shown > 0}
                      label={t(GROUP_LABELS[group] ?? GROUP_LABELS.other)}
                      onChange={(v) => tick(keys, v)}
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {t(GROUP_LABELS[group] ?? GROUP_LABELS.other)}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {keys.length}
                    </span>
                  </Row>
                  {open &&
                    members.map((taxon) => (
                      <Row key={taxon.key} depth={2}>
                        <Check
                          checked={
                            Boolean(choices.observations) &&
                            !hiddenTaxa.has(taxon.key)
                          }
                          label={taxon.name}
                          onChange={(v) => tick([taxon.key], v)}
                        />
                        <span
                          className="min-w-0 flex-1 truncate"
                          title={taxon.scientific_name}
                        >
                          {taxon.name}
                        </span>
                      </Row>
                    ))}
                </Fragment>
              );
            })}
        </>
      )}
      {publicSources.includes("fires") && (
        // fires satellites saw over the last days (phase 56)
        <Row depth={0} header>
          <Check
            checked={Boolean(choices.fires)}
            label={t("Fires")}
            onChange={(v) => onChange({ ...choices, fires: v })}
          />
          <span className="min-w-0 flex-1 truncate font-semibold">
            {t("Fires")}
          </span>
          {choices.fires && (
            <select
              className="h-7 shrink-0 rounded-md border bg-transparent px-1 text-xs"
              aria-label={t("Period")}
              value={choices.fires_days ?? 1}
              onChange={(e) =>
                onChange({
                  ...choices,
                  fires_days: Number(e.target.value) as 1 | 2 | 3 | 5,
                })
              }
            >
              <option value={1}>{t("Last 24 hours")}</option>
              <option value={2}>{t("Last 2 days")}</option>
              <option value={3}>{t("Last 3 days")}</option>
              <option value={5}>{t("Last 5 days")}</option>
            </select>
          )}
        </Row>
      )}
      {publicSources.includes("forest_alerts") && (
        <Row depth={0} header>
          <Check
            checked={Boolean(choices.forest_alerts)}
            label={t("Forest alerts")}
            onChange={(v) => onChange({ ...choices, forest_alerts: v })}
          />
          <span className="min-w-0 flex-1 truncate font-semibold">
            {t("Forest alerts")}
          </span>
          {choices.forest_alerts && (
            <select
              className="h-7 shrink-0 rounded-md border bg-transparent px-1 text-xs"
              aria-label={t("Period")}
              value={choices.forest_period ?? "quarter"}
              onChange={(e) =>
                onChange({
                  ...choices,
                  forest_period: e.target.value as "month" | "quarter" | "year",
                })
              }
            >
              <option value="month">{t("Last month")}</option>
              <option value="quarter">{t("Last 3 months")}</option>
              <option value="year">{t("Last year")}</option>
            </select>
          )}
        </Row>
      )}
      {publicSources.includes("protected_areas") && (
        <Row depth={0} header>
          <Check
            checked={Boolean(choices.protected_areas)}
            label={t("Protected areas")}
            onChange={(v) =>
              onChange({ ...choices, protected_areas: v, protected_hidden: [] })
            }
          />
          <span className="min-w-0 flex-1 truncate font-semibold">
            {t("Protected areas")}
          </span>
        </Row>
      )}
      {publicSources.includes("protected_areas") &&
        choices.protected_areas &&
        // a row per designation, since they lie over one another: the Natura 2000 sites
        // without the management plans, say
        (protectedDesignations ?? []).map(({ name, count }) => {
          const hidden = choices.protected_hidden ?? [];
          const label = name || t("No designation");
          return (
            <Row key={name} depth={1}>
              <Check
                checked={!hidden.includes(name)}
                label={label}
                onChange={(v) =>
                  onChange({
                    ...choices,
                    protected_hidden: v
                      ? hidden.filter((x) => x !== name)
                      : [...hidden, name],
                  })
                }
              />
              <span className="min-w-0 flex-1 truncate" title={label}>
                {label}
              </span>
              <span className="text-[11px] text-muted-foreground">{count}</span>
            </Row>
          );
        })}
      {observationAreas === 0 && (
        <div className="px-2 py-3 text-xs text-muted-foreground">
          {t("Choose the areas in the project settings.")}
        </div>
      )}
    </div>
  );

  const featureTypes = [...new Set(features.map((f) => f.feature_type))].sort();
  const featuresTab = (
    <>
      <div className="flex-1 overflow-y-auto">
        <Row depth={0} header>
          <Check
            checked={choices.features}
            label={t("Features")}
            onChange={(v) => onChange({ ...choices, features: v })}
          />
          <span className={`${nameClass} font-semibold`}>{t("Features")}</span>
          <span className="text-[11px] text-muted-foreground">
            {features.length}
          </span>
        </Row>
        {features.length === 0 && (
          <div className="px-2 py-3 text-xs text-muted-foreground">
            {t("No features drawn yet.")}
          </div>
        )}
        {featureTypes.map((type) => {
          const items = features
            .filter((f) => f.feature_type === type && matches(f.name, term))
            .sort((a, b) => a.name.localeCompare(b.name));
          if (term && items.length === 0) return null;
          const typeOn =
            choices.features && !choices.hidden_feature_types.includes(type);
          const open = expanded.has(`ft:${type}`) || Boolean(term);
          return (
            <div key={type}>
              <Row depth={1} header>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0"
                  aria-label={open ? t("Collapse") : t("Expand")}
                  onClick={() => flip(`ft:${type}`)}
                >
                  {open ? (
                    <ChevronDown className="size-4" />
                  ) : (
                    <ChevronRight className="size-4" />
                  )}
                </Button>
                <Check
                  checked={typeOn}
                  label={t(type)}
                  onChange={(v) =>
                    onChange(
                      v
                        ? showFeatureType(choices, type, featureTypes)
                        : {
                            ...choices,
                            hidden_feature_types: toggleInList(
                              choices.hidden_feature_types,
                              type,
                              false,
                            ),
                          },
                    )
                  }
                />
                <span
                  className={`${nameClass} font-medium capitalize ${typeOn ? "" : "text-muted-foreground"}`}
                >
                  {t(type)}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {features.filter((f) => f.feature_type === type).length}
                </span>
              </Row>
              {open &&
                items.map((f) => {
                  const on = typeOn && !choices.hidden_features.includes(f.id);
                  return (
                    <Row key={f.id} depth={2}>
                      <Check
                        checked={on}
                        label={f.name}
                        onChange={(v) =>
                          onChange(
                            v
                              ? showFeature(
                                  choices,
                                  f,
                                  features
                                    .filter(
                                      (x) => x.feature_type === f.feature_type,
                                    )
                                    .map((x) => x.id),
                                  featureTypes,
                                )
                              : {
                                  ...choices,
                                  hidden_features: toggleInList(
                                    choices.hidden_features,
                                    f.id,
                                    false,
                                  ),
                                },
                          )
                        }
                      />
                      <button
                        type="button"
                        className={`${nameClass} text-left ${on ? "" : "text-muted-foreground"}`}
                        onClick={() => onPickFeature(f.id)}
                      >
                        {f.name}
                      </button>
                      <Locate
                        label={t("Show on map")}
                        onClick={() => onPickFeature(f.id)}
                      />
                    </Row>
                  );
                })}
            </div>
          );
        })}
      </div>
      {footer(
        featureTypes.map((type) => `ft:${type}`),
        features.filter(
          (f) =>
            choices.features &&
            !choices.hidden_feature_types.includes(f.feature_type) &&
            !choices.hidden_features.includes(f.id),
        ).length,
        features.length,
        () => onChange(showAllFeatures(choices)),
        () => onChange(hideAllFeatures(choices)),
      )}
    </>
  );

  const eventTypes = [...new Set(events.map((e) => e.event_type))].sort();
  const eventsTab = (
    <>
      <div className="flex-1 overflow-y-auto">
        <Row depth={0} header>
          <Check
            checked={choices.events}
            label={t("Events, 24 h")}
            onChange={(v) => onChange({ ...choices, events: v })}
          />
          <span className={`${nameClass} font-semibold`}>
            {t("Events, 24 h")}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {events.length}
          </span>
        </Row>
        {events.length === 0 && (
          <div className="px-2 py-3 text-xs text-muted-foreground">
            {t("No events with a position in the last 24 hours.")}
          </div>
        )}
        {eventTypes.map((type) => {
          const items = events
            .filter((e) => e.event_type === type && matches(e.title, term))
            .sort((a, b) => b.time.localeCompare(a.time));
          if (term && items.length === 0) return null;
          const typeOn = isEventTypeOn(choices, type);
          const open = expanded.has(`ev:${type}`) || Boolean(term);
          return (
            <div key={type}>
              <Row depth={1} header>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0"
                  aria-label={open ? t("Collapse") : t("Expand")}
                  onClick={() => flip(`ev:${type}`)}
                >
                  {open ? (
                    <ChevronDown className="size-4" />
                  ) : (
                    <ChevronRight className="size-4" />
                  )}
                </Button>
                <Check
                  checked={typeOn}
                  label={type}
                  onChange={(v) =>
                    onChange(
                      v
                        ? showEventType(choices, type, eventTypes)
                        : hideEventType(choices, type),
                    )
                  }
                />
                <span
                  className={`${nameClass} font-medium ${typeOn ? "" : "text-muted-foreground"}`}
                >
                  {type}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {events.filter((e) => e.event_type === type).length}
                </span>
              </Row>
              {open &&
                items.map((e) => (
                  <Row key={e.event_id} depth={2}>
                    <span
                      className={`inline-block size-2.5 shrink-0 rounded-full ${e.alert_status === "open" ? "bg-destructive" : e.severity === "warning" ? "bg-brand-sand" : "bg-muted-foreground/50"}`}
                    />
                    <Icon
                      iconKey={e.icon_key}
                      className={`size-4 shrink-0 ${typeOn ? "text-primary" : "text-muted-foreground"}`}
                    />
                    <button
                      type="button"
                      className={`${nameClass} text-left ${typeOn ? "" : "text-muted-foreground"}`}
                      onClick={() => onPickEvent(e.event_id)}
                    >
                      {e.title}
                    </button>
                    <span
                      className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline"
                      title={formatTime(e.time)}
                    >
                      {formatAgo(e.time, now)}
                    </span>
                    <Locate
                      label={t("Show on map")}
                      onClick={() => onPickEvent(e.event_id)}
                    />
                  </Row>
                ))}
            </div>
          );
        })}
      </div>
      {footer(
        eventTypes.map((type) => `ev:${type}`),
        events.filter(
          (e) =>
            choices.events &&
            !choices.hidden_event_types.includes(e.event_type),
        ).length,
        events.length,
        () => onChange(showAllEvents(choices)),
        () => onChange(hideAllEvents(choices)),
      )}
    </>
  );

  const placed = gateways
    .filter((g) => g.geometry)
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
  // the two groups of the gateway layer (Tim, 2026-09-19): the network hears these, and it
  // does not hear those, which is what somebody opening the panel wants to know first
  const gatewayGroups: ["online" | "offline", Gateway[], boolean][] = [
    [
      "online",
      placed.filter((g) => gatewayGroup(g.status) === "online"),
      choices.online_gateways ?? true,
    ],
    [
      "offline",
      placed.filter((g) => gatewayGroup(g.status) === "offline"),
      choices.offline_gateways ?? true,
    ],
  ];
  const heardBy = new Map(
    (coverage?.gateways ?? []).map((g) => [g.gateway_id ?? g.external_id, g]),
  );
  const deviceOrder = (
    a: DeviceFeatureProperties,
    b: DeviceFeatureProperties,
  ) =>
    sort === "name"
      ? a.name.localeCompare(b.name)
      : (b.last_seen_at ?? "").localeCompare(a.last_seen_at ?? "") ||
        a.name.localeCompare(b.name);
  /** The headers under a section of the devices tab, each with its devices; none when the
   * rows stand in one list. */
  const devicePartsOf = (
    list: DeviceFeatureProperties[],
  ): { key: string; name: string; devices: DeviceFeatureProperties[] }[] => {
    if (deviceGrouping === "flat") return [];
    if (deviceGrouping === "types") {
      const byType = new Map<string, DeviceFeatureProperties[]>();
      for (const d of list) {
        const name = d.device_type_label ?? d.device_type;
        byType.set(name, [...(byType.get(name) ?? []), d]);
      }
      return [...byType.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([name, members]) => ({
          key: `type:${name}`,
          name,
          devices: members,
        }));
    }
    return [
      {
        key: "u",
        name: t("Without an entity"),
        devices: list.filter((d) => !d.entity_id),
      },
      {
        key: "t",
        name: t("Tracking an entity"),
        devices: list.filter((d) => d.entity_id),
      },
    ].filter((part) => part.devices.length > 0);
  };
  const listedDevices = devices
    .filter(
      (d) => matches(d.name, term) || matches(d.serial_number ?? "", term),
    )
    .sort(deviceOrder);
  const deviceSections = (
    projects
      ? [
          ...[...projects]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((p) => ({
              key: p.id,
              name: p.name,
              devices: listedDevices.filter((d) => d.project_id === p.id),
            })),
          // a server admin sees inventory too (decision D120): devices in no project
          {
            key: "none",
            name: t("Not in a project"),
            devices: listedDevices.filter((d) => !d.project_id),
          },
        ].filter((sec) => sec.devices.length > 0)
      : [{ key: "all", name: null, devices: listedDevices }]
  ).map((sec) => ({
    key: sec.key,
    name: sec.name,
    devices: sec.devices,
    parts: devicePartsOf(sec.devices),
  }));
  const shownDevices = devices.filter((d) =>
    isDeviceShown(d.device_id, choices),
  ).length;
  const deviceRow = (d: DeviceFeatureProperties, depth: number) => {
    const on = isDeviceShown(d.device_id, choices);
    return (
      <Row key={d.device_id} depth={depth}>
        <Check
          checked={on}
          label={d.name}
          onChange={(v) => onChange(toggleDevice(choices, d.device_id, v))}
        />
        <ObjectPicture
          path={`/api/v1/devices/${d.device_id}/picture`}
          updatedAt={d.picture_updated_at}
          name={d.name}
          size="xs"
          className={on ? "" : "opacity-60"}
          fallback={
            <Icon
              iconKey={d.icon_key}
              className={`size-5 shrink-0 ${on ? "text-primary" : "text-muted-foreground"}`}
            />
          }
        />
        <button
          type="button"
          className={`${deviceNameClass} text-left ${on ? "" : "text-muted-foreground"}`}
          title={
            d.entity_name
              ? t("Tracks {{name}}", { name: d.entity_name })
              : d.name
          }
          onClick={() => onPickDevice(d.device_id)}
        >
          {d.name}
          {d.entity_name && (
            <span className="ml-1 text-[11px] text-muted-foreground">
              {d.entity_name}
            </span>
          )}
        </button>
        <span
          className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline"
          title={formatTime(d.last_seen_at)}
        >
          {formatAgo(d.last_seen_at, now)}
        </span>
        <RowActions
          pinned={
            trackedDeviceIds.includes(d.device_id) ||
            heatDeviceIds.includes(d.device_id) ||
            heardDeviceIds.includes(d.device_id)
          }
        >
          <Button
            variant={
              trackedDeviceIds.includes(d.device_id) ? "default" : "ghost"
            }
            size="icon"
            className={`size-7 shrink-0 ${trackedDeviceIds.includes(d.device_id) ? "" : "text-muted-foreground"}`}
            aria-pressed={trackedDeviceIds.includes(d.device_id)}
            aria-label={
              trackedDeviceIds.includes(d.device_id)
                ? t("Hide the track")
                : t("Show the track")
            }
            title={
              trackedDeviceIds.includes(d.device_id)
                ? t("Hide the track")
                : t("Show the track, {{length}}", { length: trackLabel })
            }
            onClick={() => onToggleDeviceTrack(d.device_id)}
          >
            <Route className="size-4" />
          </Button>
          <Button
            variant={heatDeviceIds.includes(d.device_id) ? "default" : "ghost"}
            size="icon"
            className={`size-7 shrink-0 ${heatDeviceIds.includes(d.device_id) ? "" : "text-muted-foreground"}`}
            aria-pressed={heatDeviceIds.includes(d.device_id)}
            aria-label={
              heatDeviceIds.includes(d.device_id)
                ? t("Hide the heatmap")
                : t("Show the heatmap")
            }
            title={
              heatDeviceIds.includes(d.device_id)
                ? t("Hide the heatmap")
                : t("Show the heatmap")
            }
            onClick={() => onToggleDeviceHeat(d.device_id)}
          >
            <Flame className="size-4" />
          </Button>
          <Button
            variant={heardDeviceIds.includes(d.device_id) ? "default" : "ghost"}
            size="icon"
            className={`size-7 shrink-0 ${heardDeviceIds.includes(d.device_id) ? "" : "text-muted-foreground"}`}
            aria-pressed={heardDeviceIds.includes(d.device_id)}
            aria-label={
              heardDeviceIds.includes(d.device_id)
                ? t("Hide the heard positions")
                : t("Show the heard positions")
            }
            title={
              heardDeviceIds.includes(d.device_id)
                ? t("Hide the heard positions")
                : t("Show the heard positions")
            }
            onClick={() => onToggleDeviceHeard(d.device_id)}
          >
            <Signal className="size-4" />
          </Button>
          {d.position_time ? (
            <Locate
              label={t("Show on map")}
              onClick={() => onPickDevice(d.device_id)}
            />
          ) : (
            <span className="size-7 shrink-0" title={t("No position yet")} />
          )}
        </RowActions>
      </Row>
    );
  };
  /** A folding header of the devices tab, as the entities tab has them: the tick switches
   * every device below it, a dash says some are on, and "only" leaves only those on. */
  const deviceHeader = (
    foldKey: string,
    name: string,
    below: DeviceFeatureProperties[],
    depth: number,
    open: boolean,
  ): ReactNode => {
    const ids = below.map((d) => d.device_id);
    const onCount = ids.filter((id) => isDeviceShown(id, choices)).length;
    return (
      <Row depth={depth} header>
        <Button
          variant="ghost"
          size="icon"
          className="size-6 shrink-0"
          aria-label={open ? t("Collapse") : t("Expand")}
          onClick={() => flip(foldKey)}
        >
          {open ? (
            <ChevronDown className="size-4" />
          ) : (
            <ChevronRight className="size-4" />
          )}
        </Button>
        <Check
          checked={ids.length > 0 && onCount === ids.length}
          indeterminate={onCount > 0 && onCount < ids.length}
          label={name}
          onChange={(v) =>
            onChange(v ? showDevices(choices, ids) : hideDevices(choices, ids))
          }
        />
        <span
          className={`${nameClass} font-semibold ${onCount > 0 ? "" : "text-muted-foreground"}`}
        >
          {name}
        </span>
        <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline">
          {onCount > 0 ? `${onCount} / ` : ""}
          {below.length}
        </span>
        <Button
          variant="link"
          size="sm"
          className="h-auto shrink-0 p-0 text-xs opacity-0 group-hover:opacity-100 focus:opacity-100"
          onClick={() => onChange(showDevices(hideAllDevices(choices), ids))}
        >
          {t("only")}
        </Button>
      </Row>
    );
  };
  const devicesTab = (
    <>
      <div className="flex items-center gap-1.5 px-1 pb-2">
        {activeToggle}
        <Select
          value={deviceGrouping}
          onValueChange={(v) => setDeviceGrouping(v as DeviceGrouping)}
        >
          <SelectTrigger
            size="sm"
            className="min-w-0 flex-1 justify-between gap-1 px-2 text-xs"
            aria-label={t("Arrange the rows")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="tracking">{t("Per tracking")}</SelectItem>
            <SelectItem value="flat">{t("Ungrouped")}</SelectItem>
            <SelectItem value="types">{t("Per type")}</SelectItem>
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          size="icon"
          className="size-8 shrink-0"
          aria-label={
            sort === "name" ? t("Sort by last update") : t("Sort by name")
          }
          title={sort === "name" ? t("Sort by last update") : t("Sort by name")}
          onClick={() => setSort(sort === "name" ? "recent" : "name")}
        >
          <ArrowDownUp className="size-4" />
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto">
        {devices.length === 0 && (
          <div className="px-2 py-4 text-sm text-muted-foreground">
            {t("No device is assigned to this project.")}
          </div>
        )}
        {deviceSections.map((section) => {
          const all = section.devices;
          const foldKey = `dev:${section.key}`;
          const open = !section.name || expanded.has(foldKey) || Boolean(term);
          const base = section.name ? 1 : 0;
          return (
            <div key={section.key}>
              {section.name &&
                deviceHeader(foldKey, section.name, all, 0, open)}
              {open &&
                section.parts.map((part) => {
                  const partKey = `${foldKey}:${part.key}`;
                  const partOpen = expanded.has(partKey) || Boolean(term);
                  return (
                    <div key={part.key}>
                      {deviceHeader(
                        partKey,
                        part.name,
                        part.devices,
                        base,
                        partOpen,
                      )}
                      {partOpen &&
                        part.devices.map((d) => deviceRow(d, base + 1))}
                    </div>
                  );
                })}
              {open &&
                section.parts.length === 0 &&
                all.map((d) => deviceRow(d, base))}
            </div>
          );
        })}
      </div>
      {footer(
        deviceSections.flatMap((sec) => [
          ...(sec.name ? [`dev:${sec.key}`] : []),
          ...sec.parts.map((part) => `dev:${sec.key}:${part.key}`),
        ]),
        shownDevices,
        devices.length,
        () =>
          onChange(
            showDevices(
              choices,
              listedDevices.map((d) => d.device_id),
            ),
          ),
        () => onChange(hideAllDevices(choices)),
      )}
    </>
  );

  const gatewaysOpen = expanded.has("gw") || Boolean(term);
  const coverageOpen = expanded.has("cov") || Boolean(term);
  const coverageTab = (
    <>
      <div className="flex-1 overflow-y-auto">
        <Row depth={0} header>
          <Button
            variant="ghost"
            size="icon"
            className="size-6 shrink-0"
            aria-label={coverageOpen ? t("Collapse") : t("Expand")}
            onClick={() => flip("cov")}
          >
            {coverageOpen ? (
              <ChevronDown className="size-4" />
            ) : (
              <ChevronRight className="size-4" />
            )}
          </Button>
          <Check
            checked={choices.coverage}
            label={t("Heard positions")}
            onChange={(v) => onChange({ ...choices, coverage: v })}
          />
          <span
            className={`${nameClass} font-semibold`}
            title={t(
              "Everything heard in view; the icon on an entity, a device or a gateway shows its own heard positions wherever the map looks",
            )}
          >
            {t("Heard positions in view")}
          </span>
        </Row>
        <Row depth={0}>
          <span className="size-6 shrink-0" />
          <Check
            checked={Boolean(choices.network_locations)}
            label={t("Network locations")}
            onChange={(v) => onChange({ ...choices, network_locations: v })}
          />
          <span className={`${nameClass}`}>{t("Network locations")}</span>
          {choices.network_locations && networkLocations && (
            <span className="text-xs text-muted-foreground">
              {networkLocations.capped
                ? t("the newest {{count}}", { count: networkLocations.total })
                : t("{{count}} locations", { count: networkLocations.total })}
            </span>
          )}
        </Row>
        {coverageOpen && choices.coverage && (
          <div className="space-y-1 px-2 py-2 text-xs text-muted-foreground">
            {coverageLoading && (
              <LoadingBar label={t("Loading the heard positions in view…")} />
            )}
            <div>
              {coverageError ? (
                <span className="text-destructive">
                  {t("Could not load the heard positions: {{message}}", {
                    message: coverageError,
                  })}{" "}
                  <button
                    type="button"
                    className="underline"
                    onClick={onRetryCoverage}
                  >
                    {t("Retry")}
                  </button>
                </span>
              ) : coverage ? (
                coverage.mode === "hexagons" ? (
                  t(
                    "{{count}} heard positions in view, as hexagons of about {{size}} m",
                    { count: coverage.total, size: coverage.hexagon_m ?? 0 },
                  )
                ) : coverage.features.length < coverage.total ? (
                  t(
                    "{{count}} heard positions in view, the newest {{shown}} drawn",
                    { count: coverage.total, shown: coverage.features.length },
                  )
                ) : (
                  t("{{count}} heard positions in view", {
                    count: coverage.total,
                  })
                )
              ) : (
                ""
              )}
            </div>
          </div>
        )}
        <Row depth={0} header>
          <Button
            variant="ghost"
            size="icon"
            className="size-6 shrink-0"
            aria-label={gatewaysOpen ? t("Collapse") : t("Expand")}
            onClick={() => flip("gw")}
          >
            {gatewaysOpen ? (
              <ChevronDown className="size-4" />
            ) : (
              <ChevronRight className="size-4" />
            )}
          </Button>
          <Check
            checked={choices.gateways}
            label={t("Gateways")}
            onChange={(v) => onChange({ ...choices, gateways: v })}
          />
          <span className={`${nameClass} font-semibold`}>{t("Gateways")}</span>
          <span className="text-[11px] text-muted-foreground">
            {placed.length}
          </span>
        </Row>
        {gatewaysOpen && placed.length === 0 && (
          <div className="px-2 py-3 text-xs text-muted-foreground">
            {t("No gateway with a position yet.")}
          </div>
        )}
        {gatewaysOpen &&
          gatewayGroups.map(([group, members, on]) => (
            <Fragment key={group}>
              <Row depth={1}>
                <Check
                  checked={choices.gateways && on}
                  label={
                    group === "online"
                      ? t("Online gateways")
                      : t("Offline gateways")
                  }
                  onChange={(v) =>
                    onChange({
                      ...choices,
                      gateways: v ? true : choices.gateways,
                      [group === "online"
                        ? "online_gateways"
                        : "offline_gateways"]: v,
                    })
                  }
                />
                <span
                  className="inline-block size-2.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor:
                      group === "online"
                        ? GATEWAY_COLORS.online
                        : GATEWAY_COLORS.offline,
                  }}
                  aria-hidden
                />
                <span className={`${nameClass} font-medium`}>
                  {group === "online"
                    ? t("Online")
                    : t("Offline or never seen")}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {members.length}
                </span>
              </Row>
              {members
                .filter((g) => matches(g.display_name, term))
                .map((g) => {
                  const on = isGatewayVisible(g.id, choices, g.status);
                  const heard = heardBy.get(g.id);
                  return (
                    <Row key={g.id} depth={2}>
                      <Check
                        checked={on}
                        label={g.display_name}
                        onChange={(v) =>
                          onChange(
                            v
                              ? showGateway(
                                  choices,
                                  g.id,
                                  placed.map((x) => x.id),
                                  g.status,
                                )
                              : {
                                  ...choices,
                                  hidden_gateways: toggleInList(
                                    choices.hidden_gateways,
                                    g.id,
                                    false,
                                  ),
                                },
                          )
                        }
                      />
                      <RadioTower
                        className="size-4 shrink-0"
                        style={{
                          color: on
                            ? (GATEWAY_COLORS[g.status] ??
                              GATEWAY_COLORS.online)
                            : undefined,
                        }}
                      />
                      <button
                        type="button"
                        className={`${nameClass} text-left ${on ? "" : "text-muted-foreground"}`}
                        onClick={() => onPickGateway(g.id)}
                      >
                        {g.display_name}
                      </button>
                      <Button
                        variant={
                          heardGatewayIds.includes(g.id) ? "default" : "ghost"
                        }
                        size="icon"
                        className={`size-7 shrink-0 ${heardGatewayIds.includes(g.id) ? "" : "text-muted-foreground"}`}
                        aria-pressed={heardGatewayIds.includes(g.id)}
                        aria-label={
                          heardGatewayIds.includes(g.id)
                            ? t("Hide the heard positions")
                            : t("Show what this gateway heard")
                        }
                        title={
                          heardGatewayIds.includes(g.id)
                            ? t("Hide the heard positions")
                            : t("Show what this gateway heard")
                        }
                        onClick={() => onToggleGatewayHeard(g.id)}
                      >
                        <Signal className="size-4" />
                      </Button>
                      {choices.coverage && heard ? (
                        <span
                          className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline"
                          title={t("Heard positions and share")}
                        >
                          {heard.heard} · {Math.round(heard.share * 100)}%
                        </span>
                      ) : (
                        <span
                          className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline"
                          title={formatTime(g.last_seen_at)}
                        >
                          {formatAgo(g.last_seen_at, now)}
                        </span>
                      )}
                      <Locate
                        label={t("Show on map")}
                        onClick={() => onPickGateway(g.id)}
                      />
                    </Row>
                  );
                })}
            </Fragment>
          ))}
        {gatewaysOpen && gateways.length > placed.length && (
          <div className="px-2 py-2 text-xs text-muted-foreground">
            {t("{{count}} gateways without a position are not on the map.", {
              count: gateways.length - placed.length,
            })}
          </div>
        )}
      </div>
      {footer(
        ["cov", "gw"],
        placed.filter((g) => isGatewayVisible(g.id, choices, g.status)).length,
        placed.length,
        () => onChange(showAllGateways(choices)),
        () => onChange(hideAllGateways(choices)),
      )}
    </>
  );

  const customised = JSON.stringify(choices) !== JSON.stringify(DEFAULT_LAYERS);
  return (
    <aside
      className="flex min-h-32 flex-1 flex-col overflow-hidden rounded-lg border bg-card text-sm shadow-lg"
      aria-label={t("Map layers")}
    >
      <div className="flex items-center justify-between px-3 pt-3">
        {searching ? (
          // the search takes the title's place while it is in use (Tim, 2026-12-05: a
          // field of its own in every tab was a lot of panel for something used now and then)
          <Input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && endSearch()}
            onBlur={() => q.trim() === "" && setSearching(false)}
            placeholder={t(SEARCH_LABELS[tab])}
            aria-label={t(SEARCH_LABELS[tab])}
            // the title's own height, so nothing under it moves
            className="mr-1 h-7"
          />
        ) : (
          <span className="text-base font-semibold">{t("Map layers")}</span>
        )}
        <span className="flex shrink-0 items-center gap-1">
          {searching ? (
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              aria-label={t("Clear the search")}
              title={t("Clear the search")}
              // before the field's blur, which would take this button away under the tap
              onMouseDown={(e) => e.preventDefault()}
              onClick={endSearch}
            >
              <SearchX className="size-4" />
            </Button>
          ) : tab === "public" ? null : (
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              aria-label={t("Search")}
              title={t("Search")}
              onClick={() => setSearching(true)}
            >
              <Search className="size-4" />
            </Button>
          )}
          {!searching && customised && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => onChange(DEFAULT_LAYERS)}
            >
              {t("Reset")}
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label={t("Close")}
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </span>
      </div>
      {focusName && (
        // the ticks below are what shows again; a change here ends the focus by itself
        <button
          type="button"
          className="mx-3 mt-1 flex items-center gap-1.5 rounded-md border border-primary bg-primary/10 px-2 py-1 text-left text-xs text-primary"
          title={t("End the focus on {{name}}", { name: focusName })}
          onClick={onEndFocus}
        >
          <Focus className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {t("Only {{name}} on the map", { name: focusName })}
          </span>
          <X className="size-3.5 shrink-0" />
        </button>
      )}
      <Tabs
        value={tab}
        onValueChange={(v) => {
          setTab(v as Tab);
          endSearch();
        }}
        className="px-3 pt-1"
      >
        <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] sm:justify-stretch sm:overflow-visible">
          <TabsTrigger
            value="entities"
            className="flex-1 shrink-0 sm:min-w-0 sm:shrink sm:px-1.5 sm:text-xs"
          >
            {t("Entities")}
          </TabsTrigger>
          <TabsTrigger
            value="devices"
            className="flex-1 shrink-0 sm:min-w-0 sm:shrink sm:px-1.5 sm:text-xs"
          >
            {t("Devices")}
          </TabsTrigger>
          <TabsTrigger
            value="features"
            className="flex-1 shrink-0 sm:min-w-0 sm:shrink sm:px-1.5 sm:text-xs"
          >
            {t("Features")}
          </TabsTrigger>
          <TabsTrigger
            value="events"
            className="flex-1 shrink-0 sm:min-w-0 sm:shrink sm:px-1.5 sm:text-xs"
          >
            {t("Events")}
          </TabsTrigger>
          <TabsTrigger
            value="coverage"
            className="flex-1 shrink-0 sm:min-w-0 sm:shrink sm:px-1.5 sm:text-xs"
          >
            {t("Coverage")}
          </TabsTrigger>
          {(followedTaxa.length > 0 || publicSources.length > 0) && (
            <TabsTrigger
              value="public"
              className="flex-1 shrink-0 sm:min-w-0 sm:shrink sm:px-1.5 sm:text-xs"
            >
              {t("Public")}
            </TabsTrigger>
          )}
        </TabsList>
      </Tabs>
      <div className="flex min-h-0 flex-1 flex-col px-2 pb-2 pt-2">
        {tab === "entities" && entitiesTab}
        {tab === "devices" && devicesTab}
        {tab === "features" && featuresTab}
        {tab === "events" && eventsTab}
        {tab === "coverage" && coverageTab}
        {tab === "public" &&
          (followedTaxa.length > 0 || publicSources.length > 0) &&
          publicTab}
      </div>
    </aside>
  );
}
