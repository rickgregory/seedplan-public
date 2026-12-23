import { describe, expect, it } from "vitest";
import { agoText, durationText, gatewayProblems, moisturePct, soilBand } from "@seedplan/core";
import * as D from "./db";
import { createGatewayMonitor, parseGateway, parseSensors } from "./gateway-monitor";
import { buildApp } from "./index";
import { fieldNames } from "./sensor-names";
import { saveNotify, saveTentConfig, type FetchFn } from "./tent";

const MIN = 60_000, HOUR = 60 * MIN, T0 = Date.UTC(2026, 10, 26, 19, 0);

// Shapes copied from a real GW3000B; the secrets are made up.
const version = { version: "Version: GW3000B_V1.2.1", newVersion: "1", platform: "ecowitt", sensorid_page: "2" };
const device = { sensorType: "1", curr_msg: "New version:V1.2.5\r\n- Improve network reliability.", apName: "SECRET-AP", APpwd: "SECRET-PW" };
const wn31 = { img: "wh31", type: "6", name: "Temp & Humidity CH1", id: "A1", batt: "0", rssi: "-72", signal: "4", idst: "1" };
const empty = { img: "wh31", type: "7", name: "Temp & Humidity CH2", id: "FFFFFFFF", batt: "9", rssi: "--", signal: "--", idst: "1" };
const builtIn = { img: "wh25", type: "4", name: "Temp & Humidity & Pressure", id: "FFFFFFFE", batt: "9", rssi: "--", signal: "--", idst: "0" };
const livedata = (aisle = true) => ({
  common_list: [], wh25: [{ intemp: "57.7", unit: "F", inhumi: "72%", abs: "29.61 inHg", rel: "29.61 inHg" }],
  ch_aisle: aisle ? [{ channel: "1", name: "", battery: "0", temp: "64.8", unit: "F", humidity: "56%" }] : [],
  debug: [{ heap: "144612", runtime: "256045", usr_interval: "60" }],
});

