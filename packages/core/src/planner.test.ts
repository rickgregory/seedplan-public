import { describe, expect, it } from "vitest";
import fs from "node:fs";
import {
  CropProfile, FALL_FACTOR, VarietyProfile, addDays, addMonths, overlaps, plantsInTimeframe, timeframeEnd, buildSeries, computeFrost, computeNormals, dayIndex, daylightHours, matchSeed, nextActions, planProfile, resolveProfile,
  type DailyWeather, type PlanContext, type ResolvedProfile,
} from "./index";

// Synthetic Seattle-ish climate: lows 25°F mid-Jan to 65°F mid-Jul, highs 12°F above, soil 5°F above lows.
function synth(years: number[]): DailyWeather[] {
  const out: DailyWeather[] = [];
  for (const y of years) for (let t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10), i = dayIndex(date);
    const tmin = 45 - 20 * Math.cos((2 * Math.PI * (i - 15)) / 365);
    out.push({ date, tmin, tmax: tmin + 12, precip: 0, soil: tmin + 5 });
  }
  return out;
}
const hist = synth([2019, 2020, 2021, 2022]);
const normals = computeNormals(hist);
const frost = { light: computeFrost(hist, 32), hard: computeFrost(hist, 28) };
const ctxAt = (today: string): PlanContext => ({ today, lat: 47.6, series: buildSeries(today, normals, []), frost });

const data = (f: string) => JSON.parse(fs.readFileSync(new URL(`../../../apps/server/data/${f}`, import.meta.url), "utf8")) as unknown[];
const crops = data("crops.json").map((c) => CropProfile.parse(c));
const varieties = data("varieties.json").map((v) => VarietyProfile.parse(v));
const profile = (plant: string, variety = ""): ResolvedProfile => {
  const m = matchSeed({ plant, variety }, crops, varieties);
  return resolveProfile(crops.find((c) => c.id === m.cropId)!, varieties.find((v) => v.id === m.varietyId));
};
const win = (ws: ReturnType<typeof planProfile>, kind: string, season: string, year = 2026) => ws.find((w) => w.kind === kind && w.season === season && w.year === year);

describe("daylight", () => {
  it("matches known values at 47.8°N", () => {
    expect(daylightHours(47.6, "2026-06-21")).toBeGreaterThan(15.7);
    expect(daylightHours(47.6, "2026-06-21")).toBeLessThan(16.3);
    expect(daylightHours(47.6, "2026-12-21")).toBeGreaterThan(8.0);
    expect(daylightHours(47.6, "2026-12-21")).toBeLessThan(8.6);
    expect(daylightHours(47.6, "2026-03-20")).toBeCloseTo(12.1, 0);
  });
});

describe("planner: tender summer crop", () => {
  const ws = planProfile(profile("Eggplant", "Rosa Bianca"), ctxAt("2026-03-01"));
  it("transplants only after the 90%-safe last frost and ends in time for harvest", () => {
    const t = win(ws, "transplant", "summer")!;
    expect(t.start >= `2026${frost.light.lastSpring.p90.slice(4)}`).toBe(true);
    expect(t.end < "2026-09-01").toBe(true);
    expect(t.reasons.join(" ")).toMatch(/90%/);
  });
  it("starts seed indoors 6–9 weeks before the transplant window, plus a week of hardening off", () => {
    const t = win(ws, "transplant", "summer")!, i = win(ws, "startIndoors", "summer")!;
    expect((Date.parse(t.start) - Date.parse(i.start)) / 86400000).toBe(63 + 7);
    expect((Date.parse(t.end) - Date.parse(i.end)) / 86400000).toBe(42 + 7);
    expect(i.reasons.join(" ")).toMatch(/7 days of hardening off/);
  });
  it("is transplant-only for eggplant (no direct sow window)", () => {
    expect(win(ws, "directSow", "summer")).toBeUndefined();
  });
});

