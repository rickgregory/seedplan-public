import { describe, expect, it } from "vitest";
import { addDays } from "@seedplan/core";
import * as D from "./db";
import { createWeatherService } from "./weather";

const loc = { name: "Here", lat: 47.6, lon: -122.3, timezone: "America/Los_Angeles" };
/** An archive reply for the dates asked, every hour at one temperature. */
function archive(url: string, temp: number) {
  const q = new URL(url).searchParams, time: string[] = [];
  for (let d = q.get("start_date")!; d <= q.get("end_date")!; d = addDays(d, 1)) for (let h = 0; h < 24; h++) time.push(`${d}T${String(h).padStart(2, "0")}:00`);
  return { hourly: { time, temperature_2m: time.map(() => temp) } };
}
const service = (at: number, urls: string[], station: { hour: string; temp: number }[] = []) =>
  createWeatherService(D.openDb(":memory:"), { ...loc }, async (url) => {
    urls.push(url);
    if (!url.includes("archive-api")) throw new Error("forecast down");
    return { ok: true, status: 200, json: async () => archive(url, 40), text: async () => "" };
  }, () => at, undefined, undefined, undefined, undefined, (since) => station.filter((h) => h.hour >= since));

describe("chill hours service", () => {
  it("asks for ten past seasons and this one, and still answers without a forecast", async () => {
    const urls: string[] = [], r = await service(Date.UTC(2027, 0, 1, 20), urls).chillView();
    const asked = urls.filter((u) => u.includes("archive-api")).map((u) => { const q = new URL(u).searchParams; return `${q.get("start_date")} ${q.get("end_date")}`; });
    expect(asked).toHaveLength(11);
    expect([asked[0], asked[9], asked[10]]).toEqual(["2016-10-01 2017-03-31", "2025-10-01 2026-03-31", "2026-10-01 2026-12-30"]);
    expect(r).toMatchObject({ today: "2027-01-01", through: "2026-12-30", total: 91 * 24, pastSeasons: 10 });
  });
  it("uses the station's hours first", async () => {
    const station = Array.from({ length: 24 }, (_, h) => ({ hour: `2026-10-05T${String(h).padStart(2, "0")}`, temp: 60 }));
    expect(await service(Date.UTC(2026, 9, 10, 20), [], station).chillView()).toMatchObject({ total: 7 * 24, modelTotal: 8 * 24, stationHours: 24 });
  });
  it("asks for nothing of this season on its first day", async () => {
    const urls: string[] = [], r = await service(Date.UTC(2026, 9, 1, 20), urls).chillView();
    expect(urls.some((u) => u.includes("start_date=2026-10-01"))).toBe(false);
    expect(r).toMatchObject({ through: null, total: 0 });
  });
});
