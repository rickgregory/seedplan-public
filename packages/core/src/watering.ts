/**
 * When each planting is in which watering stage, and whether plantings sharing a bed want contradictory things then.
 * Stage dates are estimates from the planting's own dates and its plant profile.
 */
import type { Advice } from "./advice";
import { addDays } from "./dates";
import { expectedFirstHarvest, firstPick, type Harvest } from "./harvest";
import { occupancy, timeOverlaps, type PlantingInput } from "./plantings";
import type { ResolvedProfile } from "./schemas";
import { DRY_OFF_DAYS, ESTABLISHING_DAYS, describeWater, type WaterStageName, type WaterStageNeed } from "./water";

type Placed = PlantingInput & { id?: number; harvests?: Harvest[] };
export type StageSpan = { stage: WaterStageName; need: WaterStageNeed; from: string; /** null: it goes on */ to: string | null };

const earlier = (a: string | null, b: string | null) => (a === null ? b : b === null || a < b ? a : b);
const later = (a: string, b: string) => (a > b ? a : b);

/** The planting's time in the ground, cut into watering stages; null when its need is unknown. */
export function waterStages(p: Placed, profile: ResolvedProfile | null, today: string): StageSpan[] | null {
  const w = profile?.water;
  if (!w) return null;
  const { from, to } = occupancy(p, today);
  const established = addDays(from, w.establishingDays ?? ESTABLISHING_DAYS);
  let finish: string | null;
  if (w.finishing.amount === "none") finish = to && addDays(to, -(w.dryOffDays ?? DRY_OFF_DAYS));
  else {
    const picked = firstPick(p);
    // What happened beats the estimate: the first pick if it was logged, or being marked as harvesting before the estimate.
    finish = picked ?? expectedFirstHarvest(p, profile);
    if (!picked && p.status === "harvesting" && today < finish) finish = today;
  }
  if (finish) finish = later(finish, established);
  const spans: StageSpan[] = [
    { stage: "establishing", need: w.establishing, from, to: earlier(established, to) },
    { stage: "growing", need: w.growing, from: established, to: earlier(finish, to) },
    ...(finish ? [{ stage: "finishing" as const, need: w.finishing, from: finish, to }] : []),
  ];
  return spans.filter((s) => s.to === null || s.from < s.to);
}

