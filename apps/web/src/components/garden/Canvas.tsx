import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import {
  MAX_POINTS, MIN_SIDE_IN, allShapes, boundsOfAll, boxContains, bounds, childrenOf, clampMove, closeStroke, findNode, formatFeet, mapNodes, pathTo, polygonPath, replaceNode, setBounds, snap, snapPoint, stampOffset, transform, translate,
} from "@seedplan/core";
import type { Box, GardenDoc, GardenNode, LibraryItem, Point, Shape, ShapeKind } from "@seedplan/core";
import type { Selection } from "./GardenPage";
import { classColours, newId, title, type BedNote, type Classes } from "./shared";

/** `stamp` places the library item chosen in the side panel. */
export type Tool = "select" | "rect" | "ellipse" | "polygon" | "freehand" | "pan" | "stamp";
export type CanvasHandle = { center: () => Point; focus: () => void };

type View = { x: number; y: number; scale: number };
/** The box with the edge or corner held by `h` taken to `at`, never thinner than the smallest side. */
function pull(b: Box, { hx, hy }: Handle, at: Point): Box {
  let l = b.x, t = b.y, r = b.x + b.w, bt = b.y + b.h;
  if (hx === 0) l = Math.min(at.x, r - MIN_SIDE_IN); else if (hx === 1) r = Math.max(at.x, l + MIN_SIDE_IN);
  if (hy === 0) t = Math.min(at.y, bt - MIN_SIDE_IN); else if (hy === 1) bt = Math.max(at.y, t + MIN_SIDE_IN);
  return { x: l, y: t, w: r - l, h: bt - t };
}
const cursorFor = (h: Handle) => (h.hx === 0.5 ? "ns-resize" : h.hy === 0.5 ? "ew-resize" : h.hx === h.hy ? "nwse-resize" : "nesw-resize");

/** What the pointer is doing. Edits are kept as what to do, and applied to the nodes as they are when it ends. */
type Drag =
  | { type: "pan"; from: Point; view: View }
  | { type: "move"; from: Point; box: Box; ids: string[]; dx: number; dy: number; clicked: string; /** The planting under the press: a click, rather than a drag, opens it. */ planting: number | null }
  | { type: "resize"; handle: Handle; box: Box; ids: string[]; to: Box }
  | { type: "vertex"; shape: string; index: number; at: Point; insert: boolean }
  | { type: "marquee"; from: Point; to: Point; keep: string[] }
  | { type: "draw"; from: Point; to: Point }
  | { type: "stroke"; points: Point[] }
  /** Placing a planting's patch; boxes are in canvas inches. */
  | { type: "patch"; mode: "draw" | "move"; from: Point; start: Box; to: Box }
  | { type: "patch"; mode: "resize"; handle: Handle; from: Point; start: Box; to: Box };
type Handle = { hx: 0 | 0.5 | 1; hy: 0 | 0.5 | 1 };
const HANDLES: Handle[] = ([0, 0.5, 1] as const).flatMap((hx) => ([0, 0.5, 1] as const).map((hy) => ({ hx, hy }))).filter((h) => !(h.hx === 0.5 && h.hy === 0.5));
const SLOP = 4, DOUBLE_MS = 400, MIN_SCALE = 0.02, MAX_SCALE = 40;

const boxOf = (a: Point, b: Point): Box => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

function apply(nodes: GardenNode[], d: Drag): GardenNode[] {
  if (d.type === "move") return d.dx || d.dy ? mapNodes(nodes, new Set(d.ids), (n) => translate(n, d.dx, d.dy)) : nodes;
  if (d.type === "resize") return mapNodes(nodes, new Set(d.ids), (n) => (d.ids.length === 1 ? setBounds(n, d.to) : transform(n, d.box, d.to)));
  if (d.type === "vertex") {
    const s = findNode(nodes, d.shape);
    if (!s || s.type !== "polygon") return nodes;
    const points = d.insert ? [...s.points.slice(0, d.index), d.at, ...s.points.slice(d.index)] : s.points.map((p, i) => (i === d.index ? d.at : p));
    return replaceNode(nodes, { ...s, points });
  }
  return nodes;
}