describe("planner: spring warmth gates", () => {
  const kale = profile("Kale", "Red Russian");
  // Flat winter weather until Apr 1, so the calendar offset alone would allow planting far earlier.
  const starts = (tmax: number, soil: number) => {
    const c = ctxAt("2026-01-01");
    c.series = c.series.map((d) => (d.date >= "2026-01-01" && d.date < "2026-04-01" ? { ...d, tmax, soil } : d));
    const ws = planProfile(kale, c);
    return [win(ws, "transplant", "spring")!.start, win(ws, "directSow", "spring")!.start];
  };
  it("holds transplanting and direct sowing until both the air and soil gates are met", () => {
    const open = starts(45, 42);
    expect(open.every((d) => d < "2026-04-01")).toBe(true);
    for (const held of [starts(44, 42), starts(45, 41)]) expect(held.every((d) => d >= "2026-03-28")).toBe(true);
  });
});

describe("planner: fall crops", () => {
  const ws = planProfile(profile("Radish", "D'Avignon"), ctxAt("2026-06-01"));
  it("fall sowing ends well before daylight falls under 10h and before growth stops", () => {
    const w = win(ws, "directSow", "fall")!;
    expect(daylightHours(47.6, w.end) > 10).toBe(true);
    expect(w.start >= "2026-07-01").toBe(true);
    expect(w.state).toBe("upcoming");
    expect(w.repeatEveryDays).toBe(10);
  });
  it("window states follow today's date", () => {
    const at = (d: string) => win(planProfile(profile("Radish", "D'Avignon"), ctxAt(d)), "directSow", "fall")!;
    const w = at("2026-06-01");
    expect(at(w.start).state).toBe("open");
    expect(at(w.end).state).toBe("open");
    const after = planProfile(profile("Radish", "D'Avignon"), ctxAt("2026-12-01"));
    expect(win(after, "directSow", "fall")!.state).toBe("closed");
    expect(nextActions(after).every((a) => a.window.year === 2027 || a.window.state !== "closed")).toBe(true);
  });
  it("winter-capable greens get a later last-sow date than the same crop would as non-winter", () => {
    const kale = profile("Kale", "Red Russian");
    const lastFall = (ws: ReturnType<typeof planProfile>) => ws.filter((w) => w.kind === "directSow" && w.season === "fall" && w.year === 2026).pop()!;
    const winter = lastFall(planProfile(kale, ctxAt("2026-06-01")));
    const noWinter = lastFall(planProfile({ ...kale, seasons: ["spring", "fall"] }, ctxAt("2026-06-01")));
    expect(winter.end > noWinter.end).toBe(true);
    expect([winter.slot, noWinter.slot]).toEqual(["3b", "3a"]);
  });
});

describe("planner: spring cool-season", () => {
  it("hardy greens open on soil temperature, before the last frost, and close before heat", () => {
    const ws = planProfile(profile("Spinach", "Bloomsdale Savoy"), ctxAt("2026-01-05"));
    const w = win(ws, "directSow", "spring")!;
    expect(w.start >= "2026-01-20").toBe(true);            // not before median last frost − 6 weeks
    expect(w.reasons.join(" ")).toMatch(/germination minimum/);
    expect(w.end <= "2026-07-31").toBe(true);
  });
  it("overwintering broccoli plants in summer for late-winter harvest", () => {
    const ws = planProfile(profile("Broccoli", "Purple Sprouting"), ctxAt("2026-03-01"));
    const t = win(ws, "transplant", "summer")!;
    expect(t.start >= "2026-06-01" && t.end <= "2026-09-30").toBe(true);
    expect(t.reasons[0]).toMatch(/Overwintering/);
  });
});

describe("planner: every curated seed produces an upcoming action", () => {
  it("has at least one non-closed window per crop", () => {
    for (const c of crops) {
      const ws = planProfile(resolveProfile(c), ctxAt("2026-10-07"));
      expect(nextActions(ws).length, c.id).toBeGreaterThan(0);
    }
  });
});

