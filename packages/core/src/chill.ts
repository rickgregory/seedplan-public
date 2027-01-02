import { dateFromIndex, dayIndex } from "./dates";

export type HourTemp = { /** Local "YYYY-MM-DDTHH". */ hour: string; temp: number };

/** An hour counts as a chill hour from 32°F to 45°F, the definition behind most chill figures on plant labels. */
export const CHILL_MIN_F = 32, CHILL_MAX_F = 45;
/** Hours a day needs before it is taken as recorded. */
export const CHILL_DAY_HOURS = 20;
/** The season runs Oct 1 to Mar 31: 182 days, with Feb 29 counted into Feb 28. */
const START_IDX = dayIndex("2001-10-01"), SEASON_DAYS = 182;

export const isChill = (tempF: number) => tempF >= CHILL_MIN_F && tempF <= CHILL_MAX_F;

/** The chill season a date falls in or, from April to September, the one that ended last. */
export function chillSeason(today: string): { start: string; end: string } {
  const year = +today.slice(0, 4) - (today.slice(5) >= "10-01" ? 0 : 1);
  return { start: `${year}-10-01`, end: `${year + 1}-03-31` };
}

const slotOf = (date: string) => (dayIndex(date) - START_IDX + 365) % 365;

/** Chill hours and recorded hours for each day of one season. */
function tally(hours: HourTemp[], season: { start: string; end: string }) {
  const chill = Array<number>(SEASON_DAYS).fill(0), known = Array<number>(SEASON_DAYS).fill(0);
  for (const h of hours) {
    const date = h.hour.slice(0, 10);
    if (date < season.start || date > season.end) continue;
    const s = slotOf(date);
    known[s]++;
    if (isChill(h.temp)) chill[s]++;
  }
  return { chill, known };
}
const running = (a: number[]) => { let c = 0; return a.map((x) => (c += x)); };
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };

/** Running totals at the end of a day. */
export type ChillDay = {
  date: string;
  /** This season's total; null for days not yet recorded. */
  total: number | null;
  /** Median, lowest and highest of the past seasons. */
  typical: number; low: number; high: number;
};
export type ChillSummary = {
  season: { start: string; end: string };
  /** Last day counted (always a whole day before today); null when there is none yet. */
  through: string | null;
  total: number;
  /** The same days from weather history alone, which is what the typical figures are made of. */
  modelTotal: number;
  /** Hours up to `through` that came from your own station. */
  stationHours: number;
  /** Days up to `through` without enough recorded hours, so the total may be low. */
  missingDays: number;
  pastSeasons: number;
  days: ChillDay[];
};

/** `past` holds one list of hours per earlier season. Your station's hours replace the model's for the same hour. */
export function chillSummary(o: { today: string; past: HourTemp[][]; model: HourTemp[]; station?: HourTemp[] }): ChillSummary {
  const season = chillSeason(o.today), startYear = +season.start.slice(0, 4);
  const before = (h: HourTemp) => h.hour.slice(0, 10) < o.today && h.hour.slice(0, 10) >= season.start && h.hour.slice(0, 10) <= season.end;
  const model = new Map(o.model.filter(before).map((h) => [h.hour, h])), station = (o.station ?? []).filter(before);
  const merged = new Map(model);
  for (const h of station) merged.set(h.hour, h);

  const now = tally([...merged.values()], season), base = tally([...model.values()], season);
  const last = now.known.reduce((at, n, i) => (n >= CHILL_DAY_HOURS ? i : at), -1);
  const totals = running(now.chill), modelTotals = running(base.chill);

  const pasts = o.past.map((hours) => {
    const first = hours[0]?.hour.slice(0, 10);
    return first ? tally(hours, chillSeason(first)) : null;
  }).filter((t): t is NonNullable<typeof t> => !!t && t.known.every((n) => n >= CHILL_DAY_HOURS)).map((t) => running(t.chill));
  if (!pasts.length) throw new Error("Need at least one full past season of hourly temperatures for chill hours");

  const dateOf = (slot: number) => { const idx = (START_IDX + slot) % 365; return dateFromIndex(idx >= START_IDX ? startYear : startYear + 1, idx); };
  const through = last < 0 ? null : dateOf(last);
  return {
    season, through,
    total: last < 0 ? 0 : totals[last], modelTotal: last < 0 ? 0 : modelTotals[last],
    stationHours: through ? station.filter((h) => h.hour.slice(0, 10) <= through).length : 0,
    missingDays: now.known.slice(0, last + 1).filter((n) => n < CHILL_DAY_HOURS).length,
    pastSeasons: pasts.length,
    days: Array.from({ length: SEASON_DAYS }, (_, i) => {
      const at = pasts.map((p) => p[i]);
      return { date: dateOf(i), total: i <= last ? totals[i] : null, typical: median(at), low: Math.min(...at), high: Math.max(...at) };
    }),
  };
}
