import { addDays, circDist, dateFromIndex, dayIndex, diffDays } from "./dates";
import type { DailyWeather } from "./openmeteo";

export type Normal = { idx: number; tmin: number; tmax: number; soil: number | null; tminSd: number; tmaxSd: number; soilSd: number | null };

const WINDOW = 7;
const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };

/** Per-day-of-year normals (non-leap index 0..364), each pooled over all years within ±7 days. */
export function computeNormals(history: DailyWeather[]): Normal[] {
  const buckets: DailyWeather[][] = Array.from({ length: 365 }, () => []);
  const idxs = history.map((d) => dayIndex(d.date));
  for (let i = 0; i < 365; i++) {
    for (let k = 0; k < history.length; k++) if (circDist(idxs[k], i) <= WINDOW) buckets[i].push(history[k]);
  }
  return buckets.map((b, idx) => {
    if (!b.length) throw new Error("Not enough history to compute normals");
    const tmin = b.map((d) => d.tmin), tmax = b.map((d) => d.tmax), soil = b.filter((d) => d.soil !== null).map((d) => d.soil as number);
    return {
      idx, tmin: mean(tmin), tmax: mean(tmax), tminSd: sd(tmin), tmaxSd: sd(tmax),
      soil: soil.length ? mean(soil) : null, soilSd: soil.length ? sd(soil) : null,
    };
  });
}

export type DatePct = { p10: string; p50: string; p90: string };
export type FrostStats = {
  thresholdF: number;
  years: number;
  /** Last spring day at/below threshold: p10 = earliest 10% of years, p90 = 90% of years had their last frost by this date. */
  lastSpring: DatePct;
  /** First fall day at/below threshold: p10 = earliest 10% of years, p90 = latest. */
  firstFall: DatePct;
  /** Average frost-free days between the median last spring and median first fall frost. */
  frostFreeDays: number;
  /** Set when the median came from the user's own observed date rather than the weather history. */
  overridden?: { lastSpring?: boolean; firstFall?: boolean };
};

/** Observed median dates as "MM-DD". */
export type FrostOverride = { lastSpring?: string; firstFall?: string };

export const isMonthDay = (s: string) => {
  const m = s.match(/^(\d{2})-(\d{2})$/);
  return !!m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][+m[1] - 1];
};

/**
 * Replace the median last-spring / first-fall dates with the gardener's own observations.
 * The year-to-year spread (p10/p90 distance from the median) is kept from the history.
 */
export function applyFrostOverride(stats: FrostStats, o?: FrostOverride): FrostStats {
  if (!o || (!o.lastSpring && !o.firstFall)) return stats;
  const shift = (pct: DatePct, md: string): DatePct => {
    const delta = diffDays(`2001-${md}`, pct.p50);
    return { p10: addDays(pct.p10, delta), p50: `2001-${md}`, p90: addDays(pct.p90, delta) };
  };
  const lastSpring = o.lastSpring ? shift(stats.lastSpring, o.lastSpring) : stats.lastSpring;
  const firstFall = o.firstFall ? shift(stats.firstFall, o.firstFall) : stats.firstFall;
  return {
    ...stats, lastSpring, firstFall,
    frostFreeDays: diffDays(firstFall.p50, lastSpring.p50),
    overridden: { lastSpring: !!o.lastSpring, firstFall: !!o.firstFall },
  };
}

function pct(sorted: number[], p: number): number {
  const pos = (sorted.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
}
const SUMMER = 181; // Jul 1 index

export function computeFrost(history: DailyWeather[], thresholdF: number): FrostStats {
  const byYear = new Map<number, DailyWeather[]>();
  for (const d of history) { const y = +d.date.slice(0, 4); (byYear.get(y) ?? byYear.set(y, []).get(y)!).push(d); }
  const spring: number[] = [], fall: number[] = [];
  for (const [, days] of byYear) {
    if (days.length < 350) continue; // skip partial years
    const frosty = days.filter((d) => d.tmin <= thresholdF).map((d) => dayIndex(d.date));
    const s = frosty.filter((i) => i < SUMMER), f = frosty.filter((i) => i >= SUMMER);
    spring.push(s.length ? Math.max(...s) : 0); // 0 = no spring frost that year
    fall.push(f.length ? Math.min(...f) : 364);  // 364 = no fall frost that year
  }
  if (!spring.length) throw new Error("Need at least one full year of history for frost dates");
  spring.sort((a, b) => a - b); fall.sort((a, b) => a - b);
  const Y = 2001; // arbitrary non-leap year, only used to render month-day
  const dp = (a: number[]): DatePct => ({ p10: dateFromIndex(Y, pct(a, 0.1)), p50: dateFromIndex(Y, pct(a, 0.5)), p90: dateFromIndex(Y, pct(a, 0.9)) });
  return { thresholdF, years: spring.length, lastSpring: dp(spring), firstFall: dp(fall), frostFreeDays: pct(fall, 0.5) - pct(spring, 0.5) };
}

/** Cumulative growing degree days (base 50°F) by day index, from the normals. */
export function gddCurve(normals: Normal[], base = 50): number[] {
  let c = 0;
  return normals.map((n) => (c += Math.max(0, (n.tmin + n.tmax) / 2 - base)));
}

export type MonthlySummary = { month: number; tminAvg: number; tmaxAvg: number; soilAvg: number | null };
export function monthlySummary(normals: Normal[]): MonthlySummary[] {
  const MD = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let start = 0;
  return MD.map((len, m) => {
    const sl = normals.slice(start, start + len); start += len;
    const soil = sl.filter((n) => n.soil !== null).map((n) => n.soil as number);
    return { month: m + 1, tminAvg: mean(sl.map((n) => n.tmin)), tmaxAvg: mean(sl.map((n) => n.tmax)), soilAvg: soil.length ? mean(soil) : null };
  });
}
