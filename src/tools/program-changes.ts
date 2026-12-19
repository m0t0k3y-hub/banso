import { canonicalJson } from "../lib/idempotency";

export interface ProgramContent {
  attributes: Record<string, unknown>;
  plan_text: string | null;
}

/** 目標の2つの版の違い（docs/detailed-design.md 4.8・4.9）。項目が無い側は null にする。 */
export function programChanges(before: ProgramContent | undefined, after: ProgramContent) {
  const old = before?.attributes ?? {};
  const changes: { field: string; old: unknown; new: unknown }[] = [];
  for (const key of new Set([...Object.keys(old), ...Object.keys(after.attributes)])) {
    const a = Object.hasOwn(old, key) ? old[key] : null;
    const b = Object.hasOwn(after.attributes, key) ? after.attributes[key] : null;
    if (canonicalJson(a) !== canonicalJson(b)) changes.push({ field: `attributes.${key}`, old: a, new: b });
  }
  const oldPlan = before?.plan_text ?? null;
  if (oldPlan !== after.plan_text) changes.push({ field: "plan_text", old: oldPlan, new: after.plan_text });
  return changes;
}
