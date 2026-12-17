import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus, Settings2, Trash2 } from "lucide-react";
import { useState } from "react";
import { useParams, useSearchParams } from "react-router";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { EntityType, Page as PageType, Rule } from "@/api/types";
import { Callout } from "@/components/common/Callout";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Page, PageHeader } from "@/components/common/PageHeader";
import { RuleEditor } from "@/components/rules/RuleEditor";
import { RuleWizard } from "@/components/rules/RuleWizard";
import { situationIcon } from "@/components/rules/situationText";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useNow } from "@/hooks/useNow";
import { usePermissions } from "@/hooks/useProjects";
import { useMutationToast } from "@/hooks/useMutationToast";
import { formatAgo } from "@/lib/format";
import {
  recognise,
  type Recognised,
  SITUATION_OF_TEMPLATE,
  type SituationKey,
} from "@/lib/situations";

type Wizard = {
  rule: Rule | null;
  recognised: Recognised | null;
  start?: { situation: SituationKey; featureId?: string };
};
type Editor = { rule: Rule | null; template?: string; feature?: string };

/**
 * The project's rules as sentences (Tim, 2026-12-17: the page was technical): one card per
 * rule with its icon, a switch and when it last fired. A rule opens in the three steps when
 * they can show it whole, else in the technical editor, which "Advanced" opens as well. Links
 * from the map and from a feature (`?new=<template>&feature=<id>`, `?rule=<id>`) open the
 * steps where they can.
 */
