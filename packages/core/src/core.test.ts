import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { CropProfile, VarietyProfile, parseSeedCsv, seedsToCsv, matchSeed, resolveProfile, viabilityWarning } from "./index";

const data = (f: string) => JSON.parse(fs.readFileSync(new URL(`../../../apps/server/data/${f}`, import.meta.url), "utf8"));
const csv = fs.readFileSync(new URL("../../../apps/server/data/seed-inventory.csv", import.meta.url), "utf8");
const crops = (data("crops.json") as unknown[]).map((c) => CropProfile.parse(c));
const varieties = (data("varieties.json") as unknown[]).map((v) => VarietyProfile.parse(v));

describe("csv", () => {
  it("parses the sample inventory", () => {
    const rows = parseSeedCsv(csv);
    expect(rows).toHaveLength(20);
    expect(rows[0]).toMatchObject({ plant: "Beans (Bush Snap)", variety: "Royalty Purple Pod", expirationDate: "" });
    expect(rows[1].expirationDate).toBe("2027-12");
    expect(rows.find((r) => r.plant === "Tatsoi")!.variety).toBe("");
  });
  it("round-trips", () => {
    const rows = parseSeedCsv(csv);
    expect(parseSeedCsv(seedsToCsv(rows))).toEqual(rows);
  });
});

describe("curated data", () => {
  it("every CSV row resolves to a crop", () => {
    for (const r of parseSeedCsv(csv)) {
      const m = matchSeed(r, crops, varieties);
      expect(m.cropId, `${r.plant} / ${r.variety}`).not.toBeNull();
    }
  });
  it("every named variety matches a variety record", () => {
    for (const r of parseSeedCsv(csv).filter((r) => r.variety)) {
      expect(matchSeed(r, crops, varieties).varietyId, `${r.plant} / ${r.variety}`).not.toBeNull();
    }
  });
  it("variety overrides merge", () => {
    const row = parseSeedCsv(csv)[0];
    const m = matchSeed(row, crops, varieties);
    const p = resolveProfile(crops.find((c) => c.id === m.cropId)!, varieties.find((v) => v.id === m.varietyId));
    expect(p.germSoilTemp).toEqual({ min: 65, opt: 77, max: 95 });
  });
  it("warns only 3+ years past the date", () => {
    const now = new Date("2026-10-07");
    expect(viabilityWarning({ expirationDate: "2023-01" }, null, now)).toMatch(/3\+ years/);
    expect(viabilityWarning({ expirationDate: "2023-10" }, null, now)).toMatch(/3\+ years/);
    expect(viabilityWarning({ expirationDate: "2023-11" }, null, now)).toBeNull();
    expect(viabilityWarning({ expirationDate: "2025-01" }, null, now)).toBeNull();
    expect(viabilityWarning({ expirationDate: "" }, null, now)).toBeNull();
  });
});

import { VPD_STAGES, svpKpa, vpdKpa } from "./index";
describe("vapor pressure deficit", () => {
  it("matches the Tetens saturation pressure (20°C ≈ 2.338 kPa, 25°C ≈ 3.17 kPa)", () => {
    expect(svpKpa(20)).toBeCloseTo(2.338, 2);
    expect(svpKpa(25)).toBeCloseTo(3.169, 2);
  });
  it("computes air VPD from °F and relative humidity", () => {
    expect(vpdKpa(68, 40)).toBeCloseTo(1.40, 2);              // 20°C, 40%: 2.338 × 0.6
    expect(vpdKpa(77, 50)).toBeCloseTo(1.58, 2);              // 25°C, 50%
    expect(vpdKpa(75, 100)).toBe(0);                          // saturated air has no deficit
    expect(vpdKpa(70, 0)).toBeCloseTo(svpKpa(21.11), 2);       // bone dry: the whole saturation pressure
  });
  it("a cooler leaf lowers VPD; a warmer one raises it; never negative", () => {
    const air = vpdKpa(77, 50);
    expect(vpdKpa(77, 50, -3.6)).toBeLessThan(air);            // leaf ~2°C cooler: 2.81 − 1.58 ≈ 1.23
    expect(vpdKpa(77, 50, -3.6)).toBeCloseTo(1.23, 1);
    expect(vpdKpa(77, 50, 3.6)).toBeGreaterThan(air);
    expect(vpdKpa(70, 100, -5)).toBe(0);
  });
  it("citrus preset brackets 50–60% humidity at 65–75°F", () => {
    const { min, max } = VPD_STAGES.citrus;
    expect(vpdKpa(65, 55)).toBeGreaterThan(min);
    expect(vpdKpa(65, 55)).toBeLessThan(max);
    expect(vpdKpa(75, 60)).toBeLessThan(max);
    expect(vpdKpa(70, 50)).toBeLessThan(max);
  });
});
