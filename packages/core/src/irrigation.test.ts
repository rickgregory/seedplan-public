import { describe, expect, it } from "vitest";
import { ABS_MAX_RUN_MINUTES, ZoneConfig, ZoneRules, checkRunMinutes, decide, inWindow, localParts, type DecisionInput } from "./index";

const TZ = "America/Los_Angeles";
// 2026-07-10 06:00 Pacific = 13:00 UTC
const MORNING = Date.UTC(2026, 6, 10, 13, 0);
const rules = ZoneRules.parse({});
const base = (o: Partial<DecisionInput> = {}): DecisionInput => ({
  nowMs: MORNING, timezone: TZ, moisturePct: 20, dataAgeMin: 2,
  rain: { todayForecastIn: 0, tomorrowForecastIn: 0, stationTodayIn: 0 },
  temps: { forecastLowTodayF: 55, forecastLowTomorrowF: 55, nowF: 60 },
  lastRunEndMs: null, minutesToday: 0, running: false, ...o,
});

describe("local time", () => {
  it("uses the zone's clock, not UTC", () => {
    expect(localParts(MORNING, TZ)).toEqual({ date: "2026-07-10", minutes: 360 });
    expect(localParts(Date.UTC(2026, 6, 10, 3, 0), TZ).date).toBe("2026-07-09");   // evening before, locally
  });
  it("handles windows that cross midnight", () => {
    expect(inWindow(23 * 60, { start: "22:00", end: "04:00" })).toBe(true);
    expect(inWindow(2 * 60, { start: "22:00", end: "04:00" })).toBe(true);
    expect(inWindow(12 * 60, { start: "22:00", end: "04:00" })).toBe(false);
    expect(inWindow(360, { start: "05:00", end: "09:00" })).toBe(true);
    expect(inWindow(540, { start: "05:00", end: "09:00" })).toBe(false);             // end is exclusive
    expect(inWindow(360, { start: "06:00", end: "06:00" })).toBe(false);             // empty window never waters
  });
});

describe("rules validation", () => {
  it("applies conservative defaults", () => {
    expect(rules).toMatchObject({ startBelowPct: 30, minutes: 20, maxMinutes: 45, maxDailyMinutes: 60, minHoursBetween: 12, skipRainIn: 0.1, freezeF: 34, maxDataAgeMin: 30 });
  });
  it("rejects runs longer than the hard ceiling or the zone cap, and bad times", () => {
    expect(ZoneRules.safeParse({ minutes: ABS_MAX_RUN_MINUTES + 1, maxMinutes: ABS_MAX_RUN_MINUTES + 1 }).success).toBe(false);
    expect(ZoneRules.safeParse({ minutes: 30, maxMinutes: 20 }).success).toBe(false);
    expect(ZoneRules.safeParse({ window: { start: "5am", end: "09:00" } }).success).toBe(false);
    expect(ZoneRules.safeParse({ maxDailyMinutes: 10000 }).success).toBe(false);
  });
  it("validates zones", () => {
    const z = { id: "beds", name: "Beds", valve: { id: 1, model: 1 }, moistureChannels: [1, 2] };
    expect(ZoneConfig.parse(z).rules.minutes).toBe(20);
    expect(ZoneConfig.safeParse({ ...z, id: "Bad Id!" }).success).toBe(false);
    expect(ZoneConfig.safeParse({ ...z, moistureChannels: [] }).success).toBe(false);
    expect(ZoneConfig.safeParse({ ...z, valve: { id: 1, model: 9 } }).success).toBe(false);
  });
  it("checkRunMinutes enforces whole minutes within the zone limit", () => {
    expect(checkRunMinutes(30, rules)).toBe(30);
    for (const bad of [0, -5, 1.5, NaN, Infinity, 46]) expect(() => checkRunMinutes(bad, rules), String(bad)).toThrow();
    expect(() => checkRunMinutes(ABS_MAX_RUN_MINUTES + 1, { maxMinutes: 9999 })).toThrow();
  });
});

