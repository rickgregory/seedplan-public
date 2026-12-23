import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { CropProfile, bedPlan, freeText, resolveProfile, type Planting, type PlanWindow, type SlotBounds } from "./index";

const bounds = (year: number): SlotBounds => ({
  year, open: `${year}-03-11`, plantOut: `${year}-05-10`, handoff12: `${year}-06-30`, summerEnd: `${year}-09-23`, handoff23: `${year}-08-20`, growthEnd: `${year}-10-29`, reasons: [],
});
const B = [bounds(2026), bounds(2027), bounds(2028)];
const BED = { w: 48, h: 96 };
let next = 1;
const planting = (name: string, date: string, endDate: string | null, patch = { x: 0, y: 0, w: 48, h: 96 }, over: Partial<Planting> = {}): Planting => ({
  harvests: [],
  id: next++, gardenId: 1, shapeId: "bed", seedId: null, name, cropId: null, patch, spacingIn: null, method: "direct",
  startDate: null, date, endDate, status: "planned", startedOn: null, plantedOn: null, removedOn: null, notes: "", ...over,
});

describe("bed plan", () => {
  it("puts each planting in the slots it takes up", () => {
    const plan = bedPlan([
      planting("Spinach", "2027-03-15", "2027-06-05"),
      planting("Tomato", "2027-05-12", "2027-09-20"),
      planting("Kale", "2027-08-25", "2027-12-01"),
    ], BED, B, 2027, "2027-01-10")!;
    expect(plan.slots.map((s) => s.plantings.map((p) => p.name))).toEqual([["Spinach"], ["Tomato"], ["Kale"]]);
    expect(plan.slots.every((s) => s.free.length === 0)).toBe(true);
  });

  it("shows a long-season planting in every slot it holds", () => {
    const plan = bedPlan([planting("Parsnip", "2027-03-25", "2027-08-30")], BED, B, 2027, "2027-01-10")!;
    expect(plan.slots[0].plantings[0].spans).toBe("Slots 1–2");
    expect(plan.slots[1].plantings.map((p) => p.name)).toEqual(["Parsnip"]);
    expect(plan.slots[2].plantings).toEqual([]);
    expect(plan.slots[2].free.map((f) => f.freeFrom)).toEqual(["2027-08-30"]);
  });

  it("carries an overwintered crop into next season's Slot 1", () => {
    const garlic = planting("Garlic", "2026-10-15", "2027-07-01");
    const plan = bedPlan([garlic], BED, B, 2027, "2027-01-10")!;
    expect(plan.slots[0].plantings[0]).toMatchObject({ name: "Garlic", carried: true, spans: null });
    expect(bedPlan([garlic], BED, B, 2026, "2026-01-10")!.slots[2].plantings[0].spans).toBe("Slot 3 through next year's Slot 1");
  });

  it("says when an empty slot comes free and until when", () => {
    const plan = bedPlan([
      planting("Peas", "2027-03-15", "2027-07-10"),
      planting("Garlic", "2027-10-10", "2028-07-01"),
    ], BED, B, 2027, "2027-01-10")!;
    const summer = plan.slots[1];
    expect(summer.plantings).toEqual([]);
    expect(summer.free).toMatchObject([{ share: 1, freeFrom: "2027-07-10", freeUntil: "2027-10-10" }]);
    expect(freeText(summer, summer.free[0])).toBe("Free from Jul 10 until Oct 10 (92 days)");
  });

  it("gives a patch's share of the bed and notes plantings with no clear-out", () => {
    const plan = bedPlan([planting("Chives", "2027-04-01", null, { x: 0, y: 0, w: 24, h: 48 })], BED, B, 2027, "2027-01-10")!;
    expect(plan.slots[0].plantings[0].share).toBeCloseTo(0.25);
    expect(plan.notes[0]).toMatch(/Chives has no clear-out date/);
  });

  it("offers only seeds that fit the gap", () => {
    const crops = JSON.parse(fs.readFileSync(new URL("../../../apps/server/data/crops.json", import.meta.url), "utf8")).map((c: unknown) => CropProfile.parse(c));
    const prof = (id: string) => resolveProfile(crops.find((c: CropProfile) => c.id === id)!);
    const w = (kind: PlanWindow["kind"], start: string, end: string, slot: PlanWindow["slot"], season: PlanWindow["season"]): PlanWindow =>
      ({ kind, season, year: 2027, start, end, state: "upcoming", marginal: false, slot, reasons: [] }) as PlanWindow;
    const candidates = [
      { seedId: 1, name: "Bush bean", profile: prof("bean-bush"), windows: [w("directSow", "2027-05-10", "2027-07-15", "2", "summer")] },
      { seedId: 2, name: "Eggplant", profile: prof("eggplant"), windows: [w("transplant", "2027-05-10", "2027-06-18", "2", "summer")] },
      { seedId: 3, name: "Spinach", profile: prof("spinach"), windows: [w("directSow", "2027-03-11", "2027-05-15", "1", "spring")] },
    ];
    const plan = bedPlan([
      planting("Peas", "2027-03-15", "2027-06-01"),
      planting("Kale", "2027-08-20", "2027-12-01"),
    ], BED, B, 2027, "2027-01-10", candidates)!;
    const fits = plan.slots[1].free[0].fits;
    expect(fits.map((f) => f.name)).toEqual(["Bush bean"]);
    expect(fits[0]).toMatchObject({ method: "direct", date: "2027-06-01" });
    expect(fits[0].until <= "2027-08-20").toBe(true);
  });
});

