import { describe, expect, it } from "vitest";
import * as D from "./db";
import { buildApp } from "./index";
import { createStationService, pairStation, saveStationConfig } from "./station";
import { setSetting } from "./settings";
import type { WeatherService } from "./weather";
import { vpdKpa } from "@seedplan/core";
import {
  activeAlerts, createTentService, history, vpdSeries, evaluate, getTentConfig, ingestReading, lightHours, notifyView, saveNotify, saveTentConfig, sendNotification, getNotify,
  type AlertEvent, type FetchFn, type TentConfig,
} from "./tent";

const MIN = 60_000, HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 6, 8, 0); // Nov 6, 2026 00:00 PST
const db0 = () => D.openDb(":memory:");
const cfgOf = (db: D.Db, o: Record<string, unknown> = {}): TentConfig => saveTentConfig(db, { enabled: true, ...o });

/** One reading per minute from `start` for `minutes`, evaluating every minute; returns every announced event with its time. */
function run(db: D.Db, cfg: TentConfig, start: number, minutes: number, at: (min: number) => { tempF?: number; humidity?: number; lightOn?: boolean } | null) {
  const events: { t: number; e: AlertEvent }[] = [];
  for (let m = 0; m < minutes; m++) {
    const t = start + m * MIN, r = at(m);
    if (r) ingestReading(db, cfg, r, t);
    for (const e of evaluate(db, cfg, t)) events.push({ t, e });
  }
  return events;
}
const ok = { tempF: 68, humidity: 55, lightOn: true };

describe("settings", () => {
  it("defaults to your thresholds and validates changes", () => {
    const db = db0();
    expect(getTentConfig(db)).toMatchObject({ enabled: false, minTempF: 50, minHumidity: 40, minLightHours: 10 });
    expect(saveTentConfig(db, { enabled: true, tempField: "temp1f", minTempF: 55 })).toMatchObject({ enabled: true, tempField: "temp1f", minTempF: 55, minHumidity: 40 });
    expect(() => saveTentConfig(db, { minHumidity: 120 })).toThrow(/minHumidity/);
    expect(() => saveTentConfig(db, { tempField: "bad field!" })).toThrow(/valid report field/);
    expect(saveTentConfig(db, { tempField: "" }).tempField).toBeUndefined();
  });
});

describe("readings", () => {
  it("ignores impossible values, derives lights-on from a threshold, or takes it explicitly", () => {
    const db = db0(), cfg = cfgOf(db, { lightOnAbove: 1000 });
    expect(ingestReading(db, cfg, { tempF: 999, humidity: 150 }, T0)).toBe(false);
    expect(ingestReading(db, cfg, { tempF: 70, light: 5000 }, T0 + MIN)).toBe(true);
    expect(ingestReading(db, cfg, { tempF: 70, light: 200 }, T0 + 2 * MIN)).toBe(true);
    expect(ingestReading(db, cfg, { tempF: 70, lightOn: true }, T0 + 3 * MIN)).toBe(true);
    const rows = db.prepare("SELECT light_on FROM tent_readings ORDER BY ts").all() as { light_on: number }[];
    expect(rows.map((r) => r.light_on)).toEqual([1, 0, 1]);
  });
  it("counts light hours with gaps never counting as lit", () => {
    const db = db0(), cfg = cfgOf(db);
    run(db, cfg, T0, 120, () => ({ lightOn: true }));                     // 2 h on, reading every minute
    expect(lightHours(db, T0 + 120 * MIN).litHours).toBeCloseTo(2, 1);
    expect(lightHours(db, T0 + 3 * HOUR).litHours).toBeCloseTo(2 + 15 / 60, 1); // an hour of silence adds only the 15 min cap
  });
});