describe("harvest windows", () => {
  const days = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86400000;
  it("runs from planting + days to maturity through the harvest length", () => {
    const p = profile("Radish", "D'Avignon");               // maturity 21–28 days, harvest 3–7 days (mean 5)
    const ws = planProfile(p, ctxAt("2026-06-01"));
    const sow = win(ws, "directSow", "fall")!, h = win(ws, "harvest", "fall")!;
    const n = Math.round(24.5 + p.fallDaysAdjust + FALL_FACTOR);  // radish isn't a winter crop: fraction 1
    expect(days(h.start, sow.start)).toBe(n);
    expect(days(h.end, sow.end)).toBe(n + 5);
    expect(h.reasons.join(" ")).toMatch(/published growing guides/);
    expect(h.state).toBe("upcoming");
  });
  it("stops tender-crop harvest at the end of the season", () => {
    const p = profile("Eggplant", "Little Fingers");
    const ws = planProfile(p, ctxAt("2026-03-01"));
    const t = win(ws, "transplant", "summer")!, h = win(ws, "harvest", "summer")!;
    expect(h.start > t.start).toBe(true);
    expect(h.end <= "2026-11-30").toBe(true);                 // capped by frost / cold, not start + 70 days of production
    const uncapped = planProfile({ ...p, harvestDays: { min: 400, max: 400 } }, ctxAt("2026-03-01"));
    expect(win(uncapped, "harvest", "summer")!.end <= "2026-11-30").toBe(true);
    expect(win(uncapped, "harvest", "summer")!.reasons.join(" ")).toMatch(/growing season ends/);
  });
  it("ends spring harvests of heat-sensitive crops when highs pass their limit", () => {
    const p = profile("Lettuce (Miners)");                  // growTemp.max 70°F, harvest 56–150 days
    const h = win(planProfile(p, ctxAt("2026-01-05")), "harvest", "spring")!;
    expect(h.end < "2026-07-01").toBe(true);               // not start + 15 weeks into the fall
    expect(h.reasons.join(" ")).toMatch(/bolts/);
    const kale = win(planProfile(profile("Kale", "Red Russian"), ctxAt("2026-01-05")), "harvest", "spring")!;
    expect(kale.reasons.join(" ")).not.toMatch(/bolts/);    // kale never hits its heat limit here, so no cap
  });
  it("still shows first-pick dates when harvest length is unknown", () => {
    const p = { ...profile("Kale", "Red Russian"), harvestDays: undefined, harvestSource: undefined };
    const h = win(planProfile(p, ctxAt("2026-03-01")), "harvest", "spring")!;
    expect(h.reasons.join(" ")).toMatch(/isn't known/);
    const plantings = planProfile(p, ctxAt("2026-03-01")).filter((w) => w.season === "spring" && w.year === 2026 && (w.kind === "directSow" || w.kind === "transplant"));
    expect(h.start > plantings.map((w) => w.start).sort()[0]).toBe(true);
  });
  it("combines direct-sow and transplant routes into one harvest window", () => {
    const ws = planProfile(profile("Kale", "Red Russian"), ctxAt("2026-01-05"));
    const parts = ws.filter((w) => w.season === "spring" && w.year === 2026 && (w.kind === "directSow" || w.kind === "transplant"));
    const hs = ws.filter((w) => w.kind === "harvest" && w.season === "spring" && w.year === 2026);
    expect(parts.length).toBe(2);
    expect(hs).toHaveLength(1);
  });
  it("only harvests from plantings that can still happen", () => {
    const p = profile("Radish", "D'Avignon");
    expect(win(planProfile(p, ctxAt("2026-12-01")), "harvest", "fall")).toBeUndefined();     // fall sowing window already closed
    const sow = win(planProfile(p, ctxAt("2026-06-01")), "directSow", "fall")!;
    const mid = new Date(Date.parse(sow.start) + 10 * 86400000).toISOString().slice(0, 10); // today is inside the window
    const ws = planProfile(p, ctxAt(mid));
    const h = win(ws, "harvest", "fall")!, open = win(ws, "directSow", "fall")!;
    expect(open.state).toBe("open");
    expect(days(h.start, mid)).toBe(Math.round(24.5 + p.fallDaysAdjust + FALL_FACTOR));                  // measured from today, not the past window start
  });
  it("is never offered as a planting action", () => {
    for (const c of crops) expect(nextActions(planProfile(resolveProfile(c), ctxAt("2026-10-07"))).every((a) => a.kind !== "harvest"), c.id).toBe(true);
  });
  it("every curated crop has a valid harvest length and source", () => {
    for (const c of crops) {
      expect(c.harvestDays, c.id).toBeDefined();
      expect(c.harvestDays!.max >= c.harvestDays!.min, c.id).toBe(true);
      expect(["researched", "estimate"], c.id).toContain(c.harvestSource);
    }
    const aspabroc = profile("Broccoli", "Aspabroc");
    expect(aspabroc.harvestDays).toEqual({ min: 28, max: 56 });
  });
});

describe("planting-calendar timeframes", () => {
  const w = (kind: "startIndoors" | "transplant" | "directSow" | "harvest", start: string, end: string, state: "open" | "upcoming" | "closed" = "upcoming") =>
    ({ kind, season: "spring" as const, year: 2027, start, end, state, marginal: false, reasons: [] });
  const from = "2026-10-27";
  it("adds calendar months, clamping the day", () => {
    expect(addMonths("2026-10-27", 3)).toBe("2027-01-27");
    expect(addMonths("2026-10-27", 12)).toBe("2027-10-27");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(timeframeEnd("2026-12-15", 6)).toBe("2027-06-15");
  });
  it("a window counts if any part of it falls in the timeframe", () => {
    expect(overlaps({ start: "2026-09-01", end: "2026-10-30" }, from, "2027-01-27")).toBe(true);    // already open, ends inside
    expect(overlaps({ start: "2027-01-27", end: "2027-03-01" }, from, "2027-01-27")).toBe(true);    // starts on the last day
    expect(overlaps({ start: "2027-01-28", end: "2027-03-01" }, from, "2027-01-27")).toBe(false);
  });
  it("a seed is in the timeframe via its start-indoors, transplant OR direct-sow window", () => {
    const to3 = timeframeEnd(from, 3), to6 = timeframeEnd(from, 6);
    expect(plantsInTimeframe([w("directSow", "2027-01-30", "2027-05-01")], from, to3)).toBe(false);
    expect(plantsInTimeframe([w("directSow", "2027-01-30", "2027-05-01")], from, to6)).toBe(true);
    expect(plantsInTimeframe([w("directSow", "2027-05-09", "2027-07-01"), w("transplant", "2027-01-10", "2027-02-01")], from, to3)).toBe(true);
    expect(plantsInTimeframe([w("startIndoors", "2026-12-01", "2027-01-15"), w("transplant", "2027-06-15", "2027-07-01")], from, to3)).toBe(true);   // start indoors alone is enough
    // a harvest window by itself doesn't qualify a seed (it depends on planting first); neither does a closed window
    expect(plantsInTimeframe([w("harvest", "2027-01-01", "2027-02-01"), w("directSow", "2027-05-09", "2027-07-01")], from, to3)).toBe(false);
    expect(plantsInTimeframe([w("startIndoors", "2026-08-01", "2026-09-01", "closed")], from, to3)).toBe(false);
  });
  it("matches the real plan: shallots start indoors in December, so they're in the 3-month view", () => {
    const ws = planProfile(profile("Shallots", "Zebrune"), ctxAt("2026-10-27"));
    expect(plantsInTimeframe(ws, "2026-10-27", timeframeEnd("2026-10-27", 3))).toBe(true);
  });
  it("eggplant (indoors from mid-April, transplant in June) is in the 6-month view only because of start-indoors", () => {
    const ws = planProfile(profile("Eggplant", "Little Fingers"), ctxAt("2026-10-27"));
    const to6 = timeframeEnd("2026-10-27", 6);                       // Apr 27
    expect(ws.some((x) => x.kind === "startIndoors" && x.start <= to6 && x.end >= "2026-10-27")).toBe(true);
    expect(plantsInTimeframe(ws, "2026-10-27", to6)).toBe(true);
    expect(plantsInTimeframe(ws.filter((x) => x.kind !== "startIndoors"), "2026-10-27", to6)).toBe(false);
  });
});

describe("plantBy (long-season crops)", () => {
  it("gives a heat-unlimited long-season crop a planting window instead of none", () => {
    const celeriac = { ...profile("Kale", "Red Russian"), summerTolerant: false, seasons: ["spring" as const], frostTolerance: "half-hardy" as const, directSow: false, transplant: true, weeksIndoors: { min: 8, max: 12 }, daysToMaturity: { min: 100, max: 140, from: "transplant" as const } };
    const without = win(planProfile(celeriac, ctxAt("2026-01-05")), "transplant", "spring")!;
    expect(without.end <= "2026-06-30" && without.end > "2026-05-01").toBe(true);                        // matures before fall growth stops, planted by the end of June
    const withBy = planProfile({ ...celeriac, plantBy: "06-15" }, ctxAt("2026-01-05"));
    const t = win(withBy, "transplant", "spring")!;
    expect(t.end).toBe("2026-06-15");
    expect(t.start < t.end).toBe(true);
    expect(t.reasons.join(" ")).toMatch(/Plant by Jun 15/);
    expect(win(withBy, "startIndoors", "spring")).toBeDefined();
  });
  it("an explicit plantBy overrides the heat/cap rule; invalid values are rejected", () => {
    const spinach = profile("Spinach", "Bloomsdale Savoy");
    expect(win(planProfile(spinach, ctxAt("2026-01-05")), "directSow", "spring")!.end < "2026-07-01").toBe(true);
    expect(win(planProfile({ ...spinach, plantBy: "09-01" }, ctxAt("2026-01-05")), "directSow", "spring")!.end).toBe("2026-09-01");
    expect(CropProfile.safeParse({ ...crops[0], plantBy: "June 15" }).success).toBe(false);
    expect(CropProfile.safeParse({ ...crops[0], plantBy: "06-15" }).success).toBe(true);
  });
});

describe("nights", () => {
  it("groups hours from 6 pm to 10 am under the morning's date", async () => {
    const { nightsFromHourly } = await import("./index");
    const hours = ["2026-05-19T17", "2026-05-19T18", "2026-05-19T23", "2026-05-20T00", "2026-05-20T09", "2026-05-20T10"].map((hour, i) => ({ hour, temp: 40 + i }));
    expect(nightsFromHourly(hours)).toEqual({ "2026-05-20": [41, 42, 43, 44] });
  });
  it("counts hours below a threshold, or estimates them from the low without hourly readings", async () => {
    const { nightCold } = await import("./index");
    const night = Array.from({ length: 16 }, (_, h) => (h >= 6 && h < 9 ? 46 : 52));
    expect(nightCold({ tmin: 46, tmax: 66, night }, 48)).toEqual({ hours: 3, min: 46, hourly: true });
    expect(nightCold({ tmin: 50, tmax: 66 }, 48).hours).toBe(0);
    expect(nightCold({ tmin: 43, tmax: 60 }, 48).hours).toBeGreaterThanOrEqual(8);
  });
});

describe("cool crops in a mild summer", () => {
  it("lets a summer-tolerant crop's spring sowing run straight on into the fall window", () => {
    const beetLike = { ...profile("Kale", "Red Russian"), seasons: ["spring" as const, "fall" as const], transplant: false, summerTolerant: true };
    const ws = planProfile(beetLike, ctxAt("2026-01-05"));
    const spring = win(ws, "directSow", "spring")!, summer = win(ws, "directSow", "summer")!, fall = win(ws, "directSow", "fall")!;
    expect([spring.slot, summer.slot]).toEqual(["1", "2"]);
    expect(summer.start).toBe(addDaysIso(spring.end, 1));                 // split where tender crops can go out
    expect(summer.end).toBe(addDaysIso(fall.start, -1));
    expect(summer.reasons.join(" ")).toMatch(/without bolting/);
  });
  it("opens long fall crops in June", () => {
    const sprouts = { ...profile("Kale", "Red Russian"), seasons: ["fall" as const], directSow: false, daysToMaturity: { min: 90, max: 110, from: "transplant" as const } };
    const t = win(planProfile(sprouts, ctxAt("2026-01-05")), "transplant", "fall")!;
    expect(t.start < "2026-07-01").toBe(true);
  });
});
const addDaysIso = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);

