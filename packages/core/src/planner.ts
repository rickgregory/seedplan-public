import type { FrostStats, Normal } from "./climate";
import { addDays, addMonths, daylightHours, dayIndex, diffDays } from "./dates";
import type { RefinedDay } from "./refine";
import type { ResolvedProfile } from "./schemas";

export type Kind = "startIndoors" | "transplant" | "directSow" | "harvest";
export type WindowState = "open" | "upcoming" | "closed";

export type PlanWindow = {
  kind: Kind;
  season: "spring" | "summer" | "fall";
  year: number;
  start: string;
  end: string;
  /** For warm-season crops: first date conditions are fully favourable (window opens at "possible but slow"). */
  optimalStart?: string;
  state: WindowState;
  /** Narrow window (< 2 weeks): little room for error. */
  marginal: boolean;
  repeatEveryDays?: number;
  /** The forecast pushed this window back: why. Also listed in `reasons`. */
  wait?: string;
  /** Which of a bed's plantings this is: 1 spring, 2 summer, 3a fall harvest, 3b overwintered. */
  slot?: Slot;
  reasons: string[];
};
export type Slot = "1" | "2" | "3a" | "3b";

/** The three planting actions (harvest is a result, not something to schedule). */
export const ACTION_KINDS = ["startIndoors", "transplant", "directSow"] as const;

export type PlanDay = {
  date: string; tmin: number; tmax: number; soil: number;
  /** Hourly air temperatures (°F) for the night ending this morning (6 pm the day before to 10 am), measured or forecast. */
  night?: number[];
};
/** When tender plants can go out: nights are judged by how long they stay cold, and one cold night a week is allowed. */
export type PlantOutRule = {
  /** A night is cold when air stays below this (°F)… */
  nightF: number;
  /** …for at least this many hours. */
  coldHours: number;
  /** Cold nights tolerated in the 7 days around a planting date. */
  nightsAllowed: number;
  /** Any reading below this (°F) always holds planting back. */
  floorF: number;
};
export const DEFAULT_PLANT_OUT: PlantOutRule = { nightF: 48, coldHours: 4, nightsAllowed: 1, floorF: 38 };
export type PlanContext = {
  today: string;
  lat: number;
  /** Daily series covering Jan 1 of this year through Dec 31 of next year. */
  series: PlanDay[];
  frost: { light: FrostStats; hard: FrostStats };
  /** Settings for the tender plant-out rule; defaults to DEFAULT_PLANT_OUT. */
  plantOut?: Partial<PlantOutRule>;
};

/** A night runs from 6 pm the day before to 10 am; hours are "YYYY-MM-DDTHH" in local time. */
export const NIGHT_FROM = 18, NIGHT_TO = 10;
export function nightsFromHourly(hours: { hour: string; temp: number }[]): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const h of [...hours].sort((a, b) => (a.hour < b.hour ? -1 : 1))) {
    const hh = +h.hour.slice(11, 13), date = h.hour.slice(0, 10);
    const night = hh >= NIGHT_FROM ? addDays(date, 1) : hh < NIGHT_TO ? date : null;
    if (night) (out[night] ??= []).push(h.temp);
  }
  return out;
}
/** Hours of the night below `thresholdF`, and its lowest reading. Estimated from the day's low and high when hourly readings are missing. */
export function nightCold(d: Pick<PlanDay, "tmin" | "tmax" | "night">, thresholdF: number): { hours: number; min: number; hourly: boolean } {
  const span = (NIGHT_TO + 24 - NIGHT_FROM);
  if (d.night && d.night.length >= span * 0.75) {
    const below = d.night.filter((t) => t < thresholdF).length;
    return { hours: Math.round((below * span) / d.night.length), min: Math.min(...d.night), hourly: true };
  }
  // Without hourly readings, assume the night spends time near its low in proportion to how far the low dips under the threshold.
  const mid = (d.tmin + d.tmax) / 2;
  const share = d.tmin >= thresholdF ? 0 : Math.min(1, (thresholdF - d.tmin) / Math.max(1, mid - d.tmin));
  return { hours: Math.round(span * share), min: d.tmin, hourly: false };
}

/** Past/beyond-horizon days fall back to climate normals; the refined outlook covers the stretch from today. */
export function buildSeries(today: string, normals: Normal[], refined: RefinedDay[], observed: { date: string; tmin: number; tmax: number; soil: number | null }[] = [],
  /** Your probe's daily soil means. Wins for any past day, even one without a full set of air readings. */
  soilDays: Record<string, number> = {},
  /** Hourly night temperatures by date (see nightsFromHourly): your station's for past nights, the forecast's ahead. */
  nights: Record<string, number[]> = {}): PlanDay[] {
  const year = +today.slice(0, 4), byDate = new Map(refined.map((d) => [d.date, d])), seen = new Map(observed.map((d) => [d.date, d]));
  const out: PlanDay[] = [];
  for (let d = `${year}-01-01`; d <= `${year + 1}-12-31`; d = addDays(d, 1)) {
    const r = byDate.get(d), n = normals[dayIndex(d)], o = d < today ? seen.get(d) : undefined;
    const day: PlanDay = o // measured at your station: beats normals for days already past
      ? { date: d, tmin: o.tmin, tmax: o.tmax, soil: o.soil ?? n.soil ?? (o.tmin + o.tmax) / 2 - 2 }
      : r
      ? { date: d, tmin: r.tmin, tmax: r.tmax, soil: r.soil ?? (r.tmin + r.tmax) / 2 - 2 }
      : { date: d, tmin: n.tmin, tmax: n.tmax, soil: n.soil ?? (n.tmin + n.tmax) / 2 - 2 };
    const withSoil = d < today && d in soilDays ? { ...day, soil: soilDays[d] } : day;
    out.push(nights[d] ? { ...withSoil, night: nights[d] } : withSoil);
  }
  return out;
}