describe("VPD settings", () => {
  it("defaults to the citrus range with alerts on, and picking a stage fills in its range", () => {
    const db = db0();
    expect(getTentConfig(db)).toMatchObject({ vpdAlerts: true, vpdStage: "citrus", minVpd: 0.7, maxVpd: 1.4, leafOffsetF: 0, vpdSustainMinutes: 30 });
    expect(saveTentConfig(db, { vpdStage: "seedling" })).toMatchObject({ vpdStage: "seedling", minVpd: 0.4, maxVpd: 0.8 });
    expect(saveTentConfig(db, { vpdStage: "veg" })).toMatchObject({ minVpd: 0.8, maxVpd: 1.2 });
  });
  it("typing your own numbers makes the stage custom; a stage plus numbers keeps your numbers", () => {
    const db = db0();
    expect(saveTentConfig(db, { maxVpd: 1.5 })).toMatchObject({ vpdStage: "custom", minVpd: 0.7, maxVpd: 1.5 });
    expect(saveTentConfig(db, { vpdStage: "fruit" })).toMatchObject({ vpdStage: "fruit", minVpd: 1.2, maxVpd: 1.6 });
    expect(saveTentConfig(db, { minVpd: 1.2, maxVpd: 1.6 }).vpdStage).toBe("fruit");   // same as the preset: still the preset
    expect(saveTentConfig(db, { vpdStage: "custom", minVpd: 0.5, maxVpd: 0.9 })).toMatchObject({ vpdStage: "custom", minVpd: 0.5, maxVpd: 0.9 });
  });
  it("validates the range, stage and leaf offset", () => {
    const db = db0();
    expect(() => saveTentConfig(db, { minVpd: 1.5, maxVpd: 1.0 })).toThrow(/greater than/);
    expect(() => saveTentConfig(db, { vpdStage: "jungle" })).toThrow(/vpdStage/);
    expect(() => saveTentConfig(db, { leafOffsetF: 40 })).toThrow(/leafOffsetF/);
    expect(getTentConfig(db).minVpd).toBe(0.7);                                    // nothing half-saved
  });
});

