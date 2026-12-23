import { describe, expect, it } from "vitest";
import { CropProfile, addDays, buildSeries, planProfile, refine, resolveProfile } from "./index";

// Tomato-like crop: plant out once soil is 50°F.
const tomato = resolveProfile(CropProfile.parse({
  id: "tomato", name: "Tomato", seasons: ["summer"], frostTolerance: "tender", directSow: false, transplant: true,
  weeksIndoors: { min: 6, max: 8 }, daysToMaturity: { min: 60, max: 85, from: "transplant" },
  germSoilTemp: { min: 60, opt: 80, max: 95 }, growTemp: { min: 60, opt: 75, max: 90 },
  fertility: { level: "heavy", notes: "" }, light: { need: "full-sun", hoursMin: 8 }, spacingIn: 24, depthIn: 0.25, viabilityYears: 4,
}));
const today = "2027-04-12";
const normals = Array.from({ length: 366 }, (_, i) => {
  const s = 47 + Math.sin(((i - 91) / 365) * 2 * Math.PI) * 19;
  return { idx: i, tmin: s - 9, tmax: s + 9, tminSd: 4, tmaxSd: 4, soil: s, soilSd: 2 };
});
const frost = {
  light: { lastSpring: { p50: "2001-03-13", p90: "2001-04-03" }, firstFall: { p50: "2001-11-18" } },
  hard: { lastSpring: { p50: "2001-03-01" }, firstFall: { p50: "2001-12-08" } },
} as never;

const warmNight = () => Array<number>(16).fill(52);
/** 16 hourly readings: mostly `base`, with `hours` of them at `dip`. */
const dipNight = (dip: number, hours: number, base = 52) => Array.from({ length: 16 }, (_, h) => (h >= 6 && h < 6 + hours ? dip : base));

/**
 * Plant-out window given the probe reading today and a 16-day forecast of [low, soil] by days ahead.
 * `night(i)` gives hourly night temperatures for day i (negative = past days); by default nights stay at 52°F.
 */
function plantOut(measured: number, day: (i: number) => [number, number], night: (i: number) => number[] | undefined = warmNight, rule = {}) {
  const forecast = Array.from({ length: 16 }, (_, i) => {
    const [tmin, soil] = day(i);
    return { date: addDays(today, i), tmin, tmax: tmin + 15, soil, precip: 0 };
  });
  const { days } = refine({ today, normals, forecast, past: [], era5Recent: [], measuredSoil: measured });
  const probe = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [addDays(today, -1 - i), measured]));
  const nights: Record<string, number[]> = {};
  for (let i = -10; i < 16; i++) { const n = night(i); if (n) nights[addDays(today, i)] = n; }
  const series = buildSeries(today, normals, days, [], probe, nights);
  return planProfile(tomato, { today, lat: 47.6, series, frost, plantOut: rule }, [2027]).find((w) => w.kind === "transplant")!;
}

describe("tender plant-out on April 12", () => {
  it("is open when soil is 52°F and nights stay warm", () => {
    const w = plantOut(52, () => [50, 52]);
    expect(w.state).toBe("open");
    expect(w.wait).toBeUndefined();
    expect(w.reasons.join()).toMatch(/Apr 12: soil averages 52°F.*no cold nights/);
    expect(w.start < today).toBe(true);                                       // opened earlier and stays open
  });
  it("is not held back by one 43°F night when the rest of the week is warm", () => {
    const w = plantOut(52, () => [50, 52], (i) => (i === 1 ? dipNight(43, 8) : warmNight()));
    expect(w.state).toBe("open");
    expect(w.reasons.join()).toMatch(/1 cold night \(Apr 13, 8 h below 48°F, forecast\), within the allowance/);
  });
  it("does not count a night that dips to 46°F for only 3 hours", () => {
    expect(plantOut(52, () => [46, 52], () => dipNight(46, 3)).state).toBe("open");
  });
  it("waits when two nights in the week stay cold for hours", () => {
    const w = plantOut(52, () => [50, 52], (i) => (i === 1 || i === 2 ? dipNight(44, 6) : warmNight()));
    expect(w).toMatchObject({ state: "upcoming", start: "2027-04-17" });   // the week around Apr 17 (14–20) holds only one of them
    expect(w.wait).toMatch(/Wait: 2 cold nights \(Apr 13, 6 h below 48°F, forecast; Apr 14/);
  });
  it("always waits out a reading below 38°F", () => {
    const w = plantOut(52, () => [50, 52], (i) => (i === 5 ? dipNight(36, 1) : warmNight()));
    expect(w.start).toBe("2027-04-21");                                     // the week around Apr 21 starts Apr 18, after the frosty Apr 17
    expect(w.wait).toMatch(/Apr 17 drops to 36°F \(below 38°F\)/);         // forecast a week out, so it holds planting today
  });
  it("judges nights without hourly readings from the day's low", () => {
    expect(plantOut(52, () => [45, 52], () => undefined).state).not.toBe("open");   // 45°F lows, 60°F highs: about 6 h below 48°F each night
  });
  it("names the day soil reaches 50°F when it is 46°F now", () => {
    const w = plantOut(46, (i) => [50, 46 + i * 0.8]);
    expect(w).toMatchObject({ state: "upcoming", start: "2027-04-17" });
    expect(w.wait).toMatch(/soil averages \d+°F \(needs 50°F\)/);
  });
  it("is not fooled by a one-day warm spike", () => {
    expect(plantOut(46, (i) => [50, i === 5 ? 51 : 46]).start > "2027-04-18").toBe(true);
  });
  it("follows the saved settings", () => {
    const cold = (i: number) => (i === 1 ? dipNight(44, 6) : warmNight());
    expect(plantOut(52, () => [50, 52], cold, { nightsAllowed: 0 }).state).toBe("upcoming");
    expect(plantOut(52, () => [50, 52], () => dipNight(46, 3), { coldHours: 2 }).state).toBe("upcoming");
  });
});
