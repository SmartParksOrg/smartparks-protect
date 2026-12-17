/**
 * The rules of a feature (Tim, 2026-12-17): those naming it, those holding for its whole type,
 * and the distances they draw around it. Making a rule is the steps of `lib/situations.ts`.
 */

/** Every condition of a document, through `all`, `any` and `not`. */
function conditionsOf(node: unknown): Record<string, unknown>[] {
  if (!node || typeof node !== "object") return [];
  const n = node as Record<string, unknown>;
  for (const key of ["all", "any"]) {
    if (Array.isArray(n[key]))
      return (n[key] as unknown[]).flatMap(conditionsOf);
  }
  if (n.not) return conditionsOf(n.not);
  return [n];
}

/** Whether a rule names the feature itself (not every feature of its type). */
export function namesFeature(
  document: Record<string, unknown> | undefined,
  featureId: string,
): boolean {
  return conditionsOf(document?.conditions).some(
    (c) => Array.isArray(c.feature_ids) && c.feature_ids.includes(featureId),
  );
}

/** Whether a rule covers every feature of the type, this one among them. */
export function coversType(
  document: Record<string, unknown> | undefined,
  featureType: string,
): boolean {
  return conditionsOf(document?.conditions).some(
    (c) =>
      c.feature_type === featureType &&
      (!Array.isArray(c.feature_ids) || c.feature_ids.length === 0),
  );
}

/** The circles a feature's rules draw around it: the distance of every near or far condition
 * naming it, and whether the rule is on. */
export function circlesOf(
  rules: { enabled: boolean; document?: Record<string, unknown> }[],
  featureId: string,
): { meters: number; enabled: boolean }[] {
  const out: { meters: number; enabled: boolean }[] = [];
  for (const rule of rules)
    for (const c of conditionsOf(rule.document?.conditions))
      if (
        (c.type === "near" || c.type === "far") &&
        typeof c.meters === "number" &&
        Array.isArray(c.feature_ids) &&
        c.feature_ids.includes(featureId)
      )
        out.push({ meters: c.meters, enabled: rule.enabled });
  return out;
}