describe("VPD alerts", () => {
  const at = (rh: number, f = 70) => ({ tempF: f, humidity: rh, lightOn: true });
  it("too dry/warm: fires only after 30 sustained minutes, with a recovery margin", () => {
    const db = db0(), cfg = cfgOf(db, { minHumidity: 0 });                        // isolate VPD from the humidity rule
    // 70°F: 55% → 1.13 kPa (fine); 43% → 1.43 (above 1.4); 45% → 1.38 (inside the 0.05 margin); 48% → 1.30 (clear)
    const ev = run(db, cfg, T0, 100, (m) => at(m < 10 ? 55 : m < 60 ? 43 : m < 80 ? 45 : 48));
    const v = ev.filter((x) => x.e.key.startsWith("vpd")).map((x) => [x.e.key, x.e.type, (x.t - T0) / MIN]);
    expect(v).toEqual([["vpdHigh", "fired", 40], ["vpdHigh", "resolved", 80]]);   // 45% (1.38 kPa) is still active; 48% resolves
    const fired = ev.find((x) => x.e.key === "vpdHigh" && x.e.type === "fired")!.e.message;
    expect(fired).toMatch(/VPD is 1\.4\d kPa \(air 70°F, 43% humidity\), above 1\.4 kPa for citrus, overwintering indoors/);
    expect(fired).toMatch(/Raise the humidity or lower the temperature/);
  });
  it("too humid/cool: fires VPD too low, and the message says to dry the air", () => {
    const db = db0(), cfg = cfgOf(db, { minHumidity: 0, vpdStage: "veg" });      // 0.8–1.2 kPa
    const ev = run(db, cfg, T0, 45, () => at(85, 66));                            // 66°F, 85% → ~0.28 kPa
    const low = ev.filter((x) => x.e.key === "vpdLow");
    expect(low).toHaveLength(1);
    expect(low[0].e.message).toMatch(/below 0\.8 kPa for vegetative growth.*mold risk.*Lower the humidity/);
    expect(ev.some((x) => x.e.key === "vpdHigh")).toBe(false);
  });
  it("uses the leaf offset: a cooler leaf lowers VPD", () => {
    const db = db0(), cfg = cfgOf(db, { minHumidity: 0, leafOffsetF: -4 });
    // 77°F, 50%: air VPD 1.58 (too high) but with the leaf 4°F cooler it is ~1.2 → fine
    const ev = run(db, cfg, T0, 60, () => at(50, 77));
    expect(ev.filter((x) => x.e.key.startsWith("vpd"))).toEqual([]);
    expect(createTentService(db).status().now!.vpdKpa).toBeCloseTo(1.2, 0);
  });
  it("turning VPD alerts off silences and clears them", () => {
    const db = db0(), cfg = cfgOf(db, { minHumidity: 0 });
    run(db, cfg, T0, 45, () => at(30));
    expect(activeAlerts(db).map((a) => a.key)).toEqual(["vpdHigh"]);
    const off = saveTentConfig(db, { vpdAlerts: false });
    expect(activeAlerts(db)).toEqual([]);
    expect(run(db, off, T0 + 45 * MIN, 45, () => at(30)).filter((x) => x.e.key.startsWith("vpd"))).toEqual([]);
  });
  it("one cause, one alert: low humidity suppresses the VPD alert it causes, which returns if VPD is still off afterwards", () => {
    const db = db0(), cfg = cfgOf(db);                                             // humidity alert on (below 40%)
    // 70°F, 30% humidity → VPD 1.75. Humidity alert fires at 5 min; VPD would fire at 30 min but is explained by it.
    // From minute 60 humidity recovers to 50% at 78°F → humidity is fine but VPD (1.6 kPa) is still too high.
    const ev = run(db, cfg, T0, 100, (m) => (m < 60 ? at(30) : at(50, 78)));
    const keys = ev.map((x) => [x.e.key, x.e.type, (x.t - T0) / MIN]);
    expect(keys).toContainEqual(["humidity", "fired", 5]);
    expect(keys.filter((k) => k[0] === "vpdHigh" && k[1] === "fired")).toHaveLength(1);
    expect(keys.find((k) => k[0] === "vpdHigh" && k[1] === "fired")![2]).toBeGreaterThanOrEqual(60);   // not while the humidity alert was explaining it
    expect(keys).toContainEqual(["humidity", "resolved", 60]);
  });
  it("pairs a temperature-only push with the last humidity (under 15 minutes old) so VPD still works", async () => {
    const db = db0(), cfg = cfgOf(db);
    ingestReading(db, cfg, { humidity: 50 }, T0);
    ingestReading(db, cfg, { tempF: 70 }, T0 + 2 * MIN);
    ingestReading(db, cfg, { tempF: 71 }, T0 + 40 * MIN);                          // humidity reading is now too old: no carry-forward
    const rows = db.prepare("SELECT temp, hum FROM tent_readings ORDER BY ts").all() as { temp: number | null; hum: number | null }[];
    expect(rows).toEqual([{ temp: null, hum: 50 }, { temp: 70, hum: 50 }, { temp: 71, hum: null }]);
  });
  it("reports VPD in the status and chart history, and the stage range", () => {
    const db = db0(), cfg = cfgOf(db, { vpdStage: "veg" });
    run(db, cfg, T0, 35, () => at(50));
    const clock = T0 + 35 * MIN, s = createTentService(db, { now: () => clock }).status();
    expect(s.now!.vpdKpa).toBeCloseTo(1.25, 1);                                    // 70°F, 50%
    expect(s.thresholds).toMatchObject({ vpdStage: "veg", minVpd: 0.8, maxVpd: 1.2, vpdAlerts: true });
    expect(s.history.at(-1)!.vpdKpa).toBeCloseTo(1.25, 1);
    expect(s.alerts.map((a) => a.key)).toEqual(["vpdHigh"]);                       // 1.25 is over the 1.2 veg limit
  });
});

describe("chart history", () => {
  it("averages readings into 5-minute buckets", () => {
    const db = db0(), cfg = cfgOf(db);
    run(db, cfg, T0, 26 * 60, (m) => ({ tempF: 60 + (m % 10), humidity: 50, lightOn: m % 2 === 0 }));
    const h = history(db, T0 + 26 * 60 * MIN);
    expect(h.length).toBeGreaterThanOrEqual(288);
    expect(h.length).toBeLessThanOrEqual(289);
    expect(h[0].t % (5 * MIN)).toBe(0);
    expect(h[10].tempF).not.toBeNull();
    expect(h[10].lightOn!).toBeGreaterThan(0.3);
    expect(h[10].lightOn!).toBeLessThan(0.7);
  });
});

