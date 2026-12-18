import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import {
  Bell,
  BellRing,
  NotebookPen,
  Siren,
  type LucideIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type {
  Entity,
  EntityType,
  Feature,
  Page as PageType,
  Rule,
} from "@/api/types";
import { FeatureMap } from "@/components/features/FeatureMap";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useFeatureRings } from "@/hooks/useFeatureRings";
import { useMutationToast } from "@/hooks/useMutationToast";
import { cn } from "@/lib/utils";
import {
  groupLabel,
  reportLabel,
  ruleSentence,
  situationIcon,
  situationLabel,
  whoText,
} from "@/components/rules/situationText";
import {
  formatValue,
  type Group,
  type Params,
  type Recognised,
  type Report,
  ruleDocument,
  SITUATION_BY_KEY,
  SITUATIONS,
  type Situation,
  type SituationKey,
  stepIndex,
  type Target,
  type Unit,
  type Who,
} from "@/lib/situations";

const AREA_TYPES = ["zone", "geofence"];
const TYPES_OF: Record<Target, string[]> = {
  area: AREA_TYPES,
  point: ["site"],
  line: ["route", "fence"],
  route: ["route", "fence"],
  feature: ["zone", "geofence", "site", "route", "fence"],
};
/** The "every ..." choices a target offers; going away from a point needs the one point. */
const ALL_OF: Partial<Record<Target, string[]>> = {
  area: ["geofence", "zone"],
  feature: ["site"],
  route: ["route"],
};
const REPORT_ICON: Record<Report, LucideIcon> = {
  note: NotebookPen,
  warn: Bell,
  alarm: Siren,
};
const PREVIEW_DAYS = 7;

type WhoMode = "everyone" | "types" | "entities";

/**
 * A rule in three steps (Tim, 2026-12-17: "visual and step by step, keep it simple"): what to
 * know, as tiles; where and who, only what the situation needs, with the area or the distance
 * on a small map; and how to report. The rule reads as a sentence at the bottom with what it
 * would have done in the last week. A new rule is switched on; an edited one keeps its event
 * type and title. The technical editor is one link away.
 */
