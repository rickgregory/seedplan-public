import { addDays } from "./dates";

/** Daily weather in °F / inches. soil = mean soil temperature (°F) near the surface, if available. */
export type DailyWeather = { date: string; tmin: number; tmax: number; precip: number; soil: number | null };

export type CurrentConditions = {
  time: string; temp: number; humidity: number; precip: number; windMph: number; weatherCode: number; soil: number | null;
};

export type ForecastBundle = {
  /** Models averaged into the forecast, e.g. ["ecmwf_ifs025", "icon_seamless", …] (empty for a single-model response). */
  models: string[];
  current: CurrentConditions;
  /** Model "best estimate" for recent past days (up to 14 days back). */
  past: DailyWeather[];
  /** Today and the next 15 days. */
  forecast: DailyWeather[];
  popMax: Record<string, number | null>;
  weatherCode: Record<string, number>;
  today: string;
  /** Rain from midnight to now; null if the response has no hourly rain. */
  rainSoFarIn: number | null;
  /** Forecast sunshine for today. */
  sunshineHours: number | null;
  /** Hourly air temperature ("YYYY-MM-DDTHH", local), blended across models; empty if the response has none. */
  hourlyTemp?: { hour: string; temp: number; /** Cloud cover, %. */ cloud?: number | null; windMph?: number | null }[];
};

/** A search hit from Open-Meteo's place lookup (by name or postal code). */
export type Place = { name: string; country: string; zip?: string; lat: number; lon: number; timezone: string };
export const placesUrl = (q: string) => `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=en&format=json`;
/** `q` is kept as the postal code when it is one of the place's own. Hits without a time zone are left out. */
export function parsePlaces(json: unknown, q: string): Place[] {
  type Hit = { name?: string; admin1?: string; country?: string; latitude?: number; longitude?: number; timezone?: string; postcodes?: string[] };
  return ((json as { results?: Hit[] } | null)?.results ?? []).flatMap((r) =>
    !r.name || typeof r.latitude !== "number" || typeof r.longitude !== "number" || !r.timezone ? [] : [{
      name: r.admin1 && r.admin1 !== r.name ? `${r.name}, ${r.admin1}` : r.name, country: r.country ?? "",
      ...(r.postcodes?.includes(q) ? { zip: q } : {}),
      lat: Math.round(r.latitude * 1e4) / 1e4, lon: Math.round(r.longitude * 1e4) / 1e4, timezone: r.timezone,
    }]);
}

const BASE_FORECAST = "https://api.open-meteo.com/v1/forecast";
const BASE_ARCHIVE = "https://archive-api.open-meteo.com/v1/archive";
const UNITS = "temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch";

/**
 * Open-Meteo's default "best match" is effectively a single model (GFS in North America), which can run several °F
 * off from other models and from human-adjusted forecasts. Averaging independent models is closer to consensus.
 * Shorter-range models (ICON ≈7 days, GEM ≈10) simply drop out of the average beyond their range.
 */
export const FORECAST_MODELS = ["ecmwf_ifs025", "icon_seamless", "gem_seamless", "gfs_seamless"] as const;

export const forecastUrl = (lat: number, lon: number, tz: string, pastDays = 14, models: readonly string[] = FORECAST_MODELS) =>
  `${BASE_FORECAST}?latitude=${lat}&longitude=${lon}&timezone=${encodeURIComponent(tz)}&${UNITS}&forecast_days=16&past_days=${pastDays}` +
  (models.length ? `&models=${models.join(",")}` : "") +
  `&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,soil_temperature_6cm` +
  `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,weather_code,sunshine_duration` +
  `&hourly=soil_temperature_6cm,precipitation,temperature_2m,cloud_cover,wind_speed_10m`;

export const archiveUrl = (lat: number, lon: number, tz: string, start: string, end: string) =>
  `${BASE_ARCHIVE}?latitude=${lat}&longitude=${lon}&timezone=${encodeURIComponent(tz)}&${UNITS}&start_date=${start}&end_date=${end}` +
  `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&hourly=soil_temperature_0_to_7cm`;

/** Hourly air temperature, for chill hours. Kept apart from the daily history so that a failure only loses the chill figures. */
export const hourlyAirUrl = (lat: number, lon: number, tz: string, start: string, end: string) =>
  `${BASE_ARCHIVE}?latitude=${lat}&longitude=${lon}&timezone=${encodeURIComponent(tz)}&${UNITS}&start_date=${start}&end_date=${end}&hourly=temperature_2m`;
export function parseHourlyAir(json: unknown): { hour: string; temp: number }[] {
  const h = (json as { hourly?: { time?: string[]; temperature_2m?: (number | null)[] } })?.hourly;
  if (!h?.time || !h.temperature_2m) throw new Error("Unexpected Open-Meteo hourly temperature response");
  return h.time.flatMap((t, i) => {
    const temp = h.temperature_2m![i];
    return temp === null || temp === undefined ? [] : [{ hour: t.slice(0, 13), temp }];
  });
}