export function RulesPage() {
  const { t } = useTranslation();
  const { projectId = "" } = useParams();
  const { can } = usePermissions(projectId);
  const admin = can("rules:write");
  const now = useNow();
  const base = `/api/v1/projects/${projectId}/rules`;
  const rules = useQuery({
    queryKey: queryKeys.rules(projectId),
    queryFn: () => api.get<PageType<Rule>>(base, { query: { limit: 500 } }),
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
  const read = (rule: Rule) =>
    recognise((rule.document ?? {}) as Record<string, unknown>, typeIdOf);

  const [params, setParams] = useSearchParams();
  const linkedTemplate = params.get("new");
  const linkedFeature = params.get("feature") ?? undefined;
  const linkedRule =
    rules.data?.items.find((r) => r.id === params.get("rule")) ?? null;
  // `?advanced=<id>` or `?advanced=new`: the technical editor, from a feature's page
  const linkedAdvanced = params.get("advanced");
  const advancedRule =
    rules.data?.items.find((r) => r.id === linkedAdvanced) ?? null;
  const clearLink = () =>
    setParams(
      (p) => {
        p.delete("new");
        p.delete("feature");
        p.delete("rule");
        p.delete("advanced");
        return p;
      },
      { replace: true },
    );

  const [wizardState, setWizard] = useState<Wizard | null>(null);
  const [editorState, setEditor] = useState<Editor | null>(null);
  // a link opens the steps where they can show the rule, else the technical editor
  const linkedSituation = linkedTemplate
    ? SITUATION_OF_TEMPLATE[linkedTemplate]
    : undefined;
  const linkedRecognised = linkedRule ? read(linkedRule) : null;
  const wizard: Wizard | null =
    wizardState ??
    (linkedSituation
      ? {
          rule: null,
          recognised: null,
          start: { situation: linkedSituation, featureId: linkedFeature },
        }
      : linkedRule && linkedRecognised
        ? { rule: linkedRule, recognised: linkedRecognised }
        : null);
  const editor: Editor | null =
    editorState ??
    (linkedAdvanced === "new"
      ? { rule: null }
      : advancedRule
        ? { rule: advancedRule }
        : null) ??
    (linkedTemplate && !linkedSituation
      ? { rule: null, template: linkedTemplate, feature: linkedFeature }
      : linkedRule && !linkedRecognised
        ? { rule: linkedRule }
        : null);

  const openRule = (rule: Rule) => {
    const recognised = read(rule);
    if (recognised) setWizard({ rule, recognised });
    else setEditor({ rule });
  };
  const closeWizard = () => {
    setWizard(null);
    clearLink();
  };
  const closeEditor = () => {
    setEditor(null);
    clearLink();
  };

  const [removing, setRemoving] = useState<Rule | null>(null);
  const toggle = useMutationToast({
    mutationFn: ({ rule, enabled }: { rule: Rule; enabled: boolean }) =>
      api.patch<Rule>(`${base}/${rule.id}`, { body: { enabled } }),
    invalidate: [queryKeys.rules(projectId)],
    success: (rule) => (rule.enabled ? t("Rule enabled") : t("Rule disabled")),
  });
  const remove = useMutationToast({
    mutationFn: (rule: Rule) => api.delete<void>(`${base}/${rule.id}`),
    invalidate: [queryKeys.rules(projectId)],
    success: t("Rule deleted"),
    onSuccess: () => setRemoving(null),
  });

  const items = rules.data?.items ?? [];
  return (
    <>
      <PageHeader
        title={t("Rules")}
        description={t("What you want to know, and how you hear of it")}
        actions={
          admin && (
            <>
              <Button
                variant="outline"
                onClick={() => setEditor({ rule: null })}
                title={t("The technical editor")}
              >
                <Settings2 className="size-4" /> {t("Advanced")}
              </Button>
              <Button
                onClick={() => setWizard({ rule: null, recognised: null })}
              >
                <Plus className="size-4" /> {t("New rule")}
              </Button>
            </>
          )
        }
      />
      <Page>
        {rules.error && <Callout kind="error">{rules.error.message}</Callout>}
        {rules.isPending ? (
          <p className="text-sm text-muted-foreground">{t("Loading…")}</p>
        ) : items.length === 0 ? (
          <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
            <p>{t("No rules yet.")}</p>
            {admin && (
              <Button
                className="mt-3"
                onClick={() => setWizard({ rule: null, recognised: null })}
              >
                <Plus className="size-4" /> {t("New rule")}
              </Button>
            )}
          </div>
        ) : (
          <ul className="divide-y rounded-md border">
            {items.map((rule) => {
              const recognised = read(rule);
              const Icon = recognised
                ? situationIcon(recognised.situation.key)
                : Settings2;
              return (
                <li key={rule.id} className="flex items-center gap-3 px-3 py-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">
                    <Icon className="size-5 text-primary" />
                  </span>
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => openRule(rule)}
                  >
                    <span className="block truncate text-sm font-medium">
                      {rule.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {rule.last_error
                        ? t("Error: {{error}}", { error: rule.last_error })
                        : rule.last_fired_at
                          ? t("Last {{ago}}", {
                              ago: formatAgo(rule.last_fired_at, now),
                            })
                          : t("Not fired yet")}
                      {!recognised && ` · ${t("Advanced")}`}
                    </span>
                  </button>
                  <Switch
                    checked={rule.enabled}
                    disabled={!admin || toggle.isPending}
                    onCheckedChange={(enabled) =>
                      toggle.mutate({ rule, enabled })
                    }
                    aria-label={t("Enabled")}
                  />
                  {admin && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t("Delete rule")}
                      title={t("Delete rule")}
                      onClick={() => setRemoving(rule)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  )}
                  <ChevronRight className="hidden size-4 text-muted-foreground sm:block" />
                </li>
              );
            })}
          </ul>
        )}
      </Page>
      {wizard && (
        <RuleWizard
          key={`${wizard.rule?.id ?? "new"}-${wizard.start?.situation ?? ""}`}
          projectId={projectId}
          open
          onOpenChange={(o) => !o && closeWizard()}
          rule={wizard.rule}
          recognised={wizard.recognised}
          start={wizard.start}
          onAdvanced={() => {
            const rule = wizard.rule;
            closeWizard();
            setEditor({ rule });
          }}
        />
      )}
      <RuleEditor
        key={`${editor?.rule?.id ?? "new"}-${editor?.template ?? ""}`}
        projectId={projectId}
        rule={editor?.rule ?? null}
        open={editor !== null}
        onOpenChange={(o) => !o && closeEditor()}
        initialTemplate={editor?.template}
        initialFeatureId={editor?.feature}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t("Delete rule")}
        description={t(
          "{{name}} and its history of versions are removed. Events it made stay.",
          { name: removing?.name ?? "" },
        )}
        confirmLabel={t("Delete")}
        pending={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing)}
      />
    </>
  );
}
