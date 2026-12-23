import { addDays, addMonths } from "./dates";
import type { CurrentConditions } from "./openmeteo";
import { FORECAST_DAYS, SPRING_MIN_SOIL, TENDER_LOW, overlaps, type PlanContext, type PlanDay, type PlanWindow } from "./planner";
import type { ResolvedProfile } from "./schemas";

const SOW_CHECK_DAYS = 10;  // how much of the forecast, from the first sowing date, a direct-sow check looks at
const HARD_FREEZE = 28;

export type StartSeed = {
  seedId: number; plant: string; variety: string;
  method: "indoors" | "direct";
  /** The part of the sowing window that falls within the coming month. */
  from: string; to: string;
  /** The whole window closes on this date (may be later than `to`). */
  closes: string;
  marginal: boolean;
  /** Indoor starts: when the seedlings can go outside. */
  plantOut?: { start: string; end: string };
  /** Direct sowing: how the forecast looks for it. Indoor starts assume ideal warmth and light, so have none. */
  weather?: { caution: boolean; note: string };
};
export type PlantOut = {
  seedId: number; plant: string; variety: string;
  /** The part of the transplant window that falls within the coming month. */
  from: string; to: string; closes: string;
  marginal: boolean;
  weather: { caution: boolean; note: string };
};
export type PlanNews = {
  from: string; until: string;
  items: StartSeed[];
  /** Seedlings that can go outside within the coming month, assuming you have raised them. */
  transplants: PlantOut[];
  /** First start after the coming month, for when there's nothing to do yet. */
  next?: { seedId: number; plant: string; variety: string; method: StartSeed["method"]; date: string };
  conditions: { now: { temp: number; soil: number | null; soilMeasured: boolean } | null; low: number; high: number; soil: number; days: number };
};

export type NewsEntry = { seedId: number; plant: string; variety: string; profile: ResolvedProfile; windows: PlanWindow[];
  /** No seed left: nothing to sow, though seedlings may still be waiting to go out. */
  empty?: boolean;
};

const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
const deg = (n: number) => `${Math.round(n)}°F`;

function sowingWeather(p: ResolvedProfile, season: PlanWindow["season"], from: string, forecast: PlanDay[]): StartSeed["weather"] {
  const days = forecast.filter((d) => d.date >= from).slice(0, SOW_CHECK_DAYS);
  if (!days.length) return { caution: false, note: "Beyond the forecast: timing rests on typical weather, so check again closer to the date" };
  const soil = mean(days.map((d) => d.soil)), low = Math.min(...days.map((d) => d.tmin));
  const problems: string[] = [];
  const spring = season === "spring" && p.frostTolerance !== "tender" && SPRING_MIN_SOIL > p.germSoilTemp.min;
  if (soil < p.germSoilTemp.min) problems.push(`soil is below the ${p.germSoilTemp.min}°F needed to germinate`);
  else if (spring && soil < SPRING_MIN_SOIL) problems.push(`soil is below the ${SPRING_MIN_SOIL}°F spring planting minimum`);
  if (soil > p.germSoilTemp.max) problems.push(`soil is above the ${p.germSoilTemp.max}°F germination limit`);
  if (p.frostTolerance === "tender" && low < TENDER_LOW) problems.push("frost risk for tender seedlings");
  if (p.frostTolerance === "half-hardy" && low <= HARD_FREEZE) problems.push("hard freeze forecast");
  return {
    caution: problems.length > 0,
    note: `Forecast soil ${deg(soil)}, lows to ${deg(low)}${problems.length ? ` — ${problems.join("; ")}` : ""}`,
  };
}

function plantOutWeather(p: ResolvedProfile, w: PlanWindow, from: string, forecast: PlanDay[]): PlantOut["weather"] {
  if (w.wait) return { caution: true, note: w.wait };
  const days = forecast.filter((d) => d.date >= from).slice(0, SOW_CHECK_DAYS);
  if (!days.length) return { caution: false, note: "Beyond the forecast: timing rests on typical weather, so check again closer to the date" };
  const soil = mean(days.map((d) => d.soil)), low = Math.min(...days.map((d) => d.tmin));
  const spring = w.season === "spring" && p.frostTolerance !== "tender";
  const minSoil = Math.max(p.germSoilTemp.min - 10, spring ? SPRING_MIN_SOIL : 0);
  const problems: string[] = [];
  if (soil < minSoil) problems.push(`soil is below the ${minSoil}°F needed to plant out`);
  if (p.frostTolerance === "tender" && low < TENDER_LOW) problems.push("frost risk for tender seedlings");
  if (p.frostTolerance === "half-hardy" && low <= HARD_FREEZE) problems.push("hard freeze forecast");
  return {
    caution: problems.length > 0,
    note: `Forecast soil ${deg(soil)}, lows to ${deg(low)}${problems.length ? ` — ${problems.join("; ")}` : ""}`,
  };
}

/** Seeds to start (indoors or straight into the ground) within the month beginning today. */
export function startNews(entries: NewsEntry[], ctx: PlanContext, current?: CurrentConditions & { soilMeasured?: boolean }): PlanNews {
  const from = ctx.today, until = addMonths(from, 1);
  const forecast = ctx.series.filter((d) => d.date >= from && d.date < addDays(from, FORECAST_DAYS));
  const items: StartSeed[] = [], transplants: PlantOut[] = [];
  let next: PlanNews["next"];

  for (const e of entries) {
    for (const w of e.windows) {
      if (w.kind === "transplant" && w.state !== "closed" && overlaps(w, from, until)) {
        const start = w.start > from ? w.start : from;
        transplants.push({
          seedId: e.seedId, plant: e.plant, variety: e.variety, from: start, to: w.end < until ? w.end : until,
          closes: w.end, marginal: w.marginal, weather: plantOutWeather(e.profile, w, start, forecast),
        });
      }
      if (e.empty) continue; // can't sow an empty packet
      if ((w.kind !== "startIndoors" && w.kind !== "directSow") || w.state === "closed") continue;
      const method = w.kind === "startIndoors" ? "indoors" : "direct";
      const id = { seedId: e.seedId, plant: e.plant, variety: e.variety, method } as const;
      if (!overlaps(w, from, until)) {
        if (w.start > until && (!next || w.start < next.date)) next = { ...id, date: w.start };
        continue;
      }
      const start = w.start > from ? w.start : from;
      const out = method === "indoors" ? e.windows.find((t) => t.kind === "transplant" && t.season === w.season && t.year === w.year && t.slot === w.slot) : undefined;
      items.push({
        ...id, from: start, to: w.end < until ? w.end : until, closes: w.end, marginal: w.marginal,
        ...(out ? { plantOut: { start: out.start, end: out.end } } : {}),
        ...(method === "direct" ? { weather: sowingWeather(e.profile, w.season, start, forecast) } : {}),
      });
    }
  }
  const order = (a: PlantOut | StartSeed, b: PlantOut | StartSeed) => a.from.localeCompare(b.from) || a.closes.localeCompare(b.closes) || a.plant.localeCompare(b.plant);
  items.sort(order);
  transplants.sort(order);

  return {
    from, until, items, transplants, ...(next ? { next } : {}),
    conditions: {
      now: current ? { temp: current.temp, soil: current.soil, soilMeasured: !!current.soilMeasured } : null,
      low: Math.min(...forecast.map((d) => d.tmin)), high: Math.max(...forecast.map((d) => d.tmax)),
      soil: mean(forecast.map((d) => d.soil)), days: forecast.length,
    },
  };
}
