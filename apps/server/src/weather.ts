import fs from "node:fs";
import path from "node:path";
import {
  addDays, applyFrostOverride, archiveUrl, parseEvap, recentEvapUrl, recentEvapWeek, summerEvapUrl, typicalEvapWeek, type Evaporation, isMonthDay, type FrostOverride, type MeasuredSoil, buildSeries, type PlanContext, computeFrost, computeNormals, forecastUrl, gddCurve, radiationUrl, parseLight, weeklyAverages, monthlySummary, parseArchive, parseForecast, refine,
  type DailyLight, type DailyWeather, type ForecastBundle, type Normal, type PlantOutRule, nightsFromHourly,
  chillSeason, chillSummary, hourlyAirUrl, parseHourlyAir, type ChillSummary, type HourTemp,
  maggotSpring, typicalDegreeDays, parsePlaces, placesUrl,
} from "@seedplan/core";
import { DATA_DIR, type Db } from "./db";

export type Location = {
  name: string; zip?: string; lat: number; lon: number; timezone: string;
  /** Optional observed median dates ("MM-DD") that replace the history-derived ones. */
  frostOverride?: FrostOverrides;
};
export const HISTORY_YEARS = 10;

export type FrostOverrides = { light?: FrostOverride; hard?: FrostOverride };