describe("alert rules", () => {
  it("low temperature: waits out blips, fires once, and recovers only with a margin", () => {
    const db = db0(), cfg = cfgOf(db);
    const ev = run(db, cfg, T0, 40, (m) => ({ ...ok, tempF: m >= 10 && m < 14 ? 46 : m >= 20 && m < 30 ? 48 : m >= 30 && m < 34 ? 51 : m >= 34 ? 53 : 68 }));
    // minutes 10–13: 4 minutes cold (< 5 min sustain) → nothing. minute 20 cold → fires at minute 25.
    const kinds = ev.filter((x) => x.e.key === "temp").map((x) => [(x.t - T0) / MIN, x.e.type]);
    expect(kinds).toEqual([[25, "fired"], [34, "resolved"]]);              // 51°F is inside the +2°F margin → stays active until 53
    expect(ev.find((x) => x.e.type === "fired")!.e.message).toMatch(/Temperature is 48°F, below 50°F/);
    expect(activeAlerts(db)).toEqual([]);
  });
  it("low humidity under 40%", () => {
    const db = db0(), cfg = cfgOf(db);
    const ev = run(db, cfg, T0, 30, (m) => ({ ...ok, humidity: m >= 5 ? 35 : 55 }));
    expect(ev.map((x) => [x.e.key, x.e.type, (x.t - T0) / MIN])).toEqual([["humidity", "fired", 10]]);
    expect(activeAlerts(db)[0]).toMatchObject({ key: "humidity", label: "Low humidity" });
  });
  it("sensor offline: alerts after 20 silent minutes, holds other alerts, resolves when readings return", () => {
    const db = db0(), cfg = cfgOf(db);
    const ev = run(db, cfg, T0, 70, (m) => (m < 10 || m >= 60 ? ok : null));
    expect(ev.map((x) => [x.e.key, x.e.type, (x.t - T0) / MIN])).toEqual([["stale", "fired", 30], ["stale", "resolved", 60]]);
  });
  it("lights failing: needs 24 h of history, then fires when the trailing 24 h has under 10 h of light", () => {
    const db = db0(), cfg = cfgOf(db);
    // 16 h on (6am–10pm), 8 h off, for 2 days; then the lights never come back on after 10pm... they fail at 8am on day 3.
    const lit = (m: number) => { const h = (m / 60 + 0) % 24; return h >= 6 && h < 22; };
    const failAt = 2 * 24 * 60 + 8 * 60;                                    // day 3, 8:00
    const ev = run(db, cfg, T0, failAt + 12 * 60, (m) => ({ ...ok, lightOn: m < failAt ? lit(m) : false }));
    const light = ev.filter((x) => x.e.key === "light");
    expect(light).toHaveLength(1);
    const hoursAfterFailure = (light[0].t - T0) / MIN / 60 - failAt / 60;
    expect(hoursAfterFailure).toBeGreaterThan(5.5);                          // ≈ 6 h later, when 24 h of light drops under 10 h
    expect(hoursAfterFailure).toBeLessThan(6.5);
    expect(light[0].e.message).toMatch(/Only 9\.\d hours of light in the last 24 hours/);   // rounded down, so "10.0 (minimum 10)" never appears
  }, 30_000);                                                                // 68 simulated hours, minute by minute: slow on a busy machine
  it("doesn't judge light until a full day of data exists", () => {
    const db = db0(), cfg = cfgOf(db);
    const ev = run(db, cfg, T0, 20 * 60, () => ({ ...ok, lightOn: false }));
    expect(ev.filter((x) => x.e.key === "light")).toEqual([]);
  });
  it("repeats an unresolved alert every renotify period", () => {
    const db = db0(), cfg = cfgOf(db, { renotifyHours: 2 });
    const events = run(db, cfg, T0, 6 * 60, () => ({ ...ok, humidity: 30 }));
    expect(events.map((x) => [x.e.type, (x.t - T0) / HOUR])).toEqual([["fired", 5 / 60], ["reminder", 5 / 60 + 2], ["reminder", 5 / 60 + 4]]);
  });
});

