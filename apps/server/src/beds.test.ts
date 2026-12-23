import { describe, expect, it } from "vitest";
import { bedArea, bedGroups, forecastUrl, gatewayProblems, parseForecast, soilTempF, type ForecastBundle } from "@seedplan/core";
import { bedsView, deleteBed, saveBed } from "./beds";
import * as D from "./db";
import { createGarden, saveGarden } from "./gardens";
import { createGatewayMonitor } from "./gateway-monitor";
import { buildApp } from "./index";
import { ingest, DEFAULT_STATION } from "./station";
import { saveNotify } from "./tent";
import { createWeatherService } from "./weather";
import { yardView } from "./yard";

const MIN = 60_000, T0 = Date.UTC(2026, 10, 28, 20, 0), TZ = "America/Los_Angeles", HERE = { timezone: TZ, lat: 47.6 };

async function setup() {
  const db = D.openDb(":memory:"), sent: { title: string; body: string }[] = [];
  const gw = { moisture: 42, down: false };
  const sensor = { img: "wh51", name: "Soil moisture CH1", id: "12345", batt: "4", signal: "4", rssi: "-77" };
  const fetchFn = async (url: string) => {
    if (gw.down) throw new Error("EHOSTUNREACH");
    const u = new URL(url);
    const body = u.pathname === "/get_version" ? { version: "GW3000B_V1.2.1", sensorid_page: "1" } : u.pathname === "/get_sensors_info" ? [sensor]
      : u.pathname === "/get_livedata_info" ? { ch_soil: [{ channel: "1", humidity: `${gw.moisture}%`, voltage: "1.4" }] } : { command: [] };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  let t = T0;
  saveNotify(db, { provider: "ntfy", ntfyTopic: "test-topic" });
  const mon = createGatewayMonitor(db, { fetchFn, now: () => t, minGapMs: 0, notifyFetch: async (_u, i) => { sent.push({ title: i.headers.Title, body: i.body }); return { ok: true, status: 200, text: async () => "" }; } });
  await mon.save({ host: "192.168.0.50" });
  const run = async (minutes: number) => { for (let m = 0; m < minutes; m++) { t += MIN; await mon.poll(); } };
  return { db, mon, gw, sent, run, now: () => t };
}
const KEY = "wh51-12345";

describe("bed areas", () => {
  it("groups by front or back in the name", () => {
    expect(["Front Yard Peas", "frontyard herbs", "Tall Backyard Bed", "Back Yard Greens", "Herb box", "Playground bed"].map(bedArea))
      .toEqual(["front", "front", "back", "back", "other", "other"]);
  });

  const bed = (name: string, map: { id: number; name: string } | null = null) => ({ name, map });
  const titles = (groups: { title: string; beds: { name: string }[] }[]) => groups.map((g) => [g.title, g.beds.map((b) => b.name)]);
  it("groups by the map a bed is drawn on, whatever the bed is called, in the maps' order", () => {
    const front = { id: 1, name: "Front Yard" }, back = { id: 3, name: "Backyard" };
    expect(titles(bedGroups([bed("Tall bed", back), bed("Shade Bed 2", front), bed("Back corner", front)])))
      .toEqual([["Front Yard", ["Shade Bed 2", "Back corner"]], ["Backyard", ["Tall bed"]]]);
  });

  it("puts a bed on no map with the map its name matches, or else in a group by its name after the maps", () => {
    const front = { id: 1, name: "Front Yard" };
    expect(titles(bedGroups([bed("Front herbs"), bed("Back Yard Greens"), bed("Herb box"), bed("Peas", front)])))
      .toEqual([["Front Yard", ["Peas", "Front herbs"]], ["Backyard", ["Back Yard Greens"]], ["Other beds", ["Herb box"]]]);
  });

  it("calls a lone group of unplaced, unnamed-by-area beds just Beds", () => {
    expect(titles(bedGroups([bed("Herb box"), bed("Tubs")]))).toEqual([["Beds", ["Herb box", "Tubs"]]]);
  });
});

describe("beds", () => {
  it("validates names and levels, and keeps a sensor in only one bed", async () => {
    const { db } = await setup();
    const a = saveBed(db, null, { name: " Front Yard  Tomato " });
    expect(a).toMatchObject({ name: "Front Yard Tomato", lowMoisture: 20, sensorKeys: [] });
    expect(() => saveBed(db, null, { name: "front yard tomato" })).toThrow(/already/);
    expect(() => saveBed(db, null, { name: "" })).toThrow(/name/);
    expect(() => saveBed(db, a.id, { lowMoisture: 150 })).toThrow(/1 to 99/);
    expect(() => saveBed(db, a.id, { sensorKeys: ["wh31-A1"] })).toThrow(/soil sensors/);
    saveBed(db, a.id, { sensorKeys: [KEY] });
    const b = saveBed(db, null, { name: "Back", sensorKeys: [KEY] });
    expect(bedsView(db).beds.map((x) => [x.name, x.sensorKeys])).toEqual([["Back", [KEY]], ["Front Yard Tomato", []]]);
    expect(bedsView(db).sensors).toEqual([{ key: KEY, label: "Soil moisture CH1", model: "wh51", kind: "moisture", bedId: b.id }]);
    deleteBed(db, b.id);
    expect(bedsView(db).sensors[0].bedId).toBeNull();
  });

  it("alerts when a bed is dry, naming the bed, and clears with a margin", async () => {
    const { db, mon, gw, sent, run } = await setup();
    saveBed(db, null, { name: "Front Yard Tomato", sensorKeys: [KEY] });
    gw.moisture = 18;
    await run(29);
    expect(sent).toEqual([]);
    await run(3);
    expect(sent).toEqual([{ title: "Soil moisture in Front Yard Tomato is low", body: "Soil moisture in Front Yard Tomato is low: 18% (alert below 20%), from Soil moisture CH1." }]);
    expect(gatewayProblems(mon.snapshot()).map((p) => p.text)).toContain("Soil moisture in Front Yard Tomato is low (18%).");
    gw.moisture = 21; // above the level but inside the margin
    await run(5);
    expect(sent).toHaveLength(1);
    gw.moisture = 30;
    await run(2);
    expect(sent[1].title).toBe("OK: Soil moisture in Front Yard Tomato is low");
  });

  it("sends nothing for a bed without a level", async () => {
    const { db, gw, sent, run } = await setup();
    saveBed(db, null, { name: "Bed", sensorKeys: [KEY], lowMoisture: "" });
    gw.moisture = 5;
    await run(40);
    expect(sent).toEqual([]);
  });
});

const forecast = (today: string): ForecastBundle => ({
  models: [], today, past: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ date: `2026-11-${28 - n}`, tmin: 40, tmax: 50, precip: 0.1, soil: null })), forecast: [], popMax: {}, weatherCode: {},
  current: { time: `${today}T12:00`, temp: 44, humidity: 90, precip: 0, windMph: 6, weatherCode: 3, soil: 45 },
  rainSoFarIn: 0.25, sunshineHours: 2,
});

