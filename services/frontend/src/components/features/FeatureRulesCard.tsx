import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { EntityType, Feature, Page as PageType, Rule } from "@/api/types";
import { RuleWizard } from "@/components/rules/RuleWizard";
import {
  situationIcon,
  situationLabel,
} from "@/components/rules/situationText";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useMutationToast } from "@/hooks/useMutationToast";
import { useNow } from "@/hooks/useNow";
import { coversType, namesFeature } from "@/lib/featureRules";
import { formatAgo } from "@/lib/format";
import {
  recognise,
  type Recognised,
  type SituationKey,
  situationsForFeature,
} from "@/lib/situations";

type Wizard = {
  rule: Rule | null;
  recognised: Recognised | null;
  start?: { situation: SituationKey; featureId?: string };
};

/**
 * The rules of a feature, on its page (Tim, 2026-12-17): the rules naming it, each with a
 * switch, and a tile per situation the feature lends itself to. A tile opens the same three
 * steps as the Rules page (decision D490) on this feature; a rule opens there too, or in the
 * technical editor on the Rules page when the steps cannot show it whole.
 */
export function FeatureRulesCard({
  projectId,
  feature,
  canWrite,
}: {
  projectId: string;
  feature: Feature;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  const now = useNow();
  const navigate = useNavigate();
  const rules = useQuery({
    queryKey: queryKeys.rules(projectId),
    queryFn: () =>
      api.get<PageType<Rule>>(`/api/v1/projects/${projectId}/rules`, {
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
  const typeIdOf = (key: string) =>
    types.data?.items.find((type) => type.key === key)?.id;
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
  const [wizard, setWizard] = useState<Wizard | null>(null);
  const open = (rule: Rule) => {
    const recognised = recognise(
      (rule.document ?? {}) as Record<string, unknown>,
      typeIdOf,
    );
    if (recognised) setWizard({ rule, recognised });
    else navigate(`/projects/${projectId}/rules?advanced=${rule.id}`);
  };
  const tiles = situationsForFeature(feature.feature_type);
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
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() => open(rule)}
                >
                  <span className="block truncate">{rule.name}</span>
                  {rule.last_fired_at && (
                    <span className="text-xs text-muted-foreground">
                      {formatAgo(rule.last_fired_at, now)}
                    </span>
                  )}
                </button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("Open the rule")}
                  title={t("Open the rule")}
                  onClick={() => open(rule)}
                >
                  <ChevronRight className="size-4" />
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
        {canWrite && tiles.length > 0 && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {tiles.map((key) => {
              const Icon = situationIcon(key);
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() =>
                    setWizard({
                      rule: null,
                      recognised: null,
                      start: { situation: key, featureId: feature.id },
                    })
                  }
                  className="flex flex-col items-center gap-1 rounded-md border px-2 py-3 text-center text-xs transition-colors hover:bg-muted"
                >
                  <Icon className="size-5" />
                  {situationLabel(key, t)}
                </button>
              );
            })}
          </div>
        )}
      </CardContent>
      {wizard && (
        <RuleWizard
          key={`${wizard.rule?.id ?? "new"}-${wizard.start?.situation ?? ""}`}
          projectId={projectId}
          open
          onOpenChange={(o) => !o && setWizard(null)}
          rule={wizard.rule}
          recognised={wizard.recognised}
          start={wizard.start}
          onAdvanced={() =>
            navigate(
              `/projects/${projectId}/rules?advanced=${wizard.rule?.id ?? "new"}`,
            )
          }
        />
      )}
    </Card>
  );
}