describe("phone notifications", () => {
  type Call = { url: string; headers: Record<string, string>; body: string };
  const fake = (calls: Call[], status = 200): FetchFn => async (url, init) => { calls.push({ url, headers: init.headers, body: init.body }); return { ok: status < 400, status, text: async () => "boom" }; };

  it("sends ntfy and Pushover requests in the right shape", async () => {
    const calls: Call[] = [];
    await sendNotification({ provider: "ntfy", ntfyServer: "https://ntfy.example/", ntfyTopic: "my-tent" }, fake(calls), "Grow tent: Low humidity ☃", "Humidity is 35%", "high");
    expect(calls[0]).toMatchObject({ url: "https://ntfy.example/my-tent", body: "Humidity is 35%", headers: { Priority: "high", Tags: "warning" } });
    expect(calls[0].headers.Title).toBe("Grow tent: Low humidity ");        // header stays plain ASCII
    await sendNotification({ provider: "pushover", pushoverUser: "u1", pushoverToken: "t1" }, fake(calls), "T", "M", "high");
    expect(calls[1].url).toBe("https://api.pushover.net/1/messages.json");
    expect(Object.fromEntries(new URLSearchParams(calls[1].body))).toEqual({ token: "t1", user: "u1", title: "T", message: "M", priority: "1" });
    await expect(sendNotification({ provider: "ntfy", ntfyTopic: "abc" }, fake([], 500), "T", "M", "high")).rejects.toThrow(/500/);
    await expect(sendNotification({}, fake([]), "T", "M", "high")).rejects.toThrow(/No notification/);
  });
  it("keeps secrets write-only, keeps them on blank saves, and can clear them", () => {
    const db = db0();
    saveNotify(db, { provider: "pushover", pushoverUser: "user-secret-1", pushoverToken: "token-secret-2" });
    saveNotify(db, { provider: "pushover" });                                  // blank = keep
    expect(getNotify(db)).toMatchObject({ pushoverUser: "user-secret-1", pushoverToken: "token-secret-2" });
    expect(JSON.stringify(notifyView(getNotify(db)))).not.toMatch(/secret/);
    saveNotify(db, { provider: "ntfy", ntfyTopic: "my-topic-123" });
    expect(notifyView(getNotify(db))).toMatchObject({ ntfyTopicSet: true, ntfyTopicHint: "…123", configured: true });
    expect(JSON.stringify(notifyView(getNotify(db)))).not.toContain("my-topic");
    expect(() => saveNotify(db, { ntfyTopic: "no spaces allowed" })).toThrow(/topic/);
    expect(() => saveNotify(db, { ntfyServer: "ftp://x" })).toThrow(/http/);
    // Link-local, credentials and plain http across the internet are refused; a server at home or on this computer is fine
    for (const bad of ["http://169.254.169.254", "https://user:pass@ntfy.example", "https://ntfy.example?x=1", "http://ntfy.example"]) {
      expect(() => saveNotify(db, { ntfyServer: bad }), bad).toThrow();
    }
    for (const ok of ["http://localhost:2586", "http://127.0.0.1:2586", "http://ntfy.home.arpa", "http://ntfy.lan", "http://192.168.1.5"]) {
      expect(saveNotify(db, { ntfyServer: ok }).ntfyServer, ok).toBe(ok);
    }
    // the topic is as good as a password, so it doesn't follow to another server
    saveNotify(db, { provider: "ntfy", ntfyTopic: "my-topic-123" });
    saveNotify(db, { provider: "ntfy", ntfyServer: "https://ntfy.example" });
    expect(getNotify(db).ntfyTopic).toBeUndefined();
    expect(notifyView(saveNotify(db, { clear: true })).configured).toBe(false);
  });
  it("an unusable saved ntfy server doesn't block switching to Pushover, but can't be used for ntfy", () => {
    const db = db0(), old = { provider: "ntfy" as const, ntfyServer: "http://ntfy.example", ntfyTopic: "my-topic-123" };
    setSetting(db, "tentNotify", old);
    saveNotify(db, { provider: "pushover", ntfyServer: old.ntfyServer, pushoverUser: "u", pushoverToken: "t" }); // as the Settings screen sends it
    expect(getNotify(db)).toMatchObject({ provider: "pushover", ntfyServer: old.ntfyServer, ntfyTopic: old.ntfyTopic });
    expect(() => saveNotify(db, { provider: "ntfy" })).toThrow(/https/);
    saveNotify(db, { provider: "pushover", ntfyServer: "http://169.254.169.254" });
    expect(getNotify(db).ntfyServer).toBe(old.ntfyServer);                       // a refused address is never stored
  });
  it("keeps the topic when the same server is written differently, and allows http on Tailscale", () => {
    const db = db0();
    saveNotify(db, { provider: "ntfy", ntfyServer: "https://ntfy.example", ntfyTopic: "my-topic-123" });
    for (const same of ["https://ntfy.example/", "https://NTFY.example:443/#", "https://ntfy.example?"]) {
      expect(saveNotify(db, { ntfyServer: same }), same).toMatchObject({ ntfyServer: "https://ntfy.example", ntfyTopic: "my-topic-123" });
    }
    expect(saveNotify(db, { ntfyServer: "http://100.100.1.2:8080" })).toMatchObject({ ntfyServer: "http://100.100.1.2:8080", ntfyTopic: undefined });
  });
  it("notifies once per alert, then on recovery; failures retry after a back-off instead of every minute", async () => {
    const db = db0(), clock = { t: T0 }, calls: Call[] = [];
    cfgOf(db); saveNotify(db, { provider: "ntfy", ntfyTopic: "tent-topic" });
    let status = 500;
    const svc = createTentService(db, { now: () => clock.t, fetchFn: async (u, i) => { calls.push({ url: u, headers: i.headers, body: i.body }); return { ok: status < 400, status, text: async () => "down" }; } });
    const step = async (min: number, r: { tempF?: number; humidity?: number; lightOn?: boolean }) => { clock.t = T0 + min * MIN; await svc.ingestPush(r); };
    for (let m = 0; m < 6; m++) await step(m, ok);
    for (let m = 6; m < 12; m++) await step(m, { ...ok, humidity: 30 });       // fires at minute 11 → send fails (500)
    expect(calls).toHaveLength(1);
    expect(activeAlerts(db)[0].detail).toMatch(/notification failed/);
    for (let m = 12; m < 15; m++) await step(m, { ...ok, humidity: 30 });      // inside the 5-minute back-off: no new attempt
    expect(calls).toHaveLength(1);
    status = 200;
    for (let m = 15; m < 20; m++) await step(m, { ...ok, humidity: 30 });      // back-off over: retried and delivered
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toMatch(/Humidity is 30%/);
    for (let m = 20; m < 40; m++) await step(m, { ...ok, humidity: 30 });      // no repeats within the renotify period
    expect(calls).toHaveLength(2);
    for (let m = 40; m < 43; m++) await step(m, ok);                           // humidity back to 55%
    expect(calls).toHaveLength(3);
    expect(calls[2].body).toMatch(/back to normal/);
    expect(calls[2].headers.Priority).toBe("default");
  });
});

