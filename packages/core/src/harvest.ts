/**
 * The harvest log: what was picked from a planting and when, set beside the date its profile predicted and what your own
 * earlier plantings did.
 */
import { z } from "zod";
import { addDays, diffDays } from "./dates";
import { daysToHarvest } from "./planner";
import type { Planting, PlantingInput } from "./plantings";
import type { ResolvedProfile } from "./schemas";

export const HARVEST_UNITS = ["lb", "oz", "each", "bunches"] as const;
export type HarvestUnit = (typeof HARVEST_UNITS)[number];
export const HARVESTS_MAX = 500;

export const Harvest = z.object({
  date: z.string().refine((s) => { try { return /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s; } catch { return false; } }, "Enter a date."),
  /** null: picked, but nobody weighed or counted it. */
  amount: z.number().finite().positive("The amount must be more than 0.").max(100_000).nullable().default(null),
  unit: z.enum(HARVEST_UNITS).default("lb"),
});
export type Harvest = z.infer<typeof Harvest>;

type Picked = PlantingInput & { harvests?: Harvest[] };

export const firstPick = (p: Picked): string | null => (p.harvests ?? []).reduce<string | null>((a, h) => (a === null || h.date < a ? h.date : a), null);
/** Only something that has been in the ground can be picked; a cleared planting can still be written up afterwards. */
export const canHarvest = (p: PlantingInput) => p.status === "growing" || p.status === "harvesting" || p.status === "removed";

/** Totals per unit (ounces go in with pounds), and how many picks had no amount. */
export function harvestTotals(harvests: Harvest[]): { totals: { unit: HarvestUnit; amount: number }[]; unmeasured: number } {
  const sums = new Map<HarvestUnit, number>();
  const pounds = harvests.some((h) => h.amount !== null && h.unit === "lb");
  for (const h of harvests) {
    if (h.amount === null) continue;
    const [unit, amount] = pounds && h.unit === "oz" ? (["lb", h.amount / 16] as const) : ([h.unit, h.amount] as const);
    sums.set(unit, (sums.get(unit) ?? 0) + amount);
  }
  return { totals: HARVEST_UNITS.filter((u) => sums.has(u)).map((unit) => ({ unit, amount: Math.round(sums.get(unit)! * 100) / 100 })), unmeasured: harvests.filter((h) => h.amount === null).length };
}
export const describeAmount = (h: { amount: number; unit: HarvestUnit }) => (h.unit === "each" ? `${h.amount} picked` : `${h.amount} ${h.unit === "bunches" && h.amount === 1 ? "bunch" : h.unit}`);

const kind = (p: PlantingInput) => (p.method === "direct" ? "directSow" : "transplant") as "directSow" | "transplant";
/** Planted from July on, a crop finishes in the slower light of fall. */
const half = (date: string) => (+date.slice(5, 7) >= 7 ? "fall" : "spring") as "fall" | "spring";

/** When the profile says the first harvest should come, from when it went in (or is due to). */
export function expectedFirstHarvest(p: PlantingInput, profile: ResolvedProfile): string {
  const from = p.plantedOn ?? p.date;
  return addDays(from, daysToHarvest(profile, kind(p), half(from)));
}

export type OwnRecord = { /** Average days from going in to first pick. */ days: number; plantings: number };
/** How long this crop has really taken here: earlier plantings put in the same way in the same half of the year. */
export function ownRecord(p: Planting, all: Planting[]): OwnRecord | null {
  const same = (o: Planting) => (p.cropId !== null || o.cropId !== null ? p.cropId === o.cropId : p.name.trim().toLowerCase() === o.name.trim().toLowerCase());
  const took = all.flatMap((o) => {
    const pick = firstPick(o);
    if (o.id === p.id || !pick || !o.plantedOn || pick < o.plantedOn || !same(o) || kind(o) !== kind(p) || half(o.plantedOn) !== half(p.plantedOn ?? p.date)) return [];
    return [diffDays(pick, o.plantedOn)];
  });
  return took.length ? { days: Math.round(took.reduce((a, b) => a + b, 0) / took.length), plantings: took.length } : null;
}

export type HarvestOutlook = { /** By the plant profile; null without one. */ expected: string | null; /** By your own earlier plantings. */ own: { date: string; record: OwnRecord } | null; /** The first pick, once there is one. */ actual: string | null };
export function harvestOutlook(p: Planting, profile: ResolvedProfile | null, all: Planting[]): HarvestOutlook {
  const record = ownRecord(p, all);
  return { expected: profile && expectedFirstHarvest(p, profile), own: record && { date: addDays(p.plantedOn ?? p.date, record.days), record }, actual: firstPick(p) };
}
