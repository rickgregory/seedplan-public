import { ABS_MAX_DAILY_MINUTES, ZoneConfig, addDays, checkRunMinutes, decide, localParts, type BedIrrigation, type Decision, type DecisionInput, type DailyWeather } from "@seedplan/core";
import type { Db } from "../db";
import { fieldNames } from "../sensor-names";
import { getSetting, setSetting } from "../settings";
import { latestReading } from "../station";
import { GatewayClient, validateGatewayHost, type GatewayConfig, type ValveInfo } from "./gateway";
import { readInput } from "../input";

/**
 * Irrigation: reads soil moisture (from the Ecowitt station), the forecast and run history, tells you when a zone needs water,
 * and — only if you turn it on — starts TIMED valve runs through the gateway.
 *
 * Safety model (all enforced here, not just in the UI):
 *  - Default is advice only. "automatic" is refused until you confirm a supervised test run.
 *  - Every run is timed (the valve closes itself) and capped; a watchdog checks the valve afterwards and sends a stop if needed.
 *  - Stale or missing sensor data, rain, freezing, cooldowns and daily caps all block automatic runs.
 *  - Three failures in a row pause automation until you un-pause it.
 *  - Nothing is retried in a loop.
 */
export type Mode = "off" | "advise" | "automatic";
export type IrrigationConfig = {
  gateway?: GatewayConfig;
  mode: Mode;
  paused: boolean;
  /** The user has confirmed watching a timed test run start and stop by itself. Required for "automatic". */
  verified: boolean;
  failures: number;
  zones: ZoneConfig[];
};
const DEFAULT: IrrigationConfig = { mode: "advise", paused: false, verified: false, failures: 0, zones: [] };

const MAX_FAILURES = 3;
const WATCHDOG_GRACE_MS = 90_000;
const CONFIRM_DELAY_MS = 8_000;

type RunRow = { id: number; zone_id: string; start_ms: number; end_ms: number; minutes: number; source: string; status: string; stopped_ms: number | null };
type Timer = (fn: () => void, ms: number) => void;
type Forecast = { forecast: DailyWeather[] };

export type ZoneStatus = {
  zone: ZoneConfig;
  moisturePct: number | null;
  /** Names of the soil sensors this zone reads (those the gateway monitor knows). */
  sensorNames: string[];
  dataAgeMin: number | null;
  decision: Decision;
  running: { runId: number; endsAt: number; source: string } | null;
  lastRun: { startedAt: number; minutes: number; source: string; status: string } | null;
  minutesToday: number;
  /** Things to know about the inputs, e.g. that the forecast was unavailable. */
  notes: string[];
};