/** A pretend gateway whose state the test can change. */
function fake() {
  const gw = { down: false, sensor: { ...wn31 } as typeof wn31 | null, requests: [] as { url: string; method?: string }[] };
  const fetchFn = async (url: string, init?: { method?: string }) => {
    gw.requests.push({ url, method: init?.method });
    if (gw.down) throw new Error("connect EHOSTUNREACH");
    const u = new URL(url), page = u.searchParams.get("page");
    const body = u.pathname === "/get_version" ? version : u.pathname === "/get_device_info" ? device
      : u.pathname === "/get_livedata_info" ? livedata(!!gw.sensor && gw.sensor.signal !== "0")
      : u.pathname === "/get_sensors_info" ? (page === "1" ? [builtIn, empty] : gw.sensor ? [gw.sensor] : []) : { command: [] };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  return { gw, fetchFn };
}

async function setup() {
  const db = D.openDb(":memory:"), { gw, fetchFn } = fake();
  const sent: { title: string; body: string }[] = [];
  let failNotify = false, t = T0;
  const notifyFetch: FetchFn = async (_u, i) => {
    if (failNotify) return { ok: false, status: 500, text: async () => "down" };
    sent.push({ title: i.headers.Title, body: i.body });
    return { ok: true, status: 200, text: async () => "" };
  };
  saveNotify(db, { provider: "ntfy", ntfyTopic: "test-topic" });
  const mon = createGatewayMonitor(db, { fetchFn, notifyFetch, now: () => t, minGapMs: 0 });
  await mon.save({ host: "192.168.0.50" });
  return {
    db, gw, mon, sent,
    failNotify: (v: boolean) => { failNotify = v; },
    /** Poll once a minute for `minutes`. */
    async run(minutes: number) { for (let m = 0; m < minutes; m++) { t += MIN; await mon.poll(); } },
    jump(ms: number) { t += ms; },
  };
}

describe("parsing", () => {
  it("lists only registered sensors, with readings, battery and signal", () => {
    expect(parseSensors([[builtIn, empty], [wn31]], livedata())).toEqual([expect.objectContaining({
      key: "wh31-A1", channel: 1, signal: 4, rssi: -72, heard: true, battery: { raw: "0", state: "ok" },
      readings: [{ label: "Temperature", value: "64.8°F" }, { label: "Humidity", value: "56%" }],
    })]);
  });
  it("treats unconfirmed battery encodings as unknown", () => {
    const [soil] = parseSensors([[{ img: "wh51", name: "Soil moisture CH1", id: "C1", batt: "1", signal: "3", rssi: "-80" }]], { ch_soil: [{ channel: "1", humidity: "31%" }] });
    expect(soil.battery).toEqual({ raw: "1", state: "unknown" });
    expect(soil.heard).toBe(true);
  });
  it("reads the model, firmware, update and built-in sensor", () => {
    expect(parseGateway(version, device, livedata())).toMatchObject({ model: "GW3000B", firmware: "V1.2.1", updateAvailable: true, uptimeSec: 256045, indoor: expect.arrayContaining([{ label: "Temperature", value: "57.7°F" }]) });
  });
});

describe("monitor", () => {
  it("only sends GET requests and never exposes or stores passwords", async () => {
    const { db, gw, mon } = await setup();
    expect(gw.requests.every((r) => r.method === "GET")).toBe(true);
    const everything = JSON.stringify([mon.snapshot(), db.prepare("SELECT * FROM gateway_sensors").all(), db.prepare("SELECT * FROM settings").all()]);
    expect(everything).not.toMatch(/SECRET/);
    expect(mon.snapshot()).toMatchObject({ reachable: true, sensors: [{ key: "wh31-A1", status: "ok", lastSeen: T0 }] });
    expect(gatewayProblems(mon.snapshot())).toEqual([]);
  });

  it("does not echo a garbled response, which could contain secrets", async () => {
    const db = D.openDb(":memory:");
    const mon = createGatewayMonitor(db, { fetchFn: async () => ({ ok: true, status: 200, text: async () => "APpwd=SECRET-PW" }), minGapMs: 0 });
    const s = await mon.save({ host: "192.168.0.50" });
    expect(s.reachable).toBe(false);
    expect(s.error).toMatch(/isn't JSON/);
    expect(s.error).not.toMatch(/SECRET/);
  });

  it("refuses addresses outside the local network", async () => {
    const mon = createGatewayMonitor(D.openDb(":memory:"));
    await expect(mon.save({ host: "8.8.8.8" })).rejects.toThrow(/local network/);
  });

  it("alerts once when a sensor stays silent, reminds, then sends the all-clear", async () => {
    const s = await setup();
    s.gw.sensor = { ...wn31, signal: "0", rssi: "--" };
    await s.run(10);
    expect(s.sent).toEqual([]);
    expect(s.mon.snapshot().sensors[0]).toMatchObject({ status: "silent", lastSeen: T0, readings: [{ label: "Temperature", value: "64.8°F" }, { label: "Humidity", value: "56%" }] });
    await s.run(1);
    expect(s.sent.map((x) => x.title)).toEqual(["Temp & Humidity CH1 is silent"]);
    await s.run(30);
    expect(s.sent).toHaveLength(1);
    s.jump(6 * HOUR); await s.run(1);
    expect(s.sent).toHaveLength(2);
    s.gw.sensor = { ...wn31 };
    await s.run(2);
    expect(s.sent.map((x) => x.title)).toEqual(["Temp & Humidity CH1 is silent", "Temp & Humidity CH1 is silent", "OK: Temp & Humidity CH1 is silent"]);
  });

  it("ignores a brief dropout", async () => {
    const s = await setup();
    s.gw.sensor = { ...wn31, signal: "0" }; await s.run(5);
    s.gw.sensor = { ...wn31 }; await s.run(1);
    s.gw.sensor = { ...wn31, signal: "0" }; await s.run(6);
    expect(s.sent).toEqual([]);
  });

  it("alerts for low battery and for weak signal after their own delays", async () => {
    const s = await setup();
    s.gw.sensor = { ...wn31, batt: "1", signal: "1" };
    await s.run(6);
    expect(s.sent.map((x) => x.title)).toEqual(["Temp & Humidity CH1: low battery"]);
    await s.run(25);
    expect(s.sent.map((x) => x.title)).toEqual(["Temp & Humidity CH1: low battery", "Temp & Humidity CH1: weak signal"]);
    expect(gatewayProblems(s.mon.snapshot()).map((p) => p.level)).toEqual(["warn", "warn"]);
  });

  it("reports an unreachable gateway without also blaming every sensor", async () => {
    const s = await setup();
    s.gw.down = true;
    await s.run(30);
    expect(s.sent.map((x) => x.title)).toEqual(["Gateway not answering"]);
    expect(gatewayProblems(s.mon.snapshot())).toEqual([{ level: "bad", text: expect.stringContaining("isn't answering") }]);
    s.gw.down = false;
    await s.run(1);
    expect(s.sent.at(-1)?.title).toBe("OK: Gateway not answering");
  });

  it("retries a notification that failed", async () => {
    const s = await setup();
    s.gw.down = true; s.failNotify(true);
    await s.run(15);
    expect(s.sent).toEqual([]);
    s.failNotify(false);
    await s.run(5);
    expect(s.sent.map((x) => x.title)).toEqual(["Gateway not answering"]);
  });

  it("sends nothing with alerts off", async () => {
    const s = await setup();
    await s.mon.save({ alerts: false });
    s.gw.down = true;
    await s.run(30);
    expect(s.sent).toEqual([]);
  });

  it("keeps a removed sensor until forgotten, and refuses to forget a registered one", async () => {
    const s = await setup();
    expect(() => s.mon.forget("wh31-A1")).toThrow(/still has this sensor/);
    s.gw.sensor = null;
    await s.run(1);
    expect(s.mon.snapshot().sensors[0]).toMatchObject({ listed: false, status: "silent", signal: null });
    expect(s.mon.forget("wh31-A1").sensors).toEqual([]);
  });

  it("serves the snapshot and settings over the API", async () => {
    const db = D.openDb(":memory:"), { fetchFn } = fake();
    const app = buildApp(db, undefined, undefined, undefined, undefined, undefined, undefined, createGatewayMonitor(db, { fetchFn, minGapMs: 0 }));
    expect((await app.inject({ url: "/api/gateway" })).json()).toMatchObject({ configured: false, sensors: [] });
    const saved = await app.inject({ method: "PUT", url: "/api/settings/gateway", payload: { host: "192.168.0.50" } });
    expect(saved.json()).toMatchObject({ configured: true, reachable: true, sensors: [{ key: "wh31-A1" }] });
    expect(saved.body).not.toMatch(/SECRET/);
    expect((await app.inject({ method: "DELETE", url: "/api/gateway/sensors/wh31-A1" })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: "/api/settings/gateway", payload: { host: "example.com" } })).statusCode).toBe(400);
    const cleared = await app.inject({ method: "PUT", url: "/api/settings/gateway", payload: { host: "" } });
    expect(cleared.json()).toMatchObject({ configured: false, sensors: [] });
  });
});