type Rolled = PlanDay & { tmin7: number; tmax7: number; soil7: number };
const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;

function roll(series: PlanDay[]): Rolled[] {
  return series.map((d, i) => {
    const w = series.slice(Math.max(0, i - 3), i + 4);
    return { ...d, tmin7: mean(w.map((x) => x.tmin)), tmax7: mean(w.map((x) => x.tmax)), soil7: mean(w.map((x) => x.soil)) };
  });
}

const md = (iso: string) => ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+iso.slice(5, 7) - 1] + " " + +iso.slice(8, 10);
const inYear = (pct: string, y: number) => `${y}${pct.slice(4)}`;
const maxD = (a: string, b: string) => (a > b ? a : b);
const minD = (a: string, b: string) => (a < b ? a : b);

const HARVEST_BUFFER = 14;    // days of harvest we want before a tender crop's season ends
const DIRECT_FROM_TRANSPLANT = 28; // extra days when a "from transplant" crop is direct seeded
const SPRING_START_BY = "06-30"; // a spring window must open by the end of June, or there is none
const SPRING_SOW_BY = "06-30";   // without a heat limit, crops that aren't summer-tolerant stop spring planting here
const HEAT_SEARCH_TO = "09-15";  // how far into summer to look for highs that pass a cool crop's limit
const FALL_SPAN = 45;         // how far before the last-sow date a fall window opens
const MIN_DAYLIGHT = 10;      // hours; below this, growth effectively stalls at PNW latitudes
/** Growth slows well before it stops: fall plantings get this many extra days on top of the profile's own adjustment. */
export const FALL_FACTOR = 14;
const LONG_FALL_CROP = 70;    // days; fall crops slower than this may be planted from June
/** Heat-loving tender crops (growing minimum 60°F or more) stop ripening once 7-day highs fall below this. */
const WARM_SEASON_END = 65;
/** Days of hardening off between the end of indoor growing and transplanting. */
export const HARDEN_DAYS = 7;
const DEFAULT_WEEKS_INDOORS = { min: 4, max: 6 };
/** Spring cool-season crops don't go outside (transplant or direct sow) until both 7-day averages reach these. */
export const SPRING_MIN_AIR = 45;  // daily high, °F
export const SPRING_MIN_SOIL = 42; // °F
export const FORECAST_DAYS = 16;   // days of the series, from today, that come from the weather forecast
export const TENDER_LOW = 38;      // lows below this are a risk to tender plants
const WINTER_FRACTION = 0.75; // overwintering crops should be about 75% mature when daylight drops below 10 hours (growers' rule of thumb, e.g. Johnny's Winter Growing Guide); applied to days to maturity

/** Offsets (days vs. median last light frost) when each tolerance class can go outside. */
const SPRING_OFFSET = { "half-hardy": { direct: -14, transplant: -21 }, hardy: { direct: -28, transplant: -28 }, "very-hardy": { direct: -42, transplant: -42 } } as const;

const meanDtm = (p: ResolvedProfile) => (p.daysToMaturity.min + p.daysToMaturity.max) / 2;
const sowDays = (p: ResolvedProfile) => Math.round(p.daysToMaturity.from === "sow" ? meanDtm(p) : meanDtm(p) + DIRECT_FROM_TRANSPLANT);
const weeksIndoors = (p: ResolvedProfile) => p.weeksIndoors ?? DEFAULT_WEEKS_INDOORS;
const meanWeeks = (p: ResolvedProfile) => (weeksIndoors(p).min + weeksIndoors(p).max) / 2;
/** A transplant saves about half its time indoors (seedlings grow slower inside and pause after planting), and never more than 3 weeks. */
const TRANSPLANT_SAVES_MAX = 21;
const transplantDays = (p: ResolvedProfile) => Math.round(p.daysToMaturity.from === "transplant" ? meanDtm(p) : Math.max(14, meanDtm(p) - Math.min(TRANSPLANT_SAVES_MAX, (meanWeeks(p) * 7) / 2)));

/** Days from going into the ground (sown or planted out) to first harvest, allowing for slower growth in fall. */
export function daysToHarvest(p: ResolvedProfile, kind: "directSow" | "transplant", season: PlanWindow["season"]): number {
  const n = kind === "directSow" ? sowDays(p) : transplantDays(p);
  return season === "fall" ? Math.round((p.seasons.includes("winter") ? WINTER_FRACTION : 1) * n + p.fallDaysAdjust + FALL_FACTOR) : n;
}

type Check = { ok: boolean; soil: number; cold: { date: string; hours: number; min: number }[]; frosty: { date: string; min: number }[] };

/** Rolled daily series and the plant-out check for one plan context, worked out once and shared by every profile. */
function climateTools(ctx: PlanContext) {
  const days = roll(ctx.series);
  const first = days[0].date, last = days[days.length - 1].date;
  const find = (from: string, to: string, pred: (d: Rolled) => boolean): string | undefined => {
    for (const d of days) if (d.date >= maxD(from, first) && d.date <= minD(to, last) && pred(d)) return d.date;
    return undefined;
  };
  const rule: PlantOutRule = { ...DEFAULT_PLANT_OUT, ...ctx.plantOut };
  const forecastEnd = addDays(ctx.today, FORECAST_DAYS - 1);
  const at = new Map(days.map((d, i) => [d.date, i]));
  const nights = days.map((d) => nightCold(d, rule.nightF));
  const source = (date: string) => (date < ctx.today ? "recorded" : date <= forecastEnd ? "forecast" : "typical");
  /** Tender plant-out: soil decides, nights are judged by how long they stay cold, one cold night a week is allowed. */
  function plantOutCheck(date: string, minSoil: number): Check {
    const i = at.get(date)!;
    const near = (from: number, to: number) => days.slice(Math.max(0, from), to + 1).map((d, k) => ({ date: d.date, ...nights[Math.max(0, from) + k] }));
    const week = near(i - 3, i + 3);
    // A hard-stop reading anywhere in the coming week holds planting back too, as long as the forecast reaches it.
    const ahead = near(i, i + 6).filter((n) => n.date <= forecastEnd && n.date > days[Math.min(i + 3, days.length - 1)].date);
    const cold = week.filter((n) => n.hours >= rule.coldHours), frosty = [...week, ...ahead].filter((n) => n.min < rule.floorF);
    const soil = days[i].soil7;
    return { ok: soil >= minSoil && cold.length <= rule.nightsAllowed && !frosty.length, soil, cold, frosty };
  }
  return { days, first, last, find, rule, forecastEnd, at, source, plantOutCheck };
}
const toolsCache = new WeakMap<PlanContext, ReturnType<typeof climateTools>>();
const toolsFor = (ctx: PlanContext) => toolsCache.get(ctx) ?? (toolsCache.set(ctx, climateTools(ctx)), toolsCache.get(ctx)!);

