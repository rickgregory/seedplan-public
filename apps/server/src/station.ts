import Fastify, { type FastifyInstance } from "fastify";
import os from "node:os";
import { DLI_PER_MJ, type DailyLight } from "@seedplan/core";
import type { DailyWeather, MeasuredSoil } from "@seedplan/core";
import type { Db } from "./db";
import { fieldNames } from "./sensor-names";
import { getSetting, setSetting } from "./settings";

/**
 * Ecowitt weather-station adapter ("Customized server" push).
 *
 * The gateway (GW1100/GW2000/…) POSTs form-encoded readings to a small receiver that listens on its OWN port. The main API
 * stays on 127.0.0.1; this receiver is opt-in, accepts only the paired station, and can do nothing but store readings.
 * The default Ecowitt protocol reports °F / inches / mph.
 */
export type StationConfig = {
  enabled: boolean;
  port: number;
  /** PASSKEY of the paired gateway (identifies the device; not a secret, so only readings from it are stored). */
  passkey?: string;
  /** Ecowitt WN34 temperature-probe channel (1–8) that is buried as the soil thermometer (field tf_chN). */
  soilTempChannel: number | null;
  /** WH51 soil-moisture channel (1–8) (field soilmoistureN). */
  soilMoistureChannel: number | null;
};
export const DEFAULT_STATION: StationConfig = { enabled: false, port: 8788, soilTempChannel: null, soilMoistureChannel: null };
export const REPORT_PATH = "/data/report/";
const RAW_KEEP_MS = 14 * 86400_000;
const STALE_AFTER_MS = 15 * 60_000;
/** Soil changes slowly, so a probe stays authoritative through a short outage. */
const SOIL_STALE_MS = 6 * 3600_000;

export const getStationConfig = (db: Db): StationConfig => ({ ...DEFAULT_STATION, ...(getSetting<Partial<StationConfig>>(db, "station") ?? {}) });

const chan = (v: unknown, name: string): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 8) throw new Error(`${name} must be a channel from 1 to 8`);
  return n;
};
export function saveStationConfig(db: Db, body: Record<string, unknown>): StationConfig {
  const cur = getStationConfig(db);
  const port = body.port === undefined ? cur.port : Number(body.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("port must be between 1024 and 65535");
  const next: StationConfig = {
    ...cur,
    enabled: body.enabled === undefined ? cur.enabled : body.enabled === true,
    port,
    soilTempChannel: body.soilTempChannel === undefined ? cur.soilTempChannel : chan(body.soilTempChannel, "soilTempChannel"),
    soilMoistureChannel: body.soilMoistureChannel === undefined ? cur.soilMoistureChannel : chan(body.soilMoistureChannel, "soilMoistureChannel"),
  };
  setSetting(db, "station", next);
  return next;
}
export function pairStation(db: Db, passkey: string): StationConfig {
  if (!/^[A-Za-z0-9]{8,64}$/.test(passkey)) throw new Error("That doesn't look like an Ecowitt PASSKEY");
  const next = { ...getStationConfig(db), passkey: passkey.toUpperCase() };
  setSetting(db, "station", next);
  return next;
}
export function unpairStation(db: Db): StationConfig {
  const { passkey: _p, ...rest } = getStationConfig(db); void _p;
  setSetting(db, "station", rest);
  return rest as StationConfig;
}

// ---------- parsing ----------
export type StationValues = Record<string, number>;

/** Numeric fields of an Ecowitt report (identity fields such as PASSKEY are handled separately). */
export function parseValues(body: Record<string, string>): StationValues {
  const out: StationValues = {};
  for (const [k, v] of Object.entries(body)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k) || /^passkey$/i.test(k) || v === "" || Object.keys(out).length >= 120) continue;
    const n = Number(v);
    if (Number.isFinite(n)) out[k] = n;
  }
  return out;
}
const inRange = (n: number | undefined, lo: number, hi: number) => (n !== undefined && n >= lo && n <= hi ? n : undefined);

