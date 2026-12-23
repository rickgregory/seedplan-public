/**
 * When to have a cover over a bed for three flies whose young ruin roots and leaves: cabbage maggot, carrot rust fly and
 * leafminer. The dates are regional estimates, not counts from this yard; see `source` and `basis` on each.
 */
import { addDays, diffDays } from "./dates";
import type { DailyWeather } from "./openmeteo";
import { inGroundOn, occupancy, type Planting } from "./plantings";

export const PEST_IDS = ["cabbage-maggot", "carrot-rust-fly", "leafminer"] as const;
export type PestId = (typeof PEST_IDS)[number];
export type PestWindow = { /** Tells the year's flights apart when the dates shift with the weather. */ gen: string; from: string; /** Null: no published end. */ to: string | null; /** Last day a new planting is still worth covering, when there's no `to`. */ last?: string };
type Pest = { name: string; genera: string[]; harm: string; basis: string; source: { label: string; url: string } };

export const PESTS: Record<PestId, Pest> = {
  "cabbage-maggot": {
    name: "cabbage maggot", genera: ["brassica", "raphanus"], harm: "Its maggots eat the roots.",
    basis: "Spring dates follow this year's warmth, using a western Oregon model that is only partly checked and not checked for your area. Fall dates are Oregon's.",
    source: { label: "Willamette Valley study", url: "https://projects.sare.org/project-reports/sw02-050/" },
  },
  "carrot-rust-fly": {
    name: "carrot rust fly", genera: ["daucus", "pastinaca", "apium", "petroselinum"], harm: "Its maggots tunnel into the roots.",
    basis: "Usual flight peaks in southern British Columbia, with a week added at each end. They can shift from year to year.",
    source: { label: "BC growers' guide", url: "https://www2.gov.bc.ca/assets/gov/farming-natural-resources-and-industry/agriculture-and-seafood/animal-and-crops/plant-health/disease-factsheets/integrated-pest-management-factsheets/carrot_rust_fly_small_scale_ipm_guide.pdf" },
  },
  leafminer: {
    name: "leafminer", genera: ["beta", "spinacia"], harm: "Its maggots mine the leaves.",
    basis: "Adults usually emerge in late May across the Pacific Northwest and keep coming for at least three generations. No end date is published, so there is no reminder to uncover.",
    source: { label: "PNW Handbook", url: "https://pnwhandbooks.org/insect/vegetable/vegetable-pests/hosts-pests/beet-table-leafminer" },
  },
};

/** The one of the three that goes for a crop, by the genus in its Latin name. */
export function pestOf(latin: string | undefined): PestId | null {
  const genus = latin?.replace(/^\s*[×x]\s+/, "").trim().split(/\s+/)[0]?.toLowerCase();
  return (genus && PEST_IDS.find((id) => PESTS[id].genera.includes(genus))) || null;
}

// ---- Cabbage maggot's spring flight, from warmth since January 1 ----

/** °C, from Dreves et al. (western Oregon): nothing develops below the first, and no faster above the second. */
const BASE_C = 4.3, TOP_C = 30;
/** Degree-days (°C) when a tenth of the spring flies are out, and when their flight ends. */
const FIRST_FLIES = 200, FLIGHT_ENDS = 839;
/** One day's degree-days (°C) for the maggot, from a sine curve through its low and high (°F). */
export function maggotDegreeDays({ tmin, tmax }: Pick<DailyWeather, "tmin" | "tmax">): number {
  const lo = (tmin - 32) / 1.8, hi = (tmax - 32) / 1.8, steps = 48;
  let sum = 0;
  for (let i = 0; i < steps; i++) {
    const t = (hi + lo) / 2 + ((hi - lo) / 2) * Math.sin((2 * Math.PI * i) / steps);
    sum += Math.min(TOP_C, Math.max(BASE_C, t)) - BASE_C;
  }
  return sum / steps;
}
/** Average degree-days for each "MM-DD" over past years. */
export function typicalDegreeDays(history: DailyWeather[]): Map<string, number> {
  const sums = new Map<string, { n: number; sum: number }>();
  for (const d of history) {
    const s = sums.get(d.date.slice(5)) ?? { n: 0, sum: 0 };
    sums.set(d.date.slice(5), { n: s.n + 1, sum: s.sum + maggotDegreeDays(d) });
  }
  return new Map([...sums].map(([k, { n, sum }]) => [k, sum / n]));
}
/** This year's spring flight: days that have happened as they were, the rest as in a typical year. Null if it never gets there. */
export function maggotSpring(year: number, typical: ReadonlyMap<string, number>, thisYear: DailyWeather[]): { from: string; to: string } | null {
  const real = new Map(thisYear.map((d) => [d.date, maggotDegreeDays(d)]));
  let sum = 0, from: string | null = null;
  for (let day = `${year}-01-01`; day <= `${year}-12-31`; day = addDays(day, 1)) {
    sum += real.get(day) ?? typical.get(day.slice(5)) ?? 0;
    if (!from && sum >= FIRST_FLIES) from = day;
    if (from && sum >= FLIGHT_ENDS) return { from, to: day };
  }
  return null;
}

