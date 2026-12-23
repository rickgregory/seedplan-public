import { describe, expect, it } from "vitest";
import type { Shape } from "./garden";
import type { PlanWindow } from "./planner";
import {
  PlantingInput, advance, checkDates, clashes, gardenMarks, gardenTasks, inGroundOn, nextStep, occupancy, patchOutside, plantCount, suggestDate, suggestEnd, suggestStart,
  type Planting,
} from "./plantings";
import type { ResolvedProfile } from "./schemas";

const TODAY = "2027-03-01";
const profile = {
  cropId: "carrot", source: "curated", reviewed: true, seasons: ["spring"], frostTolerance: "hardy", directSow: true, transplant: true,
  weeksIndoors: { min: 4, max: 6 }, daysToMaturity: { min: 60, max: 80, from: "sow" }, fallDaysAdjust: 14, harvestDays: { min: 20, max: 40 },
  germSoilTemp: { min: 45, opt: 65, max: 85 }, growTemp: { min: 45, opt: 60, max: 75 }, fertility: { level: "light", notes: "" }, light: { need: "full-sun" }, notes: "",
} as ResolvedProfile;
const win = (kind: PlanWindow["kind"], start: string, end: string, state: PlanWindow["state"] = "upcoming"): PlanWindow =>
  ({ kind, season: "spring", year: 2027, start, end, state, marginal: false, reasons: [`why ${kind}`] });
const windows = [win("startIndoors", "2027-02-01", "2027-04-01", "open"), win("directSow", "2027-03-20", "2027-05-01"), win("transplant", "2027-04-01", "2027-05-15"), win("harvest", "2027-06-01", "2027-07-15")];
const planting = (over: Partial<Planting> = {}): Planting => ({
  harvests: [],
  ...PlantingInput.parse({ shapeId: "s", name: "Carrot", patch: { x: 0, y: 0, w: 24, h: 24 }, method: "direct", date: "2027-04-01", endDate: "2027-07-01" }),
  id: 1, gardenId: 1, ...over,
});

describe("fit", () => {
  it("counts a grid, and a single row in a narrow patch", () => {
    expect(plantCount({ w: 48, h: 24 }, 12)).toBe(8);
    expect(plantCount({ w: 48, h: 4 }, 12)).toBe(4);
    expect(plantCount({ w: 5, h: 5 }, 12)).toBe(1);
    expect(plantCount({ w: 48, h: 24 }, null)).toBeNull();
  });
  it("flags a patch left outside its bed", () => {
    const rect: Shape = { id: "s", name: "", kind: "bed", type: "rect", x: 100, y: 100, w: 48, h: 48 };
    expect(patchOutside(rect, { x: 0, y: 0, w: 48, h: 48 })).toBe(false);
    expect(patchOutside(rect, { x: 30, y: 0, w: 24, h: 24 })).toBe(true);
    const tri: Shape = { id: "t", name: "", kind: "bed", type: "polygon", smooth: false, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }] };
    expect(patchOutside(tri, { x: 5, y: 5, w: 10, h: 10 })).toBe(false);
    expect(patchOutside(tri, { x: 80, y: 80, w: 10, h: 10 })).toBe(true);
  });
});

describe("dates", () => {
  it("suggests the first usable window, leaving time indoors", () => {
    expect(suggestDate(profile, windows, "direct", TODAY)).toBe("2027-03-20");
    expect(suggestDate(profile, windows, "indoors", TODAY)).toBe("2027-04-01");
    expect(suggestStart(profile, "2027-04-01", TODAY)).toBe(TODAY);
    expect(suggestStart(profile, "2027-05-15", TODAY)).toBe("2027-04-10");
    expect(suggestDate(profile, [], "direct", TODAY)).toBe(TODAY);
  });
  it("ends after maturity plus harvest, or when the season does", () => {
    expect(suggestEnd(profile, windows, "direct", "2027-03-20")!.date).toBe("2027-06-28"); // 70 + 30 days
    const late = suggestEnd(profile, windows, "direct", "2027-05-01")!;
    expect(late.date).toBe("2027-07-15");
    expect(late.how).toMatch(/season ends/);
    expect(suggestEnd({ ...profile, harvestDays: undefined }, [], "direct", "2027-04-01")!.how).toMatch(/assumed/);
    expect(suggestEnd(null, windows, "direct", "2027-04-01")).toBeNull();
  });
  it("points a late date at a window still open to it, not one that has closed", () => {
    const two = [win("directSow", "2027-02-01", "2027-02-20", "closed"), win("directSow", "2027-08-15", "2027-09-29")];
    expect(checkDates(two, "direct", TODAY, null, TODAY)[0].text).toMatch(/nearest is Aug 15, 2027/);
  });
  it("warns outside a window and says why", () => {
    expect(checkDates(windows, "direct", "2027-04-01", null, TODAY)).toEqual([]);
    const [w] = checkDates(windows, "direct", "2027-03-05", null, TODAY);
    expect(w.text).toMatch(/outside the direct-sow window.*Mar 20, 2027/);
    expect(w.reasons).toEqual(["why directSow"]);
    expect(checkDates(windows, "indoors", "2027-04-10", "2027-01-05", TODAY).map((x) => x.text).join()).toMatch(/indoor-start/);
    expect(checkDates(windows, "direct", "2031-01-01", null, TODAY)).toEqual([]);
  });
});

