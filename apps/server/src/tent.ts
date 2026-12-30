import { VPD_STAGES, isVpdStage, vpdKpa, type VpdStage } from "@seedplan/core";
import type { Db } from "./db";
import { isBlockedHost, isLoopbackHost, isPrivateHost } from "./hosts";
import { fieldNames } from "./sensor-names";
import { deleteSetting, getSetting, setSetting } from "./settings";

/**
 * Indoor grow tent: temperature, humidity and light are logged (from an Ecowitt gateway field, or pushed by any other
 * sensor) and checked against alert rules. Alerts show in the app and go to your phone via ntfy or Pushover.
 */
export type TentConfig = {
  enabled: boolean;
  name: string;
  /** Ecowitt report fields to read, e.g. "temp1f", "humidity1" (blank = not read from the gateway). */
  tempField?: string;
  humidityField?: string;
  lightField?: string;
  /** The light counts as ON when the light reading is at least this (1 for a plug/relay state, e.g. 1000 for a lux sensor). */
  lightOnAbove: number;
  minTempF: number;
  minHumidity: number;
  /** Alert when lit time in the trailing 24 hours drops below this (lights failed). */
  minLightHours: number;
  /** Temperature/humidity must stay out of range this long before alerting (ignores blips). */
  sustainMinutes: number;
  /** No reading for this long = sensor offline. */
  staleMinutes: number;
  /** Repeat an unresolved alert this often. */
  renotifyHours: number;
  /** Alert when vapor pressure deficit (kPa) leaves the target range for this plant stage. */
  vpdAlerts: boolean;
  vpdStage: VpdStage;
  minVpd: number;
  maxVpd: number;
  /** Leaf minus air temperature in °F (0 = plain air VPD; a transpiring canopy is often a few °F cooler). */
  leafOffsetF: number;
  /** VPD drifts slowly, so it must stay out of range this long before alerting. */
  vpdSustainMinutes: number;
};
export const DEFAULT_TENT: TentConfig = { enabled: false, name: "Grow tent", lightOnAbove: 1, minTempF: 50, minHumidity: 40, minLightHours: 10, sustainMinutes: 5, staleMinutes: 20, renotifyHours: 6,
  vpdAlerts: true, vpdStage: "citrus", minVpd: VPD_STAGES.citrus.min, maxVpd: VPD_STAGES.citrus.max, leafOffsetF: 0, vpdSustainMinutes: 30 };

export const getTentConfig = (db: Db): TentConfig => ({ ...DEFAULT_TENT, ...(getSetting<Partial<TentConfig>>(db, "tent") ?? {}) });

