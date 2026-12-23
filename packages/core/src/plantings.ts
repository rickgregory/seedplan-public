/**
 * Plantings: a patch of one plant inside a bed on the garden map, with when it goes in, comes out, and what has actually
 * happened. Dates are "YYYY-MM-DD"; patches are inches from the top-left of the box around the bed.
 */
import { z } from "zod";
import { addDays, diffDays } from "./dates";
import { bounds, type Box, type Shape } from "./garden";
import type { Harvest } from "./harvest";
import { daysToHarvest, type PlanWindow } from "./planner";
import type { ResolvedProfile } from "./schemas";

export const PLANT_METHODS = ["direct", "indoors", "transplant"] as const;
export type PlantMethod = (typeof PLANT_METHODS)[number];
export const METHOD_LABEL: Record<PlantMethod, string> = { direct: "Direct sow", indoors: "Start indoors, then plant out", transplant: "Plant a bought or ready start" };
export const PLANTING_STATUSES = ["planned", "started", "growing", "harvesting", "removed"] as const;
export type PlantingStatus = (typeof PLANTING_STATUSES)[number];
export const STATUS_LABEL: Record<PlantingStatus, string> = { planned: "Planned", started: "Started indoors", growing: "In the ground", harvesting: "Harvesting", removed: "Removed" };
export const PLANTING_NAME_MAX = 120;
/** Used for a clear-out date when a plant's harvest length isn't known. */
const ASSUMED_HARVEST_DAYS = 14;

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s;
const day = z.string().refine((s) => { try { return isDate(s); } catch { return false; } }, "Enter a date.");
const maybeDay = day.nullable().default(null);

export const PlantingInput = z.object({
  /** The bed shape it's in. */
  shapeId: z.string().min(1).max(40),
  /** The packet it comes from, if it's from the seed inventory. */
  seedId: z.number().int().nullable().default(null),
  /** Kept with the planting, so it still reads right if the packet is edited or deleted. */
  name: z.string().trim().min(1, "Say what's being planted.").max(PLANTING_NAME_MAX),
  cropId: z.string().max(120).nullable().default(null),
  patch: z.object({ x: z.number().finite(), y: z.number().finite(), w: z.number().finite().positive(), h: z.number().finite().positive() }),
  spacingIn: z.number().finite().positive("Spacing must be more than 0.").max(1200).nullable().default(null),
  method: z.enum(PLANT_METHODS),
  /** Planned indoor start. */
  startDate: maybeDay,
  /** Planned date into the ground: sown there, or planted out. */
  date: day,
  /** Planned clear-out; null when it stays (or nobody knows). */
  endDate: maybeDay,
  status: z.enum(PLANTING_STATUSES).default("planned"),
  startedOn: maybeDay,
  plantedOn: maybeDay,
  removedOn: maybeDay,
  notes: z.string().max(500).default(""),
}).superRefine((p, ctx) => {
  if (p.endDate && p.endDate < p.date) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "The clear-out date is before the planting date." });
  if (p.method === "indoors" && p.startDate && p.startDate > p.date) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "The indoor start is after the plant-out date." });
});
export type PlantingInput = z.infer<typeof PlantingInput>;
/** Picks are logged one at a time, not saved with the rest of the form, so an open editor can't overwrite them. */
export type Planting = PlantingInput & { id: number; gardenId: number; harvests: Harvest[] };

// ---- Fit ----

/** How many plants fit in a patch at a spacing, on a square grid; a patch narrower than the spacing holds one row. */
export function plantCount(patch: { w: number; h: number }, spacingIn: number | null | undefined): number | null {
  if (!spacingIn) return null;
  const along = (len: number) => Math.max(1, Math.floor(len / spacingIn + 1e-6));
  return along(patch.w) * along(patch.h);
}

function insideOutline(s: Shape, x: number, y: number): boolean {
  if (s.type !== "polygon") return s.type === "rect" || ((x - s.x - s.w / 2) / (s.w / 2)) ** 2 + ((y - s.y - s.h / 2) / (s.h / 2)) ** 2 <= 1;
  let inside = false;
  s.points.forEach((a, i) => {
    const b = s.points[(i + 1) % s.points.length];
    if (a.y > y !== b.y > y && x < a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x)) inside = !inside;
  });
  return inside;
}
/** Where a patch is on the canvas. */
export function patchBox(bed: Shape, patch: Box): Box {
  const b = bounds(bed);
  return { x: b.x + patch.x, y: b.y + patch.y, w: patch.w, h: patch.h };
}
/** The patch no longer sits in its bed (for instance after the bed was made smaller). */
export function patchOutside(bed: Shape, patch: Box): boolean {
  const b = bounds(bed), p = patchBox(bed, patch), slack = 0.5;
  if (patch.x < -slack || patch.y < -slack || patch.x + patch.w > b.w + slack || patch.y + patch.h > b.h + slack) return true;
  return !insideOutline(bed, p.x + p.w / 2, p.y + p.h / 2);
}