/**
 * When a bed's plantings change over in a year, from the climate (and, near today, the measurements and forecast).
 * A bed is planted up to three times: Slot 1 (spring), Slot 2 (summer) and Slot 3 (fall harvest, or overwintered).
 */
export type SlotBounds = {
  year: number;
  /** Cool crops can go out: 7-day highs of 45°F and soil of 42°F. */
  open: string;
  /** Tender crops can go out (the plant-out check with soil at 50°F): Slot 2 planting begins. */
  plantOut: string;
  /** A Slot 2 planting needs the bed by about here to finish before summer ends: Slot 1 hands over. */
  handoff12: string;
  /** Warm crops stop ripening: 7-day highs below 65°F. */
  summerEnd: string;
  /** A Slot 3 planting needs the bed by about here to reach harvest before growth stops: Slot 2 hands over. */
  handoff23: string;
  /** Fall growth effectively stops: daylight under 10 hours. */
  growthEnd: string;
  reasons: string[];
};
/** Soil for a typical warm transplant (tomato), days a typical summer crop needs to finish, and days a typical fall crop needs. */
const SLOT_WARM_SOIL = 50, SLOT2_DAYS = 84, SLOT3_DAYS = 70;
const boundsCache = new WeakMap<PlanContext, Map<number, SlotBounds | undefined>>();
export function slotBounds(ctx: PlanContext, Y: number): SlotBounds | undefined {
  const memo = boundsCache.get(ctx) ?? (boundsCache.set(ctx, new Map()), boundsCache.get(ctx)!);
  if (memo.has(Y)) return memo.get(Y);
  const { find, plantOutCheck } = toolsFor(ctx);
  const open = find(`${Y}-01-15`, `${Y}-06-30`, (d) => d.tmax7 >= SPRING_MIN_AIR && d.soil7 >= SPRING_MIN_SOIL);
  const plantOut = find(inYear(ctx.frost.light.lastSpring.p90, Y), `${Y}-07-31`, (d) => plantOutCheck(d.date, SLOT_WARM_SOIL).ok);
  const summerEnd = find(`${Y}-08-01`, `${Y}-12-31`, (d) => d.tmax7 < WARM_SEASON_END) ?? inYear(ctx.frost.light.firstFall.p50, Y);
  const growthEnd = find(`${Y}-08-01`, `${Y}-12-31`, (d) => daylightHours(ctx.lat, d.date) < MIN_DAYLIGHT);
  let b: SlotBounds | undefined;
  if (open && plantOut && growthEnd) {
    const handoff12 = maxD(addDays(summerEnd, -SLOT2_DAYS), addDays(plantOut, 21)), handoff23 = addDays(growthEnd, -SLOT3_DAYS);
    b = {
      year: Y, open, plantOut, handoff12, summerEnd, handoff23, growthEnd,
      reasons: [
        `Slot 1 opens ${md(open)}: 7-day average highs of ${SPRING_MIN_AIR}°F and soil of ${SPRING_MIN_SOIL}°F`,
        `Slot 2 planting begins ${md(plantOut)}: tender transplants can go out (soil ${SLOT_WARM_SOIL}°F, mild nights)`,
        `Slot 1 hands the bed over by about ${md(handoff12)}: a summer crop needs about ${SLOT2_DAYS} days before warm crops stop ripening (${md(summerEnd)})`,
        `Slot 2 hands the bed over by about ${md(handoff23)}: a fall crop needs about ${SLOT3_DAYS} days before growth stops (${md(growthEnd)}, under ${MIN_DAYLIGHT} hours of daylight)`,
      ],
    };
  }
  memo.set(Y, b);
  return b;
}

