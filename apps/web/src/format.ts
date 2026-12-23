// How the app writes dates and times, in one place.
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A calendar date ("2027-04-09") as "Apr 9". */
export const md = (iso: string) => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}`;
/** A moment in the viewer's own time zone, as "Nov 29, 2:14 PM". */
export const dateTime = (ms: number) => new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** Today where the viewer is, as "2027-04-09". */
export function localToday(): string { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
/** A calendar date with its year, as "Apr 9, 2027". */
export const mdy = (iso: string) => `${md(iso)}, ${iso.slice(0, 4)}`;