describe("wording", () => {
  it("formats ages and durations", () => {
    expect([agoText(null, T0), agoText(T0 - 20_000, T0), agoText(T0 - 5 * MIN, T0), agoText(T0 - 3 * HOUR, T0), agoText(T0 - 72 * HOUR, T0)]).toEqual(["never", "just now", "5 min ago", "3 h ago", "3 days ago"]);
    expect([durationText(90), durationText(3 * 3600 + 120), durationText(256045)]).toEqual(["1 min", "3 h 2 min", "2 d 23 h"]);
  });
});

describe("WH51 soil sensor", () => {
  // As the real one reports it.
  const slot = { img: "wh51", type: "14", name: "Soil moisture CH1", id: "12345", batt: "4", rssi: "-64", signal: "4", idst: "1" };
  const soil = (voltage: string) => ({ ch_soil: [{ channel: "1", name: "", battery: "4", voltage, humidity: "0%" }] });

  it("calls the value moisture and judges the battery by its voltage", () => {
    const [ok] = parseSensors([[slot]], soil("1.40"));
    expect(ok.readings).toEqual([{ label: "Moisture", value: "0%" }]);
    expect(ok.battery).toEqual({ raw: "4", state: "ok", volts: 1.4 });
    expect(parseSensors([[slot]], soil("1.20"))[0].battery.state).toBe("low");
  });

  it("alerts on low voltage and doesn't flap around the threshold", async () => {
    let volts = "1.20", t = T0;
    const sent: string[] = [];
    const db = D.openDb(":memory:");
    saveNotify(db, { provider: "ntfy", ntfyTopic: "test-topic" });
    const mon = createGatewayMonitor(db, {
      minGapMs: 0, now: () => t,
      notifyFetch: async (_u, i) => { sent.push(i.headers.Title); return { ok: true, status: 200, text: async () => "" }; },
      fetchFn: async (url) => {
        const u = new URL(url);
        const body = u.pathname === "/get_version" ? version : u.pathname === "/get_livedata_info" ? soil(volts)
          : u.pathname === "/get_sensors_info" ? (u.searchParams.get("page") === "1" ? [slot] : []) : u.pathname === "/get_device_info" ? device : { command: [] };
        return { ok: true, status: 200, text: async () => JSON.stringify(body) };
      },
    });
    await mon.save({ host: "192.168.0.50" });
    const run = async (v: string, minutes: number) => { volts = v; for (let m = 0; m < minutes; m++) { t += MIN; await mon.poll(); } };
    await run("1.20", 6);
    await run("1.30", 3);
    await run("1.20", 6);
    expect(sent).toEqual(["Soil moisture CH1: low battery"]);
    await run("1.50", 1);
    expect(sent.at(-1)).toBe("OK: Soil moisture CH1: low battery");
  });
});