export function RuleWizard({
  projectId,
  open,
  onOpenChange,
  rule,
  recognised,
  start,
  group,
  onAdvanced,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The rule being changed, with what the steps read in it. */
  rule: Rule | null;
  recognised: Recognised | null;
  /** A situation and a feature to begin with (a link from the map or a feature). */
  start?: {
    situation: SituationKey;
    featureId?: string;
    /** Who it is for to begin with: a fence line's monitors. */
    who?: Who;
    /** The value to begin with: a fence line's own "down" voltage. */
    value?: number;
  };
  /** A set of entities named as one in the sentence ("a monitor of North fence"). */
  group?: { entityIds: string[]; label: string };
  onAdvanced: () => void;
}) {
  const { t } = useTranslation();
  const features = useQuery({
    queryKey: queryKeys.features(projectId),
    queryFn: () =>
      api.get<PageType<Feature>>(`/api/v1/projects/${projectId}/features`, {
        query: { limit: 500 },
      }),
  });
  const entities = useQuery({
    queryKey: [...queryKeys.entities(projectId), "for-rule-scope"],
    queryFn: () =>
      api.get<PageType<Entity>>(`/api/v1/projects/${projectId}/entities`, {
        query: { limit: 500 },
      }),
  });
  const types = useQuery({
    queryKey: queryKeys.entityTypes,
    queryFn: () =>
      api.get<PageType<EntityType>>("/api/v1/entity-types", {
        query: { limit: 500 },
      }),
  });
  const featureList = features.data?.items ?? [];
  const entityList = entities.data?.items ?? [];
  const typeList = types.data?.items ?? [];
  const usedTypes = useMemo(() => {
    const used = new Set(
      (entities.data?.items ?? []).map((e) => e.entity_type_id),
    );
    return (types.data?.items ?? [])
      .filter((type) => used.has(type.id))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [entities.data, types.data]);
  const typeIdOf = (key: string) =>
    typeList.find((type) => type.key === key)?.id;

  const initialSituation =
    recognised?.situation ?? (start ? SITUATION_BY_KEY[start.situation] : null);
  const [step, setStep] = useState<1 | 2 | 3>(initialSituation ? 2 : 1);
  const [situation, setSituation] = useState<Situation | null>(
    initialSituation,
  );
  const [params, setParams] = useState<Params>(() => {
    if (recognised) return recognised.params;
    const fresh = paramsFor(
      initialSituation,
      start?.featureId ?? null,
      featureList,
    );
    return start?.value !== undefined
      ? { ...fresh, value: start.value }
      : fresh;
  });
  const initialWho = recognised?.who ?? start?.who;
  const [whoMode, setWhoMode] = useState<WhoMode>(
    initialWho?.entityIds.length
      ? "entities"
      : initialWho?.entityTypeIds.length
        ? "types"
        : "everyone",
  );
  const [who, setWho] = useState<Who>(
    initialWho ?? { entityIds: [], entityTypeIds: [] },
  );
  const [report, setReport] = useState<Report>(
    recognised?.report ?? initialSituation?.report ?? "warn",
  );
  const [name, setName] = useState<string | null>(rule?.name ?? null);
  const [search, setSearch] = useState("");

  const choose = (next: Situation) => {
    setSituation(next);
    setParams(paramsFor(next, null, featureList));
    setReport(next.report);
    const scopeType = next.scopeTypeKey
      ? typeIdOf(next.scopeTypeKey)
      : undefined;
    setWhoMode(scopeType ? "types" : "everyone");
    setWho({ entityIds: [], entityTypeIds: scopeType ? [scopeType] : [] });
    setStep(2);
  };

  const feature = featureList.find((f) => f.id === params.featureId) ?? null;
  const geometry = (feature?.geometry ?? null) as GeoJSON.Geometry | null;
  const distance =
    situation?.value?.unit === "m" && params.value !== null
      ? params.value
      : null;
  const rings = useFeatureRings(
    projectId,
    feature?.id ?? null,
    geometry,
    distance ? [{ meters: distance, draft: true, enabled: true }] : [],
  );

  const effectiveWho: Who =
    whoMode === "everyone"
      ? { entityIds: [], entityTypeIds: [] }
      : whoMode === "types"
        ? { entityIds: [], entityTypeIds: who.entityTypeIds }
        : { entityIds: who.entityIds, entityTypeIds: [] };
  const ready =
    situation !== null &&
    (!situation.target ||
      params.featureId !== null ||
      (situation.key !== "away" && params.featureType !== null)) &&
    (!situation.value || (params.value !== null && params.value > 0)) &&
    (whoMode === "everyone" ||
      (whoMode === "types" && who.entityTypeIds.length > 0) ||
      (whoMode === "entities" && who.entityIds.length > 0));
  // a new near rule on an area is the approach from outside, decided once the feature is
  // known (the list may still be loading when the steps open on it); an edited rule keeps
  // its own
  const built: Params =
    !rule && situation?.key === "near" && feature
      ? { ...params, outsideOnly: AREA_TYPES.includes(feature.feature_type) }
      : params;
  const document = situation
    ? ruleDocument(situation, built, effectiveWho, report, rule?.document)
    : null;

  // the group named as one when the chosen ones are exactly it
  const isGroup =
    group !== undefined &&
    whoMode === "entities" &&
    who.entityIds.length === group.entityIds.length &&
    group.entityIds.every((id) => who.entityIds.includes(id));
  const whoWords = isGroup
    ? group.label
    : situation
      ? whoText(t, situation, {
          everyone: whoMode === "everyone",
          kinds:
            whoMode === "types"
              ? who.entityTypeIds.map(
                  (id) => typeList.find((type) => type.id === id)?.label ?? "?",
                )
              : [],
          names:
            whoMode === "entities"
              ? [
                  ...who.entityIds
                    .slice(0, 3)
                    .map(
                      (id) => entityList.find((e) => e.id === id)?.name ?? "?",
                    ),
                  ...(who.entityIds.length > 3
                    ? [`+${who.entityIds.length - 3}`]
                    : []),
                ]
              : [],
        })
      : "";
  const targetText = feature
    ? feature.name
    : params.featureType
      ? t("any {{type}}", { type: params.featureType })
      : "…";
  const sentence = situation
    ? ruleSentence(t, situation, params, whoWords || "…", targetText, report)
    : t("Choose what you want to know");

  // what the rule would have done in the last week, once the choices stand still
  const settled = useDebouncedValue(ready ? JSON.stringify(document) : "", 600);
  const [since] = useState(() =>
    new Date(Date.now() - PREVIEW_DAYS * 86_400_000).toISOString(),
  );
  const preview = useQuery({
    queryKey: ["rule-preview", projectId, settled],
    queryFn: ({ signal }) =>
      api.post<{ total: number }>(
        `/api/v1/projects/${projectId}/rules/test-document`,
        {
          body: {
            from: since,
            to: new Date().toISOString(),
            document: JSON.parse(settled) as Record<string, unknown>,
          },
          signal,
        },
      ),
    enabled: settled !== "",
    staleTime: 60_000,
  });

  const save = useMutationToast({
    mutationFn: async () => {
      if (!document) throw new Error(t("Choose what you want to know"));
      const title = (name ?? sentence).trim().slice(0, 200) || sentence;
      if (rule) {
        await api.put(
          `/api/v1/projects/${projectId}/rules/${rule.id}/document`,
          {
            body: { document },
          },
        );
        if (title !== rule.name)
          await api.patch(`/api/v1/projects/${projectId}/rules/${rule.id}`, {
            body: { name: title },
          });
        return;
      }
      await api.post<Rule>(`/api/v1/projects/${projectId}/rules`, {
        body: { name: title, document, enabled: true },
      });
    },
    invalidate: [queryKeys.rules(projectId)],
    success: rule ? t("Rule saved") : t("Rule created"),
    onSuccess: () => onOpenChange(false),
  });

  const available = (s: Situation) => {
    if (s.target)
      return featureList.some((f) =>
        TYPES_OF[s.target!].includes(f.feature_type),
      );
    if (s.scopeTypeKey)
      return usedTypes.some((type) => type.key === s.scopeTypeKey);
    return true;
  };
  const groups: Group[] = ["place", "movement", "device", "infrastructure"];
  const steps: [1 | 2 | 3, string][] = [
    [1, t("What")],
    [2, t("Where and who")],
    [3, t("Report")],
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-0 p-0 sm:max-w-2xl">
        <DialogHeader className="space-y-3 border-b p-4">
          <DialogTitle>{rule ? t("Change rule") : t("New rule")}</DialogTitle>
          <DialogDescription className="sr-only">{sentence}</DialogDescription>
          <ol className="flex gap-1 text-xs">
            {steps.map(([n, label]) => (
              <li key={n} className="flex-1">
                <button
                  type="button"
                  disabled={n > 1 && !situation}
                  onClick={() => setStep(n)}
                  className={cn(
                    "w-full rounded-md border-b-2 px-1 py-1.5 text-left",
                    step === n
                      ? "border-primary font-medium text-primary"
                      : "border-muted text-muted-foreground",
                  )}
                >
                  {n}. {label}
                </button>
              </li>
            ))}
          </ol>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {step === 1 &&
            groups.map((group) => {
              const tiles = SITUATIONS.filter(
                (s) => s.group === group && available(s),
              );
              if (tiles.length === 0) return null;
              return (
                <section key={group} className="space-y-2">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    {groupLabel(group, t)}
                  </h3>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {tiles.map((s) => {
                      const Icon = situationIcon(s.key);
                      const active = situation?.key === s.key;
                      return (
                        <button
                          key={s.key}
                          type="button"
                          aria-pressed={active}
                          onClick={() => choose(s)}
                          className={cn(
                            "flex items-center gap-2 rounded-md border px-3 py-3 text-left text-sm transition-colors hover:bg-muted",
                            active && "border-primary bg-muted text-primary",
                          )}
                        >
                          <Icon className="size-5 shrink-0" />
                          {situationLabel(s.key, t)}
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}

          {step === 2 && situation && (
            <>
              {situation.target && (
                <section className="space-y-2">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    {t("Where")}
                  </h3>
                  <Select
                    value={
                      params.featureId
                        ? `id:${params.featureId}`
                        : params.featureType
                          ? `type:${params.featureType}`
                          : ""
                    }
                    onValueChange={(v) => {
                      const [kind, value] = v.split(/:(.*)/s);
                      const picked = featureList.find((f) => f.id === value);
                      setParams((p) => ({
                        ...p,
                        featureId: kind === "id" ? value : null,
                        featureType: kind === "type" ? value : null,
                        // a near rule on an area is the approach from outside
                        outsideOnly:
                          situation.key === "near" &&
                          picked !== undefined &&
                          AREA_TYPES.includes(picked.feature_type),
                      }));
                    }}
                  >
                    <SelectTrigger aria-label={t("Where")}>
                      <SelectValue placeholder={t("Choose on the list")} />
                    </SelectTrigger>
                    <SelectContent>
                      {(ALL_OF[situation.target] ?? [])
                        .filter(() => situation.key !== "away")
                        .map((type) => (
                          <SelectItem key={type} value={`type:${type}`}>
                            {t("any {{type}}", { type })}
                          </SelectItem>
                        ))}
                      {featureList
                        .filter((f) =>
                          TYPES_OF[situation.target!].includes(f.feature_type),
                        )
                        .map((f) => (
                          <SelectItem key={f.id} value={`id:${f.id}`}>
                            {f.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  {geometry && (
                    <FeatureMap
                      geometry={geometry}
                      color={feature?.color ?? null}
                      rings={rings}
                    />
                  )}
                </section>
              )}

              {situation.value && params.value !== null && (
                <ValueControl
                  spec={situation.value}
                  value={params.value}
                  onChange={(value) => setParams((p) => ({ ...p, value }))}
                />
              )}

              <section className="space-y-2">
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t("Who")}
                </h3>
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      ["everyone", t("Everyone")],
                      ["types", t("Kinds")],
                      ["entities", t("Chosen ones")],
                    ] as [WhoMode, string][]
                  ).map(([mode, label]) => (
                    <Button
                      key={mode}
                      type="button"
                      size="sm"
                      variant={whoMode === mode ? "default" : "outline"}
                      onClick={() => setWhoMode(mode)}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                {whoMode === "types" && (
                  <div className="flex flex-wrap gap-1">
                    {usedTypes.map((type) => {
                      const on = who.entityTypeIds.includes(type.id);
                      return (
                        <Button
                          key={type.id}
                          type="button"
                          size="sm"
                          variant={on ? "secondary" : "ghost"}
                          className={cn("border", on && "border-primary")}
                          aria-pressed={on}
                          onClick={() =>
                            setWho((w) => ({
                              ...w,
                              entityTypeIds: on
                                ? w.entityTypeIds.filter((id) => id !== type.id)
                                : [...w.entityTypeIds, type.id],
                            }))
                          }
                        >
                          {type.label}
                        </Button>
                      );
                    })}
                  </div>
                )}
                {whoMode === "entities" && (
                  <div className="space-y-2">
                    <Input
                      value={search}
                      placeholder={t("Search")}
                      aria-label={t("Search")}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                    <ul className="max-h-48 divide-y overflow-y-auto rounded-md border text-sm">
                      {entityList
                        .filter((e) =>
                          e.name.toLowerCase().includes(search.toLowerCase()),
                        )
                        .map((e) => {
                          const on = who.entityIds.includes(e.id);
                          return (
                            <li key={e.id}>
                              <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5">
                                <input
                                  type="checkbox"
                                  className="size-4 accent-primary"
                                  checked={on}
                                  onChange={() =>
                                    setWho((w) => ({
                                      ...w,
                                      entityIds: on
                                        ? w.entityIds.filter(
                                            (id) => id !== e.id,
                                          )
                                        : [...w.entityIds, e.id],
                                    }))
                                  }
                                />
                                {e.name}
                              </label>
                            </li>
                          );
                        })}
                    </ul>
                  </div>
                )}
              </section>
            </>
          )}

          {step === 3 && situation && (
            <>
              <div className="grid gap-2 sm:grid-cols-3">
                {(["note", "warn", "alarm"] as Report[]).map((r) => {
                  const Icon = REPORT_ICON[r];
                  return (
                    <button
                      key={r}
                      type="button"
                      aria-pressed={report === r}
                      onClick={() => setReport(r)}
                      className={cn(
                        "flex flex-col items-center gap-1 rounded-md border px-3 py-4 text-sm transition-colors hover:bg-muted",
                        report === r && "border-primary bg-muted text-primary",
                        r === "alarm" &&
                          report === r &&
                          "border-destructive text-destructive",
                      )}
                    >
                      <Icon className="size-6" />
                      <span className="font-medium">{reportLabel(r, t)}</span>
                      <span className="text-xs text-muted-foreground">
                        {r === "note"
                          ? t("In the list only")
                          : r === "warn"
                            ? t("With an alert")
                            : t("Critical alert")}
                      </span>
                    </button>
                  );
                })}
              </div>
              <label className="block space-y-1 text-sm">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("Name")}
                </span>
                <Input
                  value={name ?? sentence}
                  maxLength={200}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            </>
          )}
        </div>

        <div className="space-y-2 border-t p-4">
          <p className="flex items-start gap-2 text-sm font-medium">
            <BellRing className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span>{sentence}</span>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="basis-full text-xs text-muted-foreground sm:mr-auto sm:basis-auto"
              title={t("What the rule would have done in the last week")}
            >
              {!ready
                ? ""
                : preview.isPending
                  ? t("Last 7 days: …")
                  : preview.isError
                    ? preview.error.message
                    : preview.data.total === 0
                      ? t("Last 7 days: never")
                      : t("Last 7 days: {{count}} times", {
                          count: preview.data.total,
                        })}
            </span>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="mr-auto px-0 sm:mr-0"
              onClick={onAdvanced}
            >
              {t("Advanced")}
            </Button>
            {step > 1 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              >
                {t("Back")}
              </Button>
            )}
            {step < 3 ? (
              <Button
                type="button"
                size="sm"
                disabled={step === 1 ? !situation : !ready}
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
              >
                {t("Next")}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={!ready || save.isPending}
                onClick={() => save.mutate(undefined)}
              >
                {rule ? t("Save") : t("Create")}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The settings a situation starts with: its usual value, and the one feature when given or
 * the project has only one that fits. */
function paramsFor(
  situation: Situation | null,
  featureId: string | null,
  features: Feature[],
): Params {
  const fits = situation?.target
    ? features.filter((f) =>
        TYPES_OF[situation.target!].includes(f.feature_type),
      )
    : [];
  const id = featureId ?? (fits.length === 1 ? fits[0].id : null);
  const picked = features.find((f) => f.id === id);
  return {
    featureId: id,
    // the roads are one choice the person rarely changes; an area or a point is picked
    featureType: id ? null : situation?.key === "off_road" ? "route" : null,
    value: situation?.value?.default ?? null,
    outsideOnly:
      situation?.key === "near" &&
      picked !== undefined &&
      AREA_TYPES.includes(picked.feature_type),
  };
}

function unitLabel(unit: Unit, t: TFunction): string {
  switch (unit) {
    case "m":
      return t("Distance");
    case "kmh":
      return t("Speed");
    case "V":
      return t("Battery voltage");
    case "kV":
      return t("Fence voltage");
    default:
      return t("After");
  }
}

/** The one value of a situation: a slider over sensible steps and the number itself. */
function ValueControl({
  spec,
  value,
  onChange,
}: {
  spec: NonNullable<Situation["value"]>;
  value: number;
  onChange: (value: number) => void;
}) {
  const { t } = useTranslation();
  const label = unitLabel(spec.unit, t);
  return (
    <section className="space-y-2">
      <h3 className="flex items-center justify-between text-xs font-medium text-muted-foreground">
        {label}
        <span className="text-sm font-semibold text-foreground">
          {formatValue(value, spec.unit)}
        </span>
      </h3>
      <Slider
        min={0}
        max={spec.steps.length - 1}
        step={1}
        value={[stepIndex(spec.steps, value)]}
        aria-label={label}
        onValueChange={([i]) => onChange(spec.steps[i])}
      />
    </section>
  );
}