const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const num = (v: unknown, name: string, lo: number, hi: number) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${name} must be a number from ${lo} to ${hi}`);
  return n;
};
export function saveTentConfig(db: Db, body: Record<string, unknown>): TentConfig {
  const cur = getTentConfig(db), has = (k: string) => body[k] !== undefined;
  const field = (k: "tempField" | "humidityField" | "lightField") => {
    if (!has(k)) return cur[k];
    const v = String(body[k] ?? "").trim();
    if (v && !FIELD.test(v)) throw new Error(`${k} isn't a valid report field name`);
    return v || undefined;
  };
  const next: TentConfig = {
    enabled: has("enabled") ? body.enabled === true : cur.enabled,
    name: has("name") ? String(body.name).trim().slice(0, 60) || DEFAULT_TENT.name : cur.name,
    tempField: field("tempField"), humidityField: field("humidityField"), lightField: field("lightField"),
    lightOnAbove: has("lightOnAbove") ? num(body.lightOnAbove, "lightOnAbove", 0, 1e7) : cur.lightOnAbove,
    minTempF: has("minTempF") ? num(body.minTempF, "minTempF", -20, 120) : cur.minTempF,
    minHumidity: has("minHumidity") ? num(body.minHumidity, "minHumidity", 0, 100) : cur.minHumidity,
    minLightHours: has("minLightHours") ? num(body.minLightHours, "minLightHours", 0, 24) : cur.minLightHours,
    sustainMinutes: has("sustainMinutes") ? num(body.sustainMinutes, "sustainMinutes", 0, 240) : cur.sustainMinutes,
    staleMinutes: has("staleMinutes") ? num(body.staleMinutes, "staleMinutes", 2, 1440) : cur.staleMinutes,
    renotifyHours: has("renotifyHours") ? num(body.renotifyHours, "renotifyHours", 0.5, 168) : cur.renotifyHours,
    vpdAlerts: has("vpdAlerts") ? body.vpdAlerts === true : cur.vpdAlerts,
    vpdStage: cur.vpdStage, minVpd: cur.minVpd, maxVpd: cur.maxVpd,
    leafOffsetF: has("leafOffsetF") ? num(body.leafOffsetF, "leafOffsetF", -15, 15) : cur.leafOffsetF,
    vpdSustainMinutes: has("vpdSustainMinutes") ? num(body.vpdSustainMinutes, "vpdSustainMinutes", 0, 240) : cur.vpdSustainMinutes,
  };
  // Picking a stage fills in its range (unless you also send your own numbers); typing your own numbers makes the stage "custom".
  if (has("vpdStage")) {
    const st = String(body.vpdStage);
    if (!isVpdStage(st)) throw new Error('vpdStage must be "seedling", "veg", "citrus", "fruit" or "custom"');
    next.vpdStage = st;
    if (st !== "custom") { next.minVpd = VPD_STAGES[st].min; next.maxVpd = VPD_STAGES[st].max; }
  }
  if (has("minVpd") || has("maxVpd")) {
    if (has("minVpd")) next.minVpd = num(body.minVpd, "minVpd", 0, 5);
    if (has("maxVpd")) next.maxVpd = num(body.maxVpd, "maxVpd", 0, 5);
    const preset = next.vpdStage !== "custom" ? VPD_STAGES[next.vpdStage] : undefined;
    if (!has("vpdStage") && (!preset || preset.min !== next.minVpd || preset.max !== next.maxVpd)) next.vpdStage = "custom";
  }
  if (!(next.maxVpd > next.minVpd)) throw new Error("maxVpd must be greater than minVpd");
  setSetting(db, "tent", next);
  if (!next.vpdAlerts) db.prepare("UPDATE tent_alerts SET active = 0 WHERE key IN ('vpdLow', 'vpdHigh')").run(); // turning VPD alerts off quietly clears them
  return next;
}

// ---------------- notifications ----------------
export type NotifyConfig = { provider?: "ntfy" | "pushover"; ntfyServer?: string; ntfyTopic?: string; pushoverUser?: string; pushoverToken?: string };
export const getNotify = (db: Db): NotifyConfig => getSetting<NotifyConfig>(db, "tentNotify") ?? {};

const hint = (s?: string) => (s ? `…${s.slice(-3)}` : null);
export const notifyView = (n: NotifyConfig) => ({
  provider: n.provider ?? null, ntfyServer: n.ntfyServer ?? "https://ntfy.sh",
  ntfyTopicSet: !!n.ntfyTopic, ntfyTopicHint: hint(n.ntfyTopic), pushoverSet: !!(n.pushoverUser && n.pushoverToken),
  configured: n.provider === "ntfy" ? !!n.ntfyTopic : n.provider === "pushover" ? !!(n.pushoverUser && n.pushoverToken) : false,
});