describe("soil moisture ranges", () => {
  it("places a reading in its range, with the edges where the labels say", () => {
    expect([0, 19, 20, 29, 30, 42, 50, 51, 60, 61, 100].map((n) => soilBand(n).label)).toEqual(
      ["Dry", "Dry", "Getting dry", "Getting dry", "Moist", "Moist", "Moist", "Very moist", "Very moist", "Wet", "Wet"]);
    expect(moisturePct([{ label: "Moisture", value: "42%" }])).toBe(42);
    expect(moisturePct([{ label: "Humidity", value: "64%" }])).toBeNull();
  });
});

describe("friendly names", () => {
  it("shows your name, keeps the gateway's, and uses it in alerts", async () => {
    const { mon, gw, sent, run } = await setup();
    expect(mon.rename("wh31-A1", "  Citrus\ntent  ").sensors[0]).toMatchObject({ name: "Temp & Humidity CH1", friendlyName: "Citrus tent" });
    gw.sensor = { ...wn31, signal: "0" };
    await run(12);
    expect(sent[0].title).toBe("Citrus tent is silent");
    expect(gatewayProblems(mon.snapshot())[0].text).toMatch(/^Citrus tent is silent/);
    expect(mon.rename("wh31-A1", "").sensors[0].friendlyName).toBeUndefined();
    expect(() => mon.rename("wh31-A1", "x".repeat(41))).toThrow(/40/);
    expect(() => mon.rename("nope", "x")).toThrow(/Unknown/);
  });

  it("names the sensor behind a tent, station or irrigation field", async () => {
    const { db, mon } = await setup();
    expect(fieldNames(db)).toEqual({ temp1f: "Temp & Humidity CH1", humidity1: "Temp & Humidity CH1" });
    mon.rename("wh31-A1", "Citrus tent");
    const app = buildApp(db), get = async (url: string) => (await app.inject({ url, headers: { host: "localhost" } })).json();
    saveTentConfig(db, { enabled: true, tempField: "temp1f", humidityField: "humidity1" }); // not the route: it also looks up the weather
    expect((await get("/api/tent")).sensors).toEqual(["Citrus tent"]);
    const put = await app.inject({ method: "PUT", url: "/api/gateway/sensors/wh31-A1", headers: { host: "localhost" }, payload: { name: "Shelf" } });
    expect(put.statusCode).toBe(200);
    expect((await get("/api/tent")).sensors).toEqual(["Shelf"]);
  });
});
