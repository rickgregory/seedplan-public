import { describe, expect, it } from "vitest";
import { bedWater, bedWaterReasons, dripInchesPerHour, gallons } from "./bedwater";
import { addDays } from "./dates";
import { parseEvap, recentEvapWeek, typicalEvapWeek } from "./openmeteo";
import { PlantingInput } from "./plantings";
import type { ResolvedProfile } from "./schemas";
import type { WaterStageNeed } from "./water";

const TODAY = "2027-07-01";
const n = (amount: WaterStageNeed["amount"], rhythm: WaterStageNeed["rhythm"] = "deep"): WaterStageNeed => ({ amount, rhythm });
const profile = (need: WaterStageNeed) => ({ daysToMaturity: { min: 200, max: 200, from: "sow" }, fallDaysAdjust: 0, seasons: ["spring"],
  water: { establishing: n("moderate", "frequent"), growing: need, finishing: need, source: "researched", refs: [], notes: "" } }) as unknown as ResolvedProfile;
const profiles: Record<string, ResolvedProfile | null> = { Tomato: profile(n("high")), Thyme: profile(n("low")), Seedling: profile(n("high")), Mystery: null };
const planting = (name: string, over = {}) => PlantingInput.parse({ shapeId: "a", name, patch: { x: 0, y: 0, w: 12, h: 12 }, method: "direct", date: "2027-05-01", endDate: "2027-10-01", status: "growing", ...over });
const of = (p: { name: string }) => profiles[p.name];
const dry = { rainIn: 0, evaporation: null };

describe("bed target", () => {
  it("follows the thirstiest established planting and names those that may get too much", () => {
    const { water } = bedWater([planting("Thyme"), planting("Tomato"), planting("Seedling", { date: "2027-06-25" })], of, TODAY, dry);
    expect(water).toMatchObject({ targetIn: 1.5, runs: 1, tooMuch: ["Thyme"], handWater: ["Seedling"], driver: { name: "Tomato" } });
  });
  it("lets an establishing patch set it only when alone", () => {
    expect(bedWater([planting("Seedling", { date: "2027-06-25" })], of, TODAY, dry).water).toMatchObject({ targetIn: 1, runs: 3, handWater: [] });
  });
  it("scales for evapotranspiration, takes off rain and stops at zero", () => {
    const evaporation = { recentIn: 0.7, typicalIn: 1.4 };
    const half = bedWater([planting("Tomato")], of, TODAY, { rainIn: 0.25, evaporation }).water!;
    expect(half.targetIn).toBeCloseTo(0.5);
    expect(bedWaterReasons(half, evaporation).join(" ")).toMatch(/50% = 0.75 in/);
    expect(bedWater([planting("Tomato")], of, TODAY, { rainIn: 3, evaporation }).water!.targetIn).toBe(0);
  });
  it("counts only what is marked as in, with a known need", () => {
    const v = bedWater([planting("Tomato", { status: "planned" }), planting("Mystery"), planting("Thyme", { status: "removed" })], of, TODAY, dry);
    expect(v).toEqual({ water: null, unknown: ["Mystery"], unmarked: ["Tomato"] });
  });
  it("still counts a plant past its clear-out date", () => {
    expect(bedWater([planting("Tomato", { endDate: "2027-06-15" })], of, TODAY, dry).water!.driver.stage).toBe("growing");
  });
});

describe("drip", () => {
  it("turns a layout into inches an hour, and inches into gallons", () => {
    expect(dripInchesPerHour({ emitterIn: 12, lineIn: 12, gph: 1 })).toBeCloseTo(1.604, 2);
    expect(gallons(1, 100)).toBeCloseTo(62.3, 1);
  });
});

describe("irrigation already given", () => {
  const given = (givenIn: number | null, rainIn = 0.25) => bedWater([planting("Tomato")], of, TODAY, { rainIn, evaporation: null, givenIn }).water!;
  it("comes off after rain, and stops at zero", () => {
    const w = given(0.5);
    expect(w).toMatchObject({ targetIn: 0.75, givenIn: 0.5 });
    expect(bedWaterReasons(w, null).join(" ")).toMatch(/Less 0.25 in of rain over the last 7 days: 1.25 in\. Less 0.50 in from the valves over the same days: 0.75 in\./);
    expect(given(5).targetIn).toBe(0);
    expect(bedWaterReasons(given(5), null).join(" ")).toMatch(/0.00 in \(never below zero\)/);
  });
  it("changes nothing and isn't mentioned when unknown", () => {
    expect(given(null)).toMatchObject({ targetIn: 1.25, givenIn: null });
    expect(bedWaterReasons(given(null), null).join(" ")).not.toMatch(/valves/);
  });
});

describe("evapotranspiration", () => {
  const days = (from: string, count: number, v: number) => parseEvap({ daily: { time: Array.from({ length: count }, (_, i) => addDays(from, i)), et0_fao_evapotranspiration: Array(count).fill(v) } });
  it("sums the seven days before today, or nothing", () => {
    expect(recentEvapWeek(days("2027-06-24", 8, 0.1), TODAY)).toBeCloseTo(0.7);
    expect(recentEvapWeek(days("2027-06-27", 5, 0.1), TODAY)).toBeNull();
  });
  it("averages July and August only", () => {
    expect(typicalEvapWeek([...days("2026-07-01", 62, 0.2), ...days("2026-09-01", 30, 9)])).toBeCloseTo(1.4);
  });
});
