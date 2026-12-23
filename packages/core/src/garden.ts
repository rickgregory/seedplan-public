/**
 * Garden canvases: shapes and groups of shapes, with the geometry that edits them. All lengths are inches, measured from the
 * canvas's top-left corner. Shared by the server and the web app; no DOM.
 */
import { z } from "zod";
import { LightNeed } from "./schemas";

export const SHAPE_KINDS = ["area", "bed", "house", "path", "patio", "tree", "other"] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];
export const SHAPE_KIND_LABEL: Record<ShapeKind, string> = { area: "Area", bed: "Bed", house: "House or building", path: "Path", patio: "Patio or deck", tree: "Tree or shrub", other: "Other" };

export const GARDEN_NAME_MAX = 60;
export const SHAPE_NAME_MAX = 40;
/** Smallest and largest canvas side: 1 ft to 2,000 ft. */
export const CANVAS_MIN_IN = 12;
export const CANVAS_MAX_IN = 24_000;
export const MAX_POINTS = 400;
export const MIN_SIDE_IN = 1;

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };

const coord = z.number().finite().min(-10 * CANVAS_MAX_IN).max(10 * CANVAS_MAX_IN);
const side = z.number().finite().positive().max(10 * CANVAS_MAX_IN);
const PointSchema = z.object({ x: coord, y: coord });
const common = {
  id: z.string().min(1).max(40),
  name: z.string().max(SHAPE_NAME_MAX).default(""),
};
/** Drip tubing laid in a bed: emitters every `emitterIn` along each line, lines `lineIn` apart, each giving `gph` US gallons an hour. */
export const DripLayout = z.object({ emitterIn: z.number().positive().max(120), lineIn: z.number().positive().max(120), gph: z.number().positive().max(20) });
export type DripLayout = z.infer<typeof DripLayout>;
const shapeCommon = {
  ...common,
  kind: z.enum(SHAPE_KINDS),
  /** For a bed: the named bed (the one soil sensors are assigned to) that this shape draws. */
  bedId: z.string().max(60).optional(),
  /** For a bed: how much sun it gets, if you've said. */
  sun: LightNeed.optional(),
  /** For a bed: its drip layout, if you've given one. */
  drip: DripLayout.optional(),
  /** The shape class it belongs to, which sets its colours. One that no longer exists is ignored. */
  classId: z.string().max(40).optional(),
};
const BoxShapeSchema = z.object({ ...shapeCommon, type: z.enum(["rect", "ellipse"]), x: coord, y: coord, w: side, h: side });
const PolygonSchema = z.object({ ...shapeCommon, type: z.literal("polygon"), points: z.array(PointSchema).min(3).max(MAX_POINTS), /** Drawn as a curve through the points. */ smooth: z.boolean().default(false) });

export type BoxShape = z.infer<typeof BoxShapeSchema>;
export type PolygonShape = z.infer<typeof PolygonSchema>;
export type Shape = BoxShape | PolygonShape;
export type Group = { id: string; name: string; type: "group"; children: GardenNode[] };
export type GardenNode = Shape | Group;

export const GardenNodeSchema: z.ZodType<GardenNode, z.ZodTypeDef, unknown> = z.lazy(() =>
  z.union([BoxShapeSchema, PolygonSchema, z.object({ ...common, type: z.literal("group"), children: z.array(GardenNodeSchema).min(1) })]));

const canvasSide = z.number().finite().min(CANVAS_MIN_IN, "The canvas must be at least 1 ft on each side.").max(CANVAS_MAX_IN, "The canvas can be at most 2,000 ft on each side.");
export const GardenInput = z.object({
  name: z.string().trim().min(1, "Give the canvas a name.").max(GARDEN_NAME_MAX, `Keep the name to ${GARDEN_NAME_MAX} characters.`),
  widthIn: canvasSide,
  heightIn: canvasSide,
});
export type GardenInput = z.infer<typeof GardenInput>;
export const GardenDoc = GardenInput.extend({ nodes: z.array(GardenNodeSchema).max(2000) });
export type GardenDoc = z.infer<typeof GardenDoc>;
export type Garden = GardenDoc & { id: number; /** Goes up with every save; a save must name the one it started from. */ revision: number };
export type GardenSummary = Omit<Garden, "nodes">;

export const isGroup = (n: GardenNode): n is Group => n.type === "group";

// ---- Boxes ----

export function boxOfPoints(points: Point[]): Box {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
const corners = (b: Box): Point[] => [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y + b.h }];

