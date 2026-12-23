/**
 * Astronomical seasons: each starts at an equinox or a solstice, worked out with Meeus's method (Astronomical
 * Algorithms, ch. 27), which is good to about a minute for years 1000–3000. Seasons are the northern hemisphere's.
 */
import type { z } from "zod";
import type { Season as SeasonSchema } from "./schemas";

/** The app's own season names: spring, summer, fall, winter. */
type Season = z.infer<typeof SeasonSchema>;
export const SEASON_LABEL: Record<Season, string> = { winter: "Winter", spring: "Spring", summer: "Summer", fall: "Fall" };

/** The mean instants, as Julian ephemeris days: March equinox, June solstice, September equinox, December solstice. */
const MEAN: [number, number, number, number, number][] = [
  [2451623.80984, 365242.37404, 0.05169, -0.00411, -0.00057],
  [2451716.56767, 365241.62603, 0.00325, 0.00888, -0.0003],
  [2451810.21715, 365242.01767, -0.11575, 0.00337, 0.00078],
  [2451900.05952, 365242.74049, -0.06223, -0.00823, 0.00032],
];
/** Periodic terms: amplitude, phase and speed in degrees. */
const TERMS: [number, number, number][] = [
  [485, 324.96, 1934.136], [203, 337.23, 32964.467], [199, 342.08, 20.186], [182, 27.85, 445267.112],
  [156, 73.14, 45036.886], [136, 171.52, 22518.443], [77, 222.54, 65928.934], [74, 296.72, 3034.906],
  [70, 243.58, 9037.513], [58, 119.81, 33718.147], [52, 297.17, 150.678], [50, 21.02, 2281.23],
  [45, 247.54, 29929.562], [44, 325.15, 31555.956], [29, 60.93, 4443.417], [18, 155.12, 67555.328],
  [17, 288.79, 4562.452], [16, 198.04, 62894.029], [14, 199.76, 31436.921], [12, 95.39, 14577.848],
  [12, 287.11, 31931.756], [12, 320.81, 34777.259], [9, 227.73, 1222.114], [8, 15.45, 16859.074],
];
const rad = (deg: number) => (deg * Math.PI) / 180;

/** The four season starts of a year as epoch milliseconds: spring, summer, fall, winter. */
export function seasonStarts(year: number): [number, number, number, number] {
  const y = (year - 2000) / 1000;
  return MEAN.map(([a, b, c, d, e]) => {
    const jde0 = a + b * y + c * y ** 2 + d * y ** 3 + e * y ** 4;
    const t = (jde0 - 2451545) / 36525, w = rad(35999.373 * t - 2.47);
    const dl = 1 + 0.0334 * Math.cos(w) + 0.0007 * Math.cos(2 * w);
    const s = TERMS.reduce((sum, [amp, ph, sp]) => sum + amp * Math.cos(rad(ph + sp * t)), 0);
    // Terrestrial time runs about a minute ahead of UTC; at a day's resolution that is nothing.
    return Math.round((jde0 + (0.00001 * s) / dl - 2440587.5) * 86400000);
  }) as [number, number, number, number];
}

const ORDER: Season[] = ["spring", "summer", "fall", "winter"];
export type SeasonSpan = { season: Season; /** First day, YYYY-MM-DD. */ from: string; /** First day of the next season. */ to: string };

/**
 * Seasons covering the given years, by local calendar day: a season starts on the day its equinox or solstice falls,
 * as `day` turns the instant into a date string where the garden is.
 */
export function seasonSpans(firstYear: number, lastYear: number, day: (ms: number) => string): SeasonSpan[] {
  const starts: { season: Season; from: string }[] = [];
  for (let y = firstYear - 1; y <= lastYear + 1; y++) seasonStarts(y).forEach((ms, i) => starts.push({ season: ORDER[i], from: day(ms) }));
  return starts.slice(0, -1).map((s, i) => ({ ...s, to: starts[i + 1].from }));
}

/** The span a date falls in. */
export const seasonOn = (spans: SeasonSpan[], date: string) => spans.find((s) => s.from <= date && date < s.to) ?? null;
