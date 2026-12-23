/**
 * Rules for a valve zone, suggested from what is planted in the beds it waters. A suggestion only: nothing here changes a
 * rule, and it never reaches past the zone's own longest run and daily limit.
 */
import { RUNS, bedWater, dripInchesPerHour } from "./bedwater";
import type { DripLayout } from "./garden";
import { ABS_MAX_DAILY_MINUTES, ABS_MAX_RUN_MINUTES, type ZoneRules } from "./irrigation";
import type { PlantingInput } from "./plantings";
import type { ResolvedProfile } from "./schemas";
import { describeWater } from "./water";

/** Soil-moisture % to water below, by the leading need. A judgement call, not calibrated to any soil or sensor. */
export const TRIGGER_PCT = { low: { deep: 18, frequent: 22 }, moderate: { deep: 25, frequent: 30 }, high: { deep: 30, frequent: 35 } } as const;
/** Shortest wait between runs, by rhythm. */
export const WAIT_HOURS = { frequent: 48, deep: 120 } as const;

export const SUGGESTED_KEYS = ["startBelowPct", "minutes", "minHoursBetween"] as const;
export type SuggestedRules = Pick<ZoneRules, (typeof SUGGESTED_KEYS)[number]>;
export type ZoneSuggestion = {
  /** Null when there's nothing to go on; `notes` says why. */
  rules: SuggestedRules | null;
  /** The working behind it. */
  reasons: string[];
  /** Things to act on or watch out for. */
  notes: string[];
};

export type SuggestBed<T> = { label: string; drip: DripLayout | undefined; plantings: T[] };

export function suggestZone<T extends PlantingInput>(beds: SuggestBed<T>[], profileOf: (p: T) => ResolvedProfile | null, current: ZoneRules, today: string): ZoneSuggestion {
  const notes: string[] = [], drying: string[] = [];
  const usable: { label: string; inches: number; perWeek: number; rate: number; who: string; amount: "low" | "moderate" | "high"; rhythm: "frequent" | "deep"; stage: string; described: string }[] = [];
  for (const bed of beds) {
    // The typical summer week: rules stay put, and the moisture trigger and rain skip answer to the weather.
    const { water: w, unknown, unmarked } = bedWater(bed.plantings, profileOf, today, { rainIn: null, evaporation: null });
    if (unknown.length) notes.push(`${bed.label}: watering need unknown for ${unknown.join(", ")}, so not counted.`);
    if (unmarked.length) notes.push(`${bed.label}: not counted until marked as sown or planted: ${unmarked.join(", ")}.`);
    if (!w) { notes.push(`${bed.label}: nothing in the ground with a known watering need.`); continue; }
    const { need, name, stage } = w.driver;
    if (need.amount === "none") { drying.push(`${bed.label} (${name})`); continue; }
    if (!bed.drip) { notes.push(`${bed.label}: add its drip layout on the garden map to include it.`); continue; }
    const rate = dripInchesPerHour(bed.drip);
    usable.push({ label: bed.label, inches: w.typicalIn, perWeek: (w.typicalIn / rate) * 60, rate, who: name, amount: need.amount, rhythm: need.rhythm, stage, described: describeWater(need) });
    if (w.handWater.length) notes.push(`${bed.label}: hand-water while establishing: ${w.handWater.join(", ")}.`);
    if (w.tooMuch.length) notes.push(`${bed.label}: may be too much for ${w.tooMuch.join(", ")}.`);
  }
  if (drying.length) notes.unshift(`Drying off, so stop watering: ${drying.join(", ")}.${usable.length ? " This zone would still water it." : " Consider disabling the zone."}`);
  const lead = [...usable].sort((a, b) => b.inches - a.inches || Number(b.rhythm === "frequent") - Number(a.rhythm === "frequent"))[0];
  if (!lead) return { rules: null, reasons: [], notes };

  const runs = RUNS[lead.rhythm];
  // One valve gives every bed the same time, so it runs for the bed that needs longest.
  const longest = [...usable].sort((a, b) => b.perWeek - a.perWeek)[0];
  const wanted = Math.max(1, Math.round(longest.perWeek / runs));
  const limit = Math.min(current.maxMinutes, current.maxDailyMinutes, ABS_MAX_RUN_MINUTES, ABS_MAX_DAILY_MINUTES);
  const minutes = Math.min(wanted, limit);
  if (wanted > limit) notes.push(`A full run would be ${wanted} min; held to this zone's limit of ${limit}. That gives about ${Math.round((limit / wanted) * 100)}% of the weekly need.`);
  const over = usable.filter((b) => b.perWeek < longest.perWeek * 0.8);
  if (over.length) notes.push(`One valve runs every bed as long, so ${over.map((b) => b.label).join(", ")} would get more than needed.`);
  return {
    rules: { startBelowPct: TRIGGER_PCT[lead.amount][lead.rhythm], minutes, minHoursBetween: WAIT_HOURS[lead.rhythm] },
    reasons: [
      `${lead.who} in ${lead.label} leads: ${lead.stage}, ${lead.described}.`,
      `${longest.label} needs longest: ${longest.inches.toFixed(2)} in in a typical summer week at ${longest.rate.toFixed(2)} in an hour is ${Math.round(longest.perWeek)} min, ${runs === 1 ? "in one run" : `split into ${runs} runs`}.`,
      `Wait at least ${WAIT_HOURS[lead.rhythm]} hours between runs, to suit ${lead.rhythm === "deep" ? "infrequent, deep" : "frequent, light"} watering.`,
      `Water below ${TRIGGER_PCT[lead.amount][lead.rhythm]}% soil moisture: a judgement call, not calibrated to your soil or sensors.`,
      "Run length is for a typical summer week; this week's weather is left to the moisture trigger and the rain and freeze checks.",
    ],
    notes,
  };
}