describe("tracking", () => {
  it("steps through starting, planting and clearing", () => {
    let p = planting({ method: "indoors", startDate: "2027-02-15" });
    expect(nextStep(p)).toEqual({ action: "start", due: "2027-02-15" });
    p = advance(p, "2027-02-16");
    expect([p.status, p.startedOn, nextStep(p)!.action]).toEqual(["started", "2027-02-16", "plant"]);
    p = advance(p, "2027-04-03");
    expect([p.status, p.plantedOn, nextStep(p)!.action]).toEqual(["growing", "2027-04-03", "clear"]);
    p = advance(p, "2027-06-20");
    expect([p.status, p.removedOn, nextStep(p)]).toEqual(["removed", "2027-06-20", null]);
    expect(occupancy(p, "2027-08-01")).toEqual({ from: "2027-04-03", to: "2027-06-20" });
  });
  it("knows what is in the ground on a date", () => {
    const p = planting();
    expect(["2027-03-31", "2027-04-01", "2027-07-01", "2027-07-02"].map((d) => inGroundOn(p, d, TODAY))).toEqual([false, true, true, false]);
    // overdue to be cleared but still growing
    expect(inGroundOn(planting({ status: "growing", plantedOn: "2027-04-01" }), "2027-07-20", "2027-07-20")).toBe(true);
    expect(inGroundOn(planting({ endDate: null }), "2040-01-01", TODAY)).toBe(true);
  });
  it("finds plantings that want the same ground at the same time", () => {
    const a = planting();
    const same = planting({ id: 2, patch: { x: 12, y: 0, w: 24, h: 24 } });
    const beside = planting({ id: 3, patch: { x: 24, y: 0, w: 24, h: 24 } });
    const after = planting({ id: 4, date: "2027-07-01", endDate: "2027-09-01" });
    const elsewhere = planting({ id: 5, shapeId: "other" });
    expect(clashes(a, [a, same, beside, after, elsewhere], TODAY).map((p) => p.id)).toEqual([2]);
  });
  it("rejects dates that run backwards or don't exist", () => {
    const base = { shapeId: "s", name: "x", patch: { x: 0, y: 0, w: 1, h: 1 }, method: "indoors" };
    for (const bad of [{ date: "2027-02-30" }, { date: "2027-05-01", endDate: "2027-04-01" }, { date: "2027-05-01", startDate: "2027-06-01" }])
      expect(PlantingInput.safeParse({ ...base, ...bad }).success).toBe(false);
  });
});

describe("to do", () => {
  const beds = new Map([["1:s", "Greens"]]);
  it("lists what is overdue or due soon in beds still on the map", () => {
    const list = [
      planting({ id: 1, seedId: 7, spacingIn: 12 }),
      planting({ id: 2, date: "2027-06-01" }),
      planting({ id: 3, shapeId: "gone", date: "2027-03-02" }),
      planting({ id: 4, status: "growing", plantedOn: "2027-01-01", date: "2027-01-01", endDate: "2027-02-20" }),
    ];
    expect(gardenTasks(list, beds, new Map([[7, 30]]), "2027-04-01").map((t) => [t.plantingId, t.action, t.due, t.count, t.seedsLeft])).toEqual([
      [4, "clear", "2027-02-20", null, null], [1, "sow", "2027-04-01", 4, 30],
    ]);
  });
  it("marks planned dates on the calendar", () => {
    expect(gardenMarks([planting({ seedId: 7, method: "indoors", startDate: "2027-02-15" }), planting({ seedId: 8, status: "growing" })], beds).map((m) => [m.seedId, m.kind, m.date]))
      .toEqual([[7, "startIndoors", "2027-02-15"], [7, "transplant", "2027-04-01"]]);
  });
});
