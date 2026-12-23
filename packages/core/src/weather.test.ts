import { describe, expect, it } from "vitest";
import { buildSeries, addDays, applyFrostOverride, computeFrost, computeNormals, dateFromIndex, dayIndex, refine, estimateBias, monthlySummary, type DailyWeather } from "./index";

/** Synthetic climate: tmin = 45 - 20*cos(2π(doy-15)/365) (coldest mid-Jan ≈ 25°F), tmax = tmin + 12. */
function synth(years: number[], offset = 0): DailyWeather[] {
  const out: DailyWeather[] = [];
  for (const y of years) {
    for (let t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1); t += 86400000) {
      const date = new Date(t).toISOString().slice(0, 10), i = dayIndex(date);
      const tmin = 45 - 20 * Math.cos((2 * Math.PI * (i - 15)) / 365) + offset;
      out.push({ date, tmin, tmax: tmin + 12, precip: 0, soil: tmin + 5 });
    }
  }
  return out;
}
const hist = synth([2019, 2020, 2021, 2022]);

describe("dates", () => {
  it("round-trips day indexes and folds Feb 29", () => {
    expect(dayIndex("2024-02-29")).toBe(dayIndex("2024-02-28"));
    expect(dateFromIndex(2001, dayIndex("2023-10-07"))).toBe("2001-10-07");
    expect(addDays("2026-10-07", 30)).toBe("2026-11-06");
  });
});

describe("climate", () => {
  const normals = computeNormals(hist);
  it("normals follow the seasonal cycle", () => {
    expect(normals).toHaveLength(365);
    expect(normals[dayIndex("2001-01-15")].tmin).toBeCloseTo(25, 0);
    expect(normals[dayIndex("2001-07-15")].tmin).toBeCloseTo(65, 0);
    const m = monthlySummary(normals);
    expect(m[6].tmaxAvg).toBeGreaterThan(m[0].tmaxAvg);
  });
  it("frost dates land where the curve crosses 32°F", () => {
    // tmin = 32 when cos = 0.65 -> i-15 ≈ ±(0.8633 rad * 365/2π=50): spring ≈ day 65 (Mar 7), fall ≈ day 330 (Nov 27)
    const f = computeFrost(hist, 32);
    expect(f.years).toBe(4);
    expect(f.lastSpring.p50.slice(5)).toMatch(/^03-0[5-9]$/);
    expect(f.firstFall.p50.slice(5)).toMatch(/^11-(2[5-9])$/);
    expect(f.frostFreeDays).toBeGreaterThan(230);
    expect(computeFrost(hist, 28).lastSpring.p50 < f.lastSpring.p50).toBe(true);
  });
});

describe("frost override", () => {
  const f = computeFrost(hist, 32);
  it("moves the median and keeps the spread", () => {
    const o = applyFrostOverride(f, { lastSpring: "04-10" });
    expect(o.lastSpring.p50).toBe("2001-04-10");
    const spread = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86400000;
    expect(spread(o.lastSpring.p90, o.lastSpring.p50)).toBe(spread(f.lastSpring.p90, f.lastSpring.p50));
    expect(spread(o.lastSpring.p50, o.lastSpring.p10)).toBe(spread(f.lastSpring.p50, f.lastSpring.p10));
    expect(o.firstFall).toEqual(f.firstFall);
    expect(o.overridden).toEqual({ lastSpring: true, firstFall: false });
    expect(o.frostFreeDays).toBe(spread(o.firstFall.p50, o.lastSpring.p50));
  });
  it("is a no-op without an override", () => { expect(applyFrostOverride(f, {})).toBe(f); expect(applyFrostOverride(f)).toBe(f); });
});

