import { addDays } from "./dates";
import type { PlanWindow } from "./planner";

/** The last dates that still work for one season's crop. Taken from the planning windows, so it follows your climate. */
export type PlantBy = {
  season: PlanWindow["season"];
  year: number;
  /** Latest outdoor planting date of any method: the "plant by" date. */
  date: string;
  sowBy?: string;
  transplantBy?: string;
  /** First outdoor date for each method: the start of the season's earliest window that hasn't closed. */
  sowFrom?: string;
  transplantFrom?: string;
  /** Seed-starting window; `by` is the plant-by date minus the minimum weeks indoors. */
  indoors?: { from: string; by: string; passed: boolean };
};

/** First outdoor planting of the season, by either method. */
export const firstPlanting = (p: PlantBy): string | undefined => [p.sowFrom, p.transplantFrom].filter((d): d is string => !!d).sort()[0];

/** One entry per season and year that can still be planted, soonest first. */
export function plantByDates(windows: PlanWindow[]): PlantBy[] {
  const groups = new Map<string, PlanWindow[]>();
  for (const w of windows) if (w.kind !== "harvest") {
    const key = `${w.season}|${w.year}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(w);
  }
  const out: PlantBy[] = [];
  for (const ws of groups.values()) {
    // A season can hold more than one window of a kind (fall-harvest and overwintered plantings): the latest end counts.
    const open = (kind: PlanWindow["kind"]) => ws.filter((w) => w.kind === kind && w.state !== "closed").map((w) => w.end).sort().pop();
    const sowBy = open("directSow"), transplantBy = open("transplant");
    const first = (kind: PlanWindow["kind"]) => ws.filter((w) => w.kind === kind && w.state !== "closed").map((w) => w.start).sort()[0];
    const sowFrom = sowBy && first("directSow"), transplantFrom = transplantBy && first("transplant");
    const date = [sowBy, transplantBy].filter((d): d is string => !!d).sort().pop();
    if (!date) continue;
    const starts = ws.filter((w) => w.kind === "startIndoors");
    const from = starts.map((w) => w.start).sort()[0], last = starts.sort((a, b) => (a.end < b.end ? -1 : 1)).pop();
    out.push({
      season: ws[0].season, year: ws[0].year, date, sowBy, transplantBy,
      ...(sowFrom ? { sowFrom } : {}), ...(transplantFrom ? { transplantFrom } : {}),
      ...(last && transplantBy ? { indoors: { from, by: last.end, passed: last.state === "closed" } } : {}),
    });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export const PLANT_BY_ALERT_DAYS = 21;
export type PlantByAlert = { kind: "startSeeds" | "plant"; due: string };

/** The deadline that is close enough to warn about: starting seeds first, otherwise the planting itself. */
export function plantByAlert(p: PlantBy, today: string, days = PLANT_BY_ALERT_DAYS): PlantByAlert | null {
  const horizon = addDays(today, days);
  if (p.indoors && !p.indoors.passed && p.indoors.by <= horizon) return { kind: "startSeeds", due: p.indoors.by };
  const due = [p.sowBy, p.transplantBy].filter((d): d is string => !!d && d >= today && d <= horizon).sort()[0];
  return due ? { kind: "plant", due } : null;
}

/** The next date that needs action: starting seeds if that's still ahead, else the plant-by date. */
export const nextDeadline = (p: PlantBy) => (p.indoors && !p.indoors.passed ? p.indoors.by : p.date);