describe("yard overview", () => {
  it("uses the forecast without an outdoor station, and shows bed readings", async () => {
    const { db, mon, now } = await setup();
    saveBed(db, null, { name: "Tall bed", sensorKeys: [KEY] });
    const station = buildApp(db).station;
    const y = yardView(db, HERE, { station: station.liveView(), forecast: forecast("2026-11-28"), gateway: mon.snapshot(), now: now() });
    expect(y.general).toMatchObject({ airTempF: { value: 44, source: "forecast" }, windMph: { value: 6 }, rainTodayIn: { value: 0.25 }, sunshineHours: 2 });
    expect(y.general.daylightHours).toBeGreaterThan(8);
    expect(y.general.daylightHours).toBeLessThan(9.5);
    expect(y.general.rain7dIn!.value).toBeCloseTo(0.85);
    expect(y.beds[0].readings).toEqual([expect.objectContaining({ kind: "moisture", value: 42, stale: false, label: "Soil moisture CH1" })]);
    expect(y.unassignedSoilSensors).toBe(0);
  });

  it("tags each bed with the canvas whose shape draws it", async () => {
    const { db, mon, now } = await setup();
    const shade = saveBed(db, null, { name: "Shade Bed 2" }), loose = saveBed(db, null, { name: "Herb box" });
    const g = createGarden(db, { name: "Front Yard", widthIn: 480, heightIn: 360 });
    saveGarden(db, g.id, { ...g, nodes: [{ id: "a", name: "a", kind: "bed", type: "rect", x: 0, y: 0, w: 48, h: 96, bedId: shade.id }] });
    const y = yardView(db, HERE, { station: buildApp(db).station.liveView(), forecast: null, gateway: mon.snapshot(), now: now() });
    expect(y.beds.find((b) => b.id === shade.id)!.map).toEqual({ id: g.id, name: "Front Yard" });
    expect(y.beds.find((b) => b.id === loose.id)!.map).toBeNull();
  });

  it("keeps the beds, marked stale, when the weather and gateway are unreachable", async () => {
    const { db, mon, gw, now, run } = await setup();
    saveBed(db, null, { name: "Tall bed", sensorKeys: [KEY] });
    gw.down = true;
    await run(1);
    const y = yardView(db, HERE, { station: buildApp(db).station.liveView(), forecast: null, gateway: mon.snapshot(), now: now() });
    expect(y.general.airTempF).toBeNull();
    expect(y.general.rain7dIn).toBeNull();
    expect(y.beds[0].readings[0]).toMatchObject({ value: 42, stale: true });
  });

  it("prefers your own gauge only when it covers all seven days", async () => {
    const { db, mon } = await setup();
    const cfg = { ...DEFAULT_STATION, enabled: true };
    const station = { configured: true, stale: false, current: { tempF: 41, windMph: null, gustMph: null, rainTodayIn: 0.5 } } as never;
    const view = () => yardView(db, HERE, { station, forecast: forecast("2026-11-28"), gateway: mon.snapshot(), now: T0 }).general;
    expect(view()).toMatchObject({ airTempF: { value: 41, source: "station" }, windMph: { source: "forecast" }, rainTodayIn: { value: 0.5, source: "station" }, rain7dIn: { source: "forecast" } });
    for (let n = 1; n <= 6; n++) ingest(db, cfg, TZ, { dailyrainin: 0.2 }, T0 - n * 24 * 3600_000);
    expect(view().rain7dIn).toEqual({ value: expect.closeTo(1.7), source: "station" });
  });
});