/** Rebuilt from its parts, so a bare trailing "?" or "#" can't swallow the topic added to the end. */
const ntfyBase = (u: URL) => `${u.origin}${u.pathname}`.replace(/\/+$/, "");
function validateNtfyServer(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error("ntfyServer must be an http(s) URL"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("ntfyServer must be an http(s) URL");
  if (u.username || u.password) throw new Error("ntfyServer must not include credentials");
  if (u.search || u.hash) throw new Error("ntfyServer must not include a query string or fragment");
  if (isBlockedHost(u.hostname)) throw new Error("ntfyServer cannot point to a link-local address");
  if (u.protocol === "http:" && !isLoopbackHost(u.hostname) && !isPrivateHost(u.hostname)) throw new Error("Remote ntfyServer must use https://");
  return ntfyBase(u);
}

/** Secrets (topic, Pushover keys) are write-only: leave a field blank to keep what's saved, or `clear` to remove everything. */
export function saveNotify(db: Db, body: Record<string, unknown>): NotifyConfig {
  if (body.clear === true) { deleteSetting(db, "tentNotify"); return {}; }
  const cur = getNotify(db), s = (k: string) => (typeof body[k] === "string" && (body[k] as string).trim() ? (body[k] as string).trim() : undefined);
  const provider = body.provider === undefined ? cur.provider : body.provider === null || body.provider === "" ? undefined : String(body.provider);
  if (provider !== undefined && provider !== "ntfy" && provider !== "pushover") throw new Error('provider must be "ntfy" or "pushover"');
  const curServer = cur.ntfyServer ?? "https://ntfy.sh";
  let server = curServer;
  // Settings always sends the server, so an unusable one must not get in the way of switching to Pushover; it is refused when ntfy is chosen.
  try { server = validateNtfyServer(s("ntfyServer") ?? curServer); } catch (e) { if (provider === "ntfy") throw e; }
  let same = server === curServer;
  try { same ||= server === ntfyBase(new URL(curServer)); } catch { /* the saved server isn't a URL */ }
  const moved = !same; // the topic is a secret, so it never follows to another server
  const topic = s("ntfyTopic") ?? (moved ? undefined : cur.ntfyTopic);
  if (topic && !/^[A-Za-z0-9_-]{3,64}$/.test(topic)) throw new Error("ntfy topic: 3–64 letters, digits, _ or -");
  const next: NotifyConfig = { provider, ntfyServer: server, ntfyTopic: topic, pushoverUser: s("pushoverUser") ?? cur.pushoverUser, pushoverToken: s("pushoverToken") ?? cur.pushoverToken };
  setSetting(db, "tentNotify", next);
  return next;
}

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal; redirect?: "error" | "follow" | "manual" }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export async function sendNotification(n: NotifyConfig, fetchFn: FetchFn, title: string, message: string, priority: "high" | "normal"): Promise<void> {
  if (n.provider === "ntfy") {
    if (!n.ntfyTopic) throw new Error("ntfy topic isn't set");
    const res = await fetchFn(`${(n.ntfyServer ?? "https://ntfy.sh").replace(/\/+$/, "")}/${n.ntfyTopic}`, {
      method: "POST", headers: { "content-type": "text/plain; charset=utf-8", Title: title.replace(/[^\x20-\x7E]/g, ""), Priority: priority === "high" ? "high" : "default", Tags: priority === "high" ? "warning" : "seedling" }, body: message,
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`ntfy responded ${res.status}: ${(await res.text()).slice(0, 120)}`);
  } else if (n.provider === "pushover") {
    if (!n.pushoverUser || !n.pushoverToken) throw new Error("Pushover user key and app token aren't set");
    const res = await fetchFn("https://api.pushover.net/1/messages.json", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: n.pushoverToken, user: n.pushoverUser, title, message, priority: priority === "high" ? "1" : "0" }).toString(),
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Pushover responded ${res.status}: ${(await res.text()).slice(0, 120)}`);
  } else throw new Error("No notification service is set up");
}

// ---------------- readings ----------------
export type Reading = { tempF?: number; humidity?: number; light?: number; lightOn?: boolean };
type Row = { ts: number; temp: number | null; hum: number | null; light: number | null; light_on: number | null };
const KEEP_MS = 60 * 86400_000, HOUR = 3600_000, MIN = 60_000, GAP_CAP = 15 * MIN;

const inRange = (n: unknown, lo: number, hi: number) => (typeof n === "number" && Number.isFinite(n) && n >= lo && n <= hi ? n : undefined);

/** Store one reading; returns false if nothing usable was in it. */
export function ingestReading(db: Db, cfg: TentConfig, r: Reading, now: number): boolean {
  let temp = inRange(r.tempF, -40, 150), hum = inRange(r.humidity, 0, 100);
  const light = inRange(r.light, 0, 1e7);
  // A sensor that reports temperature and humidity separately would never give VPD a matching pair, so a missing one is
  // carried forward from the last reading if that was under 15 minutes ago.
  if ((temp === undefined) !== (hum === undefined)) {
    const prev = latest(db);
    if (prev && now - prev.ts <= GAP_CAP) { if (temp === undefined && prev.temp !== null) temp = prev.temp; if (hum === undefined && prev.hum !== null) hum = prev.hum; }
  }
  const on = r.lightOn !== undefined ? r.lightOn : light !== undefined ? light >= cfg.lightOnAbove : undefined;
  if (temp === undefined && hum === undefined && light === undefined && on === undefined) return false;
  db.prepare("INSERT OR REPLACE INTO tent_readings (ts, temp, hum, light, light_on) VALUES (?,?,?,?,?)").run(now, temp ?? null, hum ?? null, light ?? null, on === undefined ? null : on ? 1 : 0);
  db.prepare("DELETE FROM tent_readings WHERE ts < ?").run(now - KEEP_MS);
  return true;
}
export const fromEcowitt = (cfg: TentConfig, v: Record<string, number>): Reading => ({
  tempF: cfg.tempField ? v[cfg.tempField] : undefined, humidity: cfg.humidityField ? v[cfg.humidityField] : undefined, light: cfg.lightField ? v[cfg.lightField] : undefined,
});

const latest = (db: Db) => db.prepare("SELECT * FROM tent_readings ORDER BY ts DESC LIMIT 1").get() as Row | undefined;
const since = (db: Db, ts: number) => db.prepare("SELECT * FROM tent_readings WHERE ts >= ? ORDER BY ts").all(ts) as Row[];

/** Hours of light in the trailing window. Each reading counts for at most 15 minutes, so a data gap never counts as lit. */
export function lightHours(db: Db, now: number, windowH = 24) {
  const start = now - windowH * HOUR, rows = since(db, start - GAP_CAP);
  let lit = 0, covered = 0;
  rows.forEach((a, i) => {
    const end = Math.min(rows[i + 1]?.ts ?? now, now, a.ts + GAP_CAP), from = Math.max(a.ts, start);
    if (end <= from) return;
    covered += end - from;
    if (a.light_on === 1) lit += end - from;
  });
  const first = (db.prepare("SELECT MIN(ts) AS t FROM tent_readings WHERE light_on IS NOT NULL").get() as { t: number | null }).t;
  return { litHours: lit / HOUR, coveredHours: covered / HOUR, historyHours: first === null ? 0 : (now - first) / HOUR, hasLight: first !== null };
}

// ---------------- alerts ----------------
export type AlertKey = "temp" | "humidity" | "light" | "stale" | "vpdLow" | "vpdHigh";
export const ALERT_LABELS: Record<AlertKey, string> = { temp: "Low temperature", humidity: "Low humidity", light: "Not enough light", stale: "Sensor offline", vpdLow: "VPD too low", vpdHigh: "VPD too high" };
type AlertRow = { key: AlertKey; active: number; since: number | null; last_notified: number | null; detail: string | null; retry_after: number | null };
export type AlertEvent = { key: AlertKey; type: "fired" | "reminder" | "resolved"; message: string };

const clock = (ts: number) => new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** When did the current out-of-range streak begin (first violating reading after the last good one)? */
function streakStart(db: Db, now: number, bad: (r: Row) => boolean | null): number | null {
  const rows = since(db, now - 12 * HOUR).filter((r) => bad(r) !== null);
  let start: number | null = null;
  for (const r of rows) { if (bad(r)) start ??= r.ts; else start = null; }
  return start;
}

/** What each rule says right now: null = can't tell (leave the alert as it is). `active` adds a recovery margin so values hovering at the limit don't flap. */
export function checks(db: Db, cfg: TentConfig, now: number, active: (k: AlertKey) => boolean) {
  const last = latest(db), out: Record<AlertKey, { bad: boolean | null; since?: number; detail: string }> = {
    temp: { bad: null, detail: "" }, humidity: { bad: null, detail: "" }, light: { bad: null, detail: "" }, stale: { bad: null, detail: "" },
    vpdLow: { bad: null, detail: "" }, vpdHigh: { bad: null, detail: "" },
  };
  if (!last) return out;
  const staleMs = cfg.staleMinutes * MIN, isStale = now - last.ts > staleMs;
  out.stale = { bad: isStale, since: isStale ? last.ts : undefined, detail: `No reading since ${clock(last.ts)}.` };
  if (isStale) return out; // can't judge the rest while the sensor is silent

  const sustain = cfg.sustainMinutes * MIN;
  const range = (k: "temp" | "humidity", col: "temp" | "hum", limit: number, margin: number, text: (v: number) => string) => {
    if (last[col] === null) return;
    const lim = limit + (active(k) ? margin : 0), bad = (r: Row) => (r[col] === null ? null : (r[col] as number) < lim);
    if (!bad(last)) { out[k] = { bad: false, detail: "" }; return; }
    const s = streakStart(db, now, bad) ?? last.ts;
    out[k] = { bad: active(k) || now - s >= sustain, since: s, detail: text(last[col] as number) };
  };
  range("temp", "temp", cfg.minTempF, 2, (v) => `Temperature is ${v.toFixed(0)}°F, below ${cfg.minTempF}°F (since ${clock(streakStart(db, now, (r) => (r.temp === null ? null : r.temp < cfg.minTempF + (active("temp") ? 2 : 0))) ?? last.ts)}).`);
  range("humidity", "hum", cfg.minHumidity, 3, (v) => `Humidity is ${v.toFixed(0)}%, below ${cfg.minHumidity}% (since ${clock(streakStart(db, now, (r) => (r.hum === null ? null : r.hum < cfg.minHumidity + (active("humidity") ? 3 : 0))) ?? last.ts)}).`);

  if (cfg.vpdAlerts) {
    const vpdOf = (r: Row) => (r.temp !== null && r.hum !== null ? vpdKpa(r.temp, r.hum, cfg.leafOffsetF) : null);
    const v = vpdOf(last);
    if (v !== null) {
      const MARGIN = 0.05, sustainMs = cfg.vpdSustainMinutes * MIN, stage = cfg.vpdStage === "custom" ? "your target range" : VPD_STAGES[cfg.vpdStage].label.toLowerCase();
      const facts = `VPD is ${v.toFixed(2)} kPa (air ${last.temp!.toFixed(0)}°F, ${last.hum!.toFixed(0)}% humidity${cfg.leafOffsetF ? `, leaf ${cfg.leafOffsetF > 0 ? "+" : ""}${cfg.leafOffsetF}°F` : ""})`;
      const check = (k: "vpdLow" | "vpdHigh", bad: (r: Row) => boolean | null, text: string) => {
        const lim = bad(last);
        if (!lim) { out[k] = { bad: false, detail: "" }; return; }
        const st = streakStart(db, now, bad) ?? last.ts;
        out[k] = { bad: active(k) || now - st >= sustainMs, since: st, detail: text };
      };
      check("vpdLow", (r) => { const x = vpdOf(r); return x === null ? null : x < cfg.minVpd + (active("vpdLow") ? MARGIN : 0); },
        `${facts}, below ${cfg.minVpd} kPa for ${stage} — the air is too humid or cool (mold risk, slow growth). Lower the humidity or raise the temperature.`);
      check("vpdHigh", (r) => { const x = vpdOf(r); return x === null ? null : x > cfg.maxVpd - (active("vpdHigh") ? MARGIN : 0); },
        `${facts}, above ${cfg.maxVpd} kPa for ${stage} — the air is too dry or warm (plants close their pores and stress). Raise the humidity or lower the temperature.`);
      // One cause, one alert: a low-humidity (or low-temperature) alert already explains the VPD swing, so don't fire a second
      // alert for it. If VPD is still off after that one clears, it fires on its own.
      if (out.humidity.bad === true && out.vpdHigh.bad && !active("vpdHigh")) out.vpdHigh = { bad: null, detail: "" };
      if (out.temp.bad === true && out.vpdLow.bad && !active("vpdLow")) out.vpdLow = { bad: null, detail: "" };
    }
  }

  const lh = lightHours(db, now);
  if (lh.hasLight && lh.historyHours >= 23.5) {
    const lim = cfg.minLightHours + (active("light") ? 0.5 : 0);
    out.light = { bad: lh.litHours < lim, detail: `Only ${(Math.floor(lh.litHours * 10) / 10).toFixed(1)} hours of light in the last 24 hours (minimum ${cfg.minLightHours}) — are the lights out?` };
  }
  return out;
}

/** Updates alert states from the latest readings and returns what should be announced. */
export function evaluate(db: Db, cfg: TentConfig, now: number): AlertEvent[] {
  const rows = db.prepare("SELECT * FROM tent_alerts").all() as AlertRow[], by = new Map(rows.map((r) => [r.key, r]));
  const res = checks(db, cfg, now, (k) => by.get(k)?.active === 1);
  const events: AlertEvent[] = [];
  const upsert = db.prepare(`INSERT INTO tent_alerts (key, active, since, last_notified, detail, retry_after) VALUES (?,?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET active=excluded.active, since=excluded.since, last_notified=excluded.last_notified, detail=excluded.detail, retry_after=excluded.retry_after`);
  for (const key of Object.keys(res) as AlertKey[]) {
    const c = res[key], prev = by.get(key), wasActive = prev?.active === 1;
    if (c.bad === null) continue;
    if (c.bad && !wasActive) { upsert.run(key, 1, c.since ?? now, now, c.detail, null); events.push({ key, type: "fired", message: c.detail }); }
    else if (c.bad && wasActive) {
      // last_notified is set optimistically when an event is emitted; a failed send clears it (with a back-off) so it retries.
      const retry = prev!.last_notified === null, waiting = retry && prev!.retry_after !== null && now < prev!.retry_after;
      const due = !retry && now - (prev!.last_notified ?? now) >= cfg.renotifyHours * HOUR;
      const emit = !waiting && (retry || due);
      upsert.run(key, 1, prev!.since, emit ? now : prev!.last_notified, c.detail, emit ? null : prev!.retry_after);
      if (emit) events.push({ key, type: retry ? "fired" : "reminder", message: c.detail });
    } else if (!c.bad && wasActive) { upsert.run(key, 0, prev!.since, prev!.last_notified, prev!.detail, null); events.push({ key, type: "resolved", message: `${ALERT_LABELS[key]} is back to normal.` }); }
  }
  return events;
}

export const activeAlerts = (db: Db) =>
  (db.prepare("SELECT * FROM tent_alerts WHERE active = 1 ORDER BY since").all() as AlertRow[]).map((a) => ({ key: a.key, label: ALERT_LABELS[a.key], since: a.since, detail: a.detail ?? "", notifiedAt: a.last_notified }));

/** 24 h of 5-minute averages for charts. */
export type VpdPoint = { t: number; vpd: number; /** Same period with no leaf offset. */ airVpd: number; min: number; max: number; tempF: number; humidity: number; samples: number };
/** The two charts: 15-minute values for a day, 2-hour values for a month. */
export const VPD_RANGES = { "24h": { hours: 24, bucketMs: 15 * 60_000 }, "30d": { hours: 30 * 24, bucketMs: 2 * HOUR } } as const;
export type VpdRange = keyof typeof VPD_RANGES;

/**
 * VPD averaged into fixed periods over the chosen range. VPD is computed per reading and then averaged (not from averaged temperature and
 * humidity, which differs because the curve isn't linear). Periods with no readings are simply absent, so charts show a gap.
 */
export function vpdSeries(db: Db, now: number, range: VpdRange = "30d", leafOffsetF = 0): VpdPoint[] {
  const { hours, bucketMs } = VPD_RANGES[range];
  const rows = db.prepare("SELECT ts, temp, hum FROM tent_readings WHERE ts >= ? AND ts <= ? AND temp IS NOT NULL AND hum IS NOT NULL ORDER BY ts")
    .all(now - hours * HOUR, now) as { ts: number; temp: number; hum: number }[];
  const out: VpdPoint[] = [];
  let acc: { t: number; sum: number; air: number; min: number; max: number; temp: number; hum: number; n: number } | null = null;
  const flush = () => { if (acc) out.push({ t: acc.t, vpd: acc.sum / acc.n, airVpd: acc.air / acc.n, min: acc.min, max: acc.max, tempF: acc.temp / acc.n, humidity: acc.hum / acc.n, samples: acc.n }); };
  for (const r of rows) {
    const t = Math.floor(r.ts / bucketMs) * bucketMs, v = vpdKpa(r.temp, r.hum, leafOffsetF);
    if (!acc || acc.t !== t) { flush(); acc = { t, sum: 0, air: 0, min: v, max: v, temp: 0, hum: 0, n: 0 }; }
    acc.sum += v; acc.air += vpdKpa(r.temp, r.hum); acc.min = Math.min(acc.min, v); acc.max = Math.max(acc.max, v); acc.temp += r.temp; acc.hum += r.hum; acc.n++;
  }
  flush();
  return out;
}

export function history(db: Db, now: number, hours = 24, leafOffsetF = 0) {
  const b = 5 * MIN; // inlined: a bound number would make the division floating-point and defeat the bucketing
  return (db.prepare(`SELECT CAST(ts / ${b} AS INTEGER) * ${b} AS t, AVG(temp) AS temp, AVG(hum) AS hum, AVG(light_on) AS lightOn FROM tent_readings WHERE ts >= ? GROUP BY CAST(ts / ${b} AS INTEGER) ORDER BY t`).all(now - hours * HOUR) as
    { t: number; temp: number | null; hum: number | null; lightOn: number | null }[]).map((r) => ({
    t: r.t, tempF: r.temp, humidity: r.hum, lightOn: r.lightOn, vpdKpa: r.temp !== null && r.hum !== null ? vpdKpa(r.temp, r.hum, leafOffsetF) : null,
    airVpdKpa: r.temp !== null && r.hum !== null ? vpdKpa(r.temp, r.hum) : null,
  }));
}

export function createTentService(db: Db, opts: { fetchFn?: FetchFn; now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  const fetchFn: FetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i));
  let timer: ReturnType<typeof setInterval> | null = null;

  /** Evaluate the rules and notify. A failed notification is retried (at most every 5 minutes) instead of being lost. */
  async function check(): Promise<{ events: AlertEvent[]; errors: string[] }> {
    const cfg = getTentConfig(db);
    if (!cfg.enabled) return { events: [], errors: [] };
    const events = evaluate(db, cfg, now()), errors: string[] = [], n = getNotify(db);
    for (const e of events) {
      try {
        if (notifyView(n).configured) {
          await sendNotification(n, fetchFn, `${cfg.name}: ${e.type === "resolved" ? "OK" : ALERT_LABELS[e.key]}`, e.message, e.type === "resolved" ? "normal" : "high");
        }
      } catch (err) {
        errors.push(`${e.key}: ${err instanceof Error ? err.message : err}`);
        if (e.type !== "resolved") db.prepare("UPDATE tent_alerts SET last_notified = NULL, retry_after = ?, detail = ? WHERE key = ?").run(now() + 5 * MIN, `${e.message} (phone notification failed: ${err instanceof Error ? err.message : err})`, e.key);
      }
    }
    return { events, errors };
  }

  return {
    check,
    /** Called with every Ecowitt report. */
    ingestEcowitt(values: Record<string, number>) {
      const cfg = getTentConfig(db);
      if (!cfg.enabled || !ingestReading(db, cfg, fromEcowitt(cfg, values), now())) return;
      void check().catch(() => undefined);
    },
    /** Readings pushed by any other sensor (Home Assistant, an ESP32, a Shortcut…). */
    async ingestPush(body: Reading) {
      const cfg = getTentConfig(db);
      if (!cfg.enabled) throw new Error("The grow tent isn't enabled in Settings.");
      if (!ingestReading(db, cfg, body, now())) throw new Error("Send at least one of tempF (°F), humidity (%), light, lightOn.");
      return check();
    },
    status() {
      const cfg = getTentConfig(db), t = now(), last = latest(db), lh = lightHours(db, t);
      const names = fieldNames(db);
      return {
        enabled: cfg.enabled, name: cfg.name,
        sensors: [...new Set([cfg.tempField, cfg.humidityField, cfg.lightField].flatMap((f) => (f && names[f] ? [names[f]] : [])))],
        thresholds: { minTempF: cfg.minTempF, minHumidity: cfg.minHumidity, minLightHours: cfg.minLightHours, staleMinutes: cfg.staleMinutes, vpdAlerts: cfg.vpdAlerts, vpdStage: cfg.vpdStage, minVpd: cfg.minVpd, maxVpd: cfg.maxVpd, leafOffsetF: cfg.leafOffsetF },
        now: last ? { at: last.ts, ageSec: Math.round((t - last.ts) / 1000), stale: t - last.ts > cfg.staleMinutes * MIN, tempF: last.temp, humidity: last.hum, light: last.light, lightOn: last.light_on === null ? null : last.light_on === 1, vpdKpa: last.temp !== null && last.hum !== null ? vpdKpa(last.temp, last.hum, cfg.leafOffsetF) : null, airVpdKpa: last.temp !== null && last.hum !== null ? vpdKpa(last.temp, last.hum) : null } : null,
        light: lh.hasLight ? { hours24: lh.litHours, historyHours: lh.historyHours, ready: lh.historyHours >= 23.5 } : null,
        alerts: activeAlerts(db), history: history(db, t, 24, cfg.leafOffsetF),
      };
    },
    settingsView(fields: { name: string; value: number }[]) {
      return { ...getTentConfig(db), notify: notifyView(getNotify(db)), fields };
    },
    vpdHistory(range: string = "30d") {
      const cfg = getTentConfig(db), t = now(), r: VpdRange = range === "24h" ? "24h" : "30d";
      return { range: r, hours: VPD_RANGES[r].hours, bucketMinutes: VPD_RANGES[r].bucketMs / 60_000, now: t, minVpd: cfg.minVpd, maxVpd: cfg.maxVpd, leafOffsetF: cfg.leafOffsetF, points: vpdSeries(db, t, r, cfg.leafOffsetF) };
    },
    async sendTest() {
      const cfg = getTentConfig(db), n = getNotify(db);
      if (!notifyView(n).configured) throw new Error("Set up ntfy or Pushover first.");
      await sendNotification(n, fetchFn, `${cfg.name}: test`, "This is a test alert from Seedplan. Phone alerts are working.", "normal");
    },
    start() { if (!timer) { timer = setInterval(() => void check().catch(() => undefined), 60_000); timer.unref?.(); } },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
export type TentService = ReturnType<typeof createTentService>;
