import { describe, expect, it } from "vitest";
import { describeAmount, expectedFirstHarvest, firstPick, harvestOutlook, harvestTotals, ownRecord, type Harvest } from "./harvest";
import { PlantingInput, type Planting } from "./plantings";
import type { ResolvedProfile } from "./schemas";
import { waterStages } from "./watering";

const profile = { seasons: ["spring"], daysToMaturity: { min: 60, max: 80, from: "sow" }, fallDaysAdjust: 14, water: { establishing: { amount: "moderate", rhythm: "steady" }, growing: { amount: "moderate", rhythm: "steady" }, finishing: { amount: "low", rhythm: "steady" } } } as unknown as ResolvedProfile;
const pick = (date: string, amount: number | null = null, unit: Harvest["unit"] = "lb"): Harvest => ({ date, amount, unit });
const planting = (id: number, over: Partial<Planting> = {}): Planting => ({
  ...PlantingInput.parse({ shapeId: "s", name: "Carrot", cropId: "carrot", patch: { x: 0, y: 0, w: 24, h: 24 }, method: "direct", date: "2027-04-01", plantedOn: "2027-04-01", status: "growing" }),
  harvests: [], id, gardenId: 1, ...over,
});

describe("harvest log", () => {
  it("finds the first pick and adds up amounts, ounces with pounds", () => {
    const p = planting(1, { harvests: [pick("2027-06-20", 1), pick("2027-06-10", 8, "oz"), pick("2027-06-25"), pick("2027-06-26", 3, "each")] });
    expect(firstPick(p)).toBe("2027-06-10");
    expect(harvestTotals(p.harvests)).toEqual({ totals: [{ unit: "lb", amount: 1.5 }, { unit: "each", amount: 3 }], unmeasured: 1 });
    expect(harvestTotals([pick("2027-06-10", 8, "oz")]).totals).toEqual([{ unit: "oz", amount: 8 }]);
    expect(describeAmount({ amount: 1, unit: "bunches" })).toBe("1 bunch");
  });
  it("sets the profile's date beside what earlier plantings did", () => {
    const now = planting(1);
    const before = [
      planting(2, { plantedOn: "2026-04-01", harvests: [pick("2026-06-30")] }), planting(3, { plantedOn: "2025-04-01", harvests: [pick("2025-06-20")] }),
      planting(4, { plantedOn: "2026-08-01", harvests: [pick("2026-12-01")] }), planting(5, { cropId: "beet", harvests: [pick("2027-05-01")] }),
      planting(6, { method: "transplant", harvests: [pick("2027-05-01")] }), planting(7),
    ];
    expect(expectedFirstHarvest(now, profile)).toBe("2027-06-10");
    // 90 and 80 days; the fall one, other crops, transplants and unpicked ones don't count.
    expect(ownRecord(now, [now, ...before])).toEqual({ days: 85, plantings: 2 });
    expect(harvestOutlook(now, profile, before)).toMatchObject({ expected: "2027-06-10", own: { date: "2027-06-25" }, actual: null });
    expect(harvestOutlook(now, null, [])).toEqual({ expected: null, own: null, actual: null });
  });
  it("starts the finishing stage of watering at the real first pick", () => {
    const finishing = (p: Planting) => waterStages(p, profile, "2027-07-01")!.find((s) => s.stage === "finishing")!.from;
    expect(finishing(planting(1))).toBe("2027-06-10");
    expect(finishing(planting(1, { status: "harvesting", harvests: [pick("2027-06-22")] }))).toBe("2027-06-22");
  });
});
