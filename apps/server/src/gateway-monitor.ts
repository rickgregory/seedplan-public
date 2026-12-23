import { agoText, moisturePct, sensorLabel, sensorPlace, sensorStatus, type BatteryState, type GatewayInfo, type GatewaySensor, type GatewaySnapshot, type GatewayValveState } from "@seedplan/core";
import { bedOfSensor, getBeds, removeSensorFromBeds } from "./beds";
import type { Db } from "./db";
import { GatewayClient, validateGatewayHost } from "./irrigation/gateway";
import { getSensorNames, setSensorName } from "./sensor-names";
import { deleteSetting, getSetting, setSetting } from "./settings";
import { getNotify, notifyView, sendNotification, type FetchFn as NotifyFetch } from "./tent";

/**
 * View-only monitor for an Ecowitt gateway and the sensors registered on it, with phone alerts. It only ever sends GET requests.
 *
 * Responses are picked apart field by field and never stored or returned whole: some of them contain the Wi-Fi and access-point
 * passwords. Verified on a GW3000B (V1.2.1) with a WN31 and a WH51; how other sensor types report values and battery is NOT yet confirmed.
 */
const MIN = 60_000, HOUR = 60 * MIN;
const POLL_MS = MIN, RETRY_MS = 5 * MIN;
const RULES = {
  unreachable: { sustain: 10 * MIN, renotify: 6 * HOUR },
  silent: { sustain: 10 * MIN, renotify: 6 * HOUR },
  battery: { sustain: 5 * MIN, renotify: 24 * HOUR },
  weak: { sustain: 30 * MIN, renotify: 24 * HOUR },
  soil: { sustain: 30 * MIN, renotify: 24 * HOUR },
} as const;
/** A dry bed only counts as recovered once it's this many points above its alert level. */
const SOIL_MARGIN = 3;
type Rule = keyof typeof RULES;

export type GatewayMonitorConfig = { host?: string; alerts: boolean };
export const getMonitorConfig = (db: Db): GatewayMonitorConfig => ({ alerts: true, ...(getSetting<Partial<GatewayMonitorConfig>>(db, "gatewayMonitor") ?? {}) });

/** Sensor models whose battery value is a plain flag (0 = OK, 1 = low). Others are shown raw and never alert. */
const BINARY_BATTERY = new Set(["wh31"]);
/**
 * Sensor models that report battery voltage (one AA). Ecowitt publishes no low-battery cutoff that we could find, so these
 * thresholds are our own choice: low at 1.2 V or less, and only "recovered" above 1.3 V so a value hovering at the edge
 * doesn't alert over and over.
 */