export function localDate(ms: number, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}
/** Local "YYYY-MM-DDTHH". */
export function localHour(ms: number, tz: string): string {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(new Date(ms));
  return `${localDate(ms, tz)}T${h.padStart(2, "0")}`;
}

// ---------- storage ----------
type DailyRow = {
  date: string; tmin: number | null; tmax: number | null; soil_sum: number; soil_n: number; soil_min: number | null; soil_max: number | null;
  moist_sum: number; moist_n: number; rain_in: number | null; first_ts: number; last_ts: number; n: number;
};

/** A longer silence than this is left out of the day's light, not filled in from the next reading. */
const LIGHT_MAX_GAP_MS = 10 * 60_000;
/** Hours of a day the light sensor must have covered for its total to count (nights included: it reports zero). */
const LIGHT_MIN_HOURS = 22;

/** Add up the day's sunlight: each reading stands for the time since the one before it. */
function addLight(db: Db, date: string, wm2: number, nowMs: number): void {
  const prev = db.prepare("SELECT mj, seconds, last_ts FROM station_light WHERE date = ?").get(date) as { mj: number; seconds: number; last_ts: number } | undefined;
  const last = prev?.last_ts ?? (db.prepare("SELECT max(last_ts) AS t FROM station_light").get() as { t: number | null }).t;
  const gap = last === null ? 0 : nowMs - last;
  const seconds = gap > 0 && gap <= LIGHT_MAX_GAP_MS ? gap / 1000 : 0;
  db.prepare("INSERT OR REPLACE INTO station_light (date, mj, seconds, last_ts) VALUES (?,?,?,?)")
    .run(date, (prev?.mj ?? 0) + (wm2 * seconds) / 1e6, (prev?.seconds ?? 0) + seconds, nowMs);
}

/** Your station's daily light integral (mol/m²/day), for days it covered well enough. */
export const stationLight = (db: Db): DailyLight[] =>
  (db.prepare("SELECT date, mj FROM station_light WHERE seconds >= ? ORDER BY date").all(LIGHT_MIN_HOURS * 3600) as { date: string; mj: number }[])
    .map((r) => ({ date: r.date, dli: r.mj * DLI_PER_MJ }));

/** Hourly means are kept for good (raw readings only for 14 days), so nights can be judged by how long they stayed cold. */
function addHourly(db: Db, hour: string, air: number | undefined, soil: number | undefined): void {
  if (air === undefined && soil === undefined) return;
  db.prepare(`INSERT INTO station_hourly (hour, air_sum, air_n, soil_sum, soil_n) VALUES (?,?,?,?,?)
    ON CONFLICT(hour) DO UPDATE SET air_sum = air_sum + excluded.air_sum, air_n = air_n + excluded.air_n, soil_sum = soil_sum + excluded.soil_sum, soil_n = soil_n + excluded.soil_n`)
    .run(hour, air ?? 0, air === undefined ? 0 : 1, soil ?? 0, soil === undefined ? 0 : 1);
}
/** Fill hourly means from the raw readings still kept, once, when the hourly table is first created. */
export function backfillHourly(db: Db, cfg: StationConfig, tz: string): number {
  if ((db.prepare("SELECT count(*) AS n FROM station_hourly").get() as { n: number }).n) return 0;
  const rows = db.prepare("SELECT ts, json FROM station_readings ORDER BY ts").all() as { ts: number; json: string }[];
  for (const r of rows) {
    const v = JSON.parse(r.json) as StationValues;
    addHourly(db, localHour(r.ts, tz), inRange(v.tempf, -60, 140), cfg.soilTempChannel ? inRange(v[`tf_ch${cfg.soilTempChannel}`], -20, 140) : undefined);
  }
  return rows.length;
}
/** Your station's hourly mean air temperature since a date. */
export const stationHourlyAir = (db: Db, since: string): { hour: string; temp: number }[] =>
  db.prepare("SELECT hour, air_sum / air_n AS temp FROM station_hourly WHERE air_n > 0 AND hour >= ? ORDER BY hour").all(since) as { hour: string; temp: number }[];

