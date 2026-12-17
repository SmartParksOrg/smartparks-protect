import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  Bell,
  BellOff,
  ChevronRight,
  LogIn,
  LogOut,
  Radar,
  Route as RouteIcon,
  type LucideIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type {
  Entity,
  EntityType,
  Feature,
  Page as PageType,
  Rule,
} from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useMutationToast } from "@/hooks/useMutationToast";
import { useNow } from "@/hooks/useNow";
import { formatAgo } from "@/lib/format";
import {
  choicesFor,
  coversType,
  DISTANCE_STEPS,
  isPoint,
  stepOf,
  namesFeature,
  ruleDocument,
  type RuleChoice,
  type RuleKind,
} from "@/lib/featureRules";

const EVERYONE = "__everyone__";
/** The unit beside the distance, the same in every language. */
const METRES = "m";
/** How far back the preview reads: a week tells whether a rule would be quiet or noisy. */
const PREVIEW_DAYS = 7;

interface ReplayResult {
  total: number;
  truncated: boolean;
}

/**
 * The rules of a feature, on its page (Tim, 2026-12-17: "help in creating related rules like
 * geofences, user friendly, not too much text"). The rules naming it with a switch each, and
 * one tile per situation the shape lends itself to: an area left, entered or approached, a line
 * left or approached, a point approached. A tile opens three choices (who, how far, alert or
 * not) with what the rule would have done in the last week, and creates the rule switched on.
 */