describe("decide", () => {
  it("waters when dry, in the window, with nothing blocking", () => {
    const d = decide(base(), rules);
    expect(d).toMatchObject({ needsWater: true, action: "water", code: "water", minutes: 20, blockers: [] });
  });
  it("does nothing when the soil is moist enough (at the trigger counts as moist)", () => {
    expect(decide(base({ moisturePct: 30 }), rules)).toMatchObject({ needsWater: false, action: "skip", code: "moist-enough" });
    expect(decide(base({ moisturePct: 29.9 }), rules).needsWater).toBe(true);
  });
  it("refuses to act on missing or stale data", () => {
    expect(decide(base({ moisturePct: null, dataAgeMin: null }), rules)).toMatchObject({ action: "skip", code: "no-data", needsWater: false });
    expect(decide(base({ dataAgeMin: 31 }), rules)).toMatchObject({ action: "skip", code: "stale-data" });
    expect(decide(base({ dataAgeMin: null }), rules).code).toBe("stale-data");
  });
  it("blocks outside the window but still reports that it needs water", () => {
    const noon = Date.UTC(2026, 6, 10, 19, 0);
    expect(decide(base({ nowMs: noon }), rules)).toMatchObject({ needsWater: true, action: "skip", code: "outside-window", blockers: ["outside-window"] });
  });
  it("respects the cooldown and the daily cap", () => {
    expect(decide(base({ lastRunEndMs: MORNING - 3 * 3600_000 }), rules).blockers).toEqual(["cooldown"]);
    expect(decide(base({ lastRunEndMs: MORNING - 13 * 3600_000 }), rules).action).toBe("water");
    expect(decide(base({ minutesToday: 45 }), rules).blockers).toEqual(["daily-cap"]);
    expect(decide(base({ minutesToday: 40 }), rules).action).toBe("water");                 // 40 + 20 = 60 is allowed
  });
  it("skips for forecast rain (today or tomorrow) and for rain the station already measured", () => {
    expect(decide(base({ rain: { todayForecastIn: 0.12, tomorrowForecastIn: 0, stationTodayIn: 0 } }), rules).blockers).toEqual(["rain"]);
    expect(decide(base({ rain: { todayForecastIn: 0, tomorrowForecastIn: 0.3, stationTodayIn: 0 } }), rules).blockers).toEqual(["rain"]);
    expect(decide(base({ rain: { todayForecastIn: 0, tomorrowForecastIn: 0, stationTodayIn: 0.2 } }), rules).reasons.join(" ")).toMatch(/Already 0\.20″/);
    expect(decide(base({ rain: { todayForecastIn: 0.05, tomorrowForecastIn: 0.09, stationTodayIn: null } }), rules).action).toBe("water");
    expect(decide(base({ rain: { todayForecastIn: 1, tomorrowForecastIn: 1, stationTodayIn: 1 } }), ZoneRules.parse({ skipRainIn: 0 })).action).toBe("water"); // 0 disables the rain check
  });
  it("skips when it could freeze, using the forecast or the live temperature", () => {
    expect(decide(base({ temps: { forecastLowTodayF: 33, forecastLowTomorrowF: 50, nowF: 40 } }), rules).blockers).toEqual(["freeze"]);
    expect(decide(base({ temps: { forecastLowTodayF: null, forecastLowTomorrowF: null, nowF: 30 } }), rules).blockers).toEqual(["freeze"]);
    expect(decide(base({ temps: { forecastLowTodayF: 35, forecastLowTomorrowF: 36, nowF: 40 } }), rules).action).toBe("water");
  });
  it("missing weather doesn't invent blockers (the station's own rain and temperature still count)", () => {
    expect(decide(base({ rain: { todayForecastIn: null, tomorrowForecastIn: null, stationTodayIn: null }, temps: { forecastLowTodayF: null, forecastLowTomorrowF: null, nowF: null } }), rules).action).toBe("water");
  });
  it("won't start a zone that is already running, and lists every reason when several apply", () => {
    expect(decide(base({ running: true }), rules).blockers).toEqual(["running"]);
    const many = decide(base({ nowMs: Date.UTC(2026, 6, 10, 19, 0), minutesToday: 50, temps: { forecastLowTodayF: 20, forecastLowTomorrowF: 20, nowF: 30 } }), rules);
    expect(many.blockers).toEqual(["outside-window", "daily-cap", "freeze"]);
    expect(many.reasons.length).toBe(4);
  });
  it("never returns more minutes than the zone allows", () => {
    expect(decide(base(), ZoneRules.parse({ minutes: 45, maxMinutes: 45 })).minutes).toBe(45);
  });
});