describe("tent API", () => {
  const station = (db: D.Db, tent: ReturnType<typeof createTentService>) => createStationService(db, { timezone: "America/Los_Angeles" }, { listen: async () => undefined, onReport: (v) => tent.ingestEcowitt(v) });
  const setup = () => {
    const db = db0(), clock = { t: T0 }, tent = createTentService(db, { now: () => clock.t, fetchFn: async () => ({ ok: true, status: 200, text: async () => "" }) });
    const st = station(db, tent);
    const wx = { location: { name: "T", lat: 1, lon: 2, timezone: "America/Los_Angeles" }, rawFrost: async () => { throw new Error("offline"); } } as unknown as WeatherService;
    return { db, clock, tent, st, app: buildApp(db, wx, undefined, st, undefined, tent) };
  };
  const send = (app: ReturnType<typeof buildApp>, method: string, url: string, payload?: unknown) => app.inject({ method: method as "GET", url, payload: payload as object });
  it("the API says when a server change removed the topic", async () => {
    const { app } = setup();
    const save = async (notify: object) => (await app.inject({ method: "PUT", url: "/api/settings/tent", payload: { notify } })).json().ntfyTopicDropped;
    expect(await save({ provider: "ntfy", ntfyTopic: "my-topic-123" })).toBe(false);
    expect(await save({ provider: "ntfy", ntfyServer: "https://ntfy.example" })).toBe(true);
    expect(await save({ provider: "ntfy", ntfyServer: "https://ntfy.example", ntfyTopic: "new-topic" })).toBe(false);
    expect(await save({ provider: "ntfy", ntfyServer: "https://ntfy2.example", ntfyTopic: "new-topic" })).toBe(false);
    expect(await save({ clear: true })).toBe(false);
  });

  it("rejects pushed readings until the tent is enabled, and validates them", async () => {
    const { app } = setup();
    expect((await send(app, "POST", "/api/tent/readings", { tempF: 68 })).statusCode).toBe(400);
    await send(app, "PUT", "/api/settings/tent", { enabled: true });
    expect((await send(app, "POST", "/api/tent/readings", { tempF: "hot" })).statusCode).toBe(400);
    expect((await send(app, "POST", "/api/tent/readings", {})).statusCode).toBe(400);
    expect((await send(app, "POST", "/api/tent/readings", { tempF: 68, humidity: 52, lightOn: true })).json()).toMatchObject({ ok: true });
  });
  it("shows current readings, thresholds and active alerts", async () => {
    const { app, clock } = setup();
    await send(app, "PUT", "/api/settings/tent", { enabled: true, name: "Citrus tent" });
    for (let m = 0; m < 12; m++) { clock.t = T0 + m * MIN; await send(app, "POST", "/api/tent/readings", { tempF: 47, humidity: 55, lightOn: true }); }
    const s = (await send(app, "GET", "/api/tent")).json();
    expect(s).toMatchObject({ enabled: true, name: "Citrus tent", now: { tempF: 47, humidity: 55, lightOn: true, stale: false }, thresholds: { minTempF: 50, minHumidity: 40, minLightHours: 10 } });
    expect(s.alerts.map((a: { key: string }) => a.key)).toEqual(["temp"]);
    expect(s.history.length).toBeGreaterThan(0);
    expect(s.light).toMatchObject({ ready: false });
  });
  it("takes readings from the Ecowitt gateway fields you choose", async () => {
    const { db, app, st, clock } = setup();
    saveStationConfig(db, { enabled: true }); pairStation(db, "ABCDEF0123456789");
    await send(app, "PUT", "/api/settings/tent", { enabled: true, tempField: "temp1f", humidityField: "humidity1", lightField: "tf_ch3", lightOnAbove: 1 });
    clock.t = T0;
    const rx = st.receiver();
    await rx.inject({ method: "POST", url: "/data/report/", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "PASSKEY=ABCDEF0123456789&tempf=40&temp1f=66.2&humidity1=48&tf_ch3=1" });
    const s = (await send(app, "GET", "/api/tent")).json();
    expect(s.now).toMatchObject({ tempF: 66.2, humidity: 48, lightOn: true });
    const settings = (await send(app, "GET", "/api/settings")).json();
    expect(settings.tent.fields.map((f: { name: string }) => f.name)).toEqual(expect.arrayContaining(["temp1f", "humidity1", "tf_ch3"]));
  });
  it("saves notification settings without exposing them, and reports test results", async () => {
    const { app } = setup();
    const r = await send(app, "PUT", "/api/settings/tent", { notify: { provider: "ntfy", ntfyTopic: "very-secret-topic" } });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("very-secret-topic");
    expect(r.json().tent.notify).toMatchObject({ provider: "ntfy", configured: true, ntfyTopicHint: "…pic" });
    expect((await send(app, "POST", "/api/settings/tent/test")).json()).toEqual({ ok: true });
    await send(app, "PUT", "/api/settings/tent", { notify: { clear: true } });
    expect((await send(app, "POST", "/api/settings/tent/test")).json()).toMatchObject({ ok: false, error: expect.stringMatching(/Set up/) });
    expect((await send(app, "PUT", "/api/settings/tent", { minTempF: 999 })).statusCode).toBe(400);
  });
});