/** The box around a node. For a smoothed polygon this is the box around its points. */
export function bounds(n: GardenNode): Box {
  if (n.type === "group") return boundsOfAll(n.children)!;
  if (n.type === "polygon") return boxOfPoints(n.points);
  return { x: n.x, y: n.y, w: n.w, h: n.h };
}
export const boundsOfAll = (nodes: GardenNode[]): Box | null => (nodes.length ? boxOfPoints(nodes.flatMap((n) => corners(bounds(n)))) : null);
export const boxContains = (outer: Box, inner: Box) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

const round = (v: number) => Math.round(v * 100) / 100;

/** The node as it looks after the box `from` is stretched and moved onto `to`. */
export function transform<T extends GardenNode>(n: T, from: Box, to: Box): T {
  const sx = from.w ? to.w / from.w : 1, sy = from.h ? to.h / from.h : 1;
  const map = (p: Point): Point => ({ x: round(to.x + (p.x - from.x) * sx), y: round(to.y + (p.y - from.y) * sy) });
  const node = n as GardenNode;
  if (node.type === "group") return { ...node, children: node.children.map((c) => transform(c, from, to)) } as T;
  if (node.type === "polygon") return { ...node, points: node.points.map(map) } as T;
  return { ...node, ...map(node), w: Math.max(MIN_SIDE_IN, round(node.w * sx)), h: Math.max(MIN_SIDE_IN, round(node.h * sy)) } as T;
}
export function translate<T extends GardenNode>(n: T, dx: number, dy: number): T {
  const b = bounds(n);
  return transform(n, b, { ...b, x: b.x + dx, y: b.y + dy });
}
/** Resize and/or move one node so that its box becomes `to`. A flat side stays flat. */
export const setBounds = <T extends GardenNode>(n: T, to: Box): T => transform(n, bounds(n), to);

/** How far a box can move by (dx, dy) without leaving the canvas. A box that's already outside may only come back. */
export function clampMove(b: Box, dx: number, dy: number, canvas: { widthIn: number; heightIn: number }): Point {
  const clamp = (d: number, lo: number, hi: number) => Math.min(Math.max(d, Math.min(0, lo)), Math.max(0, hi));
  return { x: clamp(dx, -b.x, canvas.widthIn - b.x - b.w), y: clamp(dy, -b.y, canvas.heightIn - b.y - b.h) };
}

export const snap = (v: number, step: number) => (step > 0 ? Math.round(v / step) * step : round(v));
export const snapPoint = (p: Point, step: number): Point => ({ x: snap(p.x, step), y: snap(p.y, step) });

// ---- The tree ----

export function findNode(nodes: GardenNode[], id: string): GardenNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const inner = n.type === "group" ? findNode(n.children, id) : null;
    if (inner) return inner;
  }
  return null;
}
/** The ids from the top level down to `id` (inclusive), or null if it isn't there. */
export function pathTo(nodes: GardenNode[], id: string): string[] | null {
  for (const n of nodes) {
    if (n.id === id) return [id];
    const inner = n.type === "group" ? pathTo(n.children, id) : null;
    if (inner) return [n.id, ...inner];
  }
  return null;
}
/** The nodes directly inside a group, or the top level for null. */
export function childrenOf(nodes: GardenNode[], groupId: string | null): GardenNode[] {
  if (groupId === null) return nodes;
  const g = findNode(nodes, groupId);
  return g && g.type === "group" ? g.children : [];
}
export const allShapes = (nodes: GardenNode[]): Shape[] => nodes.flatMap((n) => (n.type === "group" ? allShapes(n.children) : [n]));

export function mapNodes(nodes: GardenNode[], ids: ReadonlySet<string>, fn: (n: GardenNode) => GardenNode): GardenNode[] {
  return nodes.map((n) => (ids.has(n.id) ? fn(n) : n.type === "group" ? { ...n, children: mapNodes(n.children, ids, fn) } : n));
}
export const replaceNode = (nodes: GardenNode[], next: GardenNode) => mapNodes(nodes, new Set([next.id]), () => next);
/** Remove nodes wherever they are; a group left empty goes too. */
export function removeNodes(nodes: GardenNode[], ids: ReadonlySet<string>): GardenNode[] {
  return nodes.flatMap((n): GardenNode[] => {
    if (ids.has(n.id)) return [];
    if (n.type !== "group") return [n];
    const children = removeNodes(n.children, ids);
    return children.length ? [{ ...n, children }] : [];
  });
}
/** Run `fn` on the list that directly holds the nodes in `parent` (null: the top level). */
function inList(nodes: GardenNode[], parent: string | null, fn: (list: GardenNode[]) => GardenNode[]): GardenNode[] {
  if (parent === null) return fn(nodes);
  return mapNodes(nodes, new Set([parent]), (g) => (g.type === "group" ? { ...g, children: fn(g.children) } : g));
}
export function addNode(nodes: GardenNode[], node: GardenNode, parent: string | null = null): GardenNode[] {
  return inList(nodes, parent, (list) => [...list, node]);
}

