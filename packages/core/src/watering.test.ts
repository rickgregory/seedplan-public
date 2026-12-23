import { describe, expect, it } from "vitest";
import { rankBeds } from "./advice";
import type { Shape } from "./garden";
import { PlantingInput, type Planting } from "./plantings";
import type { ResolvedProfile } from "./schemas";
import type { WaterNeed, WaterStageNeed } from "./water";
import { compareWater, waterAdvice, waterFit, waterStages } from "./watering";

const TODAY = "2027-03-01";
const n = (amount: WaterStageNeed["amount"], rhythm: WaterStageNeed["rhythm"] = "deep"): WaterStageNeed => ({ amount, rhythm });
const profile = (growing: WaterStageNeed, more: Partial<WaterNeed> = {}) => ({
  daysToMaturity: { min: 60, max: 60, from: "sow" }, fallDaysAdjust: 0, seasons: ["spring"], light: { need: "full-sun" },
  water: { establishing: n("moderate", "frequent"), growing, finishing: growing, source: "researched", refs: [], notes: "", ...more },
}) as unknown as ResolvedProfile;
const high = profile(n("high")), low = profile(n("low"));
const planting = (id: number, over: Partial<Planting> = {}): Planting => ({
  harvests: [],
  ...PlantingInput.parse({ shapeId: "a", name: `P${id}`, patch: { x: 0, y: 0, w: 12, h: 12 }, method: "direct", date: "2027-04-01", endDate: "2027-08-01" }),
  id, gardenId: 1, ...over,
});

describe("comparing needs", () => {
  it("grades the difference", () => {
    expect(compareWater(n("low"), n("high"))).toBe("conflict");
    expect(compareWater(n("moderate"), n("high", "frequent"))).toBe("conflict");
    expect(compareWater(n("moderate"), n("high"))).toBe("caution");
    expect(compareWater(n("high"), n("high", "frequent"))).toBe("caution");
    expect(compareWater(n("high"), n("high"))).toBeNull();
    expect(compareWater(n("none"), n("low"))).toBe("conflict");
    expect(compareWater(n("none"), n("none", "frequent"))).toBeNull();
  });
});

describe("stages", () => {
  it("runs establishing, growing, then finishing from first harvest", () => {
    expect(waterStages(planting(1), high, TODAY)!.map((s) => [s.stage, s.from, s.to])).toEqual([
      ["establishing", "2027-04-01", "2027-04-22"], ["growing", "2027-04-22", "2027-05-31"], ["finishing", "2027-05-31", "2027-08-01"],
    ]);
  });
  it("times a dry-off back from clear-out, and has none without one", () => {
    const dry = profile(n("moderate"), { finishing: n("none"), dryOffDays: 21 });
    expect(waterStages(planting(1), dry, TODAY)!.at(-1)).toMatchObject({ stage: "finishing", from: "2027-07-11" });
    expect(waterStages(planting(1, { endDate: null }), dry, TODAY)!.map((s) => s.stage)).toEqual(["establishing", "growing"]);
  });
  it("is unknown without a need", () => expect(waterStages(planting(1), null, TODAY)).toBeNull());
});

describe("advice", () => {
  const of = (m: Record<number, ResolvedProfile | null>) => (p: Planting) => m[p.id];
  it("alerts on a conflict in the same bed", () => {
    const [a] = waterAdvice(planting(1), [planting(2)], high, of({ 2: low }), TODAY);
    expect(a).toMatchObject({ tone: "alert", text: "Watering conflict with P2: Apr 22, 2027 to Aug 1, 2027." });
  });
  it("only notes a mismatch while one is establishing", () => {
    const later = planting(2, { date: "2027-07-20", endDate: "2027-09-01" });
    const out = waterAdvice(planting(1), [later], high, of({ 2: high }), TODAY);
    expect(out.map((a) => a.tone)).toEqual(["note"]);
    expect(out[0].text).toMatch(/^Hand-water P2/);
  });
  it("ignores other beds, other times and the past, and says when a need is unknown", () => {
    const by = of({ 2: low, 3: null });
    expect(waterAdvice(planting(1), [planting(2, { shapeId: "b" }), planting(2, { date: "2027-09-01", endDate: "2027-10-01" })], high, by, TODAY)).toEqual([]);
    expect(waterAdvice(planting(1, { status: "growing" }), [planting(2, { status: "growing" })], high, by, "2027-09-01").filter((a) => a.tone === "alert")).toHaveLength(0);
    expect(waterAdvice(planting(1), [planting(3)], high, by, TODAY)[0].text).toBe("Watering need unknown for P3.");
    expect(waterFit(planting(1), [planting(3)], high, by, TODAY)).toBe("unknown");
  });
  it("ranks beds best first", () => {
    const bed = (id: string): Shape => ({ id, name: id, kind: "bed", type: "rect", x: 0, y: 0, w: 48, h: 48 });
    const plantings = [planting(2, { shapeId: "b" }), planting(3, { shapeId: "c" })];
    const choices = rankBeds(planting(1), { shapes: [bed("b"), bed("a"), bed("c")], plantings, crops: [], companions: [], profile: high, profileOf: of({ 2: low, 3: high }), today: TODAY });
    expect(choices.map((c) => [c.bed.id, c.fit])).toEqual([["c", "match"], ["a", "empty"], ["b", "conflict"]]);
  });
});