describe("VPD chart values", () => {
  const H2 = 2 * 3600_000;
  const NOW = Math.floor(Date.UTC(2026, 10, 26, 20) / H2) * H2 + 30 * 60_000; // half an hour into a 2-hour period
  const make = () => {
    const db = db0();
    createTentService(db, { now: () => NOW }); // creates the tables
    const add = (ts: number, temp: number | null, hum: number | null) => db.prepare("INSERT INTO tent_readings (ts, temp, hum) VALUES (?,?,?)").run(ts, temp, hum);
    return { db, add };
  };
  it("averages VPD per reading within each 2-hour period and keeps min and max", () => {
    const { db, add } = make();
    const base = Math.floor(NOW / H2) * H2 - H2;
    add(base + 60_000, 65, 60); add(base + 120_000, 75, 40);
    const [p] = vpdSeries(db, NOW, "30d");
    const a = vpdKpa(65, 60), b = vpdKpa(75, 40);
    expect(p).toMatchObject({ t: base, samples: 2, tempF: 70, humidity: 50 });
    expect(p.vpd).toBeCloseTo((a + b) / 2, 6);
    expect(p.min).toBeCloseTo(a, 6); expect(p.max).toBeCloseTo(b, 6);
    expect(p.vpd).not.toBeCloseTo(vpdKpa(70, 50), 3);                          // not the VPD of the averages
  });
  it("leaves gaps, ignores incomplete readings and anything older than 30 days", () => {
    const { db, add } = make();
    add(NOW - 31 * 86400_000, 65, 60);                                         // too old
    add(NOW - 3 * H2, 65, 60); add(NOW - 60_000, 66, 58);                      // two periods with a hole between
    add(NOW - 30_000, null, 55); add(NOW - 20_000, 66, null);                  // incomplete
    const pts = vpdSeries(db, NOW, "30d");
    expect(pts).toHaveLength(2);
    expect(pts[1].t - pts[0].t).toBeGreaterThan(H2);
    expect(pts[1].samples).toBe(1);
  });
  it("uses 15-minute periods over the last 24 hours", () => {
    const { db, add } = make();
    const Q = 15 * 60_000, base = Math.floor(NOW / Q) * Q - 4 * Q;
    add(base + 60_000, 65, 60); add(base + 14 * 60_000, 67, 60);   // same quarter hour
    add(base + Q + 60_000, 70, 50);                                // the next one
    add(NOW - 25 * 3600_000, 65, 60);                              // older than a day
    const pts = vpdSeries(db, NOW, "24h");
    expect(pts.map((p) => p.samples)).toEqual([2, 1]);
    expect(pts[1].t - pts[0].t).toBe(Q);
    expect(vpdSeries(db, NOW, "30d").reduce((n, p) => n + p.samples, 0)).toBe(4);
  });
  it("is served by the API with the target range, for either chart", async () => {
    const app = buildApp(db0());
    expect((await app.inject("/api/tent/vpd?range=24h")).json()).toMatchObject({ range: "24h", hours: 24, bucketMinutes: 15, minVpd: 0.7, maxVpd: 1.4, points: [] });
    expect((await app.inject("/api/tent/vpd")).json()).toMatchObject({ range: "30d", hours: 720, bucketMinutes: 120 });
    expect((await app.inject("/api/tent/vpd?range=bogus")).json().range).toBe("30d");
  });
});

describe("leaf and air VPD", () => {
  it("reports both: leaf VPD from the offset, air VPD without it", () => {
    const db = db0(), cfg = cfgOf(db, { leafOffsetF: -2 });
    ingestReading(db, cfg, { tempF: 67.28, humidity: 58 }, T0);
    const tent = createTentService(db, { now: () => T0 + MIN });
    const status = tent.status(), series = tent.vpdHistory("24h");
    for (const p of [status.now!, status.history[0]]) {
      expect(p.vpdKpa).toBeCloseTo(0.81, 2);
      expect(p.airVpdKpa).toBeCloseTo(0.96, 2);
    }
    expect(series.leafOffsetF).toBe(-2);
    expect(series.points[0].vpd).toBeCloseTo(0.81, 2);
    expect(series.points[0].airVpd).toBeCloseTo(0.96, 2);
  });
});