/**
 * Add a newly drawn object in front of its neighbours, except that it goes behind any it surrounds: a yard drawn around
 * existing beds mustn't cover them.
 */
export function placeNode(nodes: GardenNode[], node: GardenNode, parent: string | null = null): GardenNode[] {
  const b = bounds(node);
  return inList(nodes, parent, (list) => {
    const at = list.findIndex((n) => boxContains(b, bounds(n)));
    return at < 0 ? [...list, node] : [...list.slice(0, at), node, ...list.slice(at)];
  });
}

/**
 * Put two or more neighbours (nodes in the same list) into a new group, which takes the place of the front-most of them.
 * Their order and coordinates are unchanged. Returns null if they can't be grouped.
 */
export function groupNodes(nodes: GardenNode[], ids: ReadonlySet<string>, parent: string | null, groupId: string, name: string): GardenNode[] | null {
  const members = childrenOf(nodes, parent).filter((n) => ids.has(n.id));
  if (members.length < 2 || members.length !== ids.size) return null;
  const front = members[members.length - 1].id;
  return inList(nodes, parent, (list) => list.flatMap((n): GardenNode[] => (n.id === front ? [{ id: groupId, name, type: "group", children: members }] : ids.has(n.id) ? [] : [n])));
}
/** Replace a group with its members, where it was. Returns the members' ids so they can stay selected. */
export function ungroupNode(nodes: GardenNode[], id: string): { nodes: GardenNode[]; members: string[] } | null {
  const path = pathTo(nodes, id), g = findNode(nodes, id);
  if (!path || !g || g.type !== "group") return null;
  const parent = path.length > 1 ? path[path.length - 2] : null;
  return { nodes: inList(nodes, parent, (list) => list.flatMap((n) => (n.id === id ? g.children : [n]))), members: g.children.map((c) => c.id) };
}
/** Move the chosen neighbours in front of, or behind, the others in their list. */
export function reorder(nodes: GardenNode[], ids: ReadonlySet<string>, parent: string | null, to: "front" | "back"): GardenNode[] {
  return inList(nodes, parent, (list) => {
    const chosen = list.filter((n) => ids.has(n.id)), rest = list.filter((n) => !ids.has(n.id));
    return to === "front" ? [...rest, ...chosen] : [...chosen, ...rest];
  });
}
/** A copy with fresh ids. A copied bed isn't linked: two shapes can't draw the same bed. */
export function copyNode(n: GardenNode, newId: () => string): GardenNode {
  if (n.type === "group") return { ...n, id: newId(), children: n.children.map((c) => copyNode(c, newId)) };
  const { bedId: _bedId, ...rest } = n;
  void _bedId;
  return { ...rest, id: newId() };
}

// ---- Points and outlines ----

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
/** Ramer–Douglas–Peucker: drop points that sit within `tolerance` of the line through the ones that are kept. */
export function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length < 3) return points;
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const todo: [number, number][] = [[0, points.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop()!;
    let far = -1, worst = tolerance;
    for (let i = a + 1; i < b; i++) {
      const d = distanceToSegment(points[i], points[a], points[b]);
      if (d > worst) { worst = d; far = i; }
    }
    if (far >= 0) { keep[far] = true; todo.push([a, far], [far, b]); }
  }
  return points.filter((_, i) => keep[i]);
}

export function polygonArea(points: Point[]): number {
  let sum = 0;
  points.forEach((p, i) => { const q = points[(i + 1) % points.length]; sum += p.x * q.y - q.x * p.y; });
  return Math.abs(sum) / 2;
}

/**
 * Turn a freehand stroke into a closed outline with few enough points to edit by hand. `tolerance` is how far the
 * outline may stray from the stroke. Returns null for a stroke too small or too straight to enclose anything.
 */