describe("bed slots", () => {
  it("works out the year's changeovers in order", async () => {
    const { slotBounds } = await import("./index");
    const b = slotBounds(ctxAt("2026-01-05"), 2026)!;
    expect(b.open < b.plantOut && b.plantOut < b.handoff12 && b.handoff12 < b.handoff23 && b.handoff23 < b.growthEnd).toBe(true);
    expect(b.reasons).toHaveLength(4);
  });
  it("labels every window with its slot", () => {
    const ws = planProfile(profile("Eggplant", "Rosa Bianca"), ctxAt("2026-01-05"));
    expect(ws.every((w) => w.slot === "2")).toBe(true);
    const spinach = planProfile(profile("Spinach", "Bloomsdale Savoy"), ctxAt("2026-01-05"));
    expect(spinach.filter((w) => w.season === "spring").every((w) => w.slot === "1")).toBe(true);
    expect(spinach.filter((w) => w.season === "fall" && w.kind !== "harvest").map((w) => w.slot)).toContain("3a");
  });
  it("gives overwintered plantings a harvest that runs into spring", () => {
    const ws = planProfile(profile("Kale", "Red Russian"), ctxAt("2026-06-01"));
    const h = ws.find((w) => w.kind === "harvest" && w.slot === "3b" && w.year === 2026);
    expect(h!.end >= "2027-04-30").toBe(true);
    expect(h!.reasons.join(" ")).toMatch(/Overwintered/);
  });
});