/** Validates and normalises an override ("" / null / unset entries are dropped). `src` prefixes error messages. */
export function parseFrostOverride(raw: unknown, src = "frostOverride"): FrostOverrides {
  const out: FrostOverrides = {};
  if (raw === undefined || raw === null) return out;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${src} must be an object`);
  for (const [level, o] of Object.entries(raw as Record<string, unknown>)) {
    if (level !== "light" && level !== "hard") throw new Error(`${src}.${level} must be "light" or "hard"`);
    for (const [k, v] of Object.entries((o ?? {}) as Record<string, unknown>)) {
      if (k !== "lastSpring" && k !== "firstFall") throw new Error(`${src}.${level}.${k} is not recognised (use lastSpring or firstFall)`);
      if (v === "" || v === null || v === undefined) continue;
      if (typeof v !== "string" || !isMonthDay(v)) throw new Error(`${src}.${level}.${k} must be "MM-DD", e.g. "04-05"`);
      (out[level] ??= {})[k] = v;
    }
  }
  return out;
}

/** Validates a location entered in Settings. `zip` is only a label: the weather uses the coordinates. */
export function parseLocation(raw: unknown): Omit<Location, "frostOverride"> {
  const c = (raw ?? {}) as Record<string, unknown>;
  const text = (v: unknown, what: string, max: number) => {
    if (v === undefined || v === null) return "";
    if (typeof v !== "string" || v.trim().length > max) throw new Error(`${what} must be text of up to ${max} characters`);
    return v.trim();
  };
  const degrees = (v: unknown, what: string, max: number) => {
    if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > max) throw new Error(`${what} must be a number from -${max} to ${max}`);
    return v;
  };
  const lat = degrees(c.lat, "Latitude", 90), lon = degrees(c.lon, "Longitude", 180);
  const name = text(c.name, "Name", 80), zip = text(c.zip, "ZIP or postal code", 12), tz = text(c.timezone, "Time zone", 60);
  let timezone = "";
  // Offsets such as "+08:00" are valid to Intl but not to Open-Meteo.
  try { if (/^[A-Za-z]/.test(tz)) timezone = new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone; } catch { /* reported below */ }
  if (!timezone) throw new Error('Time zone must be a name such as "America/Los_Angeles"');
  return { name: name || `${lat}, ${lon}`, zip: zip || undefined, lat, lon, timezone };
}

export function loadLocation(file = path.resolve(DATA_DIR, "../../../config.json")): Location {
  const c = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Location>;
  if (typeof c.lat !== "number" || typeof c.lon !== "number" || !c.timezone) throw new Error(`${file} needs numeric lat, lon and a timezone`);
  const frostOverride = c.frostOverride === undefined ? undefined : parseFrostOverride(c.frostOverride, `${file}: frostOverride`);
  return { name: c.name ?? `${c.lat}, ${c.lon}`, zip: c.zip, lat: c.lat, lon: c.lon, timezone: c.timezone, frostOverride };
}

type FetchFn = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;
const HOUR = 3600_000, DAY = 24 * HOUR;

/** `loc` is read on every call, so a location saved in Settings takes effect without a restart. */
export function createWeatherService(db: Db, loc: Location, fetchFn: FetchFn = (u) => fetch(u), now: () => number = Date.now,
  /** Current frost override; the server passes a function that reads saved Settings, falling back to config.json. */
  getOverride: () => FrostOverrides | undefined = () => loc.frostOverride,
  /** Complete daily readings from the user's own weather station (empty when none). */
  getObserved: () => DailyWeather[] = () => [],
  /** Your soil probe, which outranks modelled soil temperature (null when there isn't one). */
  getSoil: () => MeasuredSoil | null = () => null,
  /** Daily light measured by your station (empty without a light sensor). */
  getLight: () => DailyLight[] = () => [],
  /** Hourly mean air temperature from your station since a date (empty when none). */
  getHourlyAir: (since: string) => { hour: string; temp: number }[] = () => [],
  /** Saved settings for the tender plant-out rule. */
  getPlantOut: () => Partial<PlantOutRule> | undefined = () => undefined) {
  db.exec("CREATE TABLE IF NOT EXISTS http_cache (key TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL, body TEXT NOT NULL)");

  /** Cached GET; falls back to a stale copy if Open-Meteo is unreachable. */
  async function cached(url: string, ttlMs: number): Promise<unknown> {
    const row = db.prepare("SELECT fetched_at, body FROM http_cache WHERE key = ?").get(url) as { fetched_at: number; body: string } | undefined;
    if (row && now() - row.fetched_at < ttlMs) return JSON.parse(row.body);
    try {
      let res = await fetchFn(url);
      for (let attempt = 0; !res.ok && res.status === 429 && attempt < 3; attempt++) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); res = await fetchFn(url); }
      if (!res.ok) throw new Error(`Open-Meteo ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const json = await res.json();
      db.prepare("INSERT OR REPLACE INTO http_cache (key, fetched_at, body) VALUES (?,?,?)").run(url, now(), JSON.stringify(json));
      return json;
    } catch (e) {
      if (row) return JSON.parse(row.body);
      throw e;
    }
  }

  async function forecast(): Promise<ForecastBundle> {
    const url = forecastUrl(loc.lat, loc.lon, loc.timezone);
    try { return parseForecast(await cached(url, HOUR)); }
    catch (e) {
      // When an update changes what we ask for, an outage shouldn't lose the forecast we already had for this place.
      const older = db.prepare("SELECT body FROM http_cache WHERE key LIKE ? ORDER BY fetched_at DESC LIMIT 1").get(`${url.slice(0, url.indexOf("&timezone="))}&%forecast_days=%`) as { body: string } | undefined;
      if (older) return parseForecast(JSON.parse(older.body));
      throw e;
    }
  }

  async function history(thisYear: number): Promise<DailyWeather[]> {
    const out: DailyWeather[] = [], { lat, lon, timezone } = loc; // one place throughout, even if the location is changed meanwhile
    for (let y = thisYear - HISTORY_YEARS; y < thisYear; y++)
      out.push(...parseArchive(await cached(archiveUrl(lat, lon, timezone, `${y}-01-01`, `${y}-12-31`), 365 * DAY)));
    return out;
  }

  /** Last week's evapotranspiration against a typical summer week here; null when either can't be worked out. */
  async function evaporation(today: string): Promise<Evaporation | null> {
    const year = +today.slice(0, 4);
    const [recent, summers] = await Promise.all([
      cached(recentEvapUrl(loc.lat, loc.lon, loc.timezone), 3 * HOUR),
      cached(summerEvapUrl(loc.lat, loc.lon, loc.timezone, year - 5, year - 1), 365 * DAY),
    ]);
    const recentIn = recentEvapWeek(parseEvap(recent), today), typicalIn = typicalEvapWeek(parseEvap(summers));
    return recentIn === null || !typicalIn ? null : { recentIn, typicalIn };
  }

  let climateMemo: { key: string; normals: Normal[]; rawLight: ReturnType<typeof computeFrost>; rawHard: ReturnType<typeof computeFrost>; maggot: Map<string, number>; years: number } | null = null;
  async function rawClimate(thisYear: number) {
    const key = `${thisYear}|${loc.lat},${loc.lon},${loc.timezone}`;
    if (climateMemo?.key === key) return climateMemo;
    const h = await history(thisYear);
    return (climateMemo = { key, normals: computeNormals(h), rawLight: computeFrost(h, 32), rawHard: computeFrost(h, 28), maggot: typicalDegreeDays(h), years: HISTORY_YEARS });
  }
  /** Climate with the current frost override applied (read fresh each call so Settings changes take effect immediately). */
  async function climate(thisYear: number) {
    const m = await rawClimate(thisYear), ov = getOverride();
    return { ...m, light: applyFrostOverride(m.rawLight, ov?.light), hard: applyFrostOverride(m.rawHard, ov?.hard) };
  }

  async function era5Recent(today: string): Promise<DailyWeather[]> {
    return parseArchive(await cached(archiveUrl(loc.lat, loc.lon, loc.timezone, addDays(today, -40), addDays(today, -2)), 6 * HOUR));
  }

  /** Cabbage maggot's spring flight this year: the warmth so far, then a typical rest of the year. */
  async function maggotFlight(today: string) {
    const year = +today.slice(0, 4), to = addDays(today, -2), from = `${year}-01-01`;
    const c = await rawClimate(year);
    // Without this year's days the typical year still gives a date.
    const soFar = to < from ? [] : await cached(archiveUrl(loc.lat, loc.lon, loc.timezone, from, to), 6 * HOUR).then(parseArchive).catch(() => []);
    return maggotSpring(year, c.maggot, soFar);
  }

  /** Weekly temperatures, light and day length: the typical year, and this year so far. */
  async function weeklyView() {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: loc.timezone }).format(now());
    const year = +today.slice(0, 4), to = addDays(today, -2), from = `${year}-01-01`;
    const c = await climate(year);
    const span = (start: string, end: string) => radiationUrl(loc.lat, loc.lon, loc.timezone, start, end);
    const pastLight = await cached(span(`${year - HISTORY_YEARS}-01-01`, `${year - 1}-12-31`), 365 * DAY).then(parseLight);
    // Nothing of this year is in the archive for its first two days.
    const thisYear = to < from ? [] : parseArchive(await cached(archiveUrl(loc.lat, loc.lon, loc.timezone, from, to), 6 * HOUR));
    const thisLight = to < from ? [] : parseLight(await cached(span(from, to), 6 * HOUR));
    return { today, year, historyYears: c.years, weeks: weeklyAverages({ year, lat: loc.lat, normals: c.normals, pastLight, thisYear, thisLight, stationLight: getLight() }) };
  }

  /** Chill hours this season against the past ones. Recent days the archive lacks come from the forecast models. */
  async function chillView(): Promise<ChillSummary & { today: string }> {
    const { lat, lon, timezone } = loc;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(now());
    const season = chillSeason(today), year = +season.start.slice(0, 4);
    const past: HourTemp[][] = [];
    for (let y = year - HISTORY_YEARS; y < year; y++)
      past.push(parseHourlyAir(await cached(hourlyAirUrl(lat, lon, timezone, `${y}-10-01`, `${y + 1}-03-31`), 365 * DAY)));
    const settled = addDays(today, -2), to = settled < season.end ? settled : season.end;
    // Nothing of a season is in the archive for its first two days.
    const archive = to < season.start ? [] : parseHourlyAir(await cached(hourlyAirUrl(lat, lon, timezone, season.start, to), 6 * HOUR));
    const recent = await forecast().then((f) => f.hourlyTemp ?? []).catch(() => []);
    const model = new Map<string, HourTemp>([...recent, ...archive].map((h) => [h.hour, { hour: h.hour, temp: h.temp }]));
    return { today, ...chillSummary({ today, past, model: [...model.values()], station: getHourlyAir(season.start) }) };
  }

  /** Everything the planner needs: climate + forecast, mapped into one consistent frame. */
  async function outlook(horizon = 365) {
    const fc = await forecast();
    const c = await climate(+fc.today.slice(0, 4));
    const recent = await era5Recent(fc.today).catch(() => [] as DailyWeather[]);
    const soil = getSoil();
    const r = refine({ today: fc.today, normals: c.normals, forecast: fc.forecast, past: fc.past, era5Recent: recent, horizon, observed: getObserved(), measuredSoil: soil?.mean24h });
    return { fc, c, soil, ...r };
  }

  return {
    location: loc,
    /** Places matching a name or postal code, for the Location setting. */
    async places(q: string) { return parsePlaces(await cached(placesUrl(q), 30 * DAY), q); },
    forecast, climate, outlook, evaporation, weeklyView, chillView, maggotSpring: maggotFlight,
    /** Frost statistics from weather history alone (no override), for Settings. */
    async rawFrost() {
      const c = await rawClimate(+new Date(now()).toISOString().slice(0, 4));
      return { light: c.rawLight, hard: c.rawHard };
    },
    /** Today's soil forecast, with and without the probe correction, for the prediction log. */
    async soilPrediction() {
      const o = await outlook(31);
      return { today: o.fc.today, probe: o.soil?.mean24h != null, model: o.unanchored, shown: o.days };
    },
    async weatherView() {
      const o = await outlook(30);
      return {
        location: loc, today: o.fc.today, current: o.soil?.latest == null ? o.fc.current : { ...o.fc.current, soil: o.soil.latest }, soilMeasured: o.soil?.latest != null, forecastModels: o.fc.models,
        past: o.fc.past, forecast: o.fc.forecast, popMax: o.fc.popMax, weatherCode: o.fc.weatherCode,
        anomaly: o.anomaly, bias: o.bias, refined: o.days,
      };
    },
    async climateView() {
      const year = +new Date(now()).toISOString().slice(0, 4);
      const c = await climate(year);
      const gdd = gddCurve(c.normals);
      return {
        location: loc, historyYears: c.years, frost: { light: c.light, hard: c.hard },
        monthly: monthlySummary(c.normals).map((m, i) => ({ ...m, gddEndOfMonth: Math.round(gdd[[30, 58, 89, 119, 150, 180, 211, 242, 272, 303, 333, 364][i]]) })),
        note: "Computed from ERA5 reanalysis (~9 km grid). Backyard frost can come earlier/later, especially in low spots or near water.",
      };
    },
    async planContext(): Promise<PlanContext> {
      const o = await outlook(365);
      // Your station's hours win over the forecast model's for the same hour.
      const hours = new Map((o.fc.hourlyTemp ?? []).map((h) => [h.hour, h.temp]));
      for (const h of getHourlyAir(`${addDays(o.fc.today, -400)}`)) hours.set(h.hour, h.temp);
      const nights = nightsFromHourly([...hours].map(([hour, temp]) => ({ hour, temp })));
      return {
        today: o.fc.today, lat: loc.lat, series: buildSeries(o.fc.today, o.c.normals, o.days, getObserved(), o.soil?.days, nights),
        frost: { light: o.c.light, hard: o.c.hard }, plantOut: getPlantOut(),
      };
    },
    async refinedView(days: number) { return (await outlook(Math.min(Math.max(days, 1), 365))).days; },
  };
}
export type WeatherService = ReturnType<typeof createWeatherService>;
