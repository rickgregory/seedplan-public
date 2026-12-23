import { describe, expect, it } from "vitest";
import { forecastUrl, parseForecast } from "./index";

const day = ["2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"];
const hours = day.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, "0")}:00`));
const fill = (v: number | null) => hours.map(() => v);

const multi = {
  current: { time: "2026-10-07T15:15", temperature_2m: 61.5, relative_humidity_2m: 79, precipitation: 0, weather_code: 2, wind_speed_10m: 5, soil_temperature_6cm: null },
  daily: {
    time: day,
    temperature_2m_max_ecmwf: [60, 60, 58, 56], temperature_2m_min_ecmwf: [50, 50, 48, 46],
    temperature_2m_max_icon: [62, 64, 62, null], temperature_2m_min_icon: [52, 52, 50, null],
    temperature_2m_max_gfs: [58, 56, 54, 54], temperature_2m_min_gfs: [48, 48, 46, 44],
    precipitation_sum_ecmwf: [0, 0.1, 0.2, 0], precipitation_sum_icon: [0, 0.3, 0.2, null], precipitation_sum_gfs: [0, 0, 0.2, 0],
    precipitation_probability_max_ecmwf: [0, 10, 40, 20], precipitation_probability_max_gfs: [0, 20, 50, 30],
    weather_code_ecmwf: [1, 3, 61, 2], weather_code_icon: [1, 3, 63, null], weather_code_gfs: [2, 3, 61, 3],
  },
  hourly: { time: hours, soil_temperature_6cm_ecmwf: fill(null), soil_temperature_6cm_icon: fill(60), soil_temperature_6cm_gfs: fill(null), soil_temperature_6cm_gem: fill(58) },
};

describe("forecast parsing", () => {
  it("averages the models that have data for each day", () => {
    const f = parseForecast(multi);
    const d = (date: string) => [...f.past, ...f.forecast].find((x) => x.date === date)!;
    expect(d("2026-10-07").tmax).toBeCloseTo(60);            // (60 + 64 + 56) / 3
    expect(d("2026-10-07").tmin).toBeCloseTo(50);
    expect(d("2026-10-09").tmax).toBeCloseTo(55);            // icon has no data → mean of the other two
    expect(d("2026-10-08").precip).toBeCloseTo(0.2);
    expect(f.models.sort()).toEqual(["ecmwf", "gfs", "icon"]);
    expect(f.today).toBe("2026-10-07");
    expect(f.past.map((x) => x.date)).toEqual(["2026-10-06"]);
  });
  it("averages soil temperature over models that provide it, and fills current soil from it", () => {
    const f = parseForecast(multi);
    expect(f.forecast[0].soil).toBeCloseTo(59);
    expect(f.current.soil).toBeCloseTo(59);
  });
  it("uses the most common weather code and rounds precipitation probability", () => {
    const f = parseForecast(multi);
    expect(f.weatherCode["2026-10-08"]).toBe(61);             // 61, 63, 61 → 61
    expect(f.weatherCode["2026-10-09"]).toBe(3);              // 2 vs 3 tie → the higher code
    expect(f.popMax["2026-10-08"]).toBe(45);
  });
  it("still parses a single-model (unsuffixed) response", () => {
    const single = {
      current: multi.current,
      daily: { time: day, temperature_2m_max: [60, 61, 62, 63], temperature_2m_min: [50, 51, 52, 53], precipitation_sum: [0, 0, 0, 0], precipitation_probability_max: [1, 2, 3, 4], weather_code: [1, 1, 1, 1] },
      hourly: { time: hours, soil_temperature_6cm: fill(57) },
    };
    const f = parseForecast(single);
    expect(f.models).toEqual([]);
    expect(f.forecast[1].tmax).toBe(62);
    expect(f.forecast[0].soil).toBe(57);
  });
  it("requests the model set", () => {
    expect(forecastUrl(47.6, -122.3, "America/Los_Angeles")).toContain("&models=ecmwf_ifs025,icon_seamless,gem_seamless,gfs_seamless");
    expect(forecastUrl(47.6, -122.3, "UTC", 14, [])).not.toContain("models=");
  });
});
