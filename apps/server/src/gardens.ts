import { GardenDoc, GardenInput, allShapes, type Garden, type GardenNode, type GardenSummary } from "@seedplan/core";
import { z } from "zod";
import type { Db } from "./db";

/** A save that started from an older revision than the stored one: accepting it would undo someone's work. */
export class StaleGarden extends Error {}
export class UnknownGarden extends Error { constructor() { super("That canvas no longer exists."); } }

type Row = { id: number; name: string; width_in: number; height_in: number; revision: number; nodes: string };
const summary = (r: Omit<Row, "nodes">): GardenSummary => ({ id: r.id, name: r.name, widthIn: r.width_in, heightIn: r.height_in, revision: r.revision });
const full = (r: Row): Garden => ({ ...summary(r), nodes: JSON.parse(r.nodes) as GardenNode[] });

export const listGardens = (db: Db): GardenSummary[] =>
  (db.prepare("SELECT id, name, width_in, height_in, revision FROM gardens ORDER BY id").all() as Omit<Row, "nodes">[]).map(summary);
export const allGardens = (db: Db): Garden[] => (db.prepare("SELECT * FROM gardens ORDER BY id").all() as Row[]).map(full);

export function getGarden(db: Db, id: number): Garden {
  const r = db.prepare("SELECT * FROM gardens WHERE id = ?").get(id) as Row | undefined;
  if (!r) throw new UnknownGarden();
  return full(r);
}

const parse = <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, body: unknown): T => {
  const r = schema.safeParse(body);
  if (!r.success) throw new Error(r.error.issues[0]?.message ?? "Invalid canvas.");
  return r.data;
};

function nameFree(db: Db, name: string, id: number | null) {
  if (listGardens(db).some((g) => g.id !== id && g.name.toLowerCase() === name.toLowerCase())) throw new Error(`There's already a canvas called ${name}.`);
}

/** Shapes are found by id (selection, and later plantings), so each id may appear only once. */
function uniqueIds(nodes: GardenNode[]) {
  const seen = new Set<string>();
  const walk = (list: GardenNode[]) => list.forEach((n) => {
    if (seen.has(n.id)) throw new Error("Two objects share an id.");
    seen.add(n.id);
    if (n.type === "group") walk(n.children);
  });
  walk(nodes);
  const beds = allShapes(nodes).flatMap((s) => (s.bedId ? [s.bedId] : []));
  const twice = beds.find((b, i) => beds.indexOf(b) !== i);
  if (twice) throw new Error(`Two shapes (${allShapes(nodes).filter((s) => s.bedId === twice).map((s) => s.name || s.kind).join(", ")}) draw the same bed.`);
}

export function createGarden(db: Db, body: unknown): Garden {
  const g = parse(GardenInput, body);
  nameFree(db, g.name, null);
  const r = db.prepare("INSERT INTO gardens (name, width_in, height_in, revision, nodes) VALUES (?, ?, ?, 1, '[]')").run(g.name, g.widthIn, g.heightIn);
  return getGarden(db, Number(r.lastInsertRowid));
}

/** Leaves a shape's link to a sensor bed off: a sensor bed is drawn by one shape, which stays on the original canvas. */
function unlinked(nodes: GardenNode[]): GardenNode[] {
  return nodes.map((n) => {
    if (n.type === "group") return { ...n, children: unlinked(n.children) };
    if (!("bedId" in n)) return n;
    const { bedId: _gone, ...rest } = n;
    void _gone;
    return rest as GardenNode;
  });
}

/** A new canvas with the same size and drawing as canvas `id` (beds included), under a new name. Plantings stay behind. */
export function duplicateGarden(db: Db, id: number, body: unknown): Garden {
  const src = getGarden(db, id);
  const { name } = parse(GardenInput.pick({ name: true }), body);
  nameFree(db, name, null);
  const r = db.prepare("INSERT INTO gardens (name, width_in, height_in, revision, nodes) VALUES (?, ?, ?, 1, ?)").run(name, src.widthIn, src.heightIn, JSON.stringify(unlinked(src.nodes)));
  return getGarden(db, Number(r.lastInsertRowid));
}

export function saveGarden(db: Db, id: number, body: unknown): Garden {
  const current = getGarden(db, id);
  const g = parse(GardenDoc.extend({ revision: z.number().int() }), body);
  if (g.revision !== current.revision) throw new StaleGarden("This canvas was changed somewhere else (another tab or device).");
  nameFree(db, g.name, id);
  uniqueIds(g.nodes);
  db.prepare("UPDATE gardens SET name = ?, width_in = ?, height_in = ?, revision = ?, nodes = ? WHERE id = ?")
    .run(g.name, g.widthIn, g.heightIn, current.revision + 1, JSON.stringify(g.nodes), id);
  return getGarden(db, id);
}

export function deleteGarden(db: Db, id: number) {
  db.prepare("DELETE FROM gardens WHERE id = ?").run(id);
}
