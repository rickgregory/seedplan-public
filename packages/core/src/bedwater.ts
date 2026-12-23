/** How much a bed wants this week: the thirstiest plant in it, adjusted for evapotranspiration, rain and irrigation already given, and in drip minutes. */
import type { Evaporation } from "./beds";
import type { DripLayout } from "./garden";
import { inGroundOn, type PlantingInput } from "./plantings";
import type { ResolvedProfile } from "./schemas";
import { describeWater, weeklyInches, type WaterStageName, type WaterStageNeed } from "./water";
import { waterStages } from "./watering";

/** Cubic inches in a US gallon. */
const GALLON_IN3 = 231;
/** Runs a week for each rhythm. */
export const RUNS = { frequent: 3, deep: 1 } as const;

export const dripInchesPerHour = (d: DripLayout) => (d.gph * GALLON_IN3) / (d.emitterIn * d.lineIn);
export const gallons = (inches: number, squareFeet: number) => (inches * squareFeet * 144) / GALLON_IN3;

export type BedNeed = { name: string; stage: WaterStageName; need: WaterStageNeed; inches: number };
export type BedWater = {
  /** Everything in the ground now whose need is known. */
  needs: BedNeed[];
  /** The one that sets the target. */
  driver: BedNeed;
  /** The need in a typical summer week. */
  typicalIn: number;
  /** Last week's evapotranspiration as a share of a typical summer week; null when unknown (no adjustment). */
  factor: number | null;
  rainIn: number | null;
  /** Inches already given by the valves; null when that can't be told (no zone or no drip layout). */
  givenIn: number | null;
  /** Inches still to give this week, never below zero. Rain and irrigation aren't taken off when unknown. */
  targetIn: number;
  runs: number;
  /** Establishing patches that don't set the target: water them by hand. */
  handWater: string[];
  /** Plants that want less than the target is based on. */
  tooMuch: string[];
};
export type BedWaterView = {
  water: BedWater | null;
  /** In the ground, but their need is unknown. */
  unknown: string[];
  /** Due to be in by now but not marked as sown or planted, so not counted. */
  unmarked: string[];
};

export function bedWater<T extends PlantingInput>(
  plantings: T[], profileOf: (p: T) => ResolvedProfile | null, today: string, weather: { rainIn: number | null; evaporation: Evaporation | null; givenIn?: number | null },
): BedWaterView {
  const needs: BedNeed[] = [], unknown: string[] = [], unmarked: string[] = [];
  for (const p of plantings) {
    if (p.status === "removed") continue;
    if (p.status === "planned" || p.status === "started") {
      if (inGroundOn(p, today, today)) unmarked.push(p.name);
      continue;
    }
    // Still there past its dates: the last stage it reached.
    const span = waterStages(p, profileOf(p), today)?.filter((s) => s.from <= today).pop();
    if (!span) { unknown.push(p.name); continue; }
    needs.push({ name: p.name, stage: span.stage, need: span.need, inches: weeklyInches(span.need) });
  }
  const settled = needs.filter((n) => n.stage !== "establishing");
  const pool = settled.length ? settled : needs;
  const driver = [...pool].sort((a, b) => b.inches - a.inches || Number(b.need.rhythm === "frequent") - Number(a.need.rhythm === "frequent"))[0];
  if (!driver) return { water: null, unknown, unmarked };
  const factor = weather.evaporation ? weather.evaporation.recentIn / weather.evaporation.typicalIn : null;
  const givenIn = weather.givenIn ?? null;
  const targetIn = Math.max(0, driver.inches * (factor ?? 1) - (weather.rainIn ?? 0) - (givenIn ?? 0));
  return {
    unknown, unmarked,
    water: {
      needs, driver, typicalIn: driver.inches, factor, rainIn: weather.rainIn, givenIn, targetIn, runs: RUNS[driver.need.rhythm],
      handWater: settled.length ? needs.filter((n) => n.stage === "establishing").map((n) => n.name) : [],
      tooMuch: pool.filter((n) => n.inches < driver.inches).map((n) => n.name),
    },
  };
}

/** The working behind a target, one step to a line. */
export function bedWaterReasons(w: BedWater, evaporation: Evaporation | null): string[] {
  const n = (x: number) => x.toFixed(2);
  const left = (x: number) => `${n(Math.max(0, x))} in${x <= 0 ? " (never below zero)" : ""}`, afterRain = w.typicalIn * (w.factor ?? 1) - (w.rainIn ?? 0);
  const established = w.driver.stage !== "establishing";
  return [
    `${w.driver.name} sets the target: ${w.driver.stage}, ${describeWater(w.driver.need)}. It is the thirstiest ${established ? "established " : ""}planting here.`,
    w.factor === null || !evaporation ? "Evapotranspiration isn't available, so there's no adjustment for the weather's drying power."
      : `Last 7 days' evapotranspiration was ${n(evaporation.recentIn)} in, against ${n(evaporation.typicalIn)} in a typical July or August week here (Open-Meteo): ${n(w.typicalIn)} × ${Math.round(w.factor * 100)}% = ${n(w.typicalIn * w.factor)} in.`,
    w.rainIn === null ? "Rain for the last 7 days isn't known, so none is taken off." : `Less ${n(w.rainIn)} in of rain over the last 7 days: ${left(afterRain)}.`,
    ...(w.givenIn === null ? [] : [`Less ${n(w.givenIn)} in from the valves over the same days: ${left(afterRain - w.givenIn)}. Watering by hand or from another app isn't counted.`]),
    "All rain and drip water is assumed to reach the roots. Stages are estimates.",
  ];
}