describe("long-season crops", () => {
  it("flags a crop that holds the bed across slots, but not a quick one", async () => {
    const { bedTime } = await import("./index");
    const ctx = ctxAt("2026-01-05");
    const radish = profile("Radish", "D'Avignon");
    expect(bedTime(radish, planProfile(radish, ctx), ctx)).toMatchObject({ long: false, slots: ["1"] });
    const longCrop = { ...profile("Kale", "Red Russian"), seasons: ["spring" as const], summerTolerant: false, plantBy: "06-15", directSow: true, transplant: false, daysToMaturity: { min: 120, max: 140, from: "sow" as const } };
    const bt = bedTime(longCrop, planProfile(longCrop, ctx), ctx)!;
    expect(bt.long).toBe(true);
    expect(bt.label).toMatch(/^Slots 1–/);
    expect(bt.why).toMatch(/so it takes up Slots 1–/);
  });
  it("names next year's spring slot for crops left in over winter", async () => {
    const { slotsLabel } = await import("./index");
    expect(slotsLabel(["3", "next1"])).toBe("Slot 3 through next year's Slot 1");
    expect(slotsLabel(["2", "3"])).toBe("Slots 2–3");
  });
});

describe("planner: cool crops follow the forecast once spring planting is under way", () => {
  const p = profile("Spinach");
  const opens = win(planProfile(p, ctxAt("2026-01-15")), "directSow", "spring")!.start;
  const today = addDays(opens, 14);
  // A cold spell from three days ago to a week out, then the forecast warms up again.
  const cold = Array.from({ length: 10 }, (_, k) => addDays(today, k - 3)).map((date, k) => ({ date, tmin: 30, tmax: 40, soil: 38, tminSd: 2, lead: Math.max(0, k - 3), source: "forecast" as const }));
  const at = (refined: typeof cold): PlanContext => ({ today, lat: 47.6, series: buildSeries(today, normals, refined), frost });
  it("keeps the first date when conditions hold", () => {
    const w = win(planProfile(p, at([])), "directSow", "spring")!;
    expect(w.start).toBe(opens);
    expect(w.wait).toBeUndefined();
  });
  it("moves the first date on, and says why, during a cold spell", () => {
    const w = win(planProfile(p, at(cold)), "directSow", "spring")!;
    expect(w.start > today).toBe(true);
    expect(w.state).toBe("upcoming");
    expect(w.wait).toMatch(/^Wait: 7-day average high is 40°F.*soil averages 38°F/);
  });
});