const VOLTAGE_BATTERY = new Set(["wh51"]);
const LOW_VOLTS = 1.2, RECOVERED_VOLTS = 1.3;
/** Which live-data group carries each model's channel readings. */
const LIVE_GROUP: Record<string, string> = { wh31: "ch_aisle", wh51: "ch_soil", wh34: "ch_temp", wh55: "ch_leak", wh41: "ch_pm25", wh35: "ch_leaf" };
const LIVE_FIELDS: [string, string][] = [["temp", "Temperature"], ["humidity", "Humidity"], ["moisture", "Moisture"], ["status", "Status"], ["PM25", "PM2.5"], ["voltage", "Voltage"]];
/** The soil group calls its moisture value "humidity". */
const LABELS: Record<string, Record<string, string>> = { ch_soil: { humidity: "Moisture" } };
const UNPAIRED = new Set(["FFFFFFFF", "FFFFFFFE"]);

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, 200) : "");
const int = (v: unknown) => (str(v).trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

const withUnit = (value: string, unit: string) => (unit === "F" || unit === "C" ? `${value}°${unit}` : value);
function readingsFrom(entry: Json, group: string, skipVoltage: boolean): { label: string; value: string }[] {
  return LIVE_FIELDS.flatMap(([k, label]) => {
    const v = str(entry[k]);
    if (!v || (skipVoltage && k === "voltage")) return [];
    return [{ label: LABELS[group]?.[k] ?? label, value: k === "temp" ? withUnit(v, str(entry.unit)) : k === "voltage" ? `${v} V` : v }];
  });
}

type Sensor = Omit<GatewaySensor, "key" | "firstSeen" | "lastSeen" | "status"> & { heard: boolean };

export function parseSensors(pages: unknown[], live: unknown): (Sensor & { key: string })[] {
  const data = obj(live);
  return pages.flatMap((p) => list(p)).flatMap((s) => {
    const id = str(s.id).toUpperCase(), model = str(s.img).toLowerCase();
    if (!id || !model || UNPAIRED.has(id)) return [];
    const name = str(s.name) || model.toUpperCase(), channel = int(name.match(/CH(\d+)\s*$/)?.[1]);
    const group = LIVE_GROUP[model];
    const entry = group && channel !== null ? list(data[group]).find((e) => int(e.channel) === channel) : undefined;
    const signal = int(s.signal), batt = str(s.batt);
    const byVolts = VOLTAGE_BATTERY.has(model), volts = byVolts && entry && str(entry.voltage) !== "" ? Number(str(entry.voltage)) : NaN;
    const state: BatteryState = Number.isFinite(volts) ? (volts <= LOW_VOLTS ? "low" : "ok")
      : !BINARY_BATTERY.has(model) ? "unknown" : batt === "0" ? "ok" : batt === "1" ? "low" : "unknown";
    // Heard = the gateway shows signal and, where we know where its values appear, still has values for it.
    const heard = (signal ?? 0) > 0 && (!group || channel === null || entry !== undefined);
    return [{ key: `${model}-${id}`, id, model, name, channel, battery: { raw: batt, state, ...(Number.isFinite(volts) ? { volts } : {}) }, signal, rssi: int(s.rssi), readings: entry && group ? readingsFrom(entry, group, byVolts) : [], listed: true, heard }];
  });
}

export function parseGateway(version: unknown, device: unknown, live: unknown): GatewayInfo {
  const v = obj(version), d = obj(device), data = obj(live);
  const m = str(v.version).match(/(GW\w+?)_?(V[\d.]+)/i);
  const inside = obj(list(data.wh25)[0]);
  const indoor = [
    ["Temperature", str(inside.intemp) && withUnit(str(inside.intemp), str(inside.unit))], ["Humidity", str(inside.inhumi)],
    ["Pressure", str(inside.rel)], ["Absolute pressure", str(inside.abs)],
  ].flatMap(([label, value]) => (value ? [{ label, value }] : []));
  const updateAvailable = str(v.newVersion) === "1";
  return {
    model: m?.[1] ?? "Gateway", firmware: m?.[2] ?? str(v.version), updateAvailable,
    updateNotes: updateAvailable ? str(d.curr_msg).trim() || null : null,
    uptimeSec: int(obj(list(data.debug)[0]).runtime), indoor,
  };
}

type Stored = { key: string; first_seen: number; last_seen: number | null; json: string };
type AlertRow = { key: string; bad_since: number; active: number; notified_at: number | null; retry_after: number | null };
type Condition = { key: string; rule: Rule; bad: boolean | null; title: string; message: string; resolved: string };

export function createGatewayMonitor(db: Db, opts: { fetchFn?: ConstructorParameters<typeof GatewayClient>[1]; notifyFetch?: NotifyFetch; now?: () => number; minGapMs?: number } = {}) {
  const now = opts.now ?? Date.now;
  const notifyFetch: NotifyFetch = opts.notifyFetch ?? ((u, i) => fetch(u, i));
  let client: { host: string; c: GatewayClient } | null = null;
  let state: { checkedAt: number | null; reachable: boolean; lastReachableAt: number | null; error: string | null; gateway: GatewayInfo | null; valves: GatewayValveState[] };
  const reset = () => { state = { checkedAt: null, reachable: false, lastReachableAt: null, error: null, gateway: null, valves: [] }; };
  reset();
  let chain: Promise<unknown> = Promise.resolve();
  let timer: ReturnType<typeof setInterval> | null = null;

  const stored = () => db.prepare("SELECT * FROM gateway_sensors ORDER BY first_seen, key").all() as Stored[];
  const parsed = (r: Stored) => JSON.parse(r.json) as Sensor;

  function remember(found: (Sensor & { key: string })[], t: number) {
    const before = new Map(stored().map((r) => [r.key, r]));
    const put = db.prepare(`INSERT INTO gateway_sensors (key, first_seen, last_seen, json) VALUES (?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET last_seen=excluded.last_seen, json=excluded.json`);
    for (const { key, ...s } of found) {
      const prev = before.get(key);
      before.delete(key);
      if (!s.heard && prev && !s.readings.length) { // keep showing what it last said
        const old = parsed(prev);
        s.readings = old.readings;
        if (s.battery.state === "unknown") s.battery = old.battery;
      }
      put.run(key, prev?.first_seen ?? t, s.heard ? t : (prev?.last_seen ?? null), JSON.stringify(s));
    }
    // Anything we knew about that the gateway no longer lists stays visible as silent until it's forgotten.
    for (const r of before.values()) put.run(r.key, r.first_seen, r.last_seen, JSON.stringify({ ...parsed(r), listed: false, heard: false, signal: null, rssi: null }));
  }

  function conditions(host: string, active: Set<string>): Condition[] {
    const out: Condition[] = [{
      key: "unreachable", rule: "unreachable", bad: !state.reachable, title: "Gateway not answering",
      message: `The Ecowitt gateway at ${host} isn't answering.`, resolved: "The gateway is answering again.",
    }];
    const names = getSensorNames(db);
    for (const r of stored()) {
      const s = parsed(r), label = sensorPlace({ name: s.name, friendlyName: names[r.key], bed: bedOfSensor(db, r.key)?.name }), up = state.reachable; // with the gateway down we know nothing new about its sensors
      out.push({ key: `silent:${r.key}`, rule: "silent", bad: up ? !s.heard : null, title: `${label} is silent`,
        message: s.listed ? `${label} has gone silent (last heard ${agoText(r.last_seen, now())}). Check its battery and distance.` : `${label} is no longer registered on the gateway.`,
        resolved: `${label} is reporting again.` });
      const volts = s.battery.volts, stillLow = active.has(`battery:${r.key}`) && volts !== undefined && volts <= RECOVERED_VOLTS;
      out.push({ key: `battery:${r.key}`, rule: "battery", bad: up && s.heard && s.battery.state !== "unknown" ? s.battery.state === "low" || stillLow : null,
        title: `${label}: low battery`, message: `${label} has a low battery${volts === undefined ? "" : ` (${volts.toFixed(2)} V)`}.`, resolved: `${label}'s battery is OK.` });
      out.push({ key: `weak:${r.key}`, rule: "weak", bad: up && s.heard && s.signal !== null ? s.signal <= 1 : null,
        title: `${label}: weak signal`, message: `${label}'s signal is weak (${s.signal} of 4). Move it or the gateway.`, resolved: `${label}'s signal has recovered.` });
    }
    const byKey = new Map(stored().map((r) => [r.key, parsed(r)]));
    for (const bed of getBeds(db)) {
      if (bed.lowMoisture === null) continue;
      for (const sensorKey of bed.sensorKeys) {
        const s = byKey.get(sensorKey), pct = s ? moisturePct(s.readings) : null;
        if (!s || s.model !== "wh51") continue;
        const key = `soil:${bed.id}:${sensorKey}`;
        const limit = bed.lowMoisture + (active.has(key) ? SOIL_MARGIN : 0);
        out.push({ key, rule: "soil", bad: state.reachable && s.heard && pct !== null ? pct < limit : null,
          title: `Soil moisture in ${bed.name} is low`,
          message: `Soil moisture in ${bed.name} is low: ${pct}% (alert below ${bed.lowMoisture}%), from ${sensorLabel({ name: s.name, friendlyName: names[sensorKey] })}.`,
          resolved: `Soil moisture in ${bed.name} is back up (${pct}%).` });
      }
    }
    return out;
  }

  /** Apply the alert rules: fire after the condition has lasted, remind while it lasts, send an all-clear. */
  async function evaluate(host: string): Promise<string[]> {
    if (!getMonitorConfig(db).alerts) { db.exec("DELETE FROM gateway_alerts"); return []; }
    const errors: string[] = [], n = getNotify(db), configured = notifyView(n).configured;
    const rows = new Map((db.prepare("SELECT * FROM gateway_alerts").all() as AlertRow[]).map((r) => [r.key, r]));
    const drop = (key: string) => db.prepare("DELETE FROM gateway_alerts WHERE key = ?").run(key);
    const put = db.prepare("INSERT OR REPLACE INTO gateway_alerts (key, bad_since, active, notified_at, retry_after) VALUES (?,?,?,?,?)");
    const send = async (title: string, message: string, priority: "high" | "normal") => {
      try { if (configured) await sendNotification(n, notifyFetch, title, message, priority); return true; }
      catch (e) { errors.push(`${title}: ${e instanceof Error ? e.message : e}`); return false; }
    };
    for (const c of conditions(host, new Set([...rows.values()].filter((r) => r.active).map((r) => r.key)))) {
      const row = rows.get(c.key), t = now(), rule = RULES[c.rule];
      if (c.bad === null) { if (row && !row.active) drop(c.key); continue; }
      const waiting = !!row?.retry_after && t < row.retry_after;
      if (c.bad) {
        const since = row?.bad_since ?? t;
        const active = !!row?.active || t - since >= rule.sustain;
        let notified = row?.notified_at ?? null, retry = row?.retry_after ?? null;
        if (active && !waiting && (notified === null || t - notified >= rule.renotify)) {
          if (await send(c.title, c.message, "high")) { notified = t; retry = null; } else { notified = null; retry = t + RETRY_MS; }
        }
        put.run(c.key, since, active ? 1 : 0, notified, retry);
      } else if (row) {
        // Only announce recovery for something the phone was told about.
        if (!row.active || row.notified_at === null) drop(c.key);
        else if (!waiting) {
          if (await send(`OK: ${c.title}`, c.resolved, "normal")) drop(c.key);
          else put.run(c.key, row.bad_since, 1, row.notified_at, t + RETRY_MS);
        }
      }
    }
    return errors;
  }

  async function pollOnce(): Promise<string[]> {
    const { host } = getMonitorConfig(db);
    if (!host) return [];
    if (client?.host !== host) client = { host, c: new GatewayClient({ host }, opts.fetchFn, 8000, opts.minGapMs) };
    const c = client.c;
    try {
      const version = await c.getJson("get_version");
      const device = await c.getJson("get_device_info");
      const live = await c.getJson("get_livedata_info");
      const count = Math.min(Math.max(int(obj(version).sensorid_page) ?? 2, 1), 8);
      const pages: unknown[] = [];
      for (let p = 1; p <= count; p++) {
        const page = await c.getJson(`get_sensors_info?page=${p}`);
        if (!Array.isArray(page)) throw new Error("Gateway sensor list wasn't a list.");
        pages.push(page);
      }
      // Gateways without IoT support don't have this; it's optional.
      const valves = await c.listValves().catch(() => []);
      if (getMonitorConfig(db).host !== host) return []; // the address changed while we were reading
      const t = now();
      state = {
        checkedAt: t, reachable: true, lastReachableAt: t, error: null, gateway: parseGateway(version, device, live),
        valves: valves.map((v) => ({ id: v.id, name: v.nickname || `Valve ${v.id}`, online: v.online, battery: v.battery, signal: v.signal, running: v.running })),
      };
      remember(parseSensors(pages, live), t);
    } catch (e) {
      if (getMonitorConfig(db).host !== host) return [];
      state = { ...state, checkedAt: now(), reachable: false, error: e instanceof Error ? e.message : String(e) };
    }
    return evaluate(host);
  }

  /** One check at a time, whether it comes from the timer or from saving settings. Returns notification errors. */
  function poll(): Promise<string[]> {
    const run = chain.then(pollOnce);
    chain = run.catch(() => undefined);
    return run;
  }

  function snapshot(): GatewaySnapshot {
    const cfg = getMonitorConfig(db), names = getSensorNames(db);
    const bedFields = (key: string) => { const b = bedOfSensor(db, key); return b ? { bed: b.name, ...(b.lowMoisture === null ? {} : { bedLowMoisture: b.lowMoisture }) } : {}; };
    return {
      configured: !!cfg.host, host: cfg.host ?? null, alertsEnabled: cfg.alerts, notifyConfigured: notifyView(getNotify(db)).configured, now: now(),
      checkedAt: state.checkedAt, reachable: state.reachable, lastReachableAt: state.lastReachableAt, error: state.error, gateway: state.gateway, valves: state.valves,
      sensors: cfg.host ? stored().map((r) => {
        const { heard, ...s } = parsed(r);
        return { key: r.key, ...s, ...(names[r.key] ? { friendlyName: names[r.key] } : {}), ...bedFields(r.key), firstSeen: r.first_seen, lastSeen: r.last_seen, status: sensorStatus({ heard, battery: s.battery.state, signal: s.signal }) };
      }) : [],
    };
  }

  return {
    poll,
    snapshot,
    async save(body: Record<string, unknown>) {
      const cur = getMonitorConfig(db);
      const next: GatewayMonitorConfig = { ...cur };
      if (typeof body.alerts === "boolean") next.alerts = body.alerts;
      if (typeof body.host === "string") next.host = body.host.trim() ? validateGatewayHost(body.host) : undefined;
      if (next.host) setSetting(db, "gatewayMonitor", next);
      else deleteSetting(db, "gatewayMonitor");
      if (next.host !== cur.host) {
        reset();
        db.exec("DELETE FROM gateway_alerts");
        if (!next.host) db.exec("DELETE FROM gateway_sensors");
      }
      await poll();
      return snapshot();
    },
    /** Give a sensor your own name; blank goes back to the gateway's. */
    rename(key: string, name: string) {
      if (!db.prepare("SELECT 1 FROM gateway_sensors WHERE key = ?").get(key)) throw new Error("Unknown sensor.");
      setSensorName(db, key, name);
      return snapshot();
    },
    forget(key: string) {
      const row = db.prepare("SELECT * FROM gateway_sensors WHERE key = ?").get(key) as Stored | undefined;
      if (!row) throw new Error("Unknown sensor.");
      if (parsed(row).listed) throw new Error("The gateway still has this sensor registered. Remove it on the gateway first.");
      db.prepare("DELETE FROM gateway_sensors WHERE key = ?").run(key);
      setSensorName(db, key, "");
      removeSensorFromBeds(db, key);
      for (const rule of ["silent", "battery", "weak"]) db.prepare("DELETE FROM gateway_alerts WHERE key = ?").run(`${rule}:${key}`);
      return snapshot();
    },
    start() {
      if (timer) return;
      const tick = () => void poll().then((errors) => errors.forEach((e) => console.warn("gateway alert:", e)), (e) => console.warn("gateway monitor:", e instanceof Error ? e.message : e));
      timer = setInterval(tick, POLL_MS);
      timer.unref();
      tick();
    },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}

export type GatewayMonitor = ReturnType<typeof createGatewayMonitor>;
