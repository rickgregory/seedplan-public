import { describe, expect, it } from "vitest";
import { seasonOn, seasonSpans, seasonStarts } from "./seasons";

const utc = (s: string) => Date.parse(`${s}Z`);
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("seasons", () => {
  it("puts equinoxes and solstices within a few minutes of the published times", () => {
    // USNO times, UTC.
    const known: [number, string[]][] = [
      [2024, ["2024-03-20T03:06", "2024-06-20T20:51", "2024-09-22T12:44", "2024-12-21T09:20"]],
      [2026, ["2026-03-20T14:46", "2026-06-21T08:24", "2026-09-23T00:05", "2026-12-21T20:50"]],
      [2027, ["2027-03-20T20:24", "2027-06-21T14:11", "2027-09-23T06:01", "2027-12-22T02:42"]],
    ];
    for (const [year, times] of known) {
      seasonStarts(year).forEach((ms, i) => expect(Math.abs(ms - utc(times[i]))).toBeLessThan(5 * 60_000));
    }
  });

  it("splits the calendar into seasons by the local day each one starts", () => {
    // Seattle is 7 hours behind UTC in September: the 2026 equinox falls on the 22nd there, the 23rd in UTC.
    const pacific = (ms: number) => utcDay(ms - 7 * 3600_000);
    const spans = seasonSpans(2026, 2027, pacific);
    expect(seasonOn(spans, "2026-09-22")?.season).toBe("fall");
    expect(seasonOn(spans, "2026-09-21")?.season).toBe("summer");
    expect(seasonOn(spans, "2026-01-05")).toMatchObject({ season: "winter", to: "2026-03-20" });
    expect(seasonOn(spans, "2027-12-31")?.season).toBe("winter");
    // Every span ends where the next begins.
    spans.slice(1).forEach((s, i) => expect(s.from).toBe(spans[i].to));
  });
});
