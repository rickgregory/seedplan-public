/**
 * The shape library: ready-made objects (a 4′ × 8′ raised bed, a shed, a tree) and ones saved from a canvas, to stamp
 * onto any canvas at their real size. An item's nodes are stored with their box's top-left corner at (0, 0).
 */
import { z } from "zod";
import { GardenNodeSchema, SHAPE_KINDS, SHAPE_NAME_MAX, allShapes, boundsOfAll, snap, translate, type Box, type GardenNode, type Point, type Shape } from "./garden";

export const LIBRARY_MAX = 200;
/** Most shapes one library item may hold. */
export const LIBRARY_ITEM_SHAPES = 500;

/** A library item. Built-in ones have ids starting `builtin:`; saved ones are numbered by the server. */
export type LibraryItem = { id: string; name: string; nodes: GardenNode[]; builtIn: boolean };

const itemName = z.string().trim().min(1, "Give the shape a name.").max(SHAPE_NAME_MAX, `Keep the name to ${SHAPE_NAME_MAX} characters.`);
/** A class to give a library item that is one shape; null for none. */
const classChoice = z.string().max(40).nullable().optional();
export const LibraryInput = z.object({
  name: itemName,
  nodes: z.array(GardenNodeSchema).min(1, "Select something to save.").max(LIBRARY_ITEM_SHAPES),
  classId: classChoice,
});
export type LibraryInput = z.infer<typeof LibraryInput>;
/** Renaming a saved item, and setting the class of one that is a single shape. */
export const LibraryUpdate = z.object({ name: itemName, classId: classChoice });
export type LibraryUpdate = z.infer<typeof LibraryUpdate>;

// ---- Shape classes ----