export function createIrrigationService(db: Db, deps: {
  timezone: string;
  forecast: () => Promise<Forecast>;
  now?: () => number;
  makeGateway?: (cfg: GatewayConfig) => GatewayClient;
  schedule?: Timer;
}) {
  const now = deps.now ?? Date.now;
  const schedule: Timer = deps.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); });
  const makeGateway = deps.makeGateway ?? ((c) => new GatewayClient(c));

  db.exec(`
    CREATE TABLE IF NOT EXISTS irrigation_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, zone_id TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
      minutes INTEGER NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL, stopped_ms INTEGER);
    CREATE TABLE IF NOT EXISTS irrigation_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, zone_id TEXT, kind TEXT NOT NULL, detail TEXT NOT NULL);
  `);

  const log = (kind: string, detail: string, zoneId: string | null = null) => { db.prepare("INSERT INTO irrigation_log (ts, zone_id, kind, detail) VALUES (?,?,?,?)").run(now(), zoneId, kind, detail); };
  const load = (): IrrigationConfig => ({ ...DEFAULT, ...(getSetting<Partial<IrrigationConfig>>(db, "irrigation") ?? {}) });
  const save = (c: IrrigationConfig) => setSetting(db, "irrigation", c);
  const patch = (p: Partial<IrrigationConfig>) => { const c = { ...load(), ...p }; save(c); return c; };

  const gateway = (c = load()) => { if (!c.gateway) throw new Error("No gateway configured. Add its address under Irrigation settings."); return makeGateway(c.gateway); };
  const zoneOf = (c: IrrigationConfig, id: string) => { const z = c.zones.find((x) => x.id === id); if (!z) throw new Error(`Unknown zone "${id}"`); return z; };

  // ---------- run history ----------
  const runsOf = (zoneId: string) => db.prepare("SELECT * FROM irrigation_runs WHERE zone_id = ? ORDER BY id DESC LIMIT 50").all(zoneId) as RunRow[];
  const activeRun = (zoneId: string): RunRow | undefined => db.prepare("SELECT * FROM irrigation_runs WHERE zone_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1").get(zoneId) as RunRow | undefined;
  const ranMinutes = (r: RunRow) => (r.stopped_ms ? Math.max(0, Math.round((r.stopped_ms - r.start_ms) / 60000)) : r.minutes);
  function minutesToday(zoneId: string): number {
    const today = localParts(now(), deps.timezone).date;
    return runsOf(zoneId).filter((r) => r.status !== "failed" && localParts(r.start_ms, deps.timezone).date === today).reduce((s, r) => s + ranMinutes(r), 0);
  }
  /** What each mapped bed got today and over the six days before. */
  function bedMinutes(): BedIrrigation[] {
    const t = now(), day = (ms: number) => localParts(ms, deps.timezone).date, from = addDays(day(t), -6), out = new Map<string, BedIrrigation>();
    for (const z of load().zones) {
      if (!z.beds?.length) continue;
      const runs = (db.prepare("SELECT * FROM irrigation_runs WHERE zone_id = ? AND status != 'failed' AND start_ms > ?").all(z.id, t - 8 * 86_400_000) as RunRow[]).filter((r) => day(r.start_ms) >= from);
      const sum = (rs: RunRow[]) => rs.reduce((s, r) => s + (r.status === "running" ? Math.min(r.minutes, Math.max(0, Math.round((t - r.start_ms) / 60_000))) : ranMinutes(r)), 0);
      const minutes = sum(runs.filter((r) => r.status !== "unconfirmed")), unconfirmed = sum(runs.filter((r) => r.status === "unconfirmed"));
      for (const b of z.beds) {
        const key = `${b.gardenId}:${b.shapeId}`, had = out.get(key);
        out.set(key, { gardenId: b.gardenId, shapeId: b.shapeId, minutes: minutes + (had?.minutes ?? 0), unconfirmed: unconfirmed + (had?.unconfirmed ?? 0) });
      }
    }
    return [...out.values()];
  }
  const lastEnd = (zoneId: string): number | null => {
    const r = runsOf(zoneId).find((x) => x.status !== "failed");
    return r ? (r.stopped_ms ?? r.end_ms) : null;
  };

  // ---------- inputs ----------
  /** One forecast fetch shared by all zones, cached for a minute and never allowed to stall the page for long. */
  let fcCache: { at: number; days: DailyWeather[] } | null = null, fcPending: Promise<DailyWeather[]> | null = null;
  async function forecastDays(): Promise<DailyWeather[]> {
    if (fcCache && now() - fcCache.at < 60_000) return fcCache.days;
    if (!fcPending) {
      fcPending = Promise.race([
        deps.forecast().then((f) => f.forecast),
        new Promise<DailyWeather[]>((_r, rej) => setTimeout(() => rej(new Error("forecast timed out")), 5000).unref?.()),
      ]).then((days) => { fcCache = { at: now(), days }; return days; }).catch(() => fcCache?.days ?? []).finally(() => { fcPending = null; });
    }
    return fcPending;
  }
  async function inputs(zone: ZoneConfig): Promise<DecisionInput & { moisturePct: number | null }> {
    const last = latestReading(db), t = now();
    const vals = zone.moistureChannels.map((ch) => last?.values[`soilmoisture${ch}`]).filter((v): v is number => typeof v === "number" && v >= 0 && v <= 100);
    const moisture = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    const fc = await forecastDays(); // empty when weather is offline: rain/freeze checks then rely on the station alone
    const today = localParts(t, deps.timezone).date;
    const day = (i: number) => fc.filter((d) => d.date >= today)[i];
    return {
      nowMs: t, timezone: deps.timezone, moisturePct: moisture, dataAgeMin: last ? (t - last.ts) / 60000 : null,
      rain: { todayForecastIn: day(0)?.precip ?? null, tomorrowForecastIn: day(1)?.precip ?? null, stationTodayIn: typeof last?.values.dailyrainin === "number" ? last.values.dailyrainin : null },
      temps: { forecastLowTodayF: day(0)?.tmin ?? null, forecastLowTomorrowF: day(1)?.tmin ?? null, nowF: typeof last?.values.tempf === "number" ? last.values.tempf : null },
      lastRunEndMs: lastEnd(zone.id), minutesToday: minutesToday(zone.id), running: !!activeRun(zone.id),
    };
  }

  const soilName = (ch: number): string | undefined => fieldNames(db)[`soilmoisture${ch}`];
  const soilSensors = () => [1, 2, 3, 4, 5, 6, 7, 8].flatMap((channel) => { const name = soilName(channel); return name ? [{ channel, name }] : []; });

  async function zoneStatus(zone: ZoneConfig): Promise<ZoneStatus> {
    const inp = await inputs(zone);
    const run = activeRun(zone.id), lr = runsOf(zone.id)[0];
    return {
      zone, moisturePct: inp.moisturePct, sensorNames: zone.moistureChannels.flatMap((ch) => soilName(ch) ?? []), dataAgeMin: inp.dataAgeMin, decision: decide(inp, zone.rules),
      running: run ? { runId: run.id, endsAt: run.end_ms, source: run.source } : null,
      lastRun: lr ? { startedAt: lr.start_ms, minutes: ranMinutes(lr), source: lr.source, status: lr.status } : null,
      minutesToday: inp.minutesToday,
      notes: inp.rain.todayForecastIn === null ? ["The weather forecast is unavailable right now, so rain and freeze checks use only your station's own readings."] : [],
    };
  }

  // ---------- running and stopping ----------
  function recordFailure(zoneId: string | null, why: string) {
    const c = load(), failures = c.failures + 1;
    log("error", why, zoneId);
    if (failures >= MAX_FAILURES) { patch({ failures, paused: true }); log("alert", `${failures} failures in a row: automation paused. Check the gateway and un-pause when it's fixed.`, zoneId); }
    else patch({ failures });
  }

  async function start(zoneId: string, minutes: number, source: "manual" | "auto") {
    const c = load(), zone = zoneOf(c, zoneId);
    if (!zone.enabled) throw new Error(`Zone "${zone.name}" is disabled.`);
    const mins = checkRunMinutes(minutes, zone.rules);
    if (activeRun(zoneId)) throw new Error(`Zone "${zone.name}" is already running.`);
    const today = minutesToday(zoneId);
    if (today + mins > ABS_MAX_DAILY_MINUTES) throw new Error(`That would bring ${zone.name} to ${today + mins} min today, over the absolute limit of ${ABS_MAX_DAILY_MINUTES}.`);
    const gw = gateway(c), t = now();
    const runId = Number(db.prepare("INSERT INTO irrigation_runs (zone_id, start_ms, end_ms, minutes, source, status) VALUES (?,?,?,?,?,'running')").run(zoneId, t, t + mins * 60_000, mins, source).lastInsertRowid);
    try {
      await gw.run(zone.valve.id, zone.valve.model, mins);
    } catch (e) {
      db.prepare("UPDATE irrigation_runs SET status = 'failed' WHERE id = ?").run(runId);
      recordFailure(zoneId, `Could not start ${zone.name}: ${e instanceof Error ? e.message : e}`);
      throw e;
    }
    log("run", `Started ${zone.name} for ${mins} min (${source}).`, zoneId);
    schedule(() => void confirmStart(runId), CONFIRM_DELAY_MS);
    schedule(() => void watchdog(runId), mins * 60_000 + WATCHDOG_GRACE_MS);
    return { runId, minutes: mins, endsAt: t + mins * 60_000 };
  }

  const valveOf = (list: ValveInfo[], zone: ZoneConfig) => list.find((v) => v.id === zone.valve.id && v.model === zone.valve.model);

  /** A few seconds after starting: did the valve report running? (Only informative; doesn't retry.) */
  async function confirmStart(runId: number) {
    const run = db.prepare("SELECT * FROM irrigation_runs WHERE id = ?").get(runId) as RunRow | undefined;
    if (!run || run.status !== "running") return;
    const c = load(), zone = c.zones.find((z) => z.id === run.zone_id);
    if (!zone || !c.gateway) return;
    try {
      const v = valveOf(await makeGateway(c.gateway).listValves(), zone);
      if (!v) log("alert", `${zone.name}: valve ${zone.valve.id} is not in the gateway's device list.`, zone.id);
      else if (v.running === false) log("alert", `${zone.name}: the gateway accepted the run but the valve reports it is NOT running.`, zone.id);
      else if (v.running === true) log("info", `${zone.name}: valve confirmed running.`, zone.id);
      else log("info", `${zone.name}: the gateway doesn't report running state, so the start can't be confirmed automatically.`, zone.id);
    } catch (e) { log("error", `${zone.name}: could not confirm start (${e instanceof Error ? e.message : e}).`, zone.id); }
  }

  /** After the run should have ended: make sure the valve actually closed; if not, stop it. */
  async function watchdog(runId: number) {
    const run = db.prepare("SELECT * FROM irrigation_runs WHERE id = ?").get(runId) as RunRow | undefined;
    if (!run || run.status !== "running") return;
    const c = load(), zone = c.zones.find((z) => z.id === run.zone_id);
    if (!zone || !c.gateway) { db.prepare("UPDATE irrigation_runs SET status = 'unconfirmed' WHERE id = ?").run(runId); return; }
    const gw = makeGateway(c.gateway);
    try {
      let v = valveOf(await gw.listValves(), zone);
      if (v?.running === true) {
        log("alert", `${zone.name} is still running past its time. Sending stop.`, zone.id);
        await gw.stop(zone.valve.id, zone.valve.model);
        v = valveOf(await gw.listValves(), zone);
        if (v?.running === true) { patch({ paused: true }); log("alert", `${zone.name} STILL running after a stop command. Close its water supply by hand. Automation paused.`, zone.id); db.prepare("UPDATE irrigation_runs SET status = 'unconfirmed' WHERE id = ?").run(runId); return; }
        db.prepare("UPDATE irrigation_runs SET status = 'stopped', stopped_ms = ? WHERE id = ?").run(now(), runId);
        return;
      }
      db.prepare("UPDATE irrigation_runs SET status = ? WHERE id = ?").run(v?.running === false ? "done" : "unconfirmed", runId);
      log("info", v?.running === false ? `${zone.name}: valve closed on time.` : `${zone.name}: run finished (valve state not reported).`, zone.id);
      patch({ failures: 0 });
    } catch (e) {
      db.prepare("UPDATE irrigation_runs SET status = 'unconfirmed' WHERE id = ?").run(runId);
      recordFailure(zone.id, `${zone.name}: could not verify the valve closed (${e instanceof Error ? e.message : e}). Check it by hand.`);
    }
  }

  async function stop(zoneId: string) {
    const c = load(), zone = zoneOf(c, zoneId);
    await gateway(c).stop(zone.valve.id, zone.valve.model);
    const run = activeRun(zoneId);
    if (run) db.prepare("UPDATE irrigation_runs SET status = 'stopped', stopped_ms = ? WHERE id = ?").run(now(), run.id);
    log("stop", `Stopped ${zone.name}.`, zoneId);
  }

  // ---------- scheduler ----------
  let ticking = false;
  /** One evaluation pass; called every few minutes and safe to call any time. */
  async function tick() {
    if (ticking) return; ticking = true;
    try {
      const c = load();
      // resume watchdogs for runs left open (e.g. after a restart)
      for (const r of db.prepare("SELECT * FROM irrigation_runs WHERE status = 'running'").all() as RunRow[])
        if (now() >= r.end_ms + WATCHDOG_GRACE_MS) await watchdog(r.id);
      if (c.mode === "off" || c.paused || !c.gateway) return;
      const today = localParts(now(), deps.timezone).date;
      for (const zone of c.zones.filter((z) => z.enabled)) {
        const d = decide(await inputs(zone), zone.rules);
        if (d.action !== "water") continue;
        if (c.mode === "automatic" && c.verified) {
          try { await start(zone.id, d.minutes, "auto"); } catch { /* already logged and counted; never retried in a loop */ }
          if (load().paused) return;
        } else {
          const already = db.prepare("SELECT ts FROM irrigation_log WHERE kind = 'advice' AND zone_id = ? ORDER BY id DESC LIMIT 1").get(zone.id) as { ts: number } | undefined;
          if (!already || localParts(already.ts, deps.timezone).date !== today)
            log("advice", `${zone.name} needs water: ${d.reasons[0]} Suggested ${d.minutes} min.`, zone.id);
        }
      }
    } finally { ticking = false; }
  }

  return {
    config(): Omit<IrrigationConfig, "gateway"> & { gateway: { host: string; user?: string; hasPassword: boolean } | null } {
      const c = load();
      return { ...c, gateway: c.gateway ? { host: c.gateway.host, user: c.gateway.user, hasPassword: !!c.gateway.password } : null };
    },
    async status() {
      const c = load();
      return { config: this.config(), zones: await Promise.all(c.zones.map(zoneStatus)), soilSensors: soilSensors(), log: this.log(40), maxDailyMinutes: ABS_MAX_DAILY_MINUTES };
    },
    log(n = 40) { return db.prepare("SELECT * FROM irrigation_log ORDER BY id DESC LIMIT ?").all(n) as { id: number; ts: number; zone_id: string | null; kind: string; detail: string }[]; },

    saveGateway(input: { host: string; user?: string; password?: string; clearPassword?: boolean }) {
      const c = load();
      const host = validateGatewayHost(input.host);
      const user = input.user?.trim() || undefined;
      if (user?.includes(":")) throw new Error("Gateway user must not contain ':'.");
      const keepPw = c.gateway?.host === host && !input.clearPassword && !input.password ? c.gateway?.password : undefined; // a new host never inherits the old password
      patch({ gateway: { host, user, password: input.password || keepPw } });
      log("info", `Gateway set to ${host}.`);
    },
    saveZone(input: unknown) {
      const parsed = readInput(ZoneConfig, input), c = load();
      // A save that says nothing about beds (an older page, say) keeps the links.
      const z = { ...parsed, beds: parsed.beds ?? c.zones.find((o) => o.id === parsed.id)?.beds };
      const taken = c.zones.find((o) => o.id !== z.id && o.beds?.some((b) => z.beds?.some((x) => x.gardenId === b.gardenId && x.shapeId === b.shapeId)));
      if (taken) throw new Error(`The zone "${taken.name}" already waters one of those beds.`);
      if (c.zones.some((o) => o.id !== z.id && o.valve.id === z.valve.id && o.valve.model === z.valve.model)) throw new Error("Another zone already uses that valve.");
      patch({ zones: [...c.zones.filter((o) => o.id !== z.id), z].sort((a, b) => a.name.localeCompare(b.name)) });
      log("info", `Saved zone ${z.name}.`, z.id);
    },
    deleteZone(id: string) { if (activeRun(id)) throw new Error("Stop the zone before deleting it."); patch({ zones: load().zones.filter((z) => z.id !== id) }); log("info", `Deleted zone ${id}.`); },
    setMode(mode: Mode) {
      if (!["off", "advise", "automatic"].includes(mode)) throw new Error("Mode must be off, advise or automatic.");
      const c = load();
      if (mode === "automatic") {
        if (!c.gateway) throw new Error("Add the gateway first.");
        if (!c.zones.some((z) => z.enabled)) throw new Error("Add at least one enabled zone first.");
        if (!c.verified) throw new Error("Automatic watering stays locked until you've watched a timed test run start and stop on its own and confirmed it.");
      }
      patch({ mode }); log("info", `Mode set to ${mode}.`);
    },
    setPaused(paused: boolean) { patch({ paused, ...(paused ? {} : { failures: 0 }) }); log("info", paused ? "Automation paused." : "Automation resumed."); },
    /** The user confirms a supervised test run behaved: starts, runs, closes by itself. */
    confirmVerified(confirm: boolean) {
      if (confirm !== true) throw new Error("Confirmation required.");
      const ok = (db.prepare("SELECT 1 FROM irrigation_runs WHERE source = 'manual' AND status IN ('done','unconfirmed','stopped') LIMIT 1").get());
      if (!ok) throw new Error("Do a timed test run from this page first.");
      patch({ verified: true }); log("info", "Test run confirmed by you. Automatic watering can now be enabled.");
    },
    revokeVerified() { patch({ verified: false, ...(load().mode === "automatic" ? { mode: "advise" as Mode } : {}) }); log("info", "Verification cleared; automation set back to advice only."); },

    /** Read-only: ask the gateway which valves it knows (also checks the address and IoT support). */
    async discover() { return gateway().listValves(); },
    water: (zoneId: string, minutes: number) => start(zoneId, minutes, "manual"),
    stop, tick, watchdog, bedMinutes,
  };
}
export type IrrigationService = ReturnType<typeof createIrrigationService>;