export function FeatureRulesCard({
  projectId,
  feature,
  canWrite,
  onDraft,
}: {
  projectId: string;
  feature: Feature;
  canWrite: boolean;
  /** The distance being set, for the map to draw around the feature; null when none. */
  onDraft?: (meters: number | null) => void;
}) {
  const { t } = useTranslation();
  const now = useNow();
  const rules = useQuery({
    queryKey: queryKeys.rules(projectId),
    queryFn: () =>
      api.get<PageType<Rule>>(`/api/v1/projects/${projectId}/rules`, {
        query: { limit: 500 },
      }),
  });
  const geometryType = String(
    (feature.geometry as { type?: string } | null)?.type ?? "",
  );
  const mine = (rules.data?.items ?? []).filter((r) =>
    namesFeature(r.document, feature.id),
  );
  const ofType = (rules.data?.items ?? []).filter(
    (r) => r.enabled && coversType(r.document, feature.feature_type),
  ).length;
  const toggle = useMutationToast({
    mutationFn: ({ rule, enabled }: { rule: Rule; enabled: boolean }) =>
      api.patch<Rule>(`/api/v1/projects/${projectId}/rules/${rule.id}`, {
        body: { enabled },
      }),
    invalidate: [queryKeys.rules(projectId)],
  });
  const [choice, setChoice] = useState<RuleChoice | null>(null);
  const labels: Record<RuleKind, { label: string; icon: LucideIcon }> = {
    exit: { label: t("Leaves"), icon: LogOut },
    enter: { label: t("Enters"), icon: LogIn },
    near: { label: t("Comes near"), icon: Radar },
    far: isPoint(geometryType)
      ? { label: t("Goes away"), icon: LogOut }
      : { label: t("Leaves the line"), icon: RouteIcon },
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("Rules")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {mine.length > 0 && (
          <ul className="divide-y rounded-md border">
            {mine.map((rule) => (
              <li key={rule.id} className="flex items-center gap-3 px-3 py-2">
                <Switch
                  checked={rule.enabled}
                  disabled={!canWrite || toggle.isPending}
                  onCheckedChange={(enabled) =>
                    toggle.mutate({ rule, enabled })
                  }
                  aria-label={t("Enabled")}
                />
                <div className="min-w-0 flex-1">
                  <span className="block truncate">{rule.name}</span>
                  {rule.last_fired_at && (
                    <span className="text-xs text-muted-foreground">
                      {formatAgo(rule.last_fired_at, now)}
                    </span>
                  )}
                </div>
                <Button
                  asChild
                  variant="ghost"
                  size="icon"
                  aria-label={t("Open the rule")}
                  title={t("Open the rule")}
                >
                  <Link to={`/projects/${projectId}/rules?rule=${rule.id}`}>
                    <ChevronRight className="size-4" />
                  </Link>
                </Button>
              </li>
            ))}
          </ul>
        )}
        {ofType > 0 && (
          <Link
            to={`/projects/${projectId}/rules`}
            className="block text-xs text-muted-foreground hover:underline"
          >
            {t("{{count}} more rules for every {{type}}", {
              count: ofType,
              type: feature.feature_type,
            })}
          </Link>
        )}
        {canWrite && feature.feature_type !== "fence" && (
          <>
            <div className="grid grid-cols-3 gap-2">
              {choicesFor(geometryType).map((c) => {
                const { label, icon: Icon } = labels[c.kind];
                const active = choice?.kind === c.kind;
                return (
                  <button
                    key={c.kind}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setChoice(active ? null : c);
                      onDraft?.(active ? null : c.meters);
                    }}
                    className={`flex flex-col items-center gap-1 rounded-md border px-2 py-3 text-xs transition-colors hover:bg-muted ${
                      active ? "border-primary bg-muted text-primary" : ""
                    }`}
                  >
                    <Icon className="size-5" />
                    {label}
                  </button>
                );
              })}
            </div>
            {choice && (
              <NewRuleForm
                key={choice.kind}
                projectId={projectId}
                feature={feature}
                choice={choice}
                label={labels[choice.kind].label}
                point={isPoint(geometryType)}
                polygonal={
                  geometryType === "Polygon" || geometryType === "MultiPolygon"
                }
                onDistance={(m) => onDraft?.(m)}
                onDone={() => {
                  setChoice(null);
                  onDraft?.(null);
                }}
              />
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function NewRuleForm({
  projectId,
  feature,
  choice,
  label,
  point,
  polygonal,
  onDistance,
  onDone,
}: {
  projectId: string;
  feature: Feature;
  choice: RuleChoice;
  label: string;
  point: boolean;
  /** An area: its "near" is the approach from outside. */
  polygonal: boolean;
  onDistance: (meters: number | null) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [who, setWho] = useState(EVERYONE);
  const [meters, setMetersState] = useState(choice.meters);
  const setMeters = (next: number | null) => {
    setMetersState(next);
    onDistance(next);
  };
  const [alert, setAlert] = useState(choice.alert);
  // the types the project's entities have, so "who" offers what is there to choose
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
  const typeChoices = useMemo(() => {
    const used = new Set(
      (entities.data?.items ?? []).map((e) => e.entity_type_id),
    );
    return (types.data?.items ?? [])
      .filter((type) => used.has(type.id))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [entities.data, types.data]);
  const typeId = who === EVERYONE ? null : who;
  const document = ruleDocument({
    kind: choice.kind,
    featureId: feature.id,
    meters: choice.meters === null ? null : (meters ?? choice.meters),
    alert,
    entityTypeId: typeId,
    point,
    area: !point && choice.kind === "near" && polygonal,
  });
  const valid = choice.meters === null || (meters !== null && meters > 0);
  // what the rule would have done over the last week, read again as the choices change
  const [since] = useState(() =>
    new Date(Date.now() - PREVIEW_DAYS * 86_400_000).toISOString(),
  );
  // the replay takes seconds on a week of fixes: it runs once the slider has stood still,
  // and a replay of a distance already left behind is cancelled, so the map's buffer is not
  // kept waiting behind it (Tim's Kettingdijk on dev, 2026-12-17)
  const settled = useDebouncedValue(JSON.stringify(document), 600);
  const preview = useQuery({
    queryKey: ["rule-preview", projectId, settled],
    queryFn: ({ signal }) =>
      api.post<ReplayResult>(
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
    enabled: valid,
    staleTime: 60_000,
  });
  const typeLabel = typeChoices.find((type) => type.id === typeId)?.label;
  const create = useMutationToast({
    mutationFn: () =>
      api.post<Rule>(`/api/v1/projects/${projectId}/rules`, {
        body: {
          name: [feature.name, label, typeLabel].filter(Boolean).join(" · "),
          document,
          enabled: true,
        },
      }),
    invalidate: [queryKeys.rules(projectId)],
    success: t("Rule created"),
    onSuccess: onDone,
  });
  return (
    <form
      className="space-y-3 rounded-md border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) create.mutate(undefined);
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Select value={who} onValueChange={setWho}>
          <SelectTrigger className="min-w-36 flex-1" aria-label={t("Who")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={EVERYONE}>{t("Everyone")}</SelectItem>
            {typeChoices.map((type) => (
              <SelectItem key={type.id} value={type.id}>
                {type.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {choice.meters !== null && (
          <label className="flex items-center gap-1">
            <Input
              type="number"
              min={1}
              max={100000}
              className="w-24"
              value={meters ?? ""}
              aria-label={t("Distance in metres")}
              onChange={(e) =>
                setMeters(e.target.value === "" ? null : Number(e.target.value))
              }
            />
            <span className="text-muted-foreground">{METRES}</span>
          </label>
        )}
        {choice.meters !== null && (
          // the distance by hand, fine near the feature and coarse far from it
          <Slider
            className="basis-full py-2"
            min={0}
            max={DISTANCE_STEPS.length - 1}
            step={1}
            value={[stepOf(meters ?? choice.meters)]}
            aria-label={t("Distance in metres")}
            onValueChange={([i]) => setMeters(DISTANCE_STEPS[i])}
          />
        )}
        <Button
          type="button"
          variant={alert ? "secondary" : "ghost"}
          size="icon"
          aria-pressed={alert}
          aria-label={alert ? t("Raises an alert") : t("No alert")}
          title={alert ? t("Raises an alert") : t("No alert")}
          onClick={() => setAlert(!alert)}
        >
          {alert ? <Bell className="size-4" /> : <BellOff className="size-4" />}
        </Button>
      </div>
      <div className="flex items-center gap-2">
        <span
          className="flex-1 text-xs text-muted-foreground"
          title={t("What the rule would have done in the last week")}
        >
          {!valid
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
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          {t("Cancel")}
        </Button>
        <Button type="submit" size="sm" disabled={!valid || create.isPending}>
          {t("Create")}
        </Button>
      </div>
    </form>
  );
}
