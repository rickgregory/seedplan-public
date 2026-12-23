import { describe, expect, it } from "vitest";
import { CropProfile, mergeProfile } from "./schemas";
import { WaterNeed, blankWater, describeWater, weeklyInches } from "./water";

describe("watering needs", () => {
  it("uses the class amount unless the profile gives its own", () => {
    expect(weeklyInches({ amount: "high", rhythm: "deep" })).toBe(1.5);
    expect(weeklyInches({ amount: "moderate", rhythm: "frequent", inchesPerWeek: 0.75 })).toBe(0.75);
    expect(weeklyInches({ amount: "none", rhythm: "deep", inchesPerWeek: 2 })).toBe(0);
    expect(describeWater({ amount: "low", rhythm: "deep" })).toBe("Low (about 0.5 in/week), infrequent and deep");
  });
  it("only lets finishing stop watering", () => {
    const w = blankWater();
    expect(WaterNeed.safeParse({ ...w, finishing: { amount: "none", rhythm: "deep" } }).success).toBe(true);
    expect(WaterNeed.safeParse({ ...w, growing: { amount: "none", rhythm: "deep" } }).success).toBe(false);
  });
  it("lets a variety override one setting of one stage", () => {
    const base = { water: blankWater() } as never;
    const merged = mergeProfile(base, { water: { growing: { amount: "high" } } });
    expect(merged.water?.growing).toEqual({ amount: "high", rhythm: "deep" });
    expect(merged.water?.establishing).toEqual(blankWater().establishing);
  });
  it("keeps a cleared need distinct from an unknown one", () => {
    const shape = CropProfile.shape.water;
    expect(shape.parse(null)).toBeNull();
    expect(shape.parse(undefined)).toBeUndefined();
  });
});