export function planProfile(p: ResolvedProfile, ctx: PlanContext, years?: number[]): PlanWindow[] {
  const { days, find, rule, forecastEnd, at, source, plantOutCheck } = toolsFor(ctx);
  const thisYear = +ctx.today.slice(0, 4);
  const out: PlanWindow[] = [];
  /** Latest date harvest can continue, per season/year (e.g. frost ends tender crops). */
  const caps = new Map<string, string>();
  /** Latest fall planting that still reaches full size before growth stops, by kind|year: later ones overwinter (Slot 3b). */
  const fullSize = new Map<string, string>();
  /** When fall growth stops, by year. */
  const growthStops = new Map<number, string>();

  const coldNote = (n: { date: string; hours: number; min: number }) => `${md(n.date)}, ${n.hours} h below ${rule.nightF}°F, ${source(n.date)}`;
  const ruleWhy = (minSoil: number) =>
    `Goes out when soil averages ${minSoil}°F over the week around the date, with no more than ${rule.nightsAllowed} cold night (${rule.coldHours}+ hours below ${rule.nightF}°F) and no reading below ${rule.floorF}°F`;
  function checkWhy(date: string, c: Check, minSoil: number): string {
    const nightsTxt = !c.cold.length ? "no cold nights" : `${c.cold.length} cold night (${c.cold.map(coldNote).join("; ")}), within the allowance`;
    return `${md(date)}: soil averages ${Math.round(c.soil)}°F (${source(date)}; needs ${minSoil}°F); ${nightsTxt}`;
  }
  function problems(c: Check, minSoil: number): string {
    const out: string[] = [];
    if (c.soil < minSoil) out.push(`soil averages ${Math.round(c.soil)}°F (needs ${minSoil}°F)`);
    if (c.cold.length > rule.nightsAllowed) out.push(`${c.cold.length} cold nights (${c.cold.map(coldNote).join("; ")})`);
    if (c.frosty.length) out.push(`${c.frosty.map((n) => `${md(n.date)} drops to ${Math.round(n.min)}°F`).join("; ")} (below ${rule.floorF}°F)`);
    return out.join("; ");
  }
  /** First day a tender crop can go out, why, and what holds it back today if it can't go yet. */
  function goOut(from: string, to: string, minSoil: number) {
    const ok = (d: Rolled) => plantOutCheck(d.date, minSoil).ok;
    let start = find(from, to, ok);
    // Once the season is under way, what matters is whether it can go out now: recent nights and the forecast decide.
    const live = start !== undefined && ctx.today >= from && ctx.today <= to && start <= addDays(ctx.today, FORECAST_DAYS) && at.has(ctx.today);
    if (live && start! < ctx.today) { const now = find(ctx.today, to, ok); if (now !== ctx.today) start = now; }
    const reasons = [ruleWhy(minSoil)];
    let wait: string | undefined;
    if (live && start !== ctx.today) {
      const c = plantOutCheck(ctx.today, minSoil);
      if (!c.ok) { wait = `Wait: ${problems(c, minSoil)}`; reasons.push(wait); }
    }
    const shown = start && live && start < ctx.today ? ctx.today : start;
    if (shown) reasons.push(checkWhy(shown, plantOutCheck(shown, minSoil), minSoil));
    return { start, reasons, wait };
  }

  const nSow = sowDays(p), nTrans = transplantDays(p);
  const overwinterCrop = p.daysToMaturity.max > 150 && (p.frostTolerance === "hardy" || p.frostTolerance === "very-hardy");

  function add(kind: Kind, season: PlanWindow["season"], year: number, start: string | undefined, end: string | undefined, reasons: string[], extra: Partial<PlanWindow> = {}) {
    if (!start || !end) return;
    if (end < start) return;
    out.push({
      kind, season, year, start, end, reasons, marginal: diffDays(end, start) < 14,
      state: end < ctx.today ? "closed" : start > ctx.today ? "upcoming" : "open",
      ...(p.successionDays && kind !== "startIndoors" ? { repeatEveryDays: p.successionDays } : {}),
      ...extra,
    });
  }
  /** Seed-starting window: the transplant window shifted back by the indoor growing time and a week of hardening off. */
  function indoors(t: PlanWindow) {
    const wk = weeksIndoors(p);
    add("startIndoors", t.season, t.year, addDays(t.start, -wk.max * 7 - HARDEN_DAYS), addDays(t.end, -wk.min * 7 - HARDEN_DAYS), [
      `Transplant window (${md(t.start)}–${md(t.end)}) minus ${wk.min}–${wk.max} weeks indoors and ${HARDEN_DAYS} days of hardening off`,
      ...(p.weeksIndoors ? [] : [`The profile doesn't say how long to grow it indoors, so ${wk.min}–${wk.max} weeks is assumed`]),
    ], t.slot ? { slot: t.slot, repeatEveryDays: undefined } : {});
  }

  for (const Y of years ?? [thisYear, thisYear + 1]) {
    const lightLast50 = inYear(ctx.frost.light.lastSpring.p50, Y), lightLast90 = inYear(ctx.frost.light.lastSpring.p90, Y);
    const tender = p.frostTolerance === "tender";

    // ---- Warm season (tender crops, summer) ----
    if (p.seasons.includes("summer") && tender) {
      const frostEnd = inYear(ctx.frost.light.firstFall.p50, Y);
      const endTemp = p.growTemp.min >= 60 ? Math.max(p.growTemp.min, WARM_SEASON_END) : p.growTemp.min;
      const stop = find(`${Y}-08-01`, `${Y}-12-31`, (d) => d.tmax7 < endTemp);
      const deadline = minD(frostEnd, stop ?? frostEnd);
      caps.set(`summer|${Y}`, deadline);
      const plantBy = p.plantBy ? `${Y}-${p.plantBy}` : undefined;
      const why = [`Frost-tender: not before ~90% of years are past the last 32°F frost (${md(lightLast90)})`,
        `Season ends ${md(deadline)}: ${stop && stop <= frostEnd ? `7-day average highs drop below ${endTemp}°F${endTemp > p.growTemp.min ? " (warm crops stop ripening)" : ""}` : `median first fall frost`}`];
      const last = (n: number, what: string) => {
        const computed = addDays(deadline, -n - HARVEST_BUFFER);
        return plantBy && plantBy < computed
          ? { end: plantBy, why: `Plant by ${md(plantBy)}: a limit set in the plant profile` }
          : { end: computed, why: `Needs ${n} days ${what} + ${HARVEST_BUFFER} days of harvest before the season ends` };
      };
      if (p.directSow) {
        const lim = last(nSow, "to maturity");
        const go = goOut(lightLast90, `${Y}-08-31`, p.germSoilTemp.min - 5);
        const optimal = go.start && find(go.start, `${Y}-08-31`, (d) => d.soil7 >= p.germSoilTemp.min);
        add("directSow", "summer", Y, go.start, lim.end, [...why, ...go.reasons,
          `Soil reaches ${p.germSoilTemp.min}°F (good germination) on ${optimal ? md(optimal) : "?"}`, lim.why], { optimalStart: optimal, ...(go.wait ? { wait: go.wait } : {}) });
      }
      if (p.transplant) {
        const lim = last(nTrans, "from transplant");
        const go = goOut(lightLast90, `${Y}-08-31`, p.germSoilTemp.min - 10);
        add("transplant", "summer", Y, go.start, lim.end, [...why, ...go.reasons, lim.why], go.wait ? { wait: go.wait } : {});
      }
      continue;
    }

    // ---- Overwintering crops (e.g. purple sprouting broccoli): plant mid-summer, harvest late winter ----
    if (p.seasons.includes("summer") && overwinterCrop) {
      const target = `${Y + 1}-03-01`;
      const why = [`Overwintering crop: aims to start harvest around ${md(target)} next year`];
      if (p.directSow) add("directSow", "summer", Y, addDays(addDays(target, -nSow), -30), addDays(target, -nSow), [...why, `Needs ~${nSow} days to maturity when direct seeded`]);
      if (p.transplant) add("transplant", "summer", Y, addDays(addDays(target, -nTrans), -30), addDays(target, -nTrans), [...why, `Needs ~${nTrans} days from transplant`]);
    }
    if (tender) continue;

    /** When fall growth effectively stops, and why. */
    const growthEnd = (): [string, string] | undefined => {
      const killStr = p.frostTolerance === "half-hardy" ? inYear(ctx.frost.hard.firstFall.p50, Y) : undefined;
      const stop = find(`${Y}-08-01`, `${Y}-12-31`, (d) => d.tmax7 < p.growTemp.min);
      const dark = find(`${Y}-08-01`, `${Y}-12-31`, (d) => daylightHours(ctx.lat, d.date) < MIN_DAYLIGHT);
      const cands: [string, string][] = [];
      if (killStr) cands.push([killStr, "median first hard freeze"]);
      if (stop) cands.push([stop, `highs fall below ${p.growTemp.min}°F`]);
      if (dark) cands.push([dark, `daylight drops below ${MIN_DAYLIGHT} hours`]);
      return cands.length ? cands.reduce((a, b) => (b[0] < a[0] ? b : a)) : undefined;
    };
    /** Fall window starts by kind, so spring sowing can run on until they open. */
    const fallStart = new Map<Kind, string>();

    // ---- Cool season, fall (and overwintering greens) ----
    const ge = growthEnd();
    if (p.seasons.includes("fall") && ge) {
      const winter = p.seasons.includes("winter");
      const frac = winter ? WINTER_FRACTION : 1;
      const [D, dWhy] = ge;
      growthStops.set(Y, D);
      const fromFall = p.plantFromFall ? `${Y}-${p.plantFromFall}` : undefined;
      const gate = (to: string, n: number) => find(maxD(n > LONG_FALL_CROP ? `${Y}-06-01` : `${Y}-07-01`, fromFall ?? ""), to, (d) => d.tmax7 <= p.growTemp.max + 5 && d.soil7 <= p.germSoilTemp.max);
      const why = [`Growth effectively ends ${md(D)}: ${dWhy}`,
        winter ? `Overwintering crop: needs ~${Math.round(frac * 100)}% of full size before winter; it finishes growing in spring`
               : `Needs to reach harvest before ${md(D)}`];
      const win = (n: number, kind: Kind) => {
        const need = Math.round(frac * n + p.fallDaysAdjust + FALL_FACTOR);
        fullSize.set(`${kind}|${Y}`, addDays(D, -Math.round(n + p.fallDaysAdjust + FALL_FACTOR)));
        const by = kind === "directSow" && p.sowByFall ? p.sowByFall : p.plantByFall;
        const end = by ? `${Y}-${by}` : addDays(D, -need);
        const s = gate(end, n);
        // Your own first date stands as given; otherwise the window opens at most FALL_SPAN days before it closes.
        return { end, start: s && (fromFall ? s : maxD(s, addDays(end, -FALL_SPAN))), need };
      };
      const needWhy = (n: number, need: number, what: string) =>
        `Needs ${need} days ${what}: ${n}${frac < 1 ? ` × ${frac}` : ""}${p.fallDaysAdjust ? ` + ${p.fallDaysAdjust} (profile)` : ""} + ${FALL_FACTOR} for slower fall growth`;
      if (fromFall) why.push(`Plant from ${md(fromFall)}: a limit set in the plant profile`);
      const byWhy = (kind: Kind) => kind === "directSow" && p.sowByFall ? [`Direct sow by ${md(`${Y}-${p.sowByFall}`)}: a limit set in the plant profile`]
        : p.plantByFall ? [`Plant by ${md(`${Y}-${p.plantByFall}`)}: a limit set in the plant profile`] : [];
      if (p.directSow) {
        const w = win(nSow, "directSow");
        add("directSow", "fall", Y, w.start, w.end, [...why, ...byWhy("directSow"), needWhy(nSow, w.need, "to maturity")]);
        if (w.start && w.start <= w.end) fallStart.set("directSow", w.start);
      }
      if (p.transplant) {
        const w = win(nTrans, "transplant");
        add("transplant", "fall", Y, w.start, w.end, [...why, ...byWhy("transplant"), needWhy(nTrans, w.need, "from transplant")]);
        if (w.start && w.start <= w.end) fallStart.set("transplant", w.start);
      }
    }

    // ---- Cool season, spring ----
    if (p.seasons.includes("spring")) {
      const off = SPRING_OFFSET[p.frostTolerance as keyof typeof SPRING_OFFSET];
      const frostWhy = `${p.frostTolerance} crop: can go out about ${Math.abs(off.direct)} days before the median last frost (${md(lightLast50)})`;
      /** The profile's earliest spring planting date, if it is later than the frost rule allows. */
      const from = (frostFrom: string) => (p.plantFrom ? maxD(frostFrom, `${Y}-${p.plantFrom}`) : frostFrom);
      const fromWhy = p.plantFrom ? [`Plant from ${md(`${Y}-${p.plantFrom}`)}: a limit set in the plant profile`] : [];
      /** Latest spring planting: the profile's plant-by date, else before summer heat passes the crop's limit, else until the fall window opens. */
      const lastPlanting = (from: string, n: number, kind: Kind): { end: string; why: string } | undefined => {
        if (p.plantBy) return { end: `${Y}-${p.plantBy}`, why: `Plant by ${md(`${Y}-${p.plantBy}`)}: a limit set in the plant profile` };
        if (!p.summerTolerant) {
          const hot = find(from, `${Y}-${HEAT_SEARCH_TO}`, (d) => d.tmax7 > p.growTemp.max);
          // Heat-sensitive crops (lettuce-types, spinach, radish) bolt or turn bitter then, so harvest stops there too.
          if (hot) {
            caps.set(`spring|${Y}`, minD(caps.get(`spring|${Y}`) ?? hot, hot));
            return { end: addDays(hot, -n), why: `Must mature (${n} days) before highs exceed ${p.growTemp.max}°F (${md(hot)})` };
          }
        }
        const fall = fallStart.get(kind);
        const byFall = fall && { end: addDays(fall, -1), why: `Planting can carry on until the fall window opens (${md(fall)}): it grows through summer here without bolting` };
        const byGrowth = ge && { end: addDays(ge[0], -n), why: `Must mature (${n} days) before growth ends ${md(ge[0])} (${ge[1]})` };
        if (p.summerTolerant) return byFall || byGrowth || undefined;
        const lims = [byFall && { ...byFall, why: `Planting stops when the fall window opens (${md(fall!)})` }, byGrowth,
          { end: `${Y}-${SPRING_SOW_BY}`, why: `Spring planting ends ${md(`${Y}-${SPRING_SOW_BY}`)}: not marked as growing through summer without bolting` }]
          .filter((x): x is { end: string; why: string } => !!x);
        return lims.reduce((a, b) => (b.end < a.end ? b : a));
      };
      const warm = (d: Rolled, minSoil: number) => d.tmax7 >= SPRING_MIN_AIR && d.soil7 >= Math.max(SPRING_MIN_SOIL, minSoil);
      const warmWhy = (start: string | undefined) => `Waits for 7-day average highs of ${SPRING_MIN_AIR}°F and soil of ${SPRING_MIN_SOIL}°F${start ? ` (first met in the window on ${md(start)})` : ""}`;
      /**
       * Once the window has opened, what matters is whether conditions allow planting now: the 7-day averages around today
       * come from your station and soil probe for past days and from the forecast ahead. A cold spell moves the first date on.
       */
      const liveStart = (start: string | undefined, end: string | undefined, minSoil: number): { start?: string; wait?: string } => {
        if (!start || !end || start >= ctx.today || end < ctx.today || !at.has(ctx.today)) return { start };
        const now = days[at.get(ctx.today)!];
        if (warm(now, minSoil)) return { start };
        const next = find(ctx.today, end, (d) => warm(d, minSoil));
        const soilNeed = Math.max(SPRING_MIN_SOIL, minSoil), held: string[] = [];
        if (now.tmax7 < SPRING_MIN_AIR) held.push(`7-day average high is ${Math.round(now.tmax7)}°F (needs ${SPRING_MIN_AIR}°F)`);
        if (now.soil7 < soilNeed) held.push(`soil averages ${Math.round(now.soil7)}°F (needs ${soilNeed}°F)`);
        const resume = next ? `; ${next <= forecastEnd ? "the forecast warms enough by" : "typically warm enough again by"} ${md(next)}` : "";
        return { start: next ?? start, wait: `Wait: ${held.join("; ")}${resume}` };
      };
      if (p.directSow) {
        const first = find(from(addDays(lightLast50, off.direct)), `${Y}-${SPRING_START_BY}`, (d) => warm(d, p.germSoilTemp.min));
        const lim = first ? lastPlanting(first, nSow, "directSow") : undefined;
        const go = liveStart(first, lim?.end, p.germSoilTemp.min);
        add("directSow", "spring", Y, go.start, lim?.end, [frostWhy, ...fromWhy, warmWhy(first),
          `Soil reaches the ${p.germSoilTemp.min}°F germination minimum on ${first ? md(first) : "?"}`,
          go.wait ?? "", lim?.why ?? ""].filter(Boolean), go.wait ? { wait: go.wait } : {});
      }
      if (p.transplant) {
        const first = find(from(addDays(lightLast50, off.transplant)), `${Y}-${SPRING_START_BY}`, (d) => warm(d, p.germSoilTemp.min - 10));
        const lim = first ? lastPlanting(first, nTrans, "transplant") : undefined;
        const go = liveStart(first, lim?.end, p.germSoilTemp.min - 10);
        add("transplant", "spring", Y, go.start, lim?.end, [frostWhy.replace(String(Math.abs(off.direct)), String(Math.abs(off.transplant))), ...fromWhy, warmWhy(first),
          go.wait ?? "", lim?.why ?? ""].filter(Boolean), go.wait ? { wait: go.wait } : {});
      }
    }
  }

  // ---- Slots: which of a bed's plantings each window is; seed-starting windows follow their transplant windows ----
  const piece = (w: PlanWindow, start: string, end: string, season: PlanWindow["season"], slot: Slot, why?: string, first = true): PlanWindow => ({
    ...w, start, end, season, slot, marginal: diffDays(end, start) < 14,
    state: end < ctx.today ? "closed" : start > ctx.today ? "upcoming" : "open",
    ...(first ? {} : { wait: undefined, optimalStart: undefined }),
    reasons: why ? [...w.reasons, why] : w.reasons,
  });
  const planted = out.splice(0, out.length);
  for (const w of planted) {
    const b = slotBounds(ctx, w.year);
    if (w.season === "summer") { out.push({ ...w, slot: "2" }); continue; }
    if (w.season === "spring") {
      if (p.summerTolerant && b && w.end >= b.plantOut) {
        if (w.start < b.plantOut) out.push(piece(w, w.start, addDays(b.plantOut, -1), "spring", "1", `Slot 1 (spring) until ${md(addDays(b.plantOut, -1))}; from ${md(b.plantOut)} a planting is a summer (Slot 2) crop`));
        out.push(piece(w, maxD(w.start, b.plantOut), w.end, "summer", "2", `Summer (Slot 2) planting: it grows through summer here without bolting`, w.start >= b.plantOut));
      } else out.push({ ...w, slot: "1" });
      continue;
    }
    // Fall: overwintering crops planted after the full-size deadline only need to be established before winter (Slot 3b).
    const full = fullSize.get(`${w.kind}|${w.year}`), stops = growthStops.get(w.year);
    const ripe = addDays(w.end, daysToHarvest(p, w.kind === "directSow" ? "directSow" : "transplant", "fall"));
    if (!p.seasons.includes("winter") && stops && ripe > stops && addDays(w.start, daysToHarvest(p, w.kind === "directSow" ? "directSow" : "transplant", "fall")) > stops)
      out.push({ ...w, slot: "3b", reasons: [...w.reasons, "Can't mature before growth stops: it overwinters in the bed and is harvested next year"] });
    else if (p.seasons.includes("winter") && full && w.end > full) {
      if (w.start <= full) out.push(piece(w, w.start, full, "fall", "3a", `Planted by ${md(full)} it reaches full size for a fall harvest (Slot 3a)`));
      out.push(piece(w, maxD(w.start, addDays(full, 1)), w.end, "fall", "3b", `Planted after ${md(full)} it overwinters and finishes in early spring (Slot 3b)`, w.start > full));
    } else out.push({ ...w, slot: "3a" });
  }
  for (const t of out.filter((w) => w.kind === "transplant")) indoors(t);

  // ---- Harvest windows: from the planting windows + days to maturity + how long the plant keeps producing ----
  const H = p.harvestDays ? Math.round((p.harvestDays.min + p.harvestDays.max) / 2) : 0;
  const maturity = (w: PlanWindow) => daysToHarvest(p, w.kind === "directSow" ? "directSow" : "transplant", w.season);
  // Only plantings that can still happen: a closed window can't produce a harvest, and an open one starts today.
  const groups = new Map<string, PlanWindow[]>();
  for (const w of out) if ((w.kind === "directSow" || w.kind === "transplant") && w.state !== "closed") {
    const key = `${w.season}|${w.year}|${w.slot ?? ""}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(w);
  }
  for (const [key, ws] of groups) {
    const plantFrom = (w: PlanWindow) => maxD(w.start, ctx.today);
    const first = ws.reduce((m, w) => minD(m, addDays(plantFrom(w), maturity(w))), "9999-12-31");
    const lastPick = ws.reduce((m, w) => maxD(m, addDays(w.end, maturity(w) + H)), "0000-01-01");
    const lastFirst = ws.reduce((m, w) => maxD(m, addDays(w.end, maturity(w))), "0000-01-01");
    const [season, year, slot] = key.split("|");
    const cap = caps.get(`${season}|${year}`);
    // Overwintered plantings keep the bed into spring: picks resume as growth restarts and run to about the end of April.
    const springEnd = `${+year + 1}-04-30`, overwinter = slot === "3b" && lastPick < springEnd;
    const end = cap && lastPick > cap ? cap : overwinter ? springEnd : lastPick;
    if (end < first) continue;
    const lo = Math.min(...ws.map(maturity)), hi = Math.max(...ws.map(maturity));
    const src = { researched: "from published growing guides", estimate: "a rough estimate", llm: "an AI estimate", user: "your value" }[p.harvestSource ?? "estimate"];
    const earliestPlant = ws.map(plantFrom).sort()[0], latestPlant = ws.map((w) => w.end).sort().slice(-1)[0];
    out.push({
      kind: "harvest", season: season as PlanWindow["season"], year: +year, start: first, end, marginal: false, ...(slot ? { slot: slot as Slot } : {}),
      state: end < ctx.today ? "closed" : first > ctx.today ? "upcoming" : "open",
      reasons: [
        `First picks ${lo === hi ? lo : `${lo}–${hi}`} days after planting (days to maturity${season === "fall" ? ", adjusted for slower fall growth" : ""})`,
        H ? `Each planting keeps producing about ${H >= 14 ? `${Math.round(H / 7)} weeks` : `${H} days`} (${src})` : "Harvest length isn't known for this plant, so only the first-pick dates are shown",
        `Planting ${earliestPlant === latestPlant ? `on ${md(earliestPlant)}` : `at the start of the window (${md(earliestPlant)})`} → first picks ${md(first)}${earliestPlant === latestPlant ? "" : `; planting at the end (${md(latestPlant)}) → first picks ${md(lastFirst)}`}`,
        ...(overwinter ? [`Overwintered: little growth through winter, then picks until about ${md(springEnd)}`] : []),
        ...(cap && cap === end ? [`Harvest ends ${md(cap)}: ${season === "spring" ? `highs pass ${p.growTemp.max}°F and the crop bolts or turns bitter` : "the growing season ends"}`] : []),
      ],
    });
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

/**
 * How much of a bed's year one planting takes up. A slot counts as taken when the planting holds the bed for more than half of it;
 * a crop is long-season when even its shortest-held planting takes two or more slots.
 */
export type BedTime = {
  /** Slots taken, in order: "1", "2", "3", and "next1" for next year's spring slot. */
  slots: string[];
  label: string;
  from: string;
  to: string;
  long: boolean;
  why: string;
};
const SLOT_LABELS: Record<string, string> = { "1": "Slot 1", "2": "Slot 2", "3": "Slot 3", next1: "next year's Slot 1" };
export function slotsLabel(slots: string[]): string {
  if (!slots.length) return "";
  if (slots.length === 1) return SLOT_LABELS[slots[0]];
  const [a, b] = [slots[0], slots[slots.length - 1]];
  return b === "next1" ? `${SLOT_LABELS[a]} through next year's Slot 1` : `Slots ${a}–${b}`;
}
/** Days a planting is in the bed beyond first picks when the harvest length isn't known. */
const BED_HARVEST_DEFAULT = 14;
/** Overwintered plantings are counted in the bed until about mid-April. */
const OVERWINTER_UNTIL = "-04-15";
const NEXT_SPRING_DAYS = 21;
export type SlotPeriod = { id: string; from: string; to: string };
/**
 * The slots a stay in the bed from `from` to `to` takes up: those it holds for more than half their length. A slot
 * that opens a planting season (Slot 1) is taken as soon as something planted before it stays three weeks into it.
 * Slots in between are taken too (a crop in the bed from spring to fall holds summer as well). `own` is always
 * included; without it, a stay that takes no slot by these rules gets the one it overlaps most.
 */
export function takenSlots(from: string, to: string, periods: SlotPeriod[], own?: string): string[] {
  const overlap = (q: SlotPeriod) => Math.max(0, diffDays(minD(to, q.to), maxD(from, q.from)));
  const opensSeason = (q: SlotPeriod) => q.id === "1" || q.id === "next1";
  const taken = (q: SlotPeriod) => (opensSeason(q) && from < q.from ? overlap(q) >= NEXT_SPRING_DAYS : overlap(q) > diffDays(q.to, q.from) / 2);
  const order = periods.map((q) => q.id);
  let ids = periods.filter(taken).map((q) => order.indexOf(q.id));
  if (own !== undefined) ids.push(order.indexOf(own));
  if (!ids.length) {
    const best = periods.reduce((m, q) => (overlap(q) > overlap(m) ? q : m));
    if (!overlap(best)) return [];
    ids = [order.indexOf(best.id)];
  }
  return order.slice(Math.min(...ids), Math.max(...ids) + 1);
}

export function bedTime(p: ResolvedProfile, windows: PlanWindow[], ctx: PlanContext): BedTime | undefined {
  const plantings = windows.filter((w) => (w.kind === "directSow" || w.kind === "transplant") && w.state !== "closed");
  const shortest = p.harvestDays?.min ?? BED_HARVEST_DEFAULT;
  const options: BedTime[] = [];
  const overwinters = (w: PlanWindow) => w.slot === "3b" || (w.season === "summer" && p.frostTolerance !== "tender" && p.daysToMaturity.max > 150);
  // Planting early in a spring window, or late in a fall one, ties up the fewest slots: try both ends of every window.
  for (const w of plantings) for (const from of [w.start, w.end]) {
    const b = slotBounds(ctx, w.year);
    if (!b) continue;
    const nb = slotBounds(ctx, w.year + 1);
    const nextOpen = nb?.open ?? addDays(b.open, 365), nextHandoff = nb?.handoff12 ?? addDays(b.handoff12, 365);
    let to = addDays(from, daysToHarvest(p, w.kind === "directSow" ? "directSow" : "transplant", w.season) + shortest);
    if (overwinters(w)) to = maxD(to, `${w.year + 1}${OVERWINTER_UNTIL}`);   // in the bed until spring picking ends
    const periods: SlotPeriod[] = [{ id: "1", from: b.open, to: b.handoff12 }, { id: "2", from: b.handoff12, to: b.handoff23 }, { id: "3", from: b.handoff23, to: b.growthEnd }, { id: "next1", from: nextOpen, to: nextHandoff }];
    const slots = takenSlots(from, to, periods, w.slot === "2" ? "2" : w.slot === "1" ? "1" : "3");
    const label = slotsLabel(slots);
    options.push({ slots, label, from, to, long: slots.length > 1,
      why: `Planted ${md(from)}, it holds the bed until about ${md(to)} (first picks plus ${shortest} days of harvest), so it takes up ${label}` });
  }
  if (!options.length) return undefined;
  // The planting that ties up the fewest slots; overwintered (3b) sowings only when there is nothing else.
  return options.sort((a, b) => a.slots.length - b.slots.length || (a.slots.includes("next1") ? 1 : 0) - (b.slots.includes("next1") ? 1 : 0) || (a.from < b.from ? -1 : 1))[0];
}

export type NextAction = { kind: Kind; window: PlanWindow };
/** For each action kind: the open window, else the soonest upcoming one. */
export function nextActions(ws: PlanWindow[]): NextAction[] {
  const out: NextAction[] = [];
  for (const kind of ACTION_KINDS) {
    const c = ws.filter((w) => w.kind === kind && w.state !== "closed");
    const w = c.find((x) => x.state === "open") ?? c[0];
    if (w) out.push({ kind, window: w });
  }
  return out;
}

/** Choices for how far ahead the planting calendar looks. */
export const TIMEFRAMES = [{ months: 3, label: "Next 3 months" }, { months: 6, label: "Next 6 months" }, { months: 12, label: "Next 12 months" }] as const;
export type TimeframeMonths = (typeof TIMEFRAMES)[number]["months"];
export const timeframeEnd = (today: string, months: number) => addMonths(today, months);

/** A window is in the timeframe if any part of it falls between `from` and `to`. */
export const overlaps = (w: { start: string; end: string }, from: string, to: string) => w.end >= from && w.start <= to;

/**
 * A seed belongs to a timeframe when something needs doing in it: its start-indoors, transplant or direct-sow
 * window overlaps it (a harvest window alone doesn't count, since that depends on planting first).
 */
export const plantsInTimeframe = (windows: PlanWindow[], from: string, to: string) =>
  windows.some((w) => (w.kind === "startIndoors" || w.kind === "transplant" || w.kind === "directSow") && w.state !== "closed" && overlaps(w, from, to));