export type WaterLevel = "conflict" | "caution";
const RANK = { none: 0, low: 1, moderate: 2, high: 3 } as const;
/** How badly two needs disagree; null when one watering suits both. */
export function compareWater(a: WaterStageNeed, b: WaterStageNeed): WaterLevel | null {
  if (a.amount === "none" || b.amount === "none") return a.amount === b.amount ? null : "conflict";
  const apart = Math.abs(RANK[a.amount] - RANK[b.amount]), rhythm = a.rhythm !== b.rhythm;
  if (apart >= 2 || (apart === 1 && rhythm)) return "conflict";
  return apart === 1 || rhythm ? "caution" : null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const md = (iso: string) => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}, ${iso.slice(0, 4)}`;
type Period = { from: string; to: string | null };
const period = (p: Period) => (p.to === null ? `from ${md(p.from)}` : `${md(p.from)} to ${md(p.to)}`);
/** Periods that touch or overlap, joined. */
function joined(all: Period[]): string {
  const out: Period[] = [];
  for (const p of [...all].sort((a, b) => a.from.localeCompare(b.from))) {
    const last = out[out.length - 1];
    if (last && (last.to === null || p.from <= last.to)) last.to = last.to === null || p.to === null ? null : later(last.to, p.to);
    else out.push({ ...p });
  }
  return out.map(period).join(", ");
}

const SOURCE = { researched: "sourced figures", estimate: "an estimate", llm: "an AI estimate", user: "your own figures" } as const;

type Found = Period & { level: WaterLevel | "mine" | "theirs"; why: string; /** The same, naming both plantings. */ named: string };

/** Compares this planting with the others in its bed, from today on. */
export function waterAdvice<T extends Placed>(p: Placed, all: T[], profile: ResolvedProfile | null, profileOf: (o: T) => ResolvedProfile | null, today: string): Advice[] {
  if (p.status === "removed") return [];
  const others = all.filter((o) => o.id !== p.id && o.shapeId === p.shapeId && o.status !== "removed" && timeOverlaps(p, o, today));
  if (!others.length) return [];
  const mine = waterStages(p, profile, today);
  if (!mine) return [{
    tone: "note", text: "Watering can't be compared: this plant's watering need is unknown.", reasons: ["Set it on the plant profile. A planting with no plant profile has none."],
    shared: { key: "water:own-unknown", text: "Watering can't be compared for {names}: no known watering need." },
  }];
  const out: Advice[] = [], unknown: string[] = [];
  for (const o of others) {
    const other = profileOf(o), theirs = waterStages(o, other, today);
    if (!theirs) { unknown.push(o.name); continue; }
    const found: Found[] = [];
    for (const a of mine) for (const b of theirs) {
      const from = later(later(a.from, b.from), today), to = earlier(a.to, b.to);
      const level = compareWater(a.need, b.need);
      if (!level || (to !== null && from >= to)) continue;
      found.push({
        from, to, level: a.stage === "establishing" ? "mine" : b.stage === "establishing" ? "theirs" : level,
        why: `${period({ from, to })}: this planting is ${a.stage} (${describeWater(a.need)}); ${o.name} is ${b.stage} (${describeWater(b.need)}).`,
        named: `${period({ from, to })}: ${p.name} is ${a.stage} (${describeWater(a.need)}); ${o.name} is ${b.stage} (${describeWater(b.need)}).`,
      });
    }
    for (const level of ["conflict", "caution", "mine", "theirs"] as const) {
      const here = found.filter((f) => f.level === level);
      if (!here.length) continue;
      const when = joined(here);
      const text = level === "conflict" ? `Watering conflict with ${o.name}: ${when}.`
        : level === "caution" ? `Watering caution with ${o.name}: ${when}.`
        : level === "mine" ? `Hand-water this patch while it establishes; ${o.name} wants something else: ${when}.`
        : `Hand-water ${o.name} while it establishes; it wants something else: ${when}.`;
      // Said once for the bed, from either side: the pair sorted, or who is establishing first.
      const [first, second] = [p.name, o.name].sort();
      const [settling, rest] = level === "theirs" ? [o.name, p.name] : [p.name, o.name];
      const shared = level === "conflict" || level === "caution"
        ? { key: `water:${level}:${first}|${second}:${when}`, text: `Watering ${level} between ${first} and ${second}: ${when}.` }
        : { key: `water:hand:${settling}|${rest}:${when}`, text: `Hand-water ${settling} while it establishes; ${rest} wants something else: ${when}.` };
      const estimates = "Stage dates are estimates from the planting dates and plant profiles.";
      out.push({
        tone: level === "conflict" ? "alert" : level === "caution" ? "warn" : "note", text,
        reasons: [...here.map((f) => f.why), `This plant's need is ${SOURCE[profile!.water!.source]}; ${o.name}'s is ${SOURCE[other!.water!.source]}.`, estimates],
        shared: { ...shared, reasons: [...here.map((f) => f.named), `${p.name}'s need is ${SOURCE[profile!.water!.source]}; ${o.name}'s is ${SOURCE[other!.water!.source]}.`, estimates] },
      });
    }
  }
  // In a bed's list this is the other side of "can't be compared" above, which says it already.
  if (unknown.length) out.push({ tone: "note", text: `Watering need unknown for ${[...new Set(unknown)].join(", ")}.`, reasons: ["It isn't compared."], shared: null });
  const order = { alert: 0, warn: 1, good: 2, note: 3 } as const;
  return [...new Map(out.map((x) => [x.text, x])).values()].sort((a, b) => order[a.tone] - order[b.tone]);
}

/** Best first. */
export const WATER_FITS = ["match", "empty", "unknown", "caution", "conflict"] as const;
export type WaterFit = (typeof WATER_FITS)[number];
export const FIT_LABEL: Record<WaterFit, string> = {
  match: "Watering matches", empty: "Nothing else planted then", unknown: "Neighbours' watering unknown", caution: "Watering caution", conflict: "Watering conflict",
};

/** How this planting's watering suits its bed; null when its own need is unknown. */
export function waterFit<T extends Placed>(p: Placed, all: T[], profile: ResolvedProfile | null, profileOf: (o: T) => ResolvedProfile | null, today: string): WaterFit | null {
  if (!profile?.water) return null;
  const others = all.filter((o) => o.id !== p.id && o.shapeId === p.shapeId && o.status !== "removed" && timeOverlaps(p, o, today));
  if (!others.length) return "empty";
  const tones = waterAdvice(p, others, profile, profileOf, today).map((a) => a.tone);
  return tones.includes("alert") ? "conflict" : tones.includes("warn") ? "caution" : others.some((o) => profileOf(o)?.water) ? "match" : "unknown";
}