describe("refine with a weather station", () => {
  const normals = computeNormals(hist);
  const today = "2026-10-07";
  const mk = (from: string, n: number, shift: number): DailyWeather[] =>
    Array.from({ length: n }, (_, k) => { const date = addDays(from, k), nn = normals[dayIndex(date)]; return { date, tmin: nn.tmin + shift, tmax: nn.tmax + shift, precip: 0, soil: (nn.soil ?? 0) + shift }; });
  const past = mk(addDays(today, -14), 14, 0), forecast = mk(today, 16, 0), era5 = mk(addDays(today, -14), 14, 2);
  it("corrects toward the yard once there are enough complete station days", () => {
    const yard = mk(addDays(today, -10), 10, 5);          // yard runs 5°F warmer than the model
    const r = refine({ today, normals, forecast, past, era5Recent: era5, observed: yard });
    expect(r.bias.source).toBe("station");
    expect(r.bias.tmin).toBeCloseTo(5);
    expect(r.days[0].tmin - normals[dayIndex(today)].tmin).toBeCloseTo(5, 0);
  });
  it("keeps using ERA5 with fewer than 7 station days or none", () => {
    expect(refine({ today, normals, forecast, past, era5Recent: era5, observed: mk(addDays(today, -4), 4, 5) }).bias).toMatchObject({ source: "era5", tmin: 2 });
    expect(refine({ today, normals, forecast, past, era5Recent: era5 }).bias.source).toBe("era5");
  });
  it("falls back to the ERA5 soil bias when the station has no soil probe", () => {
    const yard = mk(addDays(today, -10), 10, 5).map((d) => ({ ...d, soil: null }));
    const r = refine({ today, normals, forecast, past, era5Recent: era5, observed: yard });
    expect(r.bias).toMatchObject({ source: "station" });
    expect(r.bias.soil).toBeCloseTo(2);
  });
  it("buildSeries prefers measured days over normals for the past only", () => {
    const series = buildSeries(today, normals, [], [{ date: "2026-10-01", tmin: 1, tmax: 2, soil: 3 }, { date: "2026-10-20", tmin: 9, tmax: 9, soil: 9 }]);
    expect(series.find((d) => d.date === "2026-10-01")).toMatchObject({ tmin: 1, tmax: 2, soil: 3 });
    expect(series.find((d) => d.date === "2026-10-20")!.tmin).not.toBe(9);
  });
});

describe("refine", () => {
  const normals = computeNormals(hist);
  const today = "2026-10-07";
  const mk = (from: string, n: number, shift: number): DailyWeather[] =>
    Array.from({ length: n }, (_, k) => { const date = addDays(from, k), nn = normals[dayIndex(date)]; return { date, tmin: nn.tmin + shift, tmax: nn.tmax + shift, precip: 0, soil: (nn.soil ?? 0) + shift }; });
  it("estimates and applies model-vs-ERA5 bias, caps it", () => {
    const past = mk(addDays(today, -14), 14, 3), era = mk(addDays(today, -14), 14, 0);
    expect(estimateBias(past, era).tmin).toBeCloseTo(-3);
    expect(estimateBias(mk(addDays(today, -14), 14, 20), era).tmin).toBe(-5);
    expect(estimateBias(past.slice(0, 2), era).days).toBe(2);
  });
  it("uses forecast early, blends, then decays to climate", () => {
    // forecast runs 6°F warm vs normals; no bias (ERA5 agrees with model)
    const past = mk(addDays(today, -14), 14, 6), forecast = mk(today, 16, 6);
    const r = refine({ today, normals, forecast, past, era5Recent: past });
    expect(r.days).toHaveLength(365);
    expect(r.days[0].source).toBe("forecast");
    expect(r.days[10].source).toBe("blend");
    expect(r.days[200].source).toBe("climate");
    expect(r.anomaly.tmin).toBeCloseTo(6, 0);
    const n = (i: number) => normals[dayIndex(r.days[i].date)].tmin;
    expect(r.days[0].tmin - n(0)).toBeCloseTo(6, 0);
    const far = r.days[100].tmin - n(100);
    expect(far).toBeGreaterThanOrEqual(0); expect(far).toBeLessThan(0.1);
    expect(r.days[0].tminSd).toBeLessThan(r.days[100].tminSd);
  });
});
