import { describe, expect, it } from "vitest";
import * as D from "./db";
import { buildApp } from "./index";
import { ingest } from "./station";
import { GatewayClient, validateGatewayHost, type ValveInfo } from "./irrigation/gateway";
import { createIrrigationService } from "./irrigation/service";

const TZ = "America/Los_Angeles";
const MORNING = Date.UTC(2026, 6, 10, 13, 0);   // 06:00 Pacific
const HOUR = 3600_000, MIN = 60_000;

// ---------- gateway client ----------
type Req = { url: string; method?: string; headers?: Record<string, string>; body?: string };
const fakeFetch = (log: Req[], reply: (r: Req) => { status?: number; body: string } = () => ({ body: "200 OK" })) => async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
  const r = { url, ...init }; log.push(r);
  const x = reply(r); return { ok: (x.status ?? 200) < 400, status: x.status ?? 200, text: async () => x.body };
};

describe("gateway host validation", () => {
  it("accepts LAN addresses and .local names, rejects the open internet and bypass forms", () => {
    for (const ok of ["192.168.0.50", "10.1.2.3", "172.16.0.9", "172.31.255.1", "192.168.0.50:80", "gw3000.local", "gw3000"]) expect(validateGatewayHost(ok), ok).toBe(ok);
    for (const bad of [
      "8.8.8.8", "172.32.0.1", "example.com", "http://192.168.0.5", "192.168.0.5/evil", "300.1.1.1", "192.168.0.5:99999", "",
      "127.0.0.1", "169.254.169.254", "localhost", "localhost.local", "134744072", "0x08080808", "010.0.0.1", "192.168.010.1", "10.1",
    ]) expect(() => validateGatewayHost(bad), bad).toThrow();
  });
});

