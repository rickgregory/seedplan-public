import { Harvest, HARVESTS_MAX, PlantingInput, advance, canHarvest, allShapes, gardenMarks, gardenTasks, nextStep, usesSeed, addMonths, type GardenMark, type GardenTask, type Planting } from "@seedplan/core";
import { z } from "zod";
import { getBeds } from "./beds";
import * as D from "./db";
import { allGardens, getGarden } from "./gardens";
import { readInput } from "./input";

type Db = D.Db;
export class UnknownPlanting extends Error { constructor() { super("That planting no longer exists."); } }
/** The step asked for isn't the next one any more (pressed twice, or done on another device). */
export class StalePlanting extends Error {}

type Row = { id: number; garden_id: number; json: string };
/** Plantings saved before the harvest log have no `harvests`. */
const full = (r: Row): Planting => ({ harvests: [], ...(JSON.parse(r.json) as PlantingInput & { harvests?: Harvest[] }), id: r.id, gardenId: r.garden_id });

export const allPlantings = (db: Db): Planting[] => (db.prepare("SELECT * FROM plantings ORDER BY id").all() as Row[]).map(full);
export const listPlantings = (db: Db, gardenId: number): Planting[] =>
  (db.prepare("SELECT * FROM plantings WHERE garden_id = ? ORDER BY id").all(gardenId) as Row[]).map(full);
export function getPlanting(db: Db, id: number): Planting {
  const r = db.prepare("SELECT * FROM plantings WHERE id = ?").get(id) as Row | undefined;
  if (!r) throw new UnknownPlanting();
  return full(r);
}

function parse(body: unknown): PlantingInput {
  const r = PlantingInput.safeParse(body);
  if (!r.success) throw new Error(r.error.issues[0]?.message ?? "Invalid planting.");
  return r.data;
}

// The shape isn't checked against the canvas: a bed drawn a moment ago may not have been saved yet.
export function createPlanting(db: Db, gardenId: number, body: unknown): Planting {
  getGarden(db, gardenId);
  const r = db.prepare("INSERT INTO plantings (garden_id, json) VALUES (?, ?)").run(gardenId, JSON.stringify(parse(body)));
  return getPlanting(db, Number(r.lastInsertRowid));
}
export function savePlanting(db: Db, id: number, body: unknown): Planting {
  const { harvests } = getPlanting(db, id);
  db.prepare("UPDATE plantings SET json = ? WHERE id = ?").run(JSON.stringify({ ...parse(body), harvests }), id);
  return getPlanting(db, id);
}
function saveHarvests(db: Db, p: Planting, harvests: Harvest[], status = p.status): Planting {
  const { id, gardenId: _garden, ...input } = p;
  void _garden;
  db.prepare("UPDATE plantings SET json = ? WHERE id = ?").run(JSON.stringify({ ...input, status, harvests }), id);
  return getPlanting(db, id);
}
/** Log a pick. The first one marks the planting as harvesting. */
export function addHarvest(db: Db, id: number, body: unknown): Planting {
  const p = getPlanting(db, id), r = Harvest.safeParse(body);
  if (!r.success) throw new Error(r.error.issues[0]?.message ?? "Invalid harvest.");
  if (!canHarvest(p)) throw new Error("Mark it planted before logging a harvest.");
  if (p.plantedOn && r.data.date < p.plantedOn) throw new Error("That's before it went into the ground.");
  if (p.harvests.length >= HARVESTS_MAX) throw new Error(`A planting holds up to ${HARVESTS_MAX} picks.`);
  return saveHarvests(db, p, [...p.harvests, r.data].sort((a, b) => a.date.localeCompare(b.date)), p.status === "growing" ? "harvesting" : p.status);
}
/** Take back a pick, matched by what it says so a list changed elsewhere can't lose the wrong one. */
export function removeHarvest(db: Db, id: number, body: unknown): Planting {
  const p = getPlanting(db, id), h = readInput(Harvest, body);
  const at = p.harvests.findIndex((x) => x.date === h.date && x.amount === h.amount && x.unit === h.unit);
  if (at < 0) throw new StalePlanting("That pick is already gone. Reload to see the log as it is.");
  return saveHarvests(db, p, p.harvests.filter((_, i) => i !== at));
}
export const deletePlanting = (db: Db, id: number) => { db.prepare("DELETE FROM plantings WHERE id = ?").run(id); };
export const deleteGardenPlantings = (db: Db, gardenId: number) => { db.prepare("DELETE FROM plantings WHERE garden_id = ?").run(gardenId); };

const Step = z.object({ action: z.enum(["start", "sow", "plant", "clear"]), date: z.string(), /** Seeds to take out of the packet; only when asked. */ seeds: z.number().int().positive().max(1_000_000).optional() });

/** Record that the next step happened, and take seeds from the packet only if a number was given. */
export function advancePlanting(db: Db, id: number, body: unknown): Planting {
  const s = readInput(Step, body), p = getPlanting(db, id), next = nextStep(p);
  if (next?.action !== s.action) throw new StalePlanting("This planting has moved on already. Reload to see where it is.");
  const { id: _id, gardenId: _garden, ...input } = p;
  void _id; void _garden;
  const updated = parseDone(advance(input, s.date));
  let packet: ReturnType<typeof D.getSeedRow>;
  if (s.seeds !== undefined) {
    if (!usesSeed(s.action)) throw new Error("Seeds are only used when sowing.");
    packet = p.seedId === null ? undefined : D.getSeedRow(db, p.seedId);
    if (!packet || packet.remainingQuantity === null) throw new Error("This packet has no remaining count to take seeds from.");
  }
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE plantings SET json = ? WHERE id = ?").run(JSON.stringify(updated), id);
    if (packet) { const { id: seedId, ...seed } = packet; D.updateSeed(db, seedId, { ...seed, remainingQuantity: Math.max(0, seed.remainingQuantity! - s.seeds!) }); }
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return getPlanting(db, id);
}
/** What actually happened may not match the plan (planted after the planned clear-out, say): only the date itself is checked. */
function parseDone<T extends PlantingInput>(p: T): T {
  for (const d of [p.startedOn, p.plantedOn, p.removedOn]) if (d !== null) readInput(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date."), d);
  return p;
}

/** Every bed drawn on a map, by "garden:shape", with the name to show for it. */
export function mapBeds(db: Db): Map<string, string> {
  const names = new Map(getBeds(db).map((b) => [b.id, b.name]));
  const beds = new Map<string, string>();
  for (const g of allGardens(db)) for (const s of allShapes(g.nodes)) {
    if (s.kind === "bed") beds.set(`${g.id}:${s.id}`, (s.bedId && names.get(s.bedId)) || s.name || `Unnamed bed on ${g.name}`);
  }
  return beds;
}

/** The map's part of the Planting plan: what's due, and the planned dates to mark on the calendar. */
export function gardenPlan(db: Db, today: string): { tasks: GardenTask[]; marks: GardenMark[] } {
  const beds = mapBeds(db), plantings = allPlantings(db);
  const left = new Map(D.listSeedRows(db).map((s) => [s.id, s.remainingQuantity]));
  return { tasks: gardenTasks(plantings, beds, left, addMonths(today, 1)), marks: gardenMarks(plantings, beds) };
}
