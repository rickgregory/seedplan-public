import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SeedInput, VarietyProfile, ZoneConfig, resolveProfile, type CropProfile } from "./index";

const first = (schema: z.ZodType, value: unknown) => schema.safeParse(value).error?.issues[0].message;

describe("messages for invalid input", () => {
  it("are short and plain", () => {
    expect(first(SeedInput, {})).toBe("Required");
    expect(first(SeedInput, { plant: 5 })).toBe("Expected string, received number");
    expect(first(SeedInput, { plant: "" })).toBe("String must contain at least 1 character(s)");
    expect(first(z.enum(["sow", "transplant"]), "dig")).toBe("Must be one of: sow, transplant");
    expect(first(z.number().positive(), 0)).toBe("Number must be greater than 0");
    expect(first(z.number().max(10), 11)).toBe("Number must be less than or equal to 10");
    expect(first(z.number().int(), 1.5)).toBe("Expected integer, received float");
    expect(first(z.number(), Infinity)).toBe("Number must be finite");
    expect(first(z.array(z.string()).min(1), [])).toBe("Array must contain at least 1 element(s)");
  });
  it("leave a schema's own message alone", () => {
    expect(first(z.string().min(1, "Say why."), "")).toBe("Say why.");
  });
});

describe("defaults", () => {
  it("fill in every watering rule when a zone has none", () => {
    const { rules } = ZoneConfig.parse({ id: "z", name: "Z", valve: { id: 1, model: 1 }, moistureChannels: [1] });
    expect(rules).toMatchObject({ minutes: 20, maxMinutes: 45, maxDailyMinutes: 60, freezeF: 34, window: { start: "05:00", end: "09:00" } });
  });
  it("don't let a variety hide its crop's values", () => {
    const v = VarietyProfile.parse({ id: "v", cropId: "c", name: "V", overrides: { depthIn: 1, water: { growing: { amount: "high" } } } });
    expect(v.overrides).toEqual({ depthIn: 1, water: { growing: { amount: "high" } } });
    const crop = { id: "c", name: "C", aliases: [], refs: [], source: "user", reviewed: true, fallDaysAdjust: 7, notes: "Keep me" } as unknown as CropProfile;
    expect(resolveProfile(crop, v)).toMatchObject({ depthIn: 1, fallDaysAdjust: 7, notes: "Keep me" });
  });
});