describe("GatewayClient request shapes", () => {
  it("starts a TIMED run in minutes (val_type 1), never 'always on', and disables redirects", async () => {
    const reqs: (Req & { redirect?: string })[] = []; const gw = new GatewayClient({ host: "192.168.0.50" }, fakeFetch(reqs), 2000, 0);
    await gw.run(3, 1, 25);
    expect(reqs[0].url).toBe("http://192.168.0.50/parse_quick_cmd_iot");
    expect(reqs[0].method).toBe("POST");
    expect(reqs[0].redirect).toBe("error");
    expect(JSON.parse(reqs[0].body!)).toEqual({ command: [{ always_on: 0, val_type: 1, val: 25, cmd: "quick_run", id: 3, model: 1 }] });
    expect(() => new GatewayClient({ host: "192.168.0.50", user: "bad:user", password: "p" }, fakeFetch([]), 2000, 0)).toThrow(/:/);
  });
  it("refuses nonsense run lengths before sending anything", async () => {
    const reqs: Req[] = []; const gw = new GatewayClient({ host: "192.168.0.50" }, fakeFetch(reqs), 2000, 0);
    for (const m of [0, -1, 1.5, NaN, 121, 100000]) await expect(gw.run(1, 1, m), String(m)).rejects.toThrow(/Refusing/);
    expect(reqs).toHaveLength(0);
  });
  it("stops with quick_stop and lists valves", async () => {
    const reqs: Req[] = [];
    const gw = new GatewayClient({ host: "192.168.0.50" }, fakeFetch(reqs, (r) => r.url.endsWith("get_iot_device_list")
      ? { body: JSON.stringify({ command: [{ id: 3, model: 1, nickname: "Beds", rfnet_state: 1, battery: 5, signal: 4, iot_running: 1 }, { id: 4, model: 3, rfnet_state: 0 }] }) } : { body: "200 OK" }), 2000, 0);
    await gw.stop(3, 1);
    expect(JSON.parse(reqs[0].body!)).toEqual({ command: [{ cmd: "quick_stop", id: 3, model: 1 }] });
    const v = await gw.listValves();
    expect(v).toEqual<ValveInfo[]>([
      { id: 3, model: 1, nickname: "Beds", online: true, battery: 5, signal: 4, running: true },
      { id: 4, model: 3, nickname: null, online: false, battery: null, signal: null, running: null },
    ]);
    expect(reqs[1].url).toBe("http://192.168.0.50/get_iot_device_list");
  });
  it("sends basic auth only when both user and password are set", async () => {
    const a: Req[] = [], b: Req[] = [];
    await new GatewayClient({ host: "192.168.0.50", user: "u", password: "p" }, fakeFetch(a), 2000, 0).stop(1, 1);
    await new GatewayClient({ host: "192.168.0.50", user: "u" }, fakeFetch(b), 2000, 0).stop(1, 1);
    expect(a[0].headers!.authorization).toBe("Basic " + Buffer.from("u:p").toString("base64"));
    expect(b[0].headers!.authorization).toBeUndefined();
  });
  it("reports HTTP errors, non-IoT gateways and timeouts clearly", async () => {
    await expect(new GatewayClient({ host: "192.168.0.50" }, fakeFetch([], () => ({ status: 500, body: "x" })), 2000, 0).stop(1, 1)).rejects.toThrow(/HTTP 500/);
    await expect(new GatewayClient({ host: "192.168.0.50" }, fakeFetch([], () => ({ body: "<html>" })), 2000, 0).listValves()).rejects.toThrow(/isn't JSON/);
    await expect(new GatewayClient({ host: "192.168.0.50" }, fakeFetch([], () => ({ body: "{}" })), 2000, 0).listValves()).rejects.toThrow(/IoT-capable/);
    const hang = async (_u: string, init?: { signal?: AbortSignal }) => new Promise<never>((_r, rej) => init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    await expect(new GatewayClient({ host: "192.168.0.50" }, hang as never, 30, 0).stop(1, 1)).rejects.toThrow(/did not answer/);
  });
  it("serialises concurrent calls (one request in flight at a time)", async () => {
    let inflight = 0, max = 0;
    const slow = async () => { inflight++; max = Math.max(max, inflight); await new Promise((r) => setTimeout(r, 15)); inflight--; return { ok: true, status: 200, text: async () => "ok" }; };
    const gw = new GatewayClient({ host: "192.168.0.50" }, slow, 2000, 0);
    await Promise.all([gw.stop(1, 1), gw.stop(2, 1), gw.stop(3, 1)]);
    expect(max).toBe(1);
  });
});

// ---------- service with a fake gateway ----------
class FakeGateway {
  running = new Map<number, boolean>(); calls: string[] = [];
  failRun = false; ignoreStop = false; ignoreEnd = false; reportsRunning = true; missing = false;
  async listValves(): Promise<ValveInfo[]> {
    this.calls.push("list"); if (this.missing) return [];
    return [...this.running].map(([id, r]) => ({ id, model: 1, nickname: null, online: true, battery: 5, signal: 4, running: this.reportsRunning ? r : null }));
  }
  async run(id: number, _m: number, minutes: number) { this.calls.push(`run:${id}:${minutes}`); if (this.failRun) throw new Error("gateway down"); this.running.set(id, true); }
  async stop(id: number) { this.calls.push(`stop:${id}`); if (!this.ignoreStop) this.running.set(id, false); }
  endRun(id: number) { if (!this.ignoreEnd) this.running.set(id, false); }
}

function setup(opts: { forecast?: { date: string; tmin: number; tmax: number; precip: number; soil: number | null }[] } = {}) {
  const db = D.openDb(":memory:");
  const clock = { t: MORNING };
  const gw = new FakeGateway(), timers: { at: number; fn: () => void }[] = [];
  const svc = createIrrigationService(db, {
    timezone: TZ, now: () => clock.t, forecast: async () => ({ forecast: opts.forecast ?? [] }),
    makeGateway: () => gw as never, schedule: (fn, ms) => timers.push({ at: clock.t + ms, fn }),
  });
  const sensor = (moisture: number, extra: Record<string, number> = {}, at = clock.t) =>
    ingest(db, { enabled: true, port: 8788, soilTempChannel: null, soilMoistureChannel: 1 }, TZ, { tempf: 60, soilmoisture1: moisture, ...extra }, at);
  /** Advance time and fire due timers (like the real clock would). */
  const advance = async (ms: number) => { clock.t += ms; for (const t of timers.filter((x) => x.at <= clock.t).sort((a, b) => a.at - b.at)) { timers.splice(timers.indexOf(t), 1); t.fn(); await new Promise((r) => setImmediate(r)); } };
  svc.saveGateway({ host: "192.168.0.50" });
  svc.saveZone({ id: "beds", name: "Beds", valve: { id: 1, model: 1 }, moistureChannels: [1] });
  return { db, svc, clock, gw, sensor, advance, timers };
}
const kinds = (svc: ReturnType<typeof setup>["svc"]) => svc.log(100).map((l) => l.kind);

describe("water given to each bed", () => {
  it("adds up the last seven days' runs for the zone's beds, keeping unconfirmed ones apart", () => {
    const { db, svc, clock } = setup();
    expect(svc.bedMinutes()).toEqual([]); // the zone has no beds on the map
    svc.saveZone({ id: "beds", name: "Beds", valve: { id: 1, model: 1 }, moistureChannels: [1], beds: [{ gardenId: 1, shapeId: "a" }, { gardenId: 1, shapeId: "b" }] });
    const DAY = 86_400_000, run = (start: number, minutes: number, status: string, stopped: number | null = null) =>
      db.prepare("INSERT INTO irrigation_runs (zone_id, start_ms, end_ms, minutes, source, status, stopped_ms) VALUES ('beds',?,?,?,'manual',?,?)").run(start, start + minutes * MIN, minutes, status, stopped);
    run(clock.t - 7 * DAY, 40, "done"); run(clock.t - 6 * DAY, 20, "done"); run(clock.t - 2 * DAY, 30, "stopped", clock.t - 2 * DAY + 10 * MIN);
    run(clock.t - DAY, 15, "unconfirmed"); run(clock.t - DAY, 25, "failed"); run(clock.t - 5 * MIN, 12, "running");
    expect(svc.bedMinutes()).toEqual(["a", "b"].map((shapeId) => ({ gardenId: 1, shapeId, minutes: 35, unconfirmed: 15 })));
  });
});

describe("manual runs", () => {
  it("starts a timed run, records it, and confirms the valve after a few seconds", async () => {
    const s = setup(); const r = await s.svc.water("beds", 10);
    expect(r.minutes).toBe(10);
    expect(s.gw.calls).toEqual(["run:1:10"]);
    await s.advance(10_000);
    expect(s.svc.log().some((l) => /valve confirmed running/.test(l.detail))).toBe(true);
    const st = await s.svc.status();
    expect(st.zones[0].running).toMatchObject({ source: "manual" });
  });
  it("enforces the zone limit, one run at a time, disabled zones and the daily ceiling", async () => {
    const s = setup();
    await expect(s.svc.water("beds", 46)).rejects.toThrow(/exceeds this zone's limit/);
    await expect(s.svc.water("beds", 0)).rejects.toThrow();
    await s.svc.water("beds", 40);
    await expect(s.svc.water("beds", 5)).rejects.toThrow(/already running/);
    s.svc.saveZone({ id: "beds", name: "Beds", valve: { id: 1, model: 1 }, moistureChannels: [1], enabled: false });
    await s.advance(40 * MIN + 100_000);                                    // finished
    await expect(s.svc.water("beds", 5)).rejects.toThrow(/disabled/);
    expect(s.gw.calls.filter((c) => c.startsWith("run")).length).toBe(1);
  });
  it("blocks a run that would pass the absolute daily maximum even if the zone allows more", async () => {
    const s = setup();
    s.svc.saveZone({ id: "beds", name: "Beds", valve: { id: 1, model: 1 }, moistureChannels: [1], rules: { minutes: 60, maxMinutes: 60, maxDailyMinutes: 240 } });
    for (let i = 0; i < 4; i++) { await s.svc.water("beds", 60); s.gw.endRun(1); await s.advance(60 * MIN + 100_000); }
    await expect(s.svc.water("beds", 1)).rejects.toThrow(/absolute limit/);
  });
  it("counts a failed start as a failure and never records it as watering", async () => {
    const s = setup(); s.gw.failRun = true;
    await expect(s.svc.water("beds", 10)).rejects.toThrow(/gateway down/);
    expect((await s.svc.status()).zones[0].minutesToday).toBe(0);
    expect(s.svc.config().failures).toBe(1);
    expect(kinds(s.svc)).toContain("error");
  });
  it("stop sends quick_stop and ends the run record", async () => {
    const s = setup(); await s.svc.water("beds", 30); await s.svc.stop("beds");
    expect(s.gw.calls).toContain("stop:1");
    expect((await s.svc.status()).zones[0].running).toBeNull();
    expect((await s.svc.status()).zones[0].lastRun!.status).toBe("stopped");
  });
});

describe("watchdog", () => {
  it("marks the run done when the valve closed by itself", async () => {
    const s = setup(); await s.svc.water("beds", 5); s.gw.endRun(1);
    await s.advance(5 * MIN + 100_000);
    expect((await s.svc.status()).zones[0].lastRun!.status).toBe("done");
    expect(s.gw.calls.some((c) => c.startsWith("stop"))).toBe(false);
  });
  it("sends a stop if the valve is still running after its time", async () => {
    const s = setup(); await s.svc.water("beds", 5); s.gw.ignoreEnd = true;
    await s.advance(5 * MIN + 100_000);
    expect(s.gw.calls).toContain("stop:1");
    expect((await s.svc.status()).zones[0].lastRun!.status).toBe("stopped");
    expect(s.svc.log().some((l) => l.kind === "alert" && /still running past its time/.test(l.detail))).toBe(true);
    expect(s.svc.config().paused).toBe(false);
  });
  it("pauses automation and raises an alert if the valve ignores the stop too", async () => {
    const s = setup(); await s.svc.water("beds", 5); s.gw.ignoreEnd = true; s.gw.ignoreStop = true;
    await s.advance(5 * MIN + 100_000);
    expect(s.svc.config().paused).toBe(true);
    expect(s.svc.log().some((l) => l.kind === "alert" && /STILL running/.test(l.detail) && /by hand/.test(l.detail))).toBe(true);
  });
  it("copes with a gateway that doesn't report running state", async () => {
    const s = setup(); s.gw.reportsRunning = false; await s.svc.water("beds", 5);
    await s.advance(5 * MIN + 100_000);
    expect((await s.svc.status()).zones[0].lastRun!.status).toBe("unconfirmed");
  });
  it("settles a run left open by a restart on the next tick", async () => {
    const s = setup(); await s.svc.water("beds", 5); s.gw.endRun(1);
    s.timers.length = 0;                                                   // simulate a restart: in-memory timers are gone
    s.clock.t += 5 * MIN + 100_000;
    await s.svc.tick();
    expect((await s.svc.status()).zones[0].lastRun!.status).toBe("done");
  });
});

describe("modes and the verification lock", () => {
  it("refuses automatic mode until a supervised test run is confirmed", async () => {
    const s = setup();
    expect(() => s.svc.setMode("automatic")).toThrow(/locked/);
    expect(() => s.svc.confirmVerified(true)).toThrow(/test run/);        // no manual run yet
    await s.svc.water("beds", 2); s.gw.endRun(1); await s.advance(2 * MIN + 100_000);
    expect(() => s.svc.confirmVerified(false as never)).toThrow(/Confirmation/);
    s.svc.confirmVerified(true); s.svc.setMode("automatic");
    expect(s.svc.config().mode).toBe("automatic");
    s.svc.revokeVerified();
    expect(s.svc.config()).toMatchObject({ verified: false, mode: "advise" });
  });
  it("needs a gateway and an enabled zone before automatic mode", () => {
    const db = D.openDb(":memory:");
    const svc = createIrrigationService(db, { timezone: TZ, forecast: async () => ({ forecast: [] }) });
    expect(() => svc.setMode("automatic")).toThrow(/gateway/);
    expect(() => svc.setMode("bogus" as never)).toThrow();
  });
});

describe("scheduler", () => {
  const goAuto = async (s: ReturnType<typeof setup>) => {
    await s.svc.water("beds", 2); s.gw.endRun(1); await s.advance(2 * MIN + 100_000);
    s.svc.confirmVerified(true); s.svc.setMode("automatic"); s.gw.calls.length = 0; s.clock.t += 13 * HOUR;       // past the cooldown, next morning-ish
    s.clock.t = Math.ceil((s.clock.t - MORNING) / (24 * HOUR)) * 24 * HOUR + MORNING;                           // 06:00 local again
  };
  it("advise mode never touches the valve and logs the advice once per day", async () => {
    const s = setup(); s.sensor(15);
    await s.svc.tick(); await s.svc.tick(); await s.svc.tick();
    expect(s.gw.calls).toEqual([]);
    expect(s.svc.log().filter((l) => l.kind === "advice")).toHaveLength(1);
    expect(s.svc.log().find((l) => l.kind === "advice")!.detail).toMatch(/needs water.*Suggested 20 min/);
  });
  it("says so when the forecast is unavailable instead of failing", async () => {
    const s = setup(); s.sensor(15);
    const z = (await s.svc.status()).zones[0];
    expect(z.notes[0]).toMatch(/forecast is unavailable/);
    expect(z.decision.needsWater).toBe(true);
  });
  it("off mode and paused mode do nothing", async () => {
    const s = setup(); s.sensor(15); s.svc.setMode("off"); await s.svc.tick();
    s.svc.setMode("advise"); s.svc.setPaused(true); await s.svc.tick();
    expect(s.svc.log().some((l) => l.kind === "advice")).toBe(false);
  });
  it("automatic mode waters a dry zone in the window — exactly once", async () => {
    const s = setup(); await goAuto(s); s.sensor(15);
    await s.svc.tick(); await s.svc.tick();
    expect(s.gw.calls.filter((c) => c.startsWith("run"))).toEqual(["run:1:20"]);
    expect(s.svc.log().some((l) => /\(auto\)/.test(l.detail))).toBe(true);
  });
  it("automatic mode stays idle for moist soil, stale data, outside the window, rain and freezing", async () => {
    const s = setup({ forecast: [] }); await goAuto(s);
    s.sensor(60); await s.svc.tick();                                       // moist
    s.sensor(15, {}, s.clock.t - 45 * MIN); await s.svc.tick();             // stale (45 min old)
    s.sensor(15, { dailyrainin: 0.3 }); await s.svc.tick();                 // rained today
    s.sensor(15, { tempf: 30 }); await s.svc.tick();                        // freezing
    s.clock.t += 8 * HOUR; s.sensor(15); await s.svc.tick();                // 14:00: outside window
    expect(s.gw.calls).toEqual([]);
  });
  it("skips when rain is forecast for the day it would water", async () => {
    // goAuto() moves to 06:00 on 2026-07-11, so the forecast carries that date
    const s = setup({ forecast: [{ date: "2026-07-11", tmin: 55, tmax: 75, precip: 0.4, soil: null }] });
    await goAuto(s); s.sensor(15);
    await s.svc.tick();
    expect(s.gw.calls).toEqual([]);
    expect((await s.svc.status()).zones[0].decision.blockers).toEqual(["rain"]);
  });
  it("auto-pauses after three failures and never retries inside a tick", async () => {
    const s = setup(); await goAuto(s); s.gw.failRun = true; s.sensor(15);
    await s.svc.tick();
    expect(s.gw.calls.filter((c) => c.startsWith("run"))).toHaveLength(1);
    s.clock.t += 1 * MIN; s.sensor(15); await s.svc.tick(); s.clock.t += 1 * MIN; s.sensor(15); await s.svc.tick();
    expect(s.svc.config()).toMatchObject({ paused: true, failures: 3 });
    expect(s.svc.log().some((l) => l.kind === "alert" && /paused/.test(l.detail))).toBe(true);
    const before = s.gw.calls.length; s.sensor(15); await s.svc.tick();
    expect(s.gw.calls.length).toBe(before);                                  // paused: no more attempts
    s.svc.setPaused(false); expect(s.svc.config().failures).toBe(0);
  });
});

describe("configuration", () => {
  it("never returns the gateway password, and a new host doesn't inherit it", () => {
    const s = setup();
    s.svc.saveGateway({ host: "192.168.0.50", user: "u", password: "secret" });
    expect(JSON.stringify(s.svc.config())).not.toContain("secret");
    expect(s.svc.config().gateway).toEqual({ host: "192.168.0.50", user: "u", hasPassword: true });
    s.svc.saveGateway({ host: "192.168.0.50", user: "u" });                  // same host, no new password: kept
    expect(s.svc.config().gateway!.hasPassword).toBe(true);
    s.svc.saveGateway({ host: "192.168.0.51", user: "u" });                  // different host: dropped
    expect(s.svc.config().gateway!.hasPassword).toBe(false);
    expect(() => s.svc.saveGateway({ host: "8.8.8.8" })).toThrow(/local network/);
  });
  it("rejects two zones on the same valve and deleting a running zone", async () => {
    const s = setup();
    expect(() => s.svc.saveZone({ id: "other", name: "Other", valve: { id: 1, model: 1 }, moistureChannels: [2] })).toThrow(/already uses that valve/);
    await s.svc.water("beds", 10);
    expect(() => s.svc.deleteZone("beds")).toThrow(/Stop the zone/);
  });
});

describe("HTTP API", () => {
  it("requires explicit confirmation to open a valve and reports errors as 400", async () => {
    const db = D.openDb(":memory:"); D.loadCurated(db);
    const gw = new FakeGateway();
    const svc = createIrrigationService(db, { timezone: TZ, forecast: async () => ({ forecast: [] }), makeGateway: () => gw as never, schedule: () => undefined });
    const app = buildApp(db, undefined, undefined, undefined, undefined, undefined, svc);
    const put = (url: string, payload: object) => app.inject({ method: "PUT", url, payload });
    expect((await put("/api/irrigation/gateway", { host: "192.168.0.50" })).statusCode).toBe(200);
    expect((await put("/api/irrigation/gateway", { host: "1.1.1.1" })).statusCode).toBe(400);
    expect((await put("/api/irrigation/zones/beds", { name: "Beds", valve: { id: 1, model: 1 }, moistureChannels: [1] })).statusCode).toBe(200);
    expect((await put("/api/irrigation/zones/beds", { name: "Beds", valve: { id: 1, model: 1 }, moistureChannels: [1], rules: { minutes: 500, maxMinutes: 500 } })).statusCode).toBe(400);
    const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload });
    expect((await post("/api/irrigation/zones/beds/water", { minutes: 5 })).statusCode).toBe(400);
    expect(gw.calls).toEqual([]);
    const ok = await post("/api/irrigation/zones/beds/water", { minutes: 5, confirm: true });
    expect(ok.statusCode).toBe(200);
    expect(gw.calls).toEqual(["run:1:5"]);
    expect((await put("/api/irrigation/mode", { mode: "automatic" })).statusCode).toBe(400);   // still locked
    const st = (await app.inject("/api/irrigation")).json();
    expect(st.config.mode).toBe("advise");
    expect(st.zones[0].running).not.toBeNull();
    expect(JSON.stringify(st)).not.toMatch(/password":"/);
  });
});