type Props = {
  doc: GardenDoc; tool: Tool; kind: ShapeKind; step: number; viewOnly: boolean; sel: Selection;
  onSel: (s: Selection) => void; onAdd: (n: GardenNode) => void; onNodes: (fn: (n: GardenNode[]) => GardenNode[]) => void; onReadout: (text: string) => void;
  bedName: (id: string) => string | undefined; bedNote: (id: string) => BedNote | undefined;
  /** Plantings in the ground on the day shown. Patches are relative to their bed. */
  patches: MapPatch[];
  /** The patch being placed: while set, the map is only for that. */
  placing: { shapeId: string; patch: Box; name: string } | null; onPatch: (patch: Box) => void;
  /** A planting on the map was clicked. */
  onOpenPlanting: (id: number) => void;
  /** The library item the stamp tool places, and a click with it: centre the item on that point. */
  stamp: LibraryItem | null; onStamp: (at: Point) => void;
  /** Shape classes, which colour their shapes. */
  classes: Classes;
};
export type MapPatch = { id: number; shapeId: string; patch: Box; name: string; actual: boolean };

export const Canvas = forwardRef<CanvasHandle, Props>(function Canvas({ doc, tool, kind, step, viewOnly, sel, onSel, onAdd, onNodes, onReadout, bedName, bedNote, patches, placing, onPatch, onOpenPlanting, stamp, onStamp, classes }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View | null>(null);
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setDrag = (d: Drag | null) => { dragRef.current = d; setDragState(d); };
  /** Corners of the polygon being clicked out, and where the pointer is. */
  const [corners, setCorners] = useState<Point[]>([]);
  const [hover, setHover] = useState<Point | null>(null);
  const moved = useRef(false);
  /** Where the pointer last went down, and the previous press if a second one would make a double-click. */
  const pressed = useRef<Point>({ x: 0, y: 0 });
  const lastDown = useRef<{ at: number; x: number; y: number } | null>(null);
  const touches = useRef(new Map<number, Point>());

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fit = (): View => {
    const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.min((size.w - 32) / doc.widthIn, (size.h - 32) / doc.heightIn)));
    return { scale, x: doc.widthIn / 2 - size.w / 2 / scale, y: doc.heightIn / 2 - size.h / 2 / scale };
  };
  /** Whether the view has been panned or zoomed by hand. Until then it keeps showing the whole canvas. */
  const adjusted = useRef(false);
  const showAll = () => { adjusted.current = false; setView(fit()); };
  useEffect(() => { if (size.w && size.h && !adjusted.current) setView(fit()); }, [size.w, size.h]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (size.w && size.h) showAll(); }, [doc.widthIn, doc.heightIn]); // eslint-disable-line react-hooks/exhaustive-deps
  const v = view ?? { x: 0, y: 0, scale: 1 };

  useImperativeHandle(ref, () => ({ center: () => ({ x: v.x + size.w / 2 / v.scale, y: v.y + size.h / 2 / v.scale }), focus: () => svg.current?.focus() }));
  useEffect(() => { setCorners([]); setHover(null); onReadout(""); }, [tool]); // eslint-disable-line react-hooks/exhaustive-deps

  const local = (e: { clientX: number; clientY: number }): Point => { const r = svg.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const world = (p: Point, w = v): Point => ({ x: w.x + p.x / w.scale, y: w.y + p.y / w.scale });
  const screen = (p: Point): Point => ({ x: (p.x - v.x) * v.scale, y: (p.y - v.y) * v.scale });
  const screenBox = (b: Box): Box => ({ ...screen(b), w: b.w * v.scale, h: b.h * v.scale });
  const onCanvas = (p: Point): Point => ({ x: Math.min(Math.max(p.x, 0), doc.widthIn), y: Math.min(Math.max(p.y, 0), doc.heightIn) });
  const snapped = (p: Point) => onCanvas(snapPoint(p, step));

  const zoomAt = (p: Point, factor: number) => setView((old) => {
    adjusted.current = true;
    const o = old ?? v, scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, o.scale * factor)), w = world(p, o);
    return { scale, x: w.x - p.x / scale, y: w.y - p.y / scale };
  });
  // React's wheel listener is passive, and the page must not scroll or zoom under the map.
  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomAt(local(e), Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) / 100));
    else { adjusted.current = true; setView((o) => o && { ...o, x: o.x + e.deltaX / o.scale, y: o.y + e.deltaY / o.scale }); }
  };
  useEffect(() => {
    const el = svg.current!, on = (e: WheelEvent) => wheel.current(e);
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  }, []);

  const finishPolygon = (points: Point[]) => {
    setCorners([]); setHover(null); onReadout("");
    if (points.length >= 3) onAdd({ id: newId(), name: "", kind, type: "polygon", smooth: false, points });
  };
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (!corners.length || (e.target as HTMLElement).closest("input, select, textarea, dialog")) return;
    if (e.key === "Enter") finishPolygon(corners);
    else if (e.key === "Escape") { setCorners([]); setHover(null); }
    else if (e.key === "Backspace" || e.key === "Delete") setCorners(corners.slice(0, -1));
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);

  /** The object a click on a shape picks: the one at the level being edited, or at the top level if it lies outside. */
  const pick = (shapeId: string) => {
    const path = pathTo(doc.nodes, shapeId)!;
    const depth = sel.scope ? path.indexOf(sel.scope) : -1;
    return sel.scope && depth >= 0 ? { id: path[depth + 1], scope: sel.scope } : { id: path[0], scope: null };
  };

  /** The front-most planting drawn under a point, optionally only in one bed. */
  const plantingAt = (w: Point, shapeId?: string): number | null => {
    const shapes = allShapes(doc.nodes);
    for (let i = patches.length - 1; i >= 0; i--) {
      const p = patches[i], bed = shapes.find((s) => s.id === p.shapeId);
      if (!bed || (shapeId && p.shapeId !== shapeId)) continue;
      const o = bounds(bed), x = w.x - o.x, y = w.y - o.y;
      if (x >= p.patch.x && x <= p.patch.x + p.patch.w && y >= p.patch.y && y <= p.patch.y + p.patch.h) return p.id;
    }
    return null;
  };

  const down = (e: React.PointerEvent) => {
    // Taking focus first lets a field being edited in the side panel save itself.
    svg.current!.focus({ preventScroll: true });
    e.preventDefault();
    svg.current!.setPointerCapture(e.pointerId);
    const p = local(e), w = world(p);
    touches.current.set(e.pointerId, p);
    moved.current = false;
    const now = Date.now(), last = lastDown.current;
    const double = !!last && now - last.at < DOUBLE_MS && Math.hypot(p.x - last.x, p.y - last.y) < SLOP * 2;
    lastDown.current = double ? null : { at: now, ...p };
    pressed.current = p;
    if (touches.current.size > 1) { setDrag(null); return; }
    if (placing && e.button === 0) {
      const bed = findNode(doc.nodes, placing.shapeId);
      const b = bed && bounds(bed);
      const grip = (e.target as SVGElement).dataset.patchHandle;
      if (b && grip !== undefined) {
        const held = { x: b.x + placing.patch.x, y: b.y + placing.patch.y, w: placing.patch.w, h: placing.patch.h };
        setDrag({ type: "patch", mode: "resize", handle: HANDLES[Number(grip)], from: w, start: held, to: held });
      } else if (b && w.x >= b.x && w.x <= b.x + b.w && w.y >= b.y && w.y <= b.y + b.h) {
        const now = { x: b.x + placing.patch.x, y: b.y + placing.patch.y, w: placing.patch.w, h: placing.patch.h };
        // A patch that fills the bed has nowhere to move, so dragging on it draws a new one.
        const movable = now.w < b.w - 0.5 || now.h < b.h - 0.5;
        const inside = w.x >= now.x && w.x <= now.x + now.w && w.y >= now.y && w.y <= now.y + now.h;
        setDrag({ type: "patch", mode: movable && inside ? "move" : "draw", from: w, start: now, to: now });
      } else setDrag({ type: "pan", from: p, view: v });
      return;
    }
    if (tool === "pan" || e.button === 1 || e.button === 2) { setDrag({ type: "pan", from: p, view: v }); return; }
    if (tool === "stamp") { if (stamp && e.button === 0) onStamp(w); return; }
    if (tool === "rect" || tool === "ellipse") { setDrag({ type: "draw", from: snapped(w), to: snapped(w) }); return; }
    if (tool === "freehand") { setDrag({ type: "stroke", points: [onCanvas(w)] }); return; }
    if (tool === "polygon") {
      const at = snapped(w), first = corners[0] && screen(corners[0]);
      if (corners.length >= 3 && (double || Math.hypot(p.x - first.x, p.y - first.y) < 10)) { finishPolygon(corners); return; }
      const prev = corners[corners.length - 1];
      if ((!prev || prev.x !== at.x || prev.y !== at.y) && corners.length < MAX_POINTS) setCorners([...corners, at]);
      return;
    }
    const target = (e.target as Element).closest("[data-handle], [data-vertex], [data-mid], [data-shape]");
    const data = (target as SVGElement | null)?.dataset ?? {};
    if (!viewOnly && data.handle !== undefined) {
      const chosen = childrenOf(doc.nodes, sel.scope).filter((n) => sel.ids.includes(n.id)), b = boundsOfAll(chosen)!;
      setDrag({ type: "resize", handle: HANDLES[Number(data.handle)], box: b, ids: sel.ids, to: b });
    } else if (!viewOnly && sel.points && (data.vertex !== undefined || data.mid !== undefined)) {
      const s = findNode(doc.nodes, sel.points);
      if (!s || s.type !== "polygon") return;
      const insert = data.mid !== undefined, index = Number(insert ? data.mid : data.vertex);
      if (insert && s.points.length >= MAX_POINTS) return;
      const a = s.points[index - 1], c = s.points[index % s.points.length];
      onSel({ ...sel, vertex: index });
      setDrag({ type: "vertex", shape: s.id, index, at: insert ? { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 } : s.points[index], insert });
    } else if (data.shape !== undefined) {
      const hit = pick(data.shape), node = findNode(doc.nodes, hit.id)!;
      if (double && !viewOnly) {
        if (node.type === "group") {
          const path = pathTo(doc.nodes, data.shape)!;
          onSel({ scope: node.id, ids: [path[path.indexOf(node.id) + 1]], points: null, vertex: null });
        } else if (node.type === "polygon") onSel({ scope: hit.scope, ids: [node.id], points: node.id, vertex: null });
        return;
      }
      const same = hit.scope === sel.scope;
      if (e.shiftKey && same) {
        onSel({ scope: hit.scope, ids: sel.ids.includes(hit.id) ? sel.ids.filter((i) => i !== hit.id) : [...sel.ids, hit.id], points: null, vertex: null });
        return;
      }
      const ids = same && sel.ids.includes(hit.id) ? sel.ids : [hit.id];
      if (ids !== sel.ids) onSel({ scope: hit.scope, ids, points: null, vertex: null });
      if (viewOnly) { setDrag({ type: "pan", from: p, view: v }); return; }
      if (sel.points === hit.id) return;
      const chosen = childrenOf(doc.nodes, hit.scope).filter((n) => ids.includes(n.id));
      setDrag({ type: "move", from: w, box: boundsOfAll(chosen)!, ids, dx: 0, dy: 0, clicked: hit.id, planting: plantingAt(w, data.shape) });
    } else if (viewOnly) {
      setDrag({ type: "pan", from: p, view: v });
    } else {
      if (!e.shiftKey) onSel({ scope: double ? null : sel.scope, ids: [], points: null, vertex: null });
      setDrag({ type: "marquee", from: w, to: w, keep: e.shiftKey ? sel.ids : [] });
    }
  };

  const move = (e: React.PointerEvent) => {
    const p = local(e), w = world(p);
    const prior = touches.current.get(e.pointerId);
    if (prior && touches.current.size === 2) {
      const other = [...touches.current].find(([id]) => id !== e.pointerId)![1];
      const was = Math.hypot(prior.x - other.x, prior.y - other.y), is = Math.hypot(p.x - other.x, p.y - other.y);
      touches.current.set(e.pointerId, p);
      adjusted.current = true;
      setView((o) => {
        const c = o ?? v, scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, c.scale * (was ? is / was : 1)));
        const mid0 = { x: (prior.x + other.x) / 2, y: (prior.y + other.y) / 2 }, mid = { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 }, held = world(mid0, c);
        return { scale, x: held.x - mid.x / scale, y: held.y - mid.y / scale };
      });
      return;
    }
    if (prior) touches.current.set(e.pointerId, p);
    const d = dragRef.current;
    if (tool === "stamp" && stamp) {
      setHover(w);
      const off = stampOffset(stamp, w, step, doc), b = boundsOfAll(stamp.nodes)!;
      onReadout(`${stamp.name}: from left ${formatFeet(b.x + off.x)}, from top ${formatFeet(b.y + off.y)}`);
    }
    if (tool === "polygon") {
      const at = snapped(w), prev = corners[corners.length - 1];
      setHover(at);
      onReadout(prev ? `Side ${formatFeet(Math.hypot(at.x - prev.x, at.y - prev.y))}` : "");
    }
    if (!d) return;
    if (!moved.current && Math.hypot(p.x - pressed.current.x, p.y - pressed.current.y) < SLOP && d.type !== "stroke") return;
    moved.current = true;
    if (d.type === "pan") { adjusted.current = true; setView({ ...d.view, x: d.view.x - (p.x - d.from.x) / d.view.scale, y: d.view.y - (p.y - d.from.y) / d.view.scale }); }
    else if (d.type === "patch") {
      const b = bounds(findNode(doc.nodes, placing!.shapeId)!);
      const within = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), Math.max(lo, hi));
      const at = (q: Point) => ({ x: within(b.x + snap(q.x - b.x, step), b.x, b.x + b.w), y: within(b.y + snap(q.y - b.y, step), b.y, b.y + b.h) });
      const to = d.mode === "draw" ? boxOf(at(d.from), at(w))
        : d.mode === "resize" ? pull(d.start, d.handle, at(w))
        : { ...d.start, x: within(b.x + snap(d.start.x + w.x - d.from.x - b.x, step), b.x, b.x + b.w - d.start.w), y: within(b.y + snap(d.start.y + w.y - d.from.y - b.y, step), b.y, b.y + b.h - d.start.h) };
      setDrag({ ...d, to });
      onReadout(`Patch ${formatFeet(to.w)} × ${formatFeet(to.h)}, ${formatFeet(to.x - b.x)} from the bed's left, ${formatFeet(to.y - b.y)} from its top`);
    }
    else if (d.type === "move") {
      // Snap where the box lands, not how far it travels, so things drawn off the grid come back onto it.
      const dx = snap(d.box.x + w.x - d.from.x, step) - d.box.x, dy = snap(d.box.y + w.y - d.from.y, step) - d.box.y;
      const off = clampMove(d.box, dx, dy, doc);
      setDrag({ ...d, dx: off.x, dy: off.y });
      onReadout(`From left ${formatFeet(d.box.x + off.x)}, from top ${formatFeet(d.box.y + off.y)}`);
    } else if (d.type === "resize") {
      const at = snapped(w), { hx, hy } = d.handle, b = d.box;
      let { x: l, y: t, w: nw, h: nh } = pull(b, d.handle, at);
      const r = b.x + b.w, bt = b.y + b.h;
      if (e.shiftKey && hx !== 0.5 && hy !== 0.5 && b.w && b.h) { // keep the proportions
        const k = Math.max(nw / b.w, nh / b.h); nw = b.w * k; nh = b.h * k;
        if (hx === 0) l = r - nw;
        if (hy === 0) t = bt - nh;
      }
      const to = { x: l, y: t, w: b.w ? nw : 0, h: b.h ? nh : 0 };
      setDrag({ ...d, to });
      onReadout(`${formatFeet(to.w)} × ${formatFeet(to.h)}`);
    } else if (d.type === "vertex") {
      const at = snapped(w);
      setDrag({ ...d, at });
      onReadout(`Point at ${formatFeet(at.x)} from left, ${formatFeet(at.y)} from top`);
    } else if (d.type === "marquee") setDrag({ ...d, to: w });
    else if (d.type === "draw") {
      const to = snapped(w), b = boxOf(d.from, to);
      setDrag({ ...d, to });
      onReadout(`${formatFeet(b.w)} × ${formatFeet(b.h)}`);
    } else if (d.type === "stroke") {
      const last = d.points[d.points.length - 1];
      if (Math.hypot(w.x - last.x, w.y - last.y) * v.scale >= 2 && d.points.length < 5000) setDrag({ ...d, points: [...d.points, onCanvas(w)] });
    }
  };

  const up = (e: React.PointerEvent) => {
    touches.current.delete(e.pointerId);
    const d = dragRef.current;
    if (!d) return;
    setDrag(null);
    onReadout("");
    if (e.type === "pointercancel") return;
    // While one planting is being placed, a click on another goes to that one.
    if (placing && !moved.current && (d.type === "pan" || (d.type === "patch" && d.mode === "draw"))) {
      const other = plantingAt(world(pressed.current));
      if (other !== null) onOpenPlanting(other);
    } else if (d.type === "patch") {
      const b = placing && findNode(doc.nodes, placing.shapeId);
      if (b && moved.current && d.to.w >= MIN_SIDE_IN && d.to.h >= MIN_SIDE_IN) { const o = bounds(b); onPatch({ x: d.to.x - o.x, y: d.to.y - o.y, w: d.to.w, h: d.to.h }); }
    } else if (d.type === "move") {
      if (moved.current) onNodes((ns) => apply(ns, d));
      else if (d.planting !== null && !e.shiftKey) { if (sel.ids.length > 1) onSel({ ...sel, ids: [d.clicked] }); onOpenPlanting(d.planting); }
      else if (sel.ids.length > 1 && !e.shiftKey) onSel({ ...sel, ids: [d.clicked] });
    } else if (d.type === "resize" || d.type === "vertex") {
      if (moved.current || (d.type === "vertex" && d.insert)) onNodes((ns) => apply(ns, d));
    } else if (d.type === "marquee") {
      if (!moved.current) return;
      const area = boxOf(d.from, d.to);
      const inside = childrenOf(doc.nodes, sel.scope).filter((n) => boxContains(area, bounds(n))).map((n) => n.id);
      onSel({ scope: sel.scope, ids: [...new Set([...d.keep, ...inside])], points: null, vertex: null });
    } else if (d.type === "draw") {
      const b = boxOf(d.from, d.to);
      if (b.w >= MIN_SIDE_IN && b.h >= MIN_SIDE_IN) onAdd({ id: newId(), name: "", kind, type: tool === "ellipse" ? "ellipse" : "rect", ...b });
    } else if (d.type === "stroke") {
      const points = closeStroke(d.points, 4 / v.scale);
      if (points) onAdd({ id: newId(), name: "", kind, type: "polygon", smooth: true, points });
    }
  };

  const nodes = drag ? apply(doc.nodes, drag) : doc.nodes;
  const chosen = childrenOf(nodes, sel.scope).filter((n) => sel.ids.includes(n.id));
  const selBox = boundsOfAll(chosen);
  const editing = sel.points ? findNode(nodes, sel.points) : null;
  const entered = sel.scope ? findNode(nodes, sel.scope) : null;

  const outline = (s: Shape) => {
    if (s.type === "polygon") return polygonPath(s.points.map(screen), s.smooth);
    const b = screenBox(s);
    if (s.type === "rect") return `M ${b.x} ${b.y} h ${b.w} v ${b.h} h ${-b.w} Z`;
    const rx = b.w / 2, ry = b.h / 2;
    return `M ${b.x} ${b.y + ry} a ${rx} ${ry} 0 1 0 ${b.w} 0 a ${rx} ${ry} 0 1 0 ${-b.w} 0 Z`;
  };
  const draw = (n: GardenNode): React.ReactNode => {
    if (n.type === "group") return <g key={n.id}>{n.children.map(draw)}</g>;
    const d = outline(n);
    return (
      <g key={n.id} className={`shape ${n.kind}`}>
        <path d={d} className="fill" data-shape={n.id} style={classColours(n, classes)} />
        {n.kind !== "area" && n.kind !== "other" && <path d={d} fill={`url(#map-${n.kind})`} pointerEvents="none" />}
      </g>
    );
  };
  const shapes = new Map(allShapes(nodes).map((s) => [s.id, s]));
  /** What is written on a shape and where, or null when it has no name or is too small for one. */
  const heading = (n: Shape) => {
    const b = screenBox(bounds(n));
    const full = (n.bedId && bedName(n.bedId)) || n.name;
    // A bed named after its canvas ("Front Yard Peas" on "Front Yard") only needs the rest of its name here.
    const text = full && full.toLowerCase().startsWith(`${doc.name} `.toLowerCase()) ? full.slice(doc.name.length + 1).trim() : full;
    // A bed's name sits just below it, leaving the bed for its plantings; an area's along its top.
    const below = n.kind === "bed";
    if (!text || b.w < 36 || (!below && b.h < 16)) return null;
    const note = n.bedId && (below || b.h >= 34) && b.w >= 60 ? bedNote(n.bedId) : undefined;
    const y = below ? b.y + b.h + 14 : n.kind === "area" ? b.y + 14 : b.y + b.h / 2 + (note ? -4 : 4);
    return { b, text, note, y, bottom: y + (note ? 15 : 0), inside: !below };
  };
  const patch = (key: React.Key, shapeId: string, rel: Box, label: string, className: string) => {
    const bed = shapes.get(shapeId);
    if (!bed) return null;
    const o = bounds(bed), b = screenBox({ x: o.x + rel.x, y: o.y + rel.y, w: rel.w, h: rel.h });
    const max = Math.floor(b.w / 7);
    // The planting's name is centred, but moves below a heading written inside the shape, or is left off if there is no room there.
    const head = heading(bed), middle = b.y + b.h / 2 + 4, y = head?.inside ? Math.max(middle, head.bottom + 14) : middle;
    return (
      <g key={key} className={`patch ${className}`} clipPath={bed.type === "rect" ? undefined : `url(#clip-${bed.id})`}>
        {bed.type !== "rect" && <clipPath id={`clip-${bed.id}`}><path d={outline(bed)} /></clipPath>}
        <rect x={b.x + 1} y={b.y + 1} width={Math.max(0, b.w - 2)} height={Math.max(0, b.h - 2)} rx={3} />
        {max >= 4 && b.h >= 16 && y <= b.y + b.h - 3 && <text x={b.x + b.w / 2} y={y} textAnchor="middle" className="maplabel">{label.length > max ? `${label.slice(0, max - 1)}…` : label}</text>}
      </g>
    );
  };
  const labels = (list: GardenNode[]): React.ReactNode => list.map((n) => {
    if (n.type === "group") return <g key={n.id}>{labels(n.children)}</g>;
    const head = heading(n);
    if (!head) return null;
    const { b, text, note, y } = head;
    const max = Math.max(3, Math.floor(b.w / 7));
    return (
      <text key={n.id} x={b.x + b.w / 2} y={y} textAnchor="middle" className="maplabel">
        {text.length > max ? `${text.slice(0, max - 1)}…` : text}
        {note && <tspan x={b.x + b.w / 2} dy="15" className={note.low ? "note low" : "note"}>{note.text}</tspan>}
      </text>
    );
  });

  const ground = screenBox({ x: 0, y: 0, w: doc.widthIn, h: doc.heightIn });
  const minor = [12, 60, 120, 600, 1200].find((s) => s * v.scale >= 10) ?? 6000;
  const grid: React.ReactNode[] = [];
  for (let x = minor; x < doc.widthIn; x += minor) { const sx = screen({ x, y: 0 }).x; if (sx >= 0 && sx <= size.w) grid.push(<line key={`x${x}`} x1={sx} x2={sx} y1={ground.y} y2={ground.y + ground.h} className={x % (minor * 5) === 0 ? "major" : ""} />); }
  for (let y = minor; y < doc.heightIn; y += minor) { const sy = screen({ x: 0, y }).y; if (sy >= 0 && sy <= size.h) grid.push(<line key={`y${y}`} y1={sy} y2={sy} x1={ground.x} x2={ground.x + ground.w} className={y % (minor * 5) === 0 ? "major" : ""} />); }

  return (
    <div className="map" ref={box}>
      <svg ref={svg} tabIndex={0} role="application" aria-label={tool === "stamp" && stamp ? `Map of ${doc.name}. Press Enter to place ${stamp.name} in the middle of the view, the arrow keys to move it, and Escape when done.` : `Map of ${doc.name}. Use the object list to select, and the arrow keys to move.`}
        className={placing ? "tool-rect" : `tool-${viewOnly ? "pan" : tool}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { if (tool === "stamp") { setHover(null); onReadout(""); } }} onContextMenu={(e) => e.preventDefault()}>
        <defs>
          <pattern id="map-bed" width="8" height="8" patternUnits="userSpaceOnUse"><path d="M0 4h8" className="ink" /></pattern>
          <pattern id="map-house" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0v9" className="ink" /></pattern>
          <pattern id="map-path" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="1.3" className="dot" /></pattern>
          <pattern id="map-patio" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M16 0H0v16" className="ink" fill="none" /></pattern>
          <pattern id="map-tree" width="12" height="12" patternUnits="userSpaceOnUse"><circle cx="6" cy="6" r="3" className="ink" fill="none" /></pattern>
        </defs>
        <rect x={ground.x} y={ground.y} width={ground.w} height={ground.h} className="ground" />
        <g className="lines">{grid}</g>
        {nodes.map(draw)}
        <g pointerEvents="none">
          {patches.map((p) => patch(p.id, p.shapeId, p.patch, p.name, p.actual ? "actual" : "planned"))}
          {placing && (() => {
            const bed = shapes.get(placing.shapeId);
            if (!bed) return null;
            const o = bounds(bed), now = drag?.type === "patch" ? { x: drag.to.x - o.x, y: drag.to.y - o.y, w: drag.to.w, h: drag.to.h } : placing.patch;
            return patch("placing", bed.id, now, placing.name, "placing");
          })()}
          {labels(nodes)}
          {entered && <Outline b={screenBox(bounds(entered))} pad={6} className="entered" />}
          {chosen.length > 1 && chosen.map((n) => <Outline key={n.id} b={screenBox(bounds(n))} className="member" />)}
          {selBox && !editing && <Outline b={screenBox(selBox)} className="selected" />}
          {editing && editing.type === "polygon" && <path d={outline(editing)} className="selected" />}
        </g>
        {selBox && !editing && !viewOnly && !placing && tool === "select" && (() => {
          const b = screenBox(selBox);
          return HANDLES.map((h, i) => <rect key={i} data-handle={i} className="handle" x={b.x + b.w * h.hx - 5} y={b.y + b.h * h.hy - 5} width={10} height={10}
            style={{ cursor: cursorFor(h) }} />);
        })()}
        {placing && !viewOnly && (() => {
          const bed = shapes.get(placing.shapeId);
          if (!bed) return null;
          const o = bounds(bed), b = screenBox(drag?.type === "patch" ? drag.to : { x: o.x + placing.patch.x, y: o.y + placing.patch.y, w: placing.patch.w, h: placing.patch.h });
          // On a patch that's small on screen, the middle handles would leave nothing to take hold of.
          return HANDLES.map((h, i) => (h.hx === 0.5 && b.w < 40) || (h.hy === 0.5 && b.h < 40) ? null
            : <rect key={i} data-patch-handle={i} className="handle" x={b.x + b.w * h.hx - 5} y={b.y + b.h * h.hy - 5} width={10} height={10} style={{ cursor: cursorFor(h) }} />);
        })()}
        {editing && editing.type === "polygon" && !viewOnly && (
          <g>
            {editing.points.map((p, i) => { const a = screen(p), b = screen(editing.points[(i + 1) % editing.points.length]); return <circle key={`m${i}`} data-mid={i + 1} className="mid" cx={(a.x + b.x) / 2} cy={(a.y + b.y) / 2} r={4}><title>Drag to add a point</title></circle>; })}
            {editing.points.map((p, i) => { const a = screen(p); return <circle key={i} data-vertex={i} className={`vertex ${sel.vertex === i ? "on" : ""}`} cx={a.x} cy={a.y} r={6} />; })}
          </g>
        )}
        <g pointerEvents="none">
          {drag?.type === "marquee" && <Outline b={screenBox(boxOf(drag.from, drag.to))} className="marquee" />}
          {drag?.type === "draw" && (() => { const b = boxOf(drag.from, drag.to); return <path className="draft" d={outline({ id: "", name: "", kind, type: tool === "ellipse" ? "ellipse" : "rect", ...b })} />; })()}
          {tool === "stamp" && stamp && hover && (() => {
            const off = stampOffset(stamp, hover, step, doc);
            return allShapes(stamp.nodes).map((s, i) => <path key={i} className="draft stamp" d={outline(translate(s, off.x, off.y))} />);
          })()}
          {drag?.type === "stroke" && <polyline className="draft" points={drag.points.map((p) => { const s = screen(p); return `${s.x},${s.y}`; }).join(" ")} />}
          {corners.length > 0 && <>
            <polyline className="draft" points={[...corners, ...(hover ? [hover] : [])].map((p) => { const s = screen(p); return `${s.x},${s.y}`; }).join(" ")} />
            {corners.map((p, i) => { const s = screen(p); return <circle key={i} className="vertex" cx={s.x} cy={s.y} r={i === 0 ? 6 : 3} />; })}
          </>}
        </g>
      </svg>
      <div className="zoom">
        <button className="btn" aria-label="Zoom in" onClick={() => zoomAt({ x: size.w / 2, y: size.h / 2 }, 1.4)}>+</button>
        <button className="btn" aria-label="Zoom out" onClick={() => zoomAt({ x: size.w / 2, y: size.h / 2 }, 1 / 1.4)}>−</button>
        <button className="btn" onClick={showAll}>Fit</button>
      </div>
      <span className="scalenote">grid {formatFeet(minor)}</span>
    </div>
  );
});

const Outline = ({ b, pad = 0, className }: { b: Box; pad?: number; className: string }) =>
  <rect x={b.x - pad} y={b.y - pad} width={b.w + pad * 2} height={b.h + pad * 2} className={className} />;
