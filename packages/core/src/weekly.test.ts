import { describe, expect, it } from "vitest";
import { addDays, dayIndex, daylightHours } from "./dates";
import { DLI_PER_MJ, parseLight } from "./openmeteo";
import { weekOf, weeklyAverages } from "./weekly";

const normals = Array.from({ length: 365 }, (_, idx) => ({ idx, tmin: 40, tmax: 60, soil: 50, tminSd: 0, tmaxSd: 0, soilSd: 0 }));
const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => ({ date: addDays(from, i), tmin: 30, tmax: 50, precip: 0, soil: null }));

describe("weekly averages", () => {
  const rows = weeklyAverages({
    year: 2026, lat: 47.6, normals,
    pastLight: [{ date: "2024-01-02", dli: 4 }, { date: "2025-01-03", dli: 8 }],
    thisYear: days("2026-01-01", 11), thisLight: [{ date: "2026-01-01", dli: 5 }],
  });
  it("covers the year in 52 weeks, the last taking Dec 31", () => {
    expect(rows).toHaveLength(52);
    expect(rows[51].end).toBe("2026-12-31");
    expect(weekOf("2026-12-31")).toBe(51);
    expect(dayIndex(rows[1].start)).toBe(7);
  });
  it("averages typical and this year's values", () => {
    expect(rows[0].typical).toEqual({ tmax: 60, tmin: 40, tmean: 50, soil: 50, dli: 6 });
    expect(rows[0].actual).toEqual({ tmax: 50, tmin: 30, tmean: 40, soil: null, dli: null });
  });
  it("averages your station's light only for weeks with enough days", () => {
    const r = weeklyAverages({ year: 2026, lat: 47.6, normals, pastLight: [], thisYear: [], thisLight: [], stationLight: days("2026-01-01", 11).map((d) => ({ date: d.date, dli: 3 })) });
    expect([r[0].stationDli, r[1].stationDli]).toEqual([3, null]);
  });
  it("leaves a week blank until five days are recorded", () => expect(rows[1].actual.tmax).toBeNull());
  it("counts civil twilight as longer than sunrise to sunset", () => {
    expect(rows[0].photoperiod).toBeGreaterThan(rows[0].daylight + 1);
    expect(daylightHours(47.6, "2026-06-21")).toBeGreaterThan(15.5);
  });
  it("turns radiation into DLI and skips missing days", () => {
    expect(parseLight({ daily: { time: ["2026-01-01", "2026-01-02"], shortwave_radiation_sum: [10, null] } })).toEqual([{ date: "2026-01-01", dli: 10 * DLI_PER_MJ }]);
  });
});
