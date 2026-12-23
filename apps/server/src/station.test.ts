import { describe, expect, it } from "vitest";
import * as D from "./db";
import { buildApp } from "./index";
import type { WeatherService } from "./weather";
import { createStationService, getStationConfig, ingest, localDate, measuredSoil, observedDays, observedFrost, parseValues, saveStationConfig, pairStation, stationDays, stationLight } from "./station";

const TZ = "America/Los_Angeles";
const form = (o: Record<string, string | number>) => new URLSearchParams(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]))).toString();
const HDR = { "content-type": "application/x-www-form-urlencoded" };
const KEY = "ABCDEF0123456789ABCDEF0123456789";

function setup(opts: { now?: { t: number }; listen?: (port: number) => Promise<void> } = {}) {
  const db = D.openDb(":memory:");
  const clock = opts.now ?? { t: Date.UTC(2026, 9, 8, 12) };
  const svc = createStationService(db, { timezone: TZ }, { now: () => clock.t, listen: async (_app, port) => opts.listen?.(port) });
  return { db, svc, clock, rx: svc.receiver() };
}
const post = (rx: ReturnType<typeof setup>["rx"], body: Record<string, string | number>, path = "/data/report/") =>
  rx.inject({ method: "POST", url: path, headers: HDR, payload: form(body) });

describe("measuredSoil", () => {
  it("averages the last 24 h, needs no air sensor, and gives up after 6 h of silence", () => {
    const db = D.openDb(":memory:"), t = Date.UTC(2026, 9, 8, 19);
    const cfg = saveStationConfig(db, { enabled: true, soilTempChannel: 1 });
    ingest(db, cfg, "America/Los_Angeles", { tf_ch1: 40 }, t - 3600_000);
    ingest(db, cfg, "America/Los_Angeles", { tf_ch1: 44 }, t);
    expect(measuredSoil(db, t)).toEqual({ latest: 44, mean24h: 42, days: { "2026-10-08": 42 } });
    expect(measuredSoil(db, t + 7 * 3600_000)).toMatchObject({ latest: null, mean24h: null, days: { "2026-10-08": 42 } });
  });
});

describe("daily light", () => {
  const cfg = { enabled: true, port: 8788, soilTempChannel: null, soilMoistureChannel: null };
  const start = Date.UTC(2026, 9, 8, 7); // midnight in Seattle
  it("adds up a full day of sunlight into a DLI", () => {
    const db = D.openDb(":memory:");
    for (let m = 0; m < 24 * 60; m++) ingest(db, cfg, TZ, { solarradiation: 100 }, start + m * 60_000);
    const [day] = stationLight(db);
    expect(day.date).toBe("2026-10-08");
    expect(day.dli).toBeCloseTo((100 * 1439 * 60 / 1e6) * 2.04, 5);
  });
  it("drops a day with a long gap", () => {
    const db = D.openDb(":memory:");
    for (let m = 0; m < 24 * 60; m++) if (m < 600 || m > 780) ingest(db, cfg, TZ, { solarradiation: 100 }, start + m * 60_000);
    expect(stationLight(db)).toEqual([]);
  });
});

describe("parsing", () => {
  it("keeps numeric fields, drops PASSKEY and junk", () => {
    const v = parseValues({ PASSKEY: KEY, stationtype: "GW2000A_V3.1.0", tempf: "61.2", humidity: "80", tf_ch1: "57.4", soilmoisture1: "41", bad: "abc", "x-y": "1", empty: "" });
    expect(v).toEqual({ tempf: 61.2, humidity: 80, tf_ch1: 57.4, soilmoisture1: 41 });
  });
  it("computes the local calendar date in the station's timezone", () => {
    expect(localDate(Date.UTC(2026, 9, 8, 3), TZ)).toBe("2026-10-07"); // 8 pm the evening before
    expect(localDate(Date.UTC(2026, 9, 8, 12), TZ)).toBe("2026-10-08");
  });
});

