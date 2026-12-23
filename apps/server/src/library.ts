import { CLASS_MAX, LIBRARY_MAX, LibraryInput, LibraryUpdate, ShapeClassInput, forLibrary, withClass, type GardenNode, type LibraryItem, type ShapeClass } from "@seedplan/core";
import type { Db } from "./db";

/** Shapes saved to the library from a canvas. Built-in ones live in @seedplan/core and aren't stored. */
type Row = { id: number; name: string; nodes: string };
const item = (r: Row): LibraryItem => ({ id: String(r.id), name: r.name, nodes: JSON.parse(r.nodes), builtIn: false });
export class UnknownLibraryItem extends Error { constructor() { super("That shape is no longer in the library."); } }

const parse = <T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: { message: string }[] } } }, body: unknown): T => {
  const r = schema.safeParse(body);
  if (!r.success) throw new Error(r.error.issues[0]?.message ?? "Invalid input.");
  return r.data;
};

export const listLibrary = (db: Db): LibraryItem[] => (db.prepare("SELECT * FROM shape_library ORDER BY name COLLATE NOCASE, id").all() as Row[]).map(item);

function nameFree(db: Db, name: string, id: string | null) {
  if (listLibrary(db).some((i) => i.id !== id && i.name.toLowerCase() === name.toLowerCase())) throw new Error(`There's already a shape called ${name} in the library.`);
}

/** The item's nodes with a class given to (or taken from) its shape. Only an item that is one shape can take one. */
function classed(db: Db, nodes: GardenNode[], classId: string | null | undefined): GardenNode[] {
  if (classId === undefined) return nodes;
  const [only] = nodes;
  if (nodes.length !== 1 || only.type === "group") {
    if (classId === null) return nodes;
    throw new Error("Only a single shape can be given a class. Set the class of each shape on the canvas instead.");
  }
  const c = classId === null ? null : listClasses(db).find((x) => x.id === classId);
  if (c === undefined) throw new Error("That class no longer exists.");
  return [withClass(only, c)];
}

export function addToLibrary(db: Db, body: unknown): LibraryItem[] {
  const { name, nodes, classId } = parse(LibraryInput, body);
  if (listLibrary(db).length >= LIBRARY_MAX) throw new Error(`The library holds at most ${LIBRARY_MAX} shapes. Delete one first.`);
  nameFree(db, name, null);
  let n = 0;
  const kept = classed(db, forLibrary(nodes, () => `l${++n}`), classId);
  db.prepare("INSERT INTO shape_library (name, nodes) VALUES (?, ?)").run(name, JSON.stringify(kept));
  return listLibrary(db);
}

export function saveLibraryItem(db: Db, id: number, body: unknown): LibraryItem[] {
  const now = listLibrary(db).find((i) => i.id === String(id));
  if (!now) throw new UnknownLibraryItem();
  const { name, classId } = parse(LibraryUpdate, body);
  nameFree(db, name, now.id);
  db.prepare("UPDATE shape_library SET name = ?, nodes = ? WHERE id = ?").run(name, JSON.stringify(classed(db, now.nodes, classId)), id);
  return listLibrary(db);
}

export function deleteFromLibrary(db: Db, id: number): LibraryItem[] {
  db.prepare("DELETE FROM shape_library WHERE id = ?").run(id);
  return listLibrary(db);
}

// ---- Shape classes ----

type ClassRow = { id: string; name: string; kind: ShapeClass["kind"]; fill: string; stroke: string };
export const listClasses = (db: Db): ShapeClass[] => db.prepare("SELECT id, name, kind, fill, stroke FROM shape_classes ORDER BY name COLLATE NOCASE").all() as ClassRow[];
export class UnknownClass extends Error { constructor() { super("That class no longer exists."); } }

function classNameFree(db: Db, name: string, id: string | null) {
  if (listClasses(db).some((c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase())) throw new Error(`There's already a class called ${name}.`);
}

export function addClass(db: Db, body: unknown): ShapeClass[] {
  const c = parse(ShapeClassInput, body);
  if (listClasses(db).length >= CLASS_MAX) throw new Error(`There can be at most ${CLASS_MAX} classes.`);
  classNameFree(db, c.name, null);
  const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  db.prepare("INSERT INTO shape_classes (id, name, kind, fill, stroke) VALUES (?, ?, ?, ?, ?)").run(id, c.name, c.kind, c.fill, c.stroke);
  return listClasses(db);
}

/**
 * Change a class. Its shapes take the new colours wherever they are. A changed kind applies to shapes placed from
 * now on and to saved library shapes; shapes already on a canvas keep theirs until the class is chosen for them again.
 */
export function saveClass(db: Db, id: string, body: unknown): ShapeClass[] {
  if (!listClasses(db).some((c) => c.id === id)) throw new UnknownClass();
  const c = parse(ShapeClassInput, body);
  classNameFree(db, c.name, id);
  db.prepare("UPDATE shape_classes SET name = ?, kind = ?, fill = ?, stroke = ? WHERE id = ?").run(c.name, c.kind, c.fill, c.stroke, id);
  for (const i of listLibrary(db)) {
    const [only] = i.nodes;
    if (i.nodes.length === 1 && only.type !== "group" && only.classId === id && only.kind !== c.kind)
      db.prepare("UPDATE shape_library SET nodes = ? WHERE id = ?").run(JSON.stringify([withClass(only, { ...c, id })]), Number(i.id));
  }
  return listClasses(db);
}

/** Delete a class. Its shapes keep their kind and go back to that kind's look. */
export function deleteClass(db: Db, id: string): ShapeClass[] {
  db.prepare("DELETE FROM shape_classes WHERE id = ?").run(id);
  return listClasses(db);
}