/** A colour as #rrggbb. */
const colour = z.string().regex(/^#[0-9a-f]{6}$/i, "Use a colour like #c9a77c.").transform((c) => c.toLowerCase());
export const CLASS_MAX = 100;
/** A kind of thing in the garden, such as a raised bed, whose shapes all share a background and border. */
export const ShapeClassInput = z.object({
  name: z.string().trim().min(1, "Give the class a name.").max(SHAPE_NAME_MAX, `Keep the name to ${SHAPE_NAME_MAX} characters.`),
  kind: z.enum(SHAPE_KINDS),
  fill: colour,
  stroke: colour,
});
export type ShapeClassInput = z.input<typeof ShapeClassInput>;
export type ShapeClass = z.infer<typeof ShapeClassInput> & { id: string };

/** The classes a new database starts with; they can be changed or deleted like any other. */
export const DEFAULT_SHAPE_CLASSES: ShapeClass[] = [
  { id: "raised-bed", name: "Raised bed", kind: "bed", fill: "#d9bd93", stroke: "#7a5532" },
  { id: "in-ground-bed", name: "In-ground bed", kind: "bed", fill: "#c4a77f", stroke: "#5f664c" },
  { id: "container", name: "Container or pot", kind: "bed", fill: "#e6b994", stroke: "#9a5a33" },
  { id: "gravel-path", name: "Gravel path", kind: "path", fill: "#e2ddd0", stroke: "#8c8676" },
  { id: "lawn", name: "Lawn", kind: "area", fill: "#cfe2b4", stroke: "#7f9e5f" },
];

/**
 * A shape given a class, or none (null). The class sets its kind too, so a raised bed is always a bed; a shape that
 * stops being a bed loses its sensor-bed link and sun setting.
 */
export function withClass(s: Shape, c: ShapeClass | null): Shape {
  const { classId: _was, ...rest } = s;
  void _was;
  if (!c) return rest as Shape;
  if (c.kind === "bed") return { ...rest, kind: c.kind, classId: c.id } as Shape;
  const { bedId: _bed, sun: _sun, drip: _drip, ...plain } = rest;
  void _bed; void _sun; void _drip;
  return { ...plain, kind: c.kind, classId: c.id } as Shape;
}

/** A shape given a new kind; it leaves a class of another kind. */
export function withKind(s: Shape, kind: Shape["kind"], classes: ShapeClass[]): Shape {
  const c = s.classId ? classes.find((x) => x.id === s.classId) : undefined;
  const { classId: _was, ...rest } = s;
  void _was;
  const kept = (c && c.kind !== kind ? rest : s) as Shape;
  if (kind === "bed") return { ...kept, kind };
  const { bedId: _bed, ...plain } = kept;
  void _bed;
  return { ...plain, kind } as Shape;
}

/**
 * What a library keeps of objects taken from a canvas: the same shapes, moved so their box starts at (0, 0), with
 * fresh ids. Links to sensor beds and how much sun a bed gets belong to the place it was drawn, so they're left off.
 */
export function forLibrary(nodes: GardenNode[], newId: () => string): GardenNode[] {
  const box = boundsOfAll(nodes);
  if (!box) return [];
  const strip = (n: GardenNode): GardenNode => {
    if (n.type === "group") return { ...n, id: newId(), children: n.children.map(strip) };
    const { bedId: _bed, sun: _sun, ...rest } = n;
    void _bed; void _sun;
    return { ...rest, id: newId() } as Shape;
  };
  return nodes.map((n) => translate(strip(n), -box.x, -box.y));
}

export const itemSize = (item: { nodes: GardenNode[] }): Box => boundsOfAll(item.nodes) ?? { x: 0, y: 0, w: 0, h: 0 };
export const itemShapeCount = (item: { nodes: GardenNode[] }) => allShapes(item.nodes).length;

/**
 * How far to move an item so it sits centred on `at`, its corner on the snap grid, and inside the canvas where it fits.
 */
export function stampOffset(item: { nodes: GardenNode[] }, at: Point, step: number, canvas: { widthIn: number; heightIn: number }): Point {
  const b = itemSize(item);
  const fit = (v: number, size: number, room: number) => Math.min(Math.max(v, 0), Math.max(0, room - size));
  return { x: fit(snap(at.x - b.w / 2, step), b.w, canvas.widthIn) - b.x, y: fit(snap(at.y - b.h / 2, step), b.h, canvas.heightIn) - b.y };
}

/** A copy of the item to put on a canvas, centred on `at`: one object, with the item's objects grouped under its name if there are several. */
export function stampItem(item: LibraryItem, at: Point, step: number, canvas: { widthIn: number; heightIn: number }, newId: () => string): GardenNode {
  const off = stampOffset(item, at, step, canvas);
  const fresh = (n: GardenNode): GardenNode => (n.type === "group" ? { ...n, id: newId(), children: n.children.map(fresh) } : { ...n, id: newId() });
  const placed = item.nodes.map((n) => translate(fresh(n), off.x, off.y));
  const name = item.name.slice(0, SHAPE_NAME_MAX);
  // A group, made here or saved as one, is called what the library calls it; a single shape keeps its own name.
  if (placed.length > 1) return { id: newId(), name, type: "group", children: placed };
  return placed[0].type === "group" ? { ...placed[0], name } : placed[0];
}

// ---- Built in ----

const rect = (kind: Shape["kind"], x: number, y: number, w: number, h: number): Shape => ({ id: "", name: "", kind, type: "rect", x, y, w, h });
const round = (kind: Shape["kind"], w: number): Shape => ({ id: "", name: "", kind, type: "ellipse", x: 0, y: 0, w, h: w });
/** A raised bed: drawn in that class's colours while it exists. */
const raised = (s: Shape): Shape => ({ ...s, classId: "raised-bed" });

const builtIn = (slug: string, name: string, nodes: Shape[]): LibraryItem => ({
  id: `builtin:${slug}`, name, builtIn: true, nodes: nodes.map((n, i) => ({ ...n, id: `${slug}-${i}` })),
});

/** Common garden objects at standard sizes. */
export const BUILT_IN_SHAPES: LibraryItem[] = [
  builtIn("bed-4x8", "Raised bed 4′ × 8′", [raised(rect("bed", 0, 0, 48, 96))]),
  builtIn("bed-4x4", "Raised bed 4′ × 4′", [raised(rect("bed", 0, 0, 48, 48))]),
  builtIn("bed-3x6", "Raised bed 3′ × 6′", [raised(rect("bed", 0, 0, 36, 72))]),
  builtIn("bed-2x8", "Narrow bed 2′ × 8′", [raised(rect("bed", 0, 0, 24, 96))]),
  builtIn("bed-round-4", "Round bed 4′", [raised(round("bed", 48))]),
  builtIn("beds-pair", "Two 4′ × 8′ beds, 3′ path", [raised(rect("bed", 0, 0, 48, 96)), rect("path", 48, 0, 36, 96), raised(rect("bed", 84, 0, 48, 96))]),
  builtIn("path-3x10", "Path 3′ × 10′", [rect("path", 0, 0, 36, 120)]),
  builtIn("patio-10x12", "Patio 10′ × 12′", [rect("patio", 0, 0, 120, 144)]),
  builtIn("shed-8x10", "Shed 8′ × 10′", [rect("house", 0, 0, 96, 120)]),
  builtIn("compost-3x3", "Compost bin 3′ × 3′", [rect("other", 0, 0, 36, 36)]),
  builtIn("firepit-4", "Fire pit 4′", [round("other", 48)]),
  builtIn("shrub-4", "Shrub 4′", [round("tree", 48)]),
  builtIn("tree-15", "Tree, 15′ canopy", [round("tree", 180)]),
];