describe("receiver", () => {
  it("does nothing while disabled", async () => {
    const { rx } = setup();
    expect((await post(rx, { PASSKEY: KEY, tempf: 60 })).statusCode).toBe(503);
  });
  it("ignores an unpaired gateway but remembers it so it can be paired from Settings", async () => {
    const { db, svc, rx } = setup();
    saveStationConfig(db, { enabled: true });
    const r = await post(rx, { PASSKEY: KEY, stationtype: "GW2000A", tempf: 60 });
    expect(r.json()).toEqual({ ok: true, stored: false });
    expect(D.listSeedRows(db).length >= 0 && stationDays(db)).toEqual([]);
    const view = svc.settingsView();
    expect(view.paired).toBe(false);
    expect(view.unpaired).toMatchObject({ passkeyHint: "…6789", stationType: "GW2000A" });
    expect(JSON.stringify(view)).not.toContain(KEY);
    svc.pairDetected();
    expect(getStationConfig(db).passkey).toBe(KEY);
    expect(svc.settingsView()).toMatchObject({ paired: true, passkeyHint: "…6789", unpaired: null });
  });
  it("stores readings from the paired gateway and rejects others", async () => {
    const { db, svc, rx } = setup();
    saveStationConfig(db, { enabled: true, soilTempChannel: 1, soilMoistureChannel: 2 });
    pairStation(db, KEY);
    expect((await post(rx, { PASSKEY: KEY, tempf: 58.5, humidity: 72, tf_ch1: 55, soilmoisture2: 40, dailyrainin: 0.12 })).json().stored).toBe(true);
    expect((await post(rx, { PASSKEY: "ZZZZZZZZZZ", tempf: 99 })).json().stored).toBe(false);
    const live = svc.liveView();
    expect(live.current).toMatchObject({ tempF: 58.5, humidity: 72, soilTempF: 55, soilMoisture: 40, rainTodayIn: 0.12 });
    expect(live.stale).toBe(false);
    expect(stationDays(db)).toHaveLength(1);
  });
  it("only serves the report path and caps request size", async () => {
    const { db, rx } = setup();
    saveStationConfig(db, { enabled: true }); pairStation(db, KEY);
    expect((await rx.inject({ method: "GET", url: "/api/settings" })).statusCode).toBe(404);
    expect((await rx.inject({ method: "POST", url: "/api/settings/llm", headers: HDR, payload: "a=1" })).statusCode).toBe(404);
    expect((await rx.inject({ method: "POST", url: "/data/report", headers: HDR, payload: form({ PASSKEY: KEY, junk: "x".repeat(40_000) }) })).statusCode).toBe(413);
    expect((await post(rx, { PASSKEY: KEY, tempf: 50 }, "/data/report")).statusCode).toBe(200); // no trailing slash also OK
  });
});

describe("daily summaries", () => {
  const cfg = { enabled: true, port: 8788, soilTempChannel: 1 as number | null, soilMoistureChannel: null };
  it("tracks min/max, soil mean, skips impossible values and groups by local date", () => {
    const { db } = setup();
    const at = (h: number) => Date.UTC(2026, 9, 8, h); // Oct 8, h:00 UTC = Oct 7/8 local
    ingest(db, cfg, TZ, { tempf: 40, tf_ch1: 50 }, at(10));
    ingest(db, cfg, TZ, { tempf: 62, tf_ch1: 56 }, at(22));
    ingest(db, cfg, TZ, { tempf: 999, tf_ch1: -999 }, at(23)); // sensor glitch: ignored
    const [d] = stationDays(db);
    expect(d).toMatchObject({ date: "2026-10-08", tmin: 40, tmax: 62, soil: 53, soilMin: 50, soilMax: 56 });
    ingest(db, cfg, TZ, { tempf: 45 }, Date.UTC(2026, 9, 9, 4)); // 9:00 pm Oct 8 local → still Oct 8
    expect(stationDays(db)).toHaveLength(1);
  });
  it("only counts days covering ≥ 20 hours as complete for forecast calibration", () => {
    const { db } = setup();
    for (let h = 0; h <= 23; h++) ingest(db, cfg, TZ, { tempf: 50 + h / 2, tf_ch1: 55 }, Date.UTC(2026, 9, 6, 7 + h)); // a full local day (and spill)
    ingest(db, cfg, TZ, { tempf: 30 }, Date.UTC(2026, 9, 8, 15)); // lone reading on a later day
    const obs = observedDays(db);
    expect(obs.map((o) => o.date)).toEqual(["2026-10-06"]);
    expect(obs[0].soil).toBe(55);
  });
  it("logs frost the station recorded, even on partial days", () => {
    const { db } = setup();
    const c = { ...cfg, soilTempChannel: null };
    ingest(db, c, TZ, { tempf: 31 }, Date.UTC(2026, 2, 12, 12));   // Mar 12 hard frost? 31 → light only
    ingest(db, c, TZ, { tempf: 27 }, Date.UTC(2026, 2, 20, 12));   // Mar 20 hard
    ingest(db, c, TZ, { tempf: 30 }, Date.UTC(2026, 10, 3, 12));   // Nov 3 first fall light
    ingest(db, c, TZ, { tempf: 40 }, Date.UTC(2026, 9, 1, 12));
    const f = observedFrost(db, 2026);
    expect(f.light).toEqual({ lastSpring: "2026-03-20", firstFall: "2026-11-03" });
    expect(f.hard).toEqual({ lastSpring: "2026-03-20", firstFall: null });
  });
});

