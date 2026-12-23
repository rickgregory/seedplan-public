import type { Normal } from "./climate";
import { dateFromIndex, dayIndex, daylightHours } from "./dates";
import type { DailyLight, DailyWeather } from "./openmeteo";

export type WeekValues = { tmax: number | null; tmin: number | null; tmean: number | null; soil: number | null; dli: number | null };
export type WeekRow = {
  /** 1..52. Weeks count from Jan 1; the last one also takes Dec 31. */
  week: number; start: string; end: string;
  /** Hours from sunrise to sunset, and from morning to evening civil twilight. */
  daylight: number; photoperiod: number;
  typical: WeekValues;
  /** This year's average; a value is null until enough of the week has been recorded. */
  actual: WeekValues;
  /** This year's DLI as your own light sensor measured it; null until enough of the week has been recorded. */
  stationDli: number | null;
};

/** Days of a week needed before this year's average is shown. */
export const MIN_WEEK_DAYS = 5;
export const weekOf = (date: string) => Math.min(Math.floor(dayIndex(date) / 7), 51);

const avg = (a: (number | null)[], min = 1) => {
  const xs = a.filter((x): x is number => x !== null);
  return xs.length >= min ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
};

export function weeklyAverages(o: {
  year: number; lat: number; normals: Normal[]; pastLight: DailyLight[]; thisYear: DailyWeather[]; thisLight: DailyLight[]; stationLight?: DailyLight[];
}): WeekRow[] {
  return Array.from({ length: 52 }, (_, i) => {
    const from = i * 7, to = i === 51 ? 364 : from + 6;
    const idxs = Array.from({ length: to - from + 1 }, (_, k) => from + k);
    const dates = idxs.map((k) => dateFromIndex(o.year, k));
    const inWeek = (d: { date: string }) => weekOf(d.date) === i;
    const normals = idxs.map((k) => o.normals[k]), days = o.thisYear.filter((d) => d.date.startsWith(`${o.year}-`) && inWeek(d));
    const typical: WeekValues = {
      tmax: avg(normals.map((n) => n.tmax)), tmin: avg(normals.map((n) => n.tmin)), tmean: avg(normals.map((n) => (n.tmin + n.tmax) / 2)),
      soil: avg(normals.map((n) => n.soil)), dli: avg(o.pastLight.filter(inWeek).map((d) => d.dli)),
    };
    const actual: WeekValues = {
      tmax: avg(days.map((d) => d.tmax), MIN_WEEK_DAYS), tmin: avg(days.map((d) => d.tmin), MIN_WEEK_DAYS),
      tmean: avg(days.map((d) => (d.tmin + d.tmax) / 2), MIN_WEEK_DAYS), soil: avg(days.map((d) => d.soil), MIN_WEEK_DAYS),
      dli: avg(o.thisLight.filter((d) => d.date.startsWith(`${o.year}-`) && inWeek(d)).map((d) => d.dli), MIN_WEEK_DAYS),
    };
    return {
      week: i + 1, start: dates[0], end: dates[dates.length - 1],
      daylight: avg(dates.map((d) => daylightHours(o.lat, d)))!, photoperiod: avg(dates.map((d) => daylightHours(o.lat, d, -6)))!,
      typical, actual,
      stationDli: avg((o.stationLight ?? []).filter((d) => d.date.startsWith(`${o.year}-`) && inWeek(d)).map((d) => d.dli), MIN_WEEK_DAYS),
    };
  });
}
