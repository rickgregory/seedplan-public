import type { Normal } from "./climate";
import { addDays, dayIndex } from "./dates";
import type { DailyWeather } from "./openmeteo";

export type RefinedDay = {
  date: string;
  tmin: number; tmax: number; soil: number | null;
  /** 1σ uncertainty on tmin (°F): small near-term, approaching climatological spread. */
  tminSd: number;
  lead: number;
  source: "forecast" | "blend" | "climate";
};

export type Bias = {
  tmin: number; tmax: number; soil: number | null; days: number;
  /** What the forecast was corrected toward: your own weather station, or the ERA5 history. */
  source?: "station" | "era5";
};

/** Soil temperature from your own buried probe. It outranks every modelled or historical value. */
export type MeasuredSoil = {
  /** Latest reading, and the mean of the last 24 h (comparable with a daily model value). Null when the sensor has gone quiet. */
  latest: number | null; mean24h: number | null;
  /** Daily means by date. */
  days: Record<string, number>;
};

/** How long a measured-vs-forecast difference is carried at full strength, then how fast it fades. */
const SOIL_HOLD_DAYS = 7;
const SOIL_FADE_DAYS = 10;

/**
 * Replace today's soil with the measurement and move the days after it by the same difference, so the forecast
 * only supplies the trend. The correction is held through day 7, then fades toward the outlook.
 */
export function anchorSoil(days: RefinedDay[], measured: number): RefinedDay[] {
  const base = days[0]?.soil ?? null, offset = base === null ? 0 : measured - base;
  return days.map((d) => d.lead === 0 ? { ...d, soil: measured }
    : d.soil === null ? d
    : { ...d, soil: d.soil + offset * (d.lead <= SOIL_HOLD_DAYS ? 1 : Math.exp(-(d.lead - SOIL_HOLD_DAYS) / SOIL_FADE_DAYS)) });
}

/** Complete station days needed before the forecast is corrected to your yard instead of to ERA5. */
export const MIN_STATION_DAYS = 7;

const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const clamp = (x: number, lim: number) => Math.max(-lim, Math.min(lim, x));

/**
 * The forecast model and ERA5 (the source of our climate normals and frost thresholds) differ systematically
 * by grid cell/elevation. Measure that offset where both exist (recent past) so forecasts can be mapped into ERA5's frame.
 */
export function estimateBias(modelPast: DailyWeather[], era5Recent: DailyWeather[], minPairs = 5): Bias {
  const ref = new Map(era5Recent.map((d) => [d.date, d]));
  const pairs = modelPast.filter((d) => ref.has(d.date)).map((d) => ({ m: d, r: ref.get(d.date)! }));
  if (pairs.length < minPairs) return { tmin: 0, tmax: 0, soil: null, days: pairs.length };
  const soilPairs = pairs.filter((p) => p.m.soil !== null && p.r.soil !== null);
  return {
    tmin: clamp(mean(pairs.map((p) => p.r.tmin - p.m.tmin)), 5),
    tmax: clamp(mean(pairs.map((p) => p.r.tmax - p.m.tmax)), 5),
    soil: soilPairs.length >= 5 ? clamp(mean(soilPairs.map((p) => (p.r.soil as number) - (p.m.soil as number))), 6) : null,
    days: pairs.length,
  };
}

/** Mean departure of recent observed/analysis days (already bias-corrected) from the normals. */
export function recentAnomaly(recent: DailyWeather[], normals: Normal[], bias: Bias, days = 14) {
  const last = recent.slice(-days);
  if (!last.length) return { tmin: 0, tmax: 0, soil: 0 };
  const dev = (f: (d: DailyWeather, n: Normal) => number | null) =>
    mean(last.map((d) => f(d, normals[dayIndex(d.date)])).filter((x): x is number => x !== null));
  return {
    tmin: dev((d, n) => d.tmin + bias.tmin - n.tmin),
    tmax: dev((d, n) => d.tmax + bias.tmax - n.tmax),
    soil: dev((d, n) => (d.soil !== null && n.soil !== null ? d.soil + (bias.soil ?? 0) - n.soil : null)),
  };
}

const FORECAST_TRUST_DAYS = 7;  // full weight on the model through day 7
const FORECAST_HORIZON = 16;
const ANOMALY_DECAY_DAYS = 10;  // persistence of a warm/cold spell into the future

/**
 * Daily expected tmin/tmax/soil for `horizon` days starting at `today`, in ERA5's frame:
 * model forecast (bias-corrected) early, fading into climatology shifted by a decaying recent anomaly.
 */
export function refine(opts: {
  today: string; normals: Normal[]; forecast: DailyWeather[]; past: DailyWeather[]; era5Recent: DailyWeather[]; horizon?: number;
  /** Complete daily readings from the user's own station (yard-level truth); preferred over ERA5 once there are enough days. */
  observed?: DailyWeather[];
  /** Soil temperature measured now by your probe (24 h mean). Needs no minimum history. */
  measuredSoil?: number | null;
}): { days: RefinedDay[]; bias: Bias; anomaly: { tmin: number; tmax: number; soil: number };
  /** The same days before any correction to your soil probe. */
  unanchored: RefinedDay[] } {
  const { today, normals, forecast, past, era5Recent, horizon = 365, observed } = opts;
  const era5Bias = estimateBias(past, era5Recent);
  const stationBias = observed?.length ? estimateBias(past, observed, MIN_STATION_DAYS) : null;
  const bias: Bias = stationBias && stationBias.days >= MIN_STATION_DAYS
    ? { ...stationBias, soil: stationBias.soil ?? era5Bias.soil, source: "station" }
    : { ...era5Bias, source: "era5" };
  const anomaly = recentAnomaly(past, normals, bias);
  const fByDate = new Map(forecast.map((d) => [d.date, d]));
  const days: RefinedDay[] = [];
  for (let lead = 0; lead < horizon; lead++) {
    const date = addDays(today, lead), n = normals[dayIndex(date)];
    const decay = Math.exp(-lead / ANOMALY_DECAY_DAYS);
    const clim = { tmin: n.tmin + anomaly.tmin * decay, tmax: n.tmax + anomaly.tmax * decay, soil: n.soil === null ? null : n.soil + anomaly.soil * decay };
    const f = fByDate.get(date);
    let w = 0;
    if (f && lead < FORECAST_HORIZON) w = lead <= FORECAST_TRUST_DAYS ? 1 : 1 - ((lead - FORECAST_TRUST_DAYS) / (FORECAST_HORIZON - FORECAST_TRUST_DAYS)) * 0.8;
    const mix = (fv: number | null, cv: number | null, b: number) =>
      cv === null ? (fv === null ? null : fv + b) : fv === null || w === 0 ? cv : w * (fv + b) + (1 - w) * cv;
    // sd grows from ~2°F at lead 0 toward the climatological spread
    const sdMax = Math.max(n.tminSd, 4), skill = Math.min(1, lead / FORECAST_HORIZON);
    days.push({
      date, lead,
      tmin: mix(f?.tmin ?? null, clim.tmin, bias.tmin)!,
      tmax: mix(f?.tmax ?? null, clim.tmax, bias.tmax)!,
      soil: mix(f?.soil ?? null, clim.soil, bias.soil ?? 0),
      tminSd: 2 + (sdMax - 2) * skill,
      source: w === 1 ? "forecast" : w > 0 ? "blend" : "climate",
    });
  }
  return { days: opts.measuredSoil == null ? days : anchorSoil(days, opts.measuredSoil), bias, anomaly, unanchored: days };
}