export function closeStroke(stroke: Point[], tolerance: number): Point[] | null {
  if (stroke.length < 3) return null;
  const start = stroke[0];
  // Split the ring at the point farthest from the start so both halves have distinct ends to simplify between.
  let far = 0;
  stroke.forEach((p, i) => { if (Math.hypot(p.x - start.x, p.y - start.y) > Math.hypot(stroke[far].x - start.x, stroke[far].y - start.y)) far = i; });
  let t = Math.max(tolerance, 0.01), out: Point[];
  do {
    const there = simplify(stroke.slice(0, far + 1), t), back = simplify([...stroke.slice(far), start], t);
    out = [...there, ...back.slice(1, -1)];
    // The hand rarely lifts exactly where it began: drop a last point that nearly repeats the first.
    while (out.length > 3 && Math.hypot(out[out.length - 1].x - start.x, out[out.length - 1].y - start.y) <= t * 2) out.pop();
    t *= 1.5;
  } while (out.length > 60);
  if (out.length < 3 || polygonArea(out) <= tolerance * tolerance * 4) return null;
  return out.map((p) => ({ x: round(p.x), y: round(p.y) }));
}

/** Bézier segments of a closed Catmull-Rom curve through the points. */
function curve(points: Point[]): { c1: Point; c2: Point; to: Point }[] {
  const n = points.length, at = (i: number) => points[((i % n) + n) % n];
  return points.map((_, i) => {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    return { c1: { x: b.x + (c.x - a.x) / 6, y: b.y + (c.y - a.y) / 6 }, c2: { x: c.x - (d.x - b.x) / 6, y: c.y - (d.y - b.y) / 6 }, to: c };
  });
}
/** SVG path data for a polygon, straight-sided or smoothed. */
export function polygonPath(points: Point[], smooth: boolean): string {
  const f = (p: Point) => `${round(p.x)} ${round(p.y)}`;
  if (!smooth) return `M ${points.map(f).join(" L ")} Z`;
  return `M ${f(points[0])} ${curve(points).map((s) => `C ${f(s.c1)}, ${f(s.c2)}, ${f(s.to)}`).join(" ")} Z`;
}

/** Area enclosed, in square inches. */
export function shapeArea(s: Shape): number {
  if (s.type !== "polygon") return s.type === "rect" ? s.w * s.h : (Math.PI * s.w * s.h) / 4;
  if (!s.smooth) return polygonArea(s.points);
  let from = s.points[0];
  const traced: Point[] = [];
  for (const { c1, c2, to } of curve(s.points)) {
    for (let k = 0; k < 12; k++) {
      const t = k / 12, u = 1 - t, w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      traced.push({ x: w[0] * from.x + w[1] * c1.x + w[2] * c2.x + w[3] * to.x, y: w[0] * from.y + w[1] * c1.y + w[2] * c2.y + w[3] * to.y });
    }
    from = to;
  }
  return polygonArea(traced);
}

/** A rectangle or ellipse as a polygon whose points can be edited one by one. */
export function toPolygon(s: Shape): PolygonShape {
  if (s.type === "polygon") return s;
  const { type, x, y, w, h, ...rest } = s;
  if (type === "rect") return { ...rest, type: "polygon", smooth: false, points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] };
  const points = Array.from({ length: 8 }, (_, i) => ({ x: round(x + (w / 2) * (1 + Math.cos((i * Math.PI) / 4))), y: round(y + (h / 2) * (1 + Math.sin((i * Math.PI) / 4))) }));
  return { ...rest, type: "polygon", smooth: true, points };
}

// ---- Feet and inches ----

/** 150 → `12′ 6″`. */
export function formatFeet(inches: number): string {
  const total = Math.round(Math.abs(inches) * 10) / 10, ft = Math.floor(total / 12), rest = Math.round((total - ft * 12) * 10) / 10;
  const text = ft && rest ? `${ft}′ ${rest}″` : ft ? `${ft}′` : `${rest}″`;
  return inches < 0 && total > 0 ? `−${text}` : text;
}
/**
 * Read a length typed as feet and/or inches: `12`, `12.5` (feet), `12'`, `6"`, `12' 6"`, `12 ft 6 in`, `12 6`.
 * Returns inches, or null if it isn't a length.
 */
export function parseFeet(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/[’′]/g, "'").replace(/[”″]|''/g, '"').replace(/−/g, "-").replace(/feet|foot|ft/g, "'").replace(/inches|inch|in/g, '"');
  const num = "(\\d+(?:\\.\\d*)?|\\.\\d+)";
  let m = t.match(new RegExp(`^(-)?\\s*${num}\\s*"$`));
  if (m) return (m[1] ? -1 : 1) * Number(m[2]);
  m = t.match(new RegExp(`^(-)?\\s*${num}(?:\\s*'\\s*|\\s+)${num}\\s*"?$`)) ?? t.match(new RegExp(`^(-)?\\s*${num}\\s*'?$`));
  if (!m) return null;
  return (m[1] ? -1 : 1) * round(Number(m[2]) * 12 + Number(m[3] ?? 0));
}