describe("bed plan through winter", () => {
  it("counts garlic in Slot 3 and next spring, and a late summer crop as running over", () => {
    const plan = bedPlan([planting("Garlic", "2026-10-15", "2027-07-01")], BED, B, 2026, "2026-01-10")!;
    expect(plan.slots[2].plantings[0].spans).toBe("Slot 3 through next year's Slot 1");
    expect(plan.slots[2].to).toBe("2027-03-11");
    const late = bedPlan([planting("Beans", "2026-06-16", "2026-09-22")], BED, B, 2026, "2026-01-10")!;
    expect(late.slots[1].plantings.map((p) => p.name)).toEqual(["Beans"]);
    expect(late.slots[2].plantings).toEqual([]);
    expect(late.slots[2].free[0].freeFrom).toBe("2026-09-22");
  });
});

describe("partly planted beds", () => {
  it("offers the ground no patch covers, and a patch once it clears", () => {
    const left = { x: 0, y: 0, w: 24, h: 96 }, right = { x: 24, y: 0, w: 24, h: 48 };
    const plan = bedPlan([
      planting("Choi sum", "2027-03-15", "2027-05-15", right),
      planting("Beets", "2027-03-15", "2027-07-05", left),
    ], BED, B, 2027, "2027-01-10")!;
    const spring = plan.slots[0];
    expect(spring.plantings.map((p) => p.name)).toEqual(["Choi sum", "Beets"]);
    // The quarter of the bed under no patch is free all spring.
    expect(spring.free).toMatchObject([{ share: 0.25, freeFrom: "2027-03-11", freeUntil: null, patch: { x: 24, y: 48, w: 24, h: 48 } }]);
    expect(freeText(spring, spring.free[0])).toBe("About 25% of the bed is free from Mar 11");
    // In summer the choi sum's patch and the open quarter are empty from mid-May; the beets' half from Jul 5.
    const summer = plan.slots[1];
    expect(summer.free.map((f) => [f.share, f.freeFrom])).toEqual([[0.5, "2027-07-05"], [0.25, "2027-05-15"], [0.25, "2027-06-30"]]);
    expect(freeText(summer, summer.free[1])).toBe("About 25% of the bed is empty from May 15");
  });

  it("ignores slivers around a patch drawn a little small", () => {
    const plan = bedPlan([planting("Peas", "2027-03-15", "2027-06-20", { x: 1, y: 1, w: 46, h: 94 })], BED, B, 2027, "2027-01-10")!;
    expect(plan.slots[0].free).toEqual([]);
  });
});