describe("forecast during an outage", () => {
  it("falls back to the forecast saved under an earlier request for the same place", async () => {
    const db = D.openDb(":memory:"), loc = { name: "Here", lat: 1, lon: 2, timezone: TZ };
    const wx = createWeatherService(db, loc, async () => { throw new Error("down"); });
    await expect(wx.forecast()).rejects.toThrow("down");
    const old = { current: { time: "2026-11-28T12:00", temperature_2m: 40, relative_humidity_2m: 90, precipitation: 0, weather_code: 3, wind_speed_10m: 4, soil_temperature_6cm: 45 }, daily: { time: ["2026-11-28"], temperature_2m_max: [50], temperature_2m_min: [40], precipitation_sum: [1] }, hourly: { time: [], soil_temperature_6cm: [] } };
    db.prepare("INSERT INTO http_cache (key, fetched_at, body) VALUES (?,?,?)").run(forecastUrl(1, 2, TZ).replace(",sunshine_duration", "").replace(",precipitation", ""), 1, JSON.stringify(old));
    expect(await wx.forecast()).toMatchObject({ today: "2026-11-28", rainSoFarIn: null, sunshineHours: null });
  });
});

describe("rain, light and temperature parsing", () => {
  it("asks for hourly rain and sunshine, and sums only today's hours up to now", () => {
    expect(forecastUrl(1, 2, TZ)).toMatch(/sunshine_duration.*precipitation,temperature_2m,cloud_cover,wind_speed_10m$/);
    const f = parseForecast({
      current: { time: "2026-11-28T02:15", temperature_2m: 40, relative_humidity_2m: 90, precipitation: 0, weather_code: 3, wind_speed_10m: 4, soil_temperature_6cm: 45 },
      daily: { time: ["2026-11-28"], temperature_2m_max: [50], temperature_2m_min: [40], precipitation_sum: [1], sunshine_duration: [7200] },
      hourly: { time: ["2026-11-27T23:00", "2026-11-28T00:00", "2026-11-28T01:00", "2026-11-28T02:00", "2026-11-28T03:00"], soil_temperature_6cm: [45, 45, 45, 45, 45], precipitation: [9, 9, 0.1, 0.2, 9] },
    });
    expect(f.rainSoFarIn).toBeCloseTo(0.3);
    expect(f).toMatchObject({ sunshineHours: 2 });
  });
  it("reads soil temperature in either unit", () => {
    expect(soilTempF([{ label: "Temperature", value: "55.4°F" }])).toBe(55.4);
    expect(soilTempF([{ label: "Temperature", value: "10°C" }])).toBe(50);
    expect(soilTempF([])).toBeNull();
  });
});
