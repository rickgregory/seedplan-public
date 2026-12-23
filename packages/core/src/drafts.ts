import type { ProfileFields } from "./schemas";

/** Same value, as far as a form can tell. */
export const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Brings a form draft up to date when the stored value changes underneath it: anything the user hasn't touched follows
 * the new value, anything they've edited stays as they left it.
 */
export function mergeDraft<T>(draft: T, before: T, after: T): T {
  if (sameValue(draft, before)) return after;
  if (!isRecord(draft) || !isRecord(before) || !isRecord(after)) return draft;
  const out: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(draft), ...Object.keys(after)])) {
    const v = mergeDraft(draft[k], before[k], after[k]);
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

/** Number fields a profile needs that have been left blank (held as NaN while editing). */
export function blankFields(p: ProfileFields): string[] {
  const out: string[] = [];
  const need = (label: string, v: number | undefined) => { if (!Number.isFinite(v)) out.push(label); };
  if (p.weeksIndoors) { need("Weeks indoors min", p.weeksIndoors.min); need("Weeks indoors max", p.weeksIndoors.max); }
  need("Days to maturity min", p.daysToMaturity.min);
  need("Days to maturity max", p.daysToMaturity.max);
  if (p.harvestDays) { need("Harvest days min", p.harvestDays.min); need("Harvest days max", p.harvestDays.max); }
  if (Number.isNaN(p.fallDaysAdjust)) out.push("Fall delay days"); // absent means 0
  for (const [label, r] of [["Germination soil", p.germSoilTemp], ["Growing air", p.growTemp]] as const)
    for (const k of ["min", "opt", "max"] as const) need(`${label} ${k}`, r[k]);
  return out;
}