// ---- Dates ----

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const md = (iso: string) => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}, ${iso.slice(0, 4)}`;
const maxD = (a: string, b: string) => (a > b ? a : b);
const groundKind = (m: PlantMethod) => (m === "direct" ? "directSow" : "transplant") as "directSow" | "transplant";
const distance = (w: PlanWindow, d: string) => (d < w.start ? diffDays(w.start, d) : d > w.end ? diffDays(d, w.end) : 0);
const nearest = (ws: PlanWindow[], d: string) => ws.reduce<PlanWindow | undefined>((best, w) => (!best || distance(w, d) < distance(best, d) ? w : best), undefined);
const weeks = (p: ResolvedProfile | null) => (p?.weeksIndoors ? (p.weeksIndoors.min + p.weeksIndoors.max) / 2 : 4);

/** The planned date to suggest: the start of the first window that can still be used, or today. */
export function suggestDate(profile: ResolvedProfile | null, windows: PlanWindow[], method: PlantMethod, today: string): string {
  const w = windows.find((x) => x.kind === groundKind(method) && x.state !== "closed");
  const date = w ? maxD(w.start, today) : today;
  // Seed raised indoors needs its weeks there first.
  return method === "indoors" ? maxD(date, addDays(today, (profile?.weeksIndoors?.min ?? 4) * 7)) : date;
}
export const suggestStart = (profile: ResolvedProfile | null, date: string, today: string) => {
  const start = addDays(date, -Math.round(weeks(profile) * 7));
  return start < today && date >= today ? today : start;
};
/** When a planting put in on `date` should be finished: maturity plus how long it keeps producing, cut short by its season. */
export function suggestEnd(profile: ResolvedProfile | null, windows: PlanWindow[], method: PlantMethod, date: string): { date: string; how: string } | null {
  if (!profile) return null;
  const kind = groundKind(method), w = nearest(windows.filter((x) => x.kind === kind), date);
  const maturity = daysToHarvest(profile, kind, w?.season ?? "summer");
  const length = profile.harvestDays ? Math.round((profile.harvestDays.min + profile.harvestDays.max) / 2) : null;
  let end = addDays(date, maturity + (length ?? ASSUMED_HARVEST_DAYS));
  const how = `${maturity} days to maturity + ${length === null ? `${ASSUMED_HARVEST_DAYS} days of harvest (assumed: the harvest length isn't known)` : `${length} days of harvest`}`;
  const season = w && distance(w, date) === 0 ? windows.find((x) => x.kind === "harvest" && x.season === w.season && x.year === w.year && x.slot === w.slot) : undefined;
  if (season && season.end < end && season.end >= addDays(date, maturity)) return { date: season.end, how: `${how}, cut short when the season ends` };
  return { date: end, how };
}

export type DateWarning = { text: string; reasons: string[] };
/** Where the chosen dates fall outside this plant's planting windows. Years the planner doesn't cover aren't judged. */
export function checkDates(windows: PlanWindow[], method: PlantMethod, date: string, startDate: string | null, today: string): DateWarning[] {
  if (!windows.length || +date.slice(0, 4) > +today.slice(0, 4) + 1 || date.slice(0, 4) < today.slice(0, 4)) return [];
  const out: DateWarning[] = [];
  const check = (kind: PlanWindow["kind"], d: string, what: string, never: string) => {
    const ws = windows.filter((w) => w.kind === kind);
    if (!ws.length) { out.push({ text: never, reasons: [] }); return; }
    // For a date still to come, a window that has already closed is no help.
    const w = nearest(d < today ? ws : ws.filter((x) => x.end >= today), d) ?? nearest(ws, d)!;
    if (distance(w, d) > 0) out.push({ text: `${md(d)} is outside the ${what} window. The nearest is ${md(w.start)} to ${md(w.end)}.`, reasons: w.reasons });
  };
  if (method === "direct") check("directSow", date, "direct-sow", "This plant has no direct-sow window.");
  else check("transplant", date, "planting-out", "This plant has no planting-out window.");
  if (method === "indoors" && startDate && startDate.slice(0, 4) >= today.slice(0, 4)) check("startIndoors", startDate, "indoor-start", "This plant has no indoor-start window.");
  return out;
}

// ---- What happens next ----

export type PlantingAction = "start" | "sow" | "plant" | "clear";
export const ACTION_LABEL: Record<PlantingAction, { verb: string; done: string }> = {
  start: { verb: "Start indoors", done: "Mark started" },
  sow: { verb: "Direct sow", done: "Mark sown" },
  plant: { verb: "Plant out", done: "Mark planted" },
  clear: { verb: "Clear out", done: "Mark removed" },
};
export function nextStep(p: PlantingInput): { action: PlantingAction; due: string } | null {
  if (p.status === "planned") return p.method === "indoors" ? { action: "start", due: p.startDate ?? p.date } : { action: p.method === "direct" ? "sow" : "plant", due: p.date };
  if (p.status === "started") return { action: "plant", due: p.date };
  if (p.status !== "removed" && p.endDate) return { action: "clear", due: p.endDate };
  return null;
}
/** The planting after its next step happened on `on`. */
export function advance<T extends PlantingInput>(p: T, on: string): T {
  const step = nextStep(p);
  if (!step) return p;
  if (step.action === "start") return { ...p, status: "started", startedOn: on };
  if (step.action === "clear") return { ...p, status: "removed", removedOn: on };
  return { ...p, status: "growing", plantedOn: on };
}
/** Seed leaves the packet when it's sown: indoors, or straight into the ground. */
export const usesSeed = (a: PlantingAction) => a === "start" || a === "sow";

// ---- Time and space ----

/** When the patch is taken: from going in until cleared (`to` null: it stays). */
export function occupancy(p: PlantingInput, today: string): { from: string; to: string | null } {
  const from = p.plantedOn ?? p.date;
  if (p.status === "removed") return { from, to: p.removedOn ?? p.endDate ?? from };
  if (!p.endDate) return { from, to: null };
  const there = p.status === "growing" || p.status === "harvesting";
  // Still growing past its date: it hasn't gone anywhere.
  return { from, to: there && p.endDate < today ? today : p.endDate };
}
export function inGroundOn(p: PlantingInput, on: string, today: string): boolean {
  const o = occupancy(p, today);
  return o.from <= on && (o.to === null || on <= o.to);
}
/** On that date, is this something that did happen, or still a plan? */
export const happened = (p: PlantingInput, on: string, today: string) => on <= today && (p.status === "growing" || p.status === "harvesting" || p.status === "removed");

const spaceOverlaps = (a: Box, b: Box) => a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;
/** One clearing the day the next goes in is fine. */
export function timeOverlaps(a: PlantingInput, b: PlantingInput, today: string) {
  const x = occupancy(a, today), y = occupancy(b, today);
  return (y.to === null || x.from < y.to) && (x.to === null || y.from < x.to);
}
/** The other plantings that want the same ground at the same time as this one. */
export function clashes<T extends PlantingInput & { id?: number }>(p: PlantingInput & { id?: number }, all: T[], today: string): T[] {
  if (p.status === "removed") return [];
  return all.filter((o) => o.id !== p.id && o.shapeId === p.shapeId && o.status !== "removed" && spaceOverlaps(p.patch, o.patch) && timeOverlaps(p, o, today));
}

// ---- To do ----

export type GardenTask = {
  plantingId: number; gardenId: number; shapeId: string; bed: string; name: string; seedId: number | null;
  action: PlantingAction; due: string;
  /** Plants that fit the patch, and what's left in the packet; null when unknown. */
  count: number | null; seedsLeft: number | null;
};
/** Everything overdue or due by `until`, for plantings whose bed is still on a map. */
export function gardenTasks(plantings: Planting[], beds: ReadonlyMap<string, string>, seedsLeft: ReadonlyMap<number, number | null>, until: string): GardenTask[] {
  return plantings.flatMap((p): GardenTask[] => {
    const step = nextStep(p), bed = beds.get(`${p.gardenId}:${p.shapeId}`);
    if (!step || bed === undefined || step.due > until) return [];
    return [{ plantingId: p.id, gardenId: p.gardenId, shapeId: p.shapeId, bed, name: p.name, seedId: p.seedId, ...step,
      count: plantCount(p.patch, p.spacingIn), seedsLeft: p.seedId === null ? null : seedsLeft.get(p.seedId) ?? null }];
  }).sort((a, b) => a.due.localeCompare(b.due) || a.bed.localeCompare(b.bed) || a.name.localeCompare(b.name));
}
/** Planned (not yet done) dates per seed, to mark on the planting calendar. */
export type GardenMark = { seedId: number; kind: "startIndoors" | "directSow" | "transplant"; date: string; bed: string };
export function gardenMarks(plantings: Planting[], beds: ReadonlyMap<string, string>): GardenMark[] {
  return plantings.flatMap((p): GardenMark[] => {
    const bed = beds.get(`${p.gardenId}:${p.shapeId}`), seedId = p.seedId;
    if (bed === undefined || seedId === null || (p.status !== "planned" && p.status !== "started")) return [];
    const ground: GardenMark = { seedId, kind: groundKind(p.method), date: p.date, bed };
    return p.status === "planned" && p.method === "indoors" && p.startDate ? [{ seedId, kind: "startIndoors", date: p.startDate, bed }, ground] : [ground];
  });
}