/** Daily solar radiation, kept apart from the temperature history so that a failure only loses the light figures. */
export const radiationUrl = (lat: number, lon: number, tz: string, start: string, end: string) =>
  `${BASE_ARCHIVE}?latitude=${lat}&longitude=${lon}&timezone=${encodeURIComponent(tz)}&start_date=${start}&end_date=${end}&daily=shortwave_radiation_sum`;

/** Daily light integral (mol/m²/day) estimated from solar radiation: about 45% is usable by plants, at 4.57 mol per MJ. */
export const DLI_PER_MJ = 2.04;
export type DailyLight = { date: string; dli: number };
export function parseLight(json: unknown): DailyLight[] {
  const d = (json as { daily?: { time?: string[]; shortwave_radiation_sum?: (number | null)[] } })?.daily;
  if (!d?.time || !d.shortwave_radiation_sum) throw new Error("Unexpected Open-Meteo radiation response");
  return d.time.flatMap((date, i) => {
    const mj = d.shortwave_radiation_sum![i];
    return mj === null || mj === undefined ? [] : [{ date, dli: mj * DLI_PER_MJ }];
  });
}

/** Reference evapotranspiration (FAO, inches a day): the last week, and past summers to compare it with. */
export const recentEvapUrl = (lat: number, lon: number, tz: string) =>
  `${BASE_FORECAST}?latitude=${lat}&longitude=${lon}&timezone=${encodeURIComponent(tz)}&${UNITS}&past_days=7&forecast_days=1&daily=et0_fao_evapotranspiration`;
/** One request spanning the summers; the months between are dropped by `typicalEvapWeek`. */
export const summerEvapUrl = (lat: number, lon: number, tz: string, fromYear: number, toYear: number) =>
  `${BASE_ARCHIVE}?latitude=${lat}&longitude=${lon}&timezone=${encodeURIComponent(tz)}&${UNITS}&start_date=${fromYear}-07-01&end_date=${toYear}-08-31&daily=et0_fao_evapotranspiration`;

export type DailyEvap = { date: string; inches: number | null };
export function parseEvap(json: unknown): DailyEvap[] {
  const d = (json as { daily?: { time?: string[]; et0_fao_evapotranspiration?: (number | null)[] } })?.daily;
  if (!d?.time || !d.et0_fao_evapotranspiration) throw new Error("Unexpected Open-Meteo evapotranspiration response");
  return d.time.map((date, i) => ({ date, inches: d.et0_fao_evapotranspiration![i] ?? null }));
}
/** The seven days before today; null unless all are known. */
export function recentEvapWeek(days: DailyEvap[], today: string): number | null {
  const week = days.filter((d) => d.date >= addDays(today, -7) && d.date < today);
  return week.length === 7 && week.every((d) => d.inches !== null) ? week.reduce((a, d) => a + d.inches!, 0) : null;
}
/** An average July or August week. */
export function typicalEvapWeek(days: DailyEvap[]): number | null {
  const xs = days.filter((d) => /-0[78]-/.test(d.date) && d.inches !== null).map((d) => d.inches!);
  return xs.length >= 60 ? (xs.reduce((a, b) => a + b, 0) / xs.length) * 7 : null;
}

type Num = (number | null)[];
function dailySoilMeans(times: string[], vals: Num): Map<string, number> {
  const acc = new Map<string, { s: number; n: number }>();
  times.forEach((t, i) => {
    const v = vals[i];
    if (v === null || v === undefined) return;
    const d = t.slice(0, 10), a = acc.get(d) ?? { s: 0, n: 0 };
    a.s += v; a.n++; acc.set(d, a);
  });
  return new Map([...acc].filter(([, a]) => a.n >= 12).map(([d, a]) => [d, a.s / a.n]));
}

type DailyJson = { time: string[]; temperature_2m_max: Num; temperature_2m_min: Num; precipitation_sum: Num };
function toDaily(daily: DailyJson, soil: Map<string, number>): DailyWeather[] {
  const out: DailyWeather[] = [];
  daily.time.forEach((date, i) => {
    const tmin = daily.temperature_2m_min[i], tmax = daily.temperature_2m_max[i];
    if (tmin === null || tmax === null) return;
    out.push({ date, tmin, tmax, precip: daily.precipitation_sum[i] ?? 0, soil: soil.get(date) ?? null });
  });
  return out;
}

export function parseArchive(json: unknown): DailyWeather[] {
  const j = json as { daily: DailyJson; hourly?: { time: string[]; soil_temperature_0_to_7cm: Num } };
  if (!j?.daily?.time) throw new Error("Unexpected Open-Meteo archive response");
  return toDaily(j.daily, j.hourly ? dailySoilMeans(j.hourly.time, j.hourly.soil_temperature_0_to_7cm) : new Map());
}

