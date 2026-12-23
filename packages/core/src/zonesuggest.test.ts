import { describe, expect, it } from "vitest";
import { ZoneRules } from "./irrigation";
import { PlantingInput } from "./plantings";
import type { ResolvedProfile } from "./schemas";
import type { WaterStageNeed } from "./water";
import { suggestZone } from "./zonesuggest";

const TODAY = "2027-07-01";
const profile = (growing: WaterStageNeed) => ({ daysToMaturity: { min: 200, max: 200, from: "sow" }, fallDaysAdjust: 0, seasons: ["spring"],
  water: { establishing: { amount: "moderate", rhythm: "frequent" }, growing, finishing: growing, source: "researched", refs: [], notes: "" } }) as unknown as ResolvedProfile;
const profiles: Record<string, ResolvedProfile> = { Tomato: profile({ amount: "high", rhythm: "deep" }), Lettuce: profile({ amount: "high", rhythm: "frequent" }),
  Thyme: profile({ amount: "low", rhythm: "deep" }), Garlic: profile({ amount: "none", rhythm: "deep" }) };
const planting = (name: string) => PlantingInput.parse({ shapeId: "a", name, patch: { x: 0, y: 0, w: 12, h: 12 }, method: "direct", date: "2027-05-01", status: "growing" });
const drip = { emitterIn: 12, lineIn: 12, gph: 0.9 }; // about 1.44 in an hour
const bed = (label: string, name: string): { label: string; drip: typeof drip | undefined; plantings: ReturnType<typeof planting>[] } => ({ label, drip, plantings: [planting(name)] });
const rules = ZoneRules.parse({ maxMinutes: 90, maxDailyMinutes: 90 });
const suggest = (beds: ReturnType<typeof bed>[], r = rules) => suggestZone(beds, (p) => profiles[p.name], r, TODAY);

describe("zone suggestion", () => {
  it("works out trigger, run and wait from the leading need", () => {
    expect(suggest([bed("A", "Tomato")]).rules).toEqual({ startBelowPct: 30, minutes: 62, minHoursBetween: 120 });
    expect(suggest([bed("A", "Lettuce")]).rules).toEqual({ startBelowPct: 35, minutes: 21, minHoursBetween: 48 });
  });
  it("holds a run to the zone's own limits and says so", () => {
    const s = suggest([bed("A", "Tomato")], ZoneRules.parse({}));
    expect(s.rules!.minutes).toBe(45);
    expect(s.notes.join(" ")).toMatch(/62 min; held to this zone's limit of 45/);
  });
  it("runs for the bed needing longest and names those that get too much", () => {
    const s = suggest([bed("A", "Tomato"), bed("B", "Thyme")]);
    expect(s.rules!.minutes).toBe(62);
    expect(s.notes.join(" ")).toMatch(/B would get more than needed/);
  });
  it("suggests nothing without a drip layout or while drying off", () => {
    expect(suggest([{ ...bed("A", "Tomato"), drip: undefined }])).toMatchObject({ rules: null });
    const dry = suggest([bed("A", "Garlic")]);
    expect(dry.rules).toBeNull();
    expect(dry.notes[0]).toMatch(/stop watering: A \(Garlic\)/);
  });
});