describe("planner: a profile's plant-from date", () => {
  const base = profile("Broccoli");
  const spring = (p: ResolvedProfile) => planProfile(p, ctxAt("2026-01-15")).filter((w) => w.season === "spring" && w.year === 2026);
  it("holds spring planting back to that date, seed starting with it", () => {
    const before = spring(base), after = spring({ ...base, plantFrom: "04-15" });
    expect(before.find((w) => w.kind === "transplant")!.start < "2026-04-15").toBe(true);
    const t = after.find((w) => w.kind === "transplant")!, d = after.find((w) => w.kind === "directSow")!, i = after.find((w) => w.kind === "startIndoors")!;
    expect(t.start >= "2026-04-15").toBe(true);
    // A window that would have closed before then is dropped rather than starting after it ends.
    expect(!d || d.start >= "2026-04-15").toBe(true);
    expect(t.reasons.join(" ")).toMatch(/Plant from Apr 15: a limit set in the plant profile/);
    expect(i.start > before.find((w) => w.kind === "startIndoors")!.start).toBe(true);
  });
});

describe("planner: a profile's fall plant-from date", () => {
  const base = profile("Kale");
  const fall = (p: ResolvedProfile) => planProfile(p, ctxAt("2026-01-15")).filter((w) => w.season === "fall" && w.year === 2026 && w.kind === "directSow");
  it("opens fall planting on that date, even more than the usual span before it closes", () => {
    const before = fall(base)[0], after = fall({ ...base, plantFromFall: "08-01" })[0];
    expect(after.start).toBe("2026-08-01");
    expect(after.start > before.start).toBe(true);
    expect(after.reasons.join(" ")).toMatch(/Plant from Aug 1: a limit set in the plant profile/);
    const early = fall({ ...base, plantFromFall: "07-02", plantByFall: "09-15" })[0];
    expect(early.start).toBe("2026-07-02");
  });
});

describe("planner: a separate fall direct-sow date", () => {
  const base = profile("Cabbage (Fall)");
  const fall = (p: ResolvedProfile, kind: string) => planProfile(p, ctxAt("2026-01-15")).find((w) => w.season === "fall" && w.year === 2026 && w.kind === kind)!;
  it("ends direct sowing on its own date while transplanting follows the plant-by date", () => {
    const p = { ...base, plantByFall: "08-01", sowByFall: "07-01" };
    expect(fall(p, "transplant").end).toBe("2026-08-01");
    expect(fall(p, "directSow").end).toBe("2026-07-01");
    expect(fall(p, "directSow").reasons.join(" ")).toMatch(/Direct sow by Jul 1: a limit set in the plant profile/);
    expect(fall(p, "transplant").reasons.join(" ")).not.toMatch(/Direct sow by/);
  });
});
