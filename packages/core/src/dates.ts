/** Dates are plain "YYYY-MM-DD" strings; arithmetic is done in UTC so DST/timezones never shift a day. */
const MD = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const START = (() => { let c = 0; return MD.map((d) => { const s = c; c += d; return s; }); })();

export const toUtc = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
export const fromUtc = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => fromUtc(toUtc(d) + n * 86400000);
/** Calendar-month arithmetic on "YYYY-MM-DD"; the day is clamped to the target month's length (Jan 31 + 1 month = Feb 28). */
export function addMonths(d: string, n: number): string {
  const total = +d.slice(0, 4) * 12 + (+d.slice(5, 7) - 1) + n, y = Math.floor(total / 12), m = total % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(Math.min(+d.slice(8, 10), last)).padStart(2, "0")}`;
}
export const diffDays = (a: string, b: string) => Math.round((toUtc(a) - toUtc(b)) / 86400000);

/** 0..364 index in a non-leap calendar; Feb 29 folds into Feb 28. */
export function dayIndex(d: string): number {
  const m = +d.slice(5, 7) - 1, day = Math.min(+d.slice(8, 10), MD[m]);
  return START[m] + day - 1;
}
/** Inverse of dayIndex, rendered in the given year (non-leap safe). */
export function dateFromIndex(year: number, idx: number): string {
  let m = 11;
  while (START[m] > idx) m--;
  return `${year}-${String(m + 1).padStart(2, "0")}-${String(idx - START[m] + 1).padStart(2, "0")}`;
}
export const circDist = (a: number, b: number) => { const d = Math.abs(a - b); return Math.min(d, 365 - d); };

/**
 * Hours the sun is above `horizonDeg` at a latitude, via the solar declination approximation.
 * The default is sunrise to sunset; −6 gives morning to evening civil twilight.
 */
export function daylightHours(latDeg: number, date: string, horizonDeg = -0.833): number {
  const doy = diffDays(date, `${date.slice(0, 4)}-01-01`) + 1;
  const decl = 0.409 * Math.sin(((2 * Math.PI) / 365) * (doy - 81));
  const lat = (latDeg * Math.PI) / 180, h0 = (horizonDeg * Math.PI) / 180;
  const c = (Math.sin(h0) - Math.sin(lat) * Math.sin(decl)) / (Math.cos(lat) * Math.cos(decl));
  return (24 / Math.PI) * Math.acos(Math.max(-1, Math.min(1, c)));
}