export function ingest(db: Db, cfg: StationConfig, tz: string, values: StationValues, nowMs: number): void {
  const temp = inRange(values.tempf, -60, 140);
  const soil = cfg.soilTempChannel ? inRange(values[`tf_ch${cfg.soilTempChannel}`], -20, 140) : undefined;
  const moist = cfg.soilMoistureChannel ? inRange(values[`soilmoisture${cfg.soilMoistureChannel}`], 0, 100) : undefined;
  const rain = inRange(values.dailyrainin, 0, 40);
  db.prepare("INSERT OR REPLACE INTO station_readings (ts, json) VALUES (?, ?)").run(nowMs, JSON.stringify(values));
  db.prepare("DELETE FROM station_readings WHERE ts < ?").run(nowMs - RAW_KEEP_MS);

  const date = localDate(nowMs, tz);
  addHourly(db, localHour(nowMs, tz), temp, soil);
  const solar = inRange(values.solarradiation, 0, 2000);
  if (solar !== undefined) addLight(db, date, solar, nowMs);
  const r = (db.prepare("SELECT * FROM station_daily WHERE date = ?").get(date) as DailyRow | undefined) ?? {
    date, tmin: null, tmax: null, soil_sum: 0, soil_n: 0, soil_min: null, soil_max: null, moist_sum: 0, moist_n: 0, rain_in: null, first_ts: nowMs, last_ts: nowMs, n: 0,
  };
  if (temp !== undefined) { r.tmin = r.tmin === null ? temp : Math.min(r.tmin, temp); r.tmax = r.tmax === null ? temp : Math.max(r.tmax, temp); }
  if (soil !== undefined) { r.soil_sum += soil; r.soil_n++; r.soil_min = r.soil_min === null ? soil : Math.min(r.soil_min, soil); r.soil_max = r.soil_max === null ? soil : Math.max(r.soil_max, soil); }
  if (moist !== undefined) { r.moist_sum += moist; r.moist_n++; }
  if (rain !== undefined) r.rain_in = Math.max(r.rain_in ?? 0, rain);
  r.last_ts = nowMs; r.n++;
  db.prepare(`INSERT OR REPLACE INTO station_daily (date, tmin, tmax, soil_sum, soil_n, soil_min, soil_max, moist_sum, moist_n, rain_in, first_ts, last_ts, n)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(r.date, r.tmin, r.tmax, r.soil_sum, r.soil_n, r.soil_min, r.soil_max, r.moist_sum, r.moist_n, r.rain_in, r.first_ts, r.last_ts, r.n);
}

export type StationDay = { date: string; tmin: number | null; tmax: number | null; soil: number | null; soilMin: number | null; soilMax: number | null; moisture: number | null; rainIn: number | null; complete: boolean; readings: number };
const dayOf = (r: DailyRow): StationDay => ({
  date: r.date, tmin: r.tmin, tmax: r.tmax, soil: r.soil_n ? r.soil_sum / r.soil_n : null, soilMin: r.soil_min, soilMax: r.soil_max,
  moisture: r.moist_n ? r.moist_sum / r.moist_n : null, rainIn: r.rain_in,
  complete: r.last_ts - r.first_ts >= 20 * 3600_000 && r.tmin !== null && r.tmax !== null, readings: r.n,
});
export const stationDays = (db: Db, limit = 60): StationDay[] =>
  (db.prepare("SELECT * FROM station_daily ORDER BY date DESC LIMIT ?").all(limit) as DailyRow[]).map(dayOf).reverse();

/** Full days from your station in the shape the weather model expects. */
export const observedDays = (db: Db): DailyWeather[] =>
  stationDays(db, 400).filter((d) => d.complete).map((d) => ({ date: d.date, tmin: d.tmin!, tmax: d.tmax!, precip: d.rainIn ?? 0, soil: d.soil }));

/** What your soil probe says, or null if it has never reported. Independent of the air sensors. */
export function measuredSoil(db: Db, nowMs: number): MeasuredSoil | null {
  const days = Object.fromEntries((db.prepare("SELECT date, soil_sum / soil_n AS soil FROM station_daily WHERE soil_n > 0").all() as { date: string; soil: number }[]).map((r) => [r.date, r.soil]));
  const ch = getStationConfig(db).soilTempChannel;
  const recent = !ch ? [] : (db.prepare("SELECT ts, json FROM station_readings WHERE ts >= ? AND ts <= ? ORDER BY ts").all(nowMs - 86400_000, nowMs) as { ts: number; json: string }[])
    .map((r) => ({ ts: r.ts, soil: inRange((JSON.parse(r.json) as StationValues)[`tf_ch${ch}`], -20, 140) }))
    .filter((r): r is { ts: number; soil: number } => r.soil !== undefined);
  const last = recent[recent.length - 1], fresh = !!last && nowMs - last.ts <= SOIL_STALE_MS;
  if (!fresh && !Object.keys(days).length) return null;
  return { latest: fresh ? last.soil : null, mean24h: fresh ? recent.reduce((a, r) => a + r.soil, 0) / recent.length : null, days };
}

export const latestFields = (db: Db) => { const l = latestReading(db); return l ? Object.entries(l.values).sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => ({ name, value })) : []; };

export function latestReading(db: Db): { ts: number; values: StationValues } | null {
  const r = db.prepare("SELECT ts, json FROM station_readings ORDER BY ts DESC LIMIT 1").get() as { ts: number; json: string } | undefined;
  return r ? { ts: r.ts, values: JSON.parse(r.json) as StationValues } : null;
}

/** Frost your station actually recorded in a given year (a partial day still counts: frost happens at 4 am). */
export function observedFrost(db: Db, year: number) {
  const days = (db.prepare("SELECT date, tmin FROM station_daily WHERE date BETWEEN ? AND ? AND tmin IS NOT NULL ORDER BY date").all(`${year}-01-01`, `${year}-12-31`) as { date: string; tmin: number }[]);
  const level = (thr: number) => {
    const f = days.filter((d) => d.tmin <= thr).map((d) => d.date);
    return { lastSpring: f.filter((d) => d < `${year}-07-01`).pop() ?? null, firstFall: f.find((d) => d >= `${year}-07-01`) ?? null };
  };
  return { year, since: days[0]?.date ?? null, days: days.length, light: level(32), hard: level(28) };
}

// ---------- receiver ----------
export type Unpaired = { passkey: string; ip: string; at: number; stationType: string };

export type ReceiverState = { unpaired: Unpaired | null; lastReport: number | null; onReport?: (values: StationValues) => void };
export function buildReceiver(db: Db, place: { timezone: string }, state: ReceiverState, now: () => number = Date.now): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024, routerOptions: { ignoreTrailingSlash: true } });
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => {
    try { done(null, Object.fromEntries(new URLSearchParams(body as string))); } catch (e) { done(e as Error); }
  });
  app.post(REPORT_PATH, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, string>;
    const key = String(body.PASSKEY ?? body.passkey ?? "").toUpperCase();
    const cfg = getStationConfig(db);
    if (!cfg.enabled) { reply.code(503); return { ok: false }; }
    if (!key || !cfg.passkey || key !== cfg.passkey) {
      // Remember who knocked so the user can pair it from Settings; store nothing.
      if (key) state.unpaired = { passkey: key, ip: req.ip, at: now(), stationType: String(body.stationtype ?? body.model ?? "") };
      return { ok: true, stored: false };
    }
    const values = parseValues(body);
    ingest(db, cfg, place.timezone, values, now());
    state.lastReport = now();
    try { state.onReport?.(values); } catch { /* a listener must never break the station feed */ }
    return { ok: true, stored: true };
  });
  return app;
}

export type Listen = (app: FastifyInstance, port: number) => Promise<void>;
const defaultListen: Listen = async (app, port) => { await app.listen({ port, host: "0.0.0.0" }); };

/** `place` is read at each report, so a new time zone applies from then on. */
export function createStationService(db: Db, place: { timezone: string }, opts: { listen?: Listen; now?: () => number; onReport?: (values: StationValues) => void } = {}) {
  const now = opts.now ?? Date.now, listen = opts.listen ?? defaultListen;
  const state: ReceiverState = { unpaired: null, lastReport: null, onReport: opts.onReport };
  backfillHourly(db, getStationConfig(db), place.timezone);
  let server: FastifyInstance | null = null, listeningPort: number | null = null, error: string | null = null;

  async function stop() { if (server) { await server.close().catch(() => undefined); server = null; listeningPort = null; } }
  /** Start, stop or restart the receiver so it matches the saved configuration. */
  async function apply() {
    const cfg = getStationConfig(db);
    error = null;
    if (!cfg.enabled) return stop();
    if (server && listeningPort === cfg.port) return;
    await stop();
    const app = buildReceiver(db, place, state, now);
    try { await listen(app, cfg.port); server = app; listeningPort = cfg.port; }
    catch (e) { error = e instanceof Error ? (/EADDRINUSE/.test(e.message) ? `Port ${cfg.port} is already in use` : e.message) : String(e); await app.close().catch(() => undefined); }
  }

  const lan = () => Object.values(os.networkInterfaces()).flat().filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === "IPv4" && !i.internal).map((i) => i.address);

  return {
    apply, stop, receiver: () => buildReceiver(db, place, state, now),
    /** Everything Settings needs; never exposes more of the PASSKEY than its last 4 characters. */
    settingsView() {
      const cfg = getStationConfig(db), last = latestReading(db);
      return {
        enabled: cfg.enabled, port: cfg.port, soilTempChannel: cfg.soilTempChannel, soilMoistureChannel: cfg.soilMoistureChannel,
        paired: !!cfg.passkey, passkeyHint: cfg.passkey ? `…${cfg.passkey.slice(-4)}` : null,
        listening: listeningPort !== null, error,
        lastReportAt: last?.ts ?? state.lastReport,
        unpaired: state.unpaired && now() - state.unpaired.at < 3600_000 && state.unpaired.passkey !== cfg.passkey
          ? { passkeyHint: `…${state.unpaired.passkey.slice(-4)}`, ip: state.unpaired.ip, stationType: state.unpaired.stationType, at: state.unpaired.at } : null,
        endpoint: { addresses: lan(), port: cfg.port, path: REPORT_PATH },
      };
    },
    pairDetected() {
      if (!state.unpaired) throw new Error("No station has contacted the receiver yet. Check the gateway's custom-server settings and wait a minute.");
      const r = pairStation(db, state.unpaired.passkey); state.unpaired = null; return r;
    },
    liveView() {
      const cfg = getStationConfig(db), last = latestReading(db), t = now();
      const v = last?.values ?? {};
      const soil = cfg.soilTempChannel ? v[`tf_ch${cfg.soilTempChannel}`] : undefined;
      const moist = cfg.soilMoistureChannel ? v[`soilmoisture${cfg.soilMoistureChannel}`] : undefined;
      const names = fieldNames(db);
      return {
        configured: cfg.enabled && !!cfg.passkey,
        sensors: {
          soilTemp: (cfg.soilTempChannel && names[`tf_ch${cfg.soilTempChannel}`]) || null,
          soilMoisture: (cfg.soilMoistureChannel && names[`soilmoisture${cfg.soilMoistureChannel}`]) || null,
        },
        at: last?.ts ?? null, ageSec: last ? Math.round((t - last.ts) / 1000) : null, stale: !last || t - last.ts > STALE_AFTER_MS,
        current: last && {
          tempF: v.tempf ?? null, humidity: v.humidity ?? null, windMph: v.windspeedmph ?? null, gustMph: v.windgustmph ?? null, windDir: v.winddir ?? null,
          pressureIn: v.baromrelin ?? null, rainTodayIn: v.dailyrainin ?? null, rainRateIn: v.rainratein ?? null,
          solarWm2: v.solarradiation ?? null, uv: v.uv ?? null, soilTempF: soil ?? null, soilMoisture: moist ?? null, indoorTempF: v.tempinf ?? null,
        },
        days: stationDays(db, 30),
        frost: observedFrost(db, +localDate(t, place.timezone).slice(0, 4)),
      };
    },
  };
}
export type StationService = ReturnType<typeof createStationService>;