type Series = Record<string, unknown>;
/** All arrays for a variable: unsuffixed (single model) or suffixed `_<model>` (multi-model response). */
function variants(obj: Series, base: string): { model: string; vals: Num }[] {
  return Object.keys(obj)
    .filter((k) => (k === base || k.startsWith(base + "_")) && Array.isArray(obj[k]))
    .map((k) => ({ model: k === base ? "" : k.slice(base.length + 1), vals: obj[k] as Num }));
}
/** Per-index mean over the models that have a value; null when none do. */
function blend(obj: Series, base: string, n: number, mode = false): Num {
  const vs = variants(obj, base).map((v) => v.vals);
  return Array.from({ length: n }, (_, i) => {
    const xs = vs.map((a) => a[i]).filter((x): x is number => x !== null && x !== undefined);
    if (!xs.length) return null;
    if (!mode) return xs.reduce((s, x) => s + x, 0) / xs.length;
    const counts = new Map<number, number>();
    xs.forEach((x) => counts.set(x, (counts.get(x) ?? 0) + 1));
    // most common weather code; ties go to the more significant (higher) code
    return [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  });
}

export function parseForecast(json: unknown): ForecastBundle {
  const j = json as { current: Series; daily: Series & { time: string[] }; hourly: Series & { time: string[] } };
  if (!j?.daily?.time || !j.current) throw new Error("Unexpected Open-Meteo forecast response");
  const n = j.daily.time.length, hn = j.hourly.time.length;
  const cur = j.current as { time: string; temperature_2m: number; relative_humidity_2m: number; precipitation: number; weather_code: number; wind_speed_10m: number; soil_temperature_6cm: number | null };
  const today = cur.time.slice(0, 10);

  const soilHourly = blend(j.hourly, "soil_temperature_6cm", hn);
  const daily: DailyJson = {
    time: j.daily.time,
    temperature_2m_max: blend(j.daily, "temperature_2m_max", n), temperature_2m_min: blend(j.daily, "temperature_2m_min", n),
    precipitation_sum: blend(j.daily, "precipitation_sum", n),
  };
  const all = toDaily(daily, dailySoilMeans(j.hourly.time, soilHourly));
  const pop = blend(j.daily, "precipitation_probability_max", n), code = blend(j.daily, "weather_code", n, true);
  const popMax: Record<string, number | null> = {}, weatherCode: Record<string, number> = {};
  j.daily.time.forEach((d, i) => { popMax[d] = pop[i] === null ? null : Math.round(pop[i] as number); weatherCode[d] = (code[i] ?? 0) as number; });

  // Multi-model responses leave current soil temperature empty; use the blended hourly value for this hour instead.
  const hourIdx = j.hourly.time.indexOf(`${cur.time.slice(0, 13)}:00`);
  const soilNow = cur.soil_temperature_6cm ?? (hourIdx >= 0 ? soilHourly[hourIdx] : null) ?? null;
  const models = [...new Set(variants(j.daily, "temperature_2m_max").map((v) => v.model).filter(Boolean))];

  const rain = blend(j.hourly, "precipitation", hn);
  // Each hourly value is the rain in the hour ending at its timestamp, so midnight itself belongs to yesterday.
  const soFar = rain.filter((v, i): v is number => v !== null && j.hourly.time[i] > `${today}T00:00` && j.hourly.time[i] <= cur.time);
  const hasRain = rain.some((v) => v !== null);
  const todayIdx = j.daily.time.indexOf(today);
  const sun = todayIdx < 0 ? null : blend(j.daily, "sunshine_duration", n)[todayIdx];

  const temps = blend(j.hourly, "temperature_2m", hn), cloud = blend(j.hourly, "cloud_cover", hn), wind = blend(j.hourly, "wind_speed_10m", hn);
  const hourlyTemp = j.hourly.time.flatMap((t, i) => (temps[i] === null ? [] : [{ hour: t.slice(0, 13), temp: temps[i] as number, cloud: cloud[i], windMph: wind[i] }]));

  return {
    hourlyTemp,
    rainSoFarIn: hasRain ? soFar.reduce((a, b) => a + b, 0) : null,
    sunshineHours: sun === null ? null : sun / 3600,
    models,
    current: { time: cur.time, temp: cur.temperature_2m, humidity: cur.relative_humidity_2m, precip: cur.precipitation, windMph: cur.wind_speed_10m, weatherCode: cur.weather_code, soil: soilNow },
    past: all.filter((d) => d.date < today),
    forecast: all.filter((d) => d.date >= today),
    popMax, weatherCode, today,
  };
}

/** Year chunks for the archive request (one request per calendar year keeps responses small). */
export function archiveRanges(fromYear: number, toYear: number): { start: string; end: string }[] {
  const out = [];
  for (let y = fromYear; y <= toYear; y++) out.push({ start: `${y}-01-01`, end: `${y}-12-31` });
  return out;
}
export { addDays };

const WMO: Record<number, string> = {
  0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Overcast", 45: "Fog", 48: "Rime fog", 51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle",
  61: "Light rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain", 71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains",
  80: "Light showers", 81: "Showers", 82: "Heavy showers", 85: "Snow showers", 86: "Heavy snow showers", 95: "Thunderstorm", 96: "Thunderstorm, hail", 99: "Thunderstorm, hail",
};
export const weatherLabel = (code: number) => WMO[code] ?? `Code ${code}`;