describe("settings API", () => {
  const stub = { location: { name: "T", lat: 1, lon: 2, timezone: TZ }, rawFrost: async () => { throw new Error("offline"); },
    forecast: async () => ({ past: ["2026-10-05", "2026-10-06"].map((date) => ({ date, tmin: 45, tmax: 60, precip: 0, soil: 55 })) }) } as unknown as WeatherService;
  const make = (listen?: (p: number) => Promise<void>) => {
    const s = setup({ listen });
    return { ...s, app: buildApp(s.db, stub, undefined, s.svc) };
  };
  it("enables the receiver on the chosen port and validates input", async () => {
    const ports: number[] = [];
    const { app } = make(async (p) => { ports.push(p); });
    const r = await app.inject({ method: "PUT", url: "/api/settings/station", payload: { enabled: true, port: 8800, soilTempChannel: 3 } });
    expect(r.statusCode).toBe(200);
    expect(r.json().station).toMatchObject({ enabled: true, port: 8800, soilTempChannel: 3, listening: true, error: null });
    expect(ports).toEqual([8800]);
    await app.inject({ method: "PUT", url: "/api/settings/station", payload: { soilTempChannel: 4 } }); // same port → no restart
    expect(ports).toEqual([8800]);
    expect((await app.inject({ method: "PUT", url: "/api/settings/station", payload: { soilTempChannel: 9 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/settings/station", payload: { port: 80 } })).statusCode).toBe(400);
    const off = await app.inject({ method: "PUT", url: "/api/settings/station", payload: { enabled: false } });
    expect(off.json().station.listening).toBe(false);
  });
  it("reports a busy port instead of crashing", async () => {
    const { app } = make(async () => { throw new Error("listen EADDRINUSE: address already in use :::8788"); });
    const r = await app.inject({ method: "PUT", url: "/api/settings/station", payload: { enabled: true } });
    expect(r.json().station).toMatchObject({ listening: false, error: "Port 8788 is already in use" });
  });
  it("pairs a typed PASSKEY, rejects nonsense, and unpairs", async () => {
    const { app } = make();
    expect((await app.inject({ method: "POST", url: "/api/settings/station/pair", payload: { passkey: "no way!" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/settings/station/pair", payload: {} })).statusCode).toBe(400); // nothing detected
    const ok = await app.inject({ method: "POST", url: "/api/settings/station/pair", payload: { passkey: KEY.toLowerCase() } });
    expect(ok.json().station).toMatchObject({ paired: true, passkeyHint: "…6789" });
    expect(ok.body).not.toContain(KEY);
    expect((await app.inject({ method: "DELETE", url: "/api/settings/station/pair" })).json().station.paired).toBe(false);
  });
  it("compares the yard with the forecast model over days both exist", async () => {
    const { app, db } = make();
    saveStationConfig(db, { enabled: true, soilTempChannel: 1 }); pairStation(db, KEY);
    const cfg = getStationConfig(db);
    for (const day of [5, 6]) for (let h = 0; h < 24; h++) ingest(db, cfg, TZ, { tempf: h === 5 ? 48 : h === 15 ? 66 : 55, tf_ch1: 58 }, Date.UTC(2026, 9, day, 7 + h));
    const r = (await app.inject("/api/station")).json();
    expect(r.configured).toBe(true);
    expect(r.comparison).toMatchObject({ days: 2, tmin: 3, tmax: 6, soil: 3 });
  });
});

describe("hourly records", () => {
  it("keeps hourly mean air and soil, in local time, and backfills once from raw readings", async () => {
    const { backfillHourly, stationHourlyAir } = await import("./station");
    const db = D.openDb(":memory:"), cfg = saveStationConfig(db, { enabled: true, soilTempChannel: 1 });
    const t = Date.UTC(2026, 4, 20, 9);                                     // 2 am PDT
    ingest(db, cfg, TZ, { tempf: 44, tf_ch1: 50 }, t);
    ingest(db, cfg, TZ, { tempf: 46, tf_ch1: 50 }, t + 20 * 60_000);
    ingest(db, cfg, TZ, { tempf: 50 }, t + 3600_000);
    expect(stationHourlyAir(db, "2026-05-20")).toEqual([{ hour: "2026-05-20T02", temp: 45 }, { hour: "2026-05-20T03", temp: 50 }]);
    expect(backfillHourly(db, cfg, TZ)).toBe(0);                            // already has rows
    db.exec("DELETE FROM station_hourly");
    expect(backfillHourly(db, cfg, TZ)).toBe(3);
    expect(stationHourlyAir(db, "2026-05-20")).toHaveLength(2);
  });
});
