import { describe, expect, it } from "vitest";
import { addDays, anchorSoil, buildSeries, type Normal, type RefinedDay } from "./index";

const day = (lead: number, soil: number): RefinedDay => ({ date: addDays("2026-03-01", lead), lead, tmin: 40, tmax: 50, soil, tminSd: 2, source: "forecast" });

describe("measured soil wins", () => {
  it("takes the reading today, keeps the forecast trend for a week, then fades", () => {
    const out = anchorSoil(Array.from({ length: 60 }, (_, i) => day(i, 50 + i * 0.1)), 40);
    expect(out[0].soil).toBe(40);
    expect(out[7].soil).toBeCloseTo(40.7);
    expect(out[17].soil!).toBeGreaterThan(out[7].soil!);
    expect(out[59].soil).toBeCloseTo(55.9, 0);
  });
  it("uses the probe for past days even without air readings", () => {
    const normals = Array.from({ length: 365 }, (_, idx): Normal => ({ idx, tmin: 35, tmax: 45, soil: 40, tminSd: 3, tmaxSd: 3, soilSd: 2 }));
    const s = buildSeries("2026-03-01", normals, [day(0, 41)], [], { "2026-02-27": 33, "2026-03-01": 99 });
    expect(s.find((d) => d.date === "2026-02-27")).toMatchObject({ soil: 33, tmin: 35 });
    expect(s.find((d) => d.date === "2026-03-01")!.soil).toBe(41); // today comes from the anchored outlook
  });
});