/** When each pest is about in a year, in date order. */
export function pestWindows(year: number, spring: { from: string; to: string } | null): Record<PestId, PestWindow[]> {
  const on = (md: string) => `${year}-${md}`;
  return {
    "cabbage-maggot": [...(spring ? [{ gen: "spring", ...spring }] : []), { gen: "fall", from: on("09-01"), to: on("10-31") }],
    // Peaks: late April to late May, late July to early August, mid-October.
    "carrot-rust-fly": [{ gen: "1", from: on("04-18"), to: on("06-07") }, { gen: "2", from: on("07-18"), to: on("08-17") }, { gen: "3", from: on("10-03"), to: on("10-27") }],
    leafminer: [{ gen: "all", from: on("05-01"), to: null, last: on("08-31") }],
  };
}

// ---- Reminders ----

/** Rust fly eggs laid this close to harvest don't have time to do harm. */
const RUST_FLY_HARVEST_DAYS = 28;
/** With less of a flight than this left, a cover isn't worth putting on. */
const MIN_LEFT_DAYS = 7;
/** How long before a flight ends the reminder to uncover shows. */
const UNCOVER_LEAD_DAYS = 7;

export type PestAction = "cover" | "uncover";
export type PestReminder = {
  action: PestAction; pest: PestId; gen: string; year: number;
  gardenId: number; shapeId: string; bed: string;
  plants: { plantingId: number; name: string }[];
  /** Not all of them are in the ground yet. */
  waiting: boolean;
  /** Put the cover on by, or leave it on until. */
  due: string;
  /** When a cover can come off; null when that isn't known, or this is the reminder to uncover. */
  until: string | null;
  /** Crops the same pest goes for, cleared from this bed in the year before: flies can come up from the soil under the cover. */
  before: string[];
};
export const pestMarkKey = (plantingId: number, r: Pick<PestReminder, "pest" | "year" | "gen" | "action">) => `${plantingId}|${r.pest}|${r.year}|${r.gen}|${r.action}`;

/**
 * Covers to put on by `until`, and covers marked as on that can come off. One reminder per bed, pest and flight.
 * `done` holds `pestMarkKey`s the user has ticked.
 */
export function pestReminders(plantings: Planting[], pestFor: (p: Planting) => PestId | null, beds: ReadonlyMap<string, string>, windows: Record<PestId, PestWindow[]>, done: ReadonlySet<string>, today: string, until: string): PestReminder[] {
  const groups = new Map<string, PestReminder>();
  for (const p of plantings) {
    const bed = beds.get(`${p.gardenId}:${p.shapeId}`), pest = bed === undefined || p.status === "removed" ? null : pestFor(p);
    if (bed === undefined || !pest) continue;
    const stay = occupancy(p, today), there = p.status === "growing" || p.status === "harvesting";
    for (const w of windows[pest]) {
      const year = +w.from.slice(0, 4), key = (action: PestAction) => pestMarkKey(p.id, { pest, year, gen: w.gen, action });
      const covered = done.has(key("cover")), end = w.to ?? w.last!;
      const due = stay.from > w.from ? stay.from : w.from;
      let r: Pick<PestReminder, "action" | "due" | "until"> | null = null;
      if (!covered) {
        const start = due > today ? due : today;
        const soonOut = stay.to !== null && diffDays(stay.to, start) < (pest === "carrot-rust-fly" ? RUST_FLY_HARVEST_DAYS : MIN_LEFT_DAYS);
        if (due <= until && diffDays(end, start) >= MIN_LEFT_DAYS && !soonOut) r = { action: "cover", due, until: w.to };
      } else if (w.to && !done.has(key("uncover")) && there && inGroundOn(p, today, today) && today >= addDays(w.to, -UNCOVER_LEAD_DAYS)) {
        // Once the next flight is near, the cover may as well stay.
        const next = windows[pest].find((x) => x.from > w.to!);
        if (!next || addDays(next.from, -MIN_LEFT_DAYS) > today) r = { action: "uncover", due: w.to, until: null };
      }
      if (!r) continue;
      const before = plantings.filter((o) => o.gardenId === p.gardenId && o.shapeId === p.shapeId && o.status === "removed" && o.removedOn !== null
        && o.removedOn <= stay.from && diffDays(stay.from, o.removedOn) <= 365 && pestFor(o) === pest).map((o) => o.name);
      const id = `${p.gardenId}:${p.shapeId}|${pest}|${w.gen}|${r.action}`, g = groups.get(id);
      if (!g) groups.set(id, { ...r, pest, gen: w.gen, year, gardenId: p.gardenId, shapeId: p.shapeId, bed, plants: [{ plantingId: p.id, name: p.name }], waiting: !there, before: r.action === "cover" ? [...new Set(before)] : [] });
      else {
        g.plants.push({ plantingId: p.id, name: p.name });
        g.waiting ||= !there;
        if (r.due < g.due) g.due = r.due;
        if (r.action === "cover") g.before = [...new Set([...g.before, ...before])];
      }
    }
  }
  return [...groups.values()].sort((a, b) => a.due.localeCompare(b.due) || a.bed.localeCompare(b.bed) || a.pest.localeCompare(b.pest));
}
