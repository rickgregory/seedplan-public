import { describe, expect, it } from "vitest";
import { addDays, chillSeason, chillSummary, isChill, parseHourlyAir, type HourTemp } from "./index";

/** Every hour from one date to another (inclusive), at a temperature chosen by hour of the day. */
function hours(from: string, to: string, temp: (h: number) => number): HourTemp[] {
  const out: HourTemp[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) for (let h = 0; h < 24; h++) out.push({ hour: `${d}T${String(h).padStart(2, "0")}`, temp: temp(h) });
  return out;
}
/** `n` chill hours a day. */
const cold = (n: number) => (h: number) => (h < n ? 40 : 55);
const past = [5, 10, 12].map((n, i) => hours(`${2021 + i}-10-01`, `${2022 + i}-03-31`, cold(n)));

describe("chill hours", () => {
  it("counts 32 to 45°F, ends included", () => {
    expect([31.9, 32, 40, 45, 45.1].map(isChill)).toEqual([false, true, true, true, false]);
  });
  it("finds the season, keeping the last one through summer", () => {
    expect(chillSeason("2026-10-01")).toEqual({ start: "2026-10-01", end: "2027-03-31" });
    for (const d of ["2027-01-01", "2027-03-31", "2027-04-01", "2027-09-30"]) expect(chillSeason(d).start).toBe("2026-10-01");
  });
  it("adds up whole days before today against the past seasons", () => {
    const r = chillSummary({ today: "2027-01-01", past, model: hours("2026-10-01", "2027-01-16", cold(6)) });
    expect(r).toMatchObject({ through: "2026-12-31", total: 92 * 6, modelTotal: 92 * 6, stationHours: 0, missingDays: 0, pastSeasons: 3 });
    expect(r.days).toHaveLength(182);
    expect(r.days[91]).toEqual({ date: "2026-12-31", total: 552, typical: 920, low: 460, high: 1104 });
    expect(r.days[92]).toMatchObject({ date: "2027-01-01", total: null });
    expect(r.days[181].date).toBe("2027-03-31");
  });
  it("prefers the station's hours, and keeps the model's own total for comparison", () => {
    const r = chillSummary({ today: "2026-10-11", past, model: hours("2026-10-01", "2026-10-10", cold(0)), station: hours("2026-10-09", "2026-10-11", cold(24)) });
    expect(r).toMatchObject({ total: 48, modelTotal: 0, stationHours: 48 });
  });
  it("reports days without enough readings", () => {
    const r = chillSummary({ today: "2026-10-11", past, model: [...hours("2026-10-01", "2026-10-03", cold(2)), ...hours("2026-10-06", "2026-10-10", cold(2))] });
    expect(r).toMatchObject({ through: "2026-10-10", total: 16, missingDays: 2 });
  });
  it("starts empty on Oct 1, shows the finished season in summer, and folds Feb 29 in", () => {
    expect(chillSummary({ today: "2026-10-01", past, model: hours("2026-10-01", "2026-10-16", cold(5)) })).toMatchObject({ through: null, total: 0 });
    const leap = chillSummary({ today: "2028-07-04", past, model: hours("2027-10-01", "2028-07-10", cold(1)) });
    expect(leap).toMatchObject({ through: "2028-03-31", total: 183, missingDays: 0 });
  });
  it("leaves out incomplete past seasons and needs at least one", () => {
    expect(chillSummary({ today: "2026-10-05", past: [past[0], past[1].slice(0, 500)], model: [] }).pastSeasons).toBe(1);
    expect(() => chillSummary({ today: "2026-10-05", past: [], model: [] })).toThrow(/past season/);
  });
  it("parses hourly temperatures, skipping gaps", () => {
    expect(parseHourlyAir({ hourly: { time: ["2026-10-01T00:00", "2026-10-01T01:00"], temperature_2m: [41.5, null] } })).toEqual([{ hour: "2026-10-01T00", temp: 41.5 }]);
    expect(() => parseHourlyAir({})).toThrow();
  });
});
