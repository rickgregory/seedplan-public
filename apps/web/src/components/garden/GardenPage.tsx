import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  BUILT_IN_SHAPES, CANVAS_MAX_IN, CANVAS_MIN_IN, GARDEN_NAME_MAX, SHAPE_KINDS, SHAPE_KIND_LABEL, allShapes, boundsOfAll, childrenOf, clampMove, copyNode, findNode,
  addDays, diffDays, formatFeet, groupNodes, happened, inGroundOn, mapNodes, parseFeet, pathTo, placeNode, removeNodes, reorder, replaceNode, stampItem, translate, ungroupNode,
} from "@seedplan/core";
import type { GardenNode, GardenSummary, LibraryItem, Point, Shape, ShapeKind } from "@seedplan/core";
import { api } from "../../api";
import { mdy, localToday } from "../../format";
import { useBeds, useCompanions, useCrops, useGardenDoc, useGardens, useLibrary, useMediaQuery, useShapeClasses, usePlantingDraft, editPlanting, usePlan, usePlantings, useSeeds, useYard } from "../../hooks";
import { Dialog } from "../Dialog";
import { LoadError } from "../Status";
import { Canvas, type CanvasHandle, type Tool } from "./Canvas";
import { Inspector, ObjectList } from "./Inspector";
import { BedWaterPanel } from "./BedWater";
import { BedPlantings, MarkDialog, PlantingEditor, type Mark } from "./Plantings";
import { BedSlots } from "./BedSlots";
import { ShapeLibrary } from "./Library";
import { Timeline } from "./Timeline";
import { newId, readingsText, title } from "./shared";

const open = (id: number | null) => { window.location.hash = id === null ? "garden" : `garden/${id}`; };

export function GardenPage({ arg }: { arg: string | null }) {
  const { data: list, error, loadedAt, reload } = useGardens();
  const [making, setMaking] = useState(false);
  /** The canvas being copied, once its edits have been saved. */
  const [copying, setCopying] = useState<GardenSummary | null>(null);
  /** A canvas to go to once its form has closed: until then the form counts as unsaved, and leaving would ask first. */
  const [made, setMade] = useState<number | null>(null);
  useEffect(() => { if (made !== null && !making && !copying) { setMade(null); open(made); } }, [made, making, copying]);
  /** The address names a canvas, and may name a shape on it to show: "3:s123". */
  const [at, shape] = arg?.split(":") ?? [];
  const wanted = at === undefined ? null : Number(at);
  const current = list?.find((g) => g.id === wanted) ?? list?.[0] ?? null;
  // A canvas made or deleted a moment ago changes the address; fetch the list again when it points somewhere unknown.
  useEffect(() => { if (wanted !== null && list && !list.some((g) => g.id === wanted)) void reload(); }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!list) return error ? <LoadError what="your canvases" error={error} loadedAt={loadedAt} retry={reload} /> : <p className="mute">Loading…</p>;
  const added = async (g: { id: number }) => { await reload(); setMade(g.id); setMaking(false); };
  return (
    <div className="garden">
      <h2 className="vh">Garden map</h2>
      {current ? (
        <Editor key={current.id} id={current.id} focus={current.id === wanted ? shape ?? null : null} list={list} onNew={() => setMaking(true)} onCopy={setCopying} onGone={async () => { await reload(); open(null); }} />
      ) : (
        <div className="card">
          <h2>Draw your garden</h2>
          <p>Start with a blank canvas the size of your yard, or of one part of it. Then draw areas, beds, paths and buildings on it.</p>
          <button className="btn primary" onClick={() => setMaking(true)}>New canvas</button>
        </div>
      )}
      {making && <NewCanvas onClose={() => setMaking(false)} onAdded={added} />}
      {copying && <CopyCanvas from={copying} taken={list.map((g) => g.name)} onClose={() => setCopying(null)} onAdded={async (g) => { await reload(); setMade(g.id); setCopying(null); }} />}
    </div>
  );
}

/**
 * Sizes the map so it and the timeline under it end at the bottom of the window. What sits above the map (an alert,
 * toolbars that wrap on a narrow window) and the timeline's own height both vary, so they are measured, not assumed.
 */
function useFitMap(root: React.RefObject<HTMLDivElement | null>, ready: boolean) {
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    let above = -1, below = -1;
    const fit = () => {
      const map = el.querySelector<HTMLElement>(".map"), timeline = el.querySelector<HTMLElement>(".timeline");
      if (!map || !timeline) return;
      const top = Math.round(map.getBoundingClientRect().top + window.scrollY);
      // From the map's foot to the timeline's, plus the page's bottom padding. The drawing readout floats over the
      // map, so it appearing mid-drag never resizes the map under the pointer.
      const pad = parseFloat(getComputedStyle(document.querySelector("main") ?? document.body).paddingBottom) || 0;
      const under = Math.round(timeline.getBoundingClientRect().bottom - map.getBoundingClientRect().bottom + pad);
      if (top !== above) { above = top; el.style.setProperty("--map-above", `${top}px`); }
      if (under !== below) { below = under; el.style.setProperty("--map-below", `${under}px`); el.style.setProperty("--map-tail", `${Math.round(under - pad)}px`); }
    };
    fit();
    // The map's own height never moves what is above it, so the resize it causes measures the same and stops there.
    const watch = new ResizeObserver(fit);
    // The app's root grows and shrinks with what is above the map (an alert coming and going); the body may not.
    watch.observe(document.getElementById("root") ?? document.body);
    const timeline = el.querySelector(".timeline");
    if (timeline) watch.observe(timeline);
    window.addEventListener("resize", fit);
    return () => { watch.disconnect(); window.removeEventListener("resize", fit); };
  }, [root, ready]);
}

/** How each tool works, behind a help button, with the one in use marked: open on demand, closed by Escape or a click elsewhere. */
function MapHelp({ tips, current }: { tips: { id: string; name?: string; text: string }[]; current: string }) {
  const [shown, setShown] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null), button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!shown) return;
    const away = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setShown(false); };
    // Caught before the map's own Escape handling, which would otherwise drop the selection as well.
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); e.preventDefault(); setShown(false); button.current?.focus(); } };
    document.addEventListener("pointerdown", away);
    window.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", away); window.removeEventListener("keydown", key, true); };
  }, [shown]);
  return (
    <span className="maphelp" ref={wrap}>
      <button ref={button} className="btn help" aria-expanded={shown} aria-controls="maphelp" aria-label="How to use the map" title="How to use the map" onClick={() => setShown(!shown)}>
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="8.25" />
          <path d="M7.6 7.7a2.5 2.5 0 1 1 3.6 2.25c-.75.36-1.2.9-1.2 1.7v.35" />
          <circle className="dot" cx="10" cy="14.6" r="1.05" />
        </svg>
      </button>
      {shown && (
        <div id="maphelp" className="helppanel" role="region" aria-label="How to use the map">
          {tips.length === 1 ? <p>{tips[0].text}</p> : (
            <dl>
              {tips.map((t) => (
                <div key={t.id} className={t.id === current ? "now" : undefined}>
                  <dt>{t.name}{t.id === current && <span className="mute"> · in use</span>}</dt>
                  <dd>{t.text}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </span>
  );
}

function NewCanvas({ onClose, onAdded }: { onClose: () => void; onAdded: (g: { id: number }) => Promise<void> }) {
  const [name, setName] = useState("");
  const [width, setWidth] = useState("40");
  const [height, setHeight] = useState("30");
  const [error, setError] = useState<string | null>(null);
  const w = parseFeet(width), h = parseFeet(height);
  const sizeOk = (v: number | null) => v !== null && v >= CANVAS_MIN_IN && v <= CANVAS_MAX_IN;
  return (
    <Dialog title="New canvas" dirty={name.trim() !== ""} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (!sizeOk(w) || !sizeOk(h)) { setError("Give each side as a length from 1′ to 2000′, such as 40 or 32′ 6″."); return; }
        api.addGarden({ name, widthIn: w!, heightIn: h! }).then(onAdded, (x) => setError(x instanceof Error ? x.message : String(x)));
      }}>
        <div className="grid">
          <label className="f">Name<input value={name} maxLength={GARDEN_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="e.g. Backyard" /></label>
          <label className="f">Width (feet)<input value={width} inputMode="decimal" onChange={(e) => setWidth(e.target.value)} /></label>
          <label className="f">Depth (feet)<input value={height} inputMode="decimal" onChange={(e) => setHeight(e.target.value)} /></label>
        </div>
        {error && <p className="err" role="alert">{error}</p>}
        <div className="bar" style={{ marginBottom: 0 }}>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!name.trim()}>Create canvas</button>
        </div>
      </form>
    </Dialog>
  );
}

/** "Backyard copy", or "Backyard copy 2" when that's taken. */
function copyName(name: string, taken: string[]) {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  const base = `${name} copy`.slice(0, GARDEN_NAME_MAX);
  for (let i = 1; ; i++) {
    const n = i === 1 ? base : `${base.slice(0, GARDEN_NAME_MAX - String(i).length - 1)} ${i}`;
    if (!used.has(n.toLowerCase())) return n;
  }
}

function CopyCanvas({ from, taken, onClose, onAdded }: { from: GardenSummary; taken: string[]; onClose: () => void; onAdded: (g: { id: number }) => Promise<void> }) {
  const [name, setName] = useState(() => copyName(from.name, taken));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={`Duplicate ${from.name}`} dirty={false} onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        setBusy(true); setError(null);
        api.duplicateGarden(from.id, name).then(onAdded, (x) => { setError(x instanceof Error ? x.message : String(x)); setBusy(false); });
      }}>
        <p>The copy gets the same size and everything drawn on it, beds included. Plantings stay on {from.name}, and so do links to soil-sensor beds.</p>
        <label className="f">Name of the copy<input value={name} maxLength={GARDEN_NAME_MAX} onChange={(e) => setName(e.target.value)} autoFocus /></label>
        {error && <p className="err" role="alert">{error}</p>}
        <div className="bar" style={{ marginBottom: 0 }}>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!name.trim() || busy}>Duplicate canvas</button>
        </div>
      </form>
    </Dialog>
  );
}

const TOOLS: [Tool, string, string][] = [["select", "Select", "V"], ["rect", "Rectangle", "R"], ["ellipse", "Ellipse", "E"], ["polygon", "Polygon", "P"], ["freehand", "Freehand", "F"], ["pan", "Pan", "H"]];
const HINT: Record<Tool, string> = {
  select: "Click to select (a planting opens for moving and resizing), shift-click for more, drag empty space to box-select. Double-click a group to reach inside, or a polygon to edit its points.",
  rect: "Drag from one corner to the other.",
  ellipse: "Drag across the box the ellipse should fill.",
  polygon: "Click each corner. Click the first one again, double-click or press Enter to finish; Backspace removes the last corner.",
  freehand: "Drag around the outline. It closes and smooths itself, and you can edit its points afterwards.",
  pan: "Drag to move the view.",
  stamp: "Click the map to place the shape, or press Enter to put it in the middle of the view. Keep placing more; press Esc when done.",
};
const STEPS: [number, string][] = [[0, "Off"], [1, "1″"], [3, "3″"], [6, "6″"], [12, "1′"], [60, "5′"]];

export type Selection = { ids: string[]; /** The group being edited inside, or null at the top level. */ scope: string | null; /** The polygon whose points are being edited. */ points: string | null; vertex: number | null };
const NOTHING: Selection = { ids: [], scope: null, points: null, vertex: null };

function Editor({ id, focus, list, onNew, onCopy, onGone }: { id: number; focus: string | null; list: GardenSummary[]; onNew: () => void; onCopy: (g: GardenSummary) => void; onGone: () => Promise<void> }) {
  const g = useGardenDoc(id);
  const beds = useBeds();
  const yard = useYard();
  /** Phones and touch screens look around and tap for details; drawing is for a mouse. */
  const viewOnly = useMediaQuery("(max-width: 700px), (pointer: coarse)");
  const [picked, setTool] = useState<Tool>("select");
  const today = localToday();
  const plantings = usePlantings(id);
  const seeds = useSeeds();
  const crops = useCrops();
  const companions = useCompanions();
  const plan = usePlan();
  const form = usePlantingDraft(seeds.data, crops.data, today);
  /** While a planting is being edited, the map is for placing its patch and the drawing is left alone. */
  const planting = !!form.draft;
  const [chosenDate, setDate] = useState(today);
  const date = form.value?.date || chosenDate;
  const [mark, setMark] = useState<Mark | null>(null);
  const library = useLibrary();
  const shapeClasses = useShapeClasses();
  const classes = new Map((shapeClasses.data ?? []).map((c) => [c.id, c]));
  /** The library item the stamp tool places. */
  const [stampId, setStampId] = useState<string | null>(null);
  const items = [...(library.data ?? []), ...BUILT_IN_SHAPES];
  const stamping = items.find((i) => i.id === stampId) ?? null;
  const tool: Tool = viewOnly || planting || (picked === "stamp" && !stamping) ? "select" : picked;
  const [kind, setKind] = useState<ShapeKind>("area");
  const [step, setStep] = useState(6);
  const [chosen, setSel] = useState<Selection>(NOTHING);
  const [readout, setReadout] = useState("");
  const root = useRef<HTMLDivElement>(null);
  useFitMap(root, !!g.doc);
  const canvas = useRef<CanvasHandle>(null);

  const doc = g.doc;
  // Undo, delete or ungroup can take away what was selected.
  const sel: Selection = doc ? tidy(doc.nodes, chosen) : NOTHING;
  const selected = doc ? childrenOf(doc.nodes, sel.scope).filter((n) => sel.ids.includes(n.id)) : [];
  const one = selected.length === 1 ? selected[0] : null;

  // A canvas reloaded from elsewhere may no longer have the bed a planting was being placed in.
  const lost = !!doc && !!form.draft && !allShapes(doc.nodes).some((s) => s.id === form.draft!.shapeId);
  useEffect(() => { if (lost) form.close(); }, [lost]); // eslint-disable-line react-hooks/exhaustive-deps
  // Arriving from a link to one bed: select it.
  const focused = useRef<string | null>(null);
  useEffect(() => {
    const path = focus && doc ? pathTo(doc.nodes, focus) : null;
    if (!path || focused.current === focus) return;
    focused.current = focus;
    setSel({ ids: [focus!], scope: path.length > 1 ? path[path.length - 2] : null, points: null, vertex: null });
  }, [focus, !!doc]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = (shapeIds: Set<string>) => (plantings.data ?? []).filter((p) => shapeIds.has(p.shapeId) && p.status !== "removed").length;
  const plural = (n: number) => `${n} planting${n > 1 ? "s" : ""}`;
  const mayUnbed = (shapeId: string) => { const n = current(new Set([shapeId])); return !n || confirm(`This bed has ${plural(n)}. Change its kind anyway? The records are kept, and Undo brings them back.`); };

  const setNodes = (fn: (nodes: GardenNode[]) => GardenNode[]) => g.change((d) => ({ ...d, nodes: fn(d.nodes) }));
  const select = (ids: string[], scope = sel.scope) => setSel({ ids, scope, points: null, vertex: null });

  const add = (node: GardenNode) => { setNodes((ns) => placeNode(ns, node, sel.scope)); select([node.id]); setTool("select"); };
  const remove = () => {
    if (!doc || !sel.ids.length) return;
    if (sel.points && sel.vertex !== null) {
      const s = findNode(doc.nodes, sel.points);
      if (s && s.type === "polygon" && s.points.length > 3) {
        setNodes((ns) => replaceNode(ns, { ...s, points: s.points.filter((_, i) => i !== sel.vertex) }));
        setSel({ ...sel, vertex: null });
      }
      return;
    }
    const n = current(new Set(allShapes(selected).filter((s) => s.kind === "bed").map((s) => s.id)));
    if (n && !confirm(`What you're deleting has ${plural(n)}. Delete it anyway? The records are kept, and Undo brings them back.`)) return;
    setNodes((ns) => removeNodes(ns, new Set(sel.ids))); select([]);
  };
  const group = () => {
    if (!doc || selected.length < 2) return;
    const gid = newId();
    if (!groupNodes(doc.nodes, new Set(sel.ids), sel.scope, gid, "")) return;
    setNodes((ns) => groupNodes(ns, new Set(sel.ids), sel.scope, gid, "") ?? ns);
    select([gid]);
  };
  const ungroup = () => {
    if (!doc || !one || one.type !== "group") return;
    const members = ungroupNode(doc.nodes, one.id)!.members;
    setNodes((ns) => ungroupNode(ns, one.id)?.nodes ?? ns);
    select(members);
  };
  const duplicate = () => {
    if (!doc || !selected.length) return;
    const box = boundsOfAll(selected)!, off = clampMove(box, 24, 24, doc);
    const copies = selected.map((n) => translate(copyNode(n, newId), off.x, off.y));
    setNodes((ns) => copies.reduce((acc, c) => placeNode(acc, c, sel.scope), ns));
    select(copies.map((c) => c.id));
  };
  /** Pick a library item to place, or put it down again. */
  const pickStamp = (item: LibraryItem, byKeyboard: boolean) => {
    if (tool === "stamp" && stampId === item.id) { setTool("select"); return; }
    setStampId(item.id); setTool("stamp");
    // From the keyboard, go to the map, where Enter places the shape.
    if (byKeyboard) canvas.current?.focus();
  };
  const stampAt = (at: Point) => {
    if (!doc || !stamping) return;
    const node = stampItem(stamping, at, step, doc, newId);
    setNodes((ns) => placeNode(ns, node, sel.scope));
    select([node.id]);
  };
  const arrange = (to: "front" | "back") => setNodes((ns) => reorder(ns, new Set(sel.ids), sel.scope, to));
  const nudge = (dx: number, dy: number) => {
    if (!doc || !selected.length) return;
    if (sel.points && sel.vertex !== null) {
      const s = findNode(doc.nodes, sel.points);
      if (s && s.type === "polygon") setNodes((ns) => replaceNode(ns, { ...s, points: s.points.map((p, i) => (i === sel.vertex ? { x: p.x + dx, y: p.y + dy } : p)) }));
      return;
    }
    const off = clampMove(boundsOfAll(selected)!, dx, dy, doc);
    setNodes((ns) => mapNodes(ns, new Set(sel.ids), (n) => translate(n, off.x, off.y)));
  };
  const back = () => {
    if (tool === "stamp") setTool("select");
    else if (sel.points) setSel({ ...sel, points: null, vertex: null });
    else if (sel.ids.length) select([]);
    else if (sel.scope && doc) { const path = pathTo(doc.nodes, sel.scope)!; select([sel.scope], path.length > 1 ? path[path.length - 2] : null); }
    else setTool("select");
  };

  const key = (e: KeyboardEvent) => {
    const at = e.target as HTMLElement;
    if (planting) { if (e.key === "Escape" && !at.closest("input, select, textarea, dialog") && (!form.dirty || confirm("Discard your changes to this planting?"))) form.close(); return; }
    if (e.defaultPrevented || viewOnly || (at !== document.body && !root.current?.contains(at)) || at.closest("input, select, textarea, dialog")) return;
    const k = e.key.toLowerCase(), cmd = e.metaKey || e.ctrlKey;
    const done = () => e.preventDefault();
    if (cmd && k === "z") { done(); if (e.shiftKey) g.redo(); else g.undo(); }
    else if (cmd && k === "y") { done(); g.redo(); }
    else if (cmd && k === "g") { done(); if (e.shiftKey) ungroup(); else group(); }
    else if (cmd && k === "d") { done(); duplicate(); }
    else if (cmd && k === "a") { done(); if (doc) select(childrenOf(doc.nodes, sel.scope).map((n) => n.id)); }
    else if (cmd || e.altKey) return;
    else if (k === "delete" || k === "backspace") { done(); remove(); }
    else if (k === "escape") { done(); back(); }
    else if (k === "enter" && tool === "stamp" && at.closest("svg[role=application]")) { done(); if (canvas.current) stampAt(canvas.current.center()); }
    else if (k.startsWith("arrow") && sel.ids.length) {
      done();
      const d = e.shiftKey ? 12 : step || 1;
      nudge(k === "arrowleft" ? -d : k === "arrowright" ? d : 0, k === "arrowup" ? -d : k === "arrowdown" ? d : 0);
    }
    else if (k === "]") arrange("front");
    else if (k === "[") arrange("back");
    else { const t = TOOLS.find(([, , letter]) => letter.toLowerCase() === k); if (t) setTool(t[0]); }
  };
  const handler = useRef(key);
  handler.current = key;
  useEffect(() => { const on = (e: KeyboardEvent) => handler.current(e); window.addEventListener("keydown", on); return () => window.removeEventListener("keydown", on); }, []);

  if (!doc) return g.loadError ? <LoadError what="this canvas" error={g.loadError} loadedAt={null} retry={async () => g.reload()} /> : <p className="mute">Opening canvas…</p>;

  const names = new Map(beds.data?.beds.map((b) => [b.id, b.name]) ?? []);
  const readings = readingsText(yard.data);
  const bed = form.draft ? allShapes(doc.nodes).find((s) => s.id === form.draft!.shapeId) ?? null : null;
  const reloadPlantings = () => { void plantings.reload(); void seeds.reload(); };
  const around = { shapes: allShapes(doc.nodes), crops: crops.data, companions: companions.data };
  const adviceError = companions.error ?? crops.error;
  const bedIds = new Set(allShapes(doc.nodes).filter((s) => s.kind === "bed").map((s) => s.id));
  const patches = (plantings.data ?? []).filter((p) => bedIds.has(p.shapeId) && p.id !== form.draft?.id && inGroundOn(p, date, today)).map((p) => ({ id: p.id, shapeId: p.shapeId, patch: p.patch, name: p.name, actual: happened(p, date, today) }));
  /** A planting clicked on the map: open it, where its patch can be dragged and resized. */
  const openPlanting = (pid: number) => {
    const p = plantings.data?.find((x) => x.id === pid), path = p && pathTo(doc.nodes, p.shapeId);
    if (!p || !path || viewOnly || (form.dirty && !confirm("Discard your changes to this planting?"))) return;
    if (form.draft) setSel({ ids: [p.shapeId], scope: path.length > 1 ? path[path.length - 2] : null, points: null, vertex: null });
    form.open(editPlanting(p));
  };
  /** A rectangle in the middle of the view, for adding things without a mouse. */
  const addHere = () => {
    const c = canvas.current?.center() ?? { x: doc.widthIn / 2, y: doc.heightIn / 2 };
    const w = Math.min(96, doc.widthIn), h = Math.min(48, doc.heightIn);
    add({ id: newId(), name: "", kind, type: "rect", x: Math.round(Math.min(Math.max(0, c.x - w / 2), doc.widthIn - w)), y: Math.round(Math.min(Math.max(0, c.y - h / 2), doc.heightIn - h)), w, h });
  };

  return (
    <div ref={root}>
      <div className="bar gardenbar">
        <label className="inline">Canvas
          <select value={id} onChange={(e) => open(Number(e.target.value))}>
            {list.map((c) => <option key={c.id} value={c.id}>{c.id === id ? doc.name : c.name}</option>)}
          </select>
        </label>
        <span className="mute">{formatFeet(doc.widthIn)} × {formatFeet(doc.heightIn)}</span>
        {!viewOnly && <button className="btn" onClick={onNew}>New canvas</button>}
        {!viewOnly && <button className="btn" disabled={planting} onClick={() => { void g.retry().then(() => onCopy({ ...list.find((c) => c.id === id)!, name: doc.name })); }}>Duplicate canvas</button>}
        <MapHelp tips={viewOnly ? [{ id: "view", text: "Drag to look around, pinch to zoom, tap for details. Draw and edit on a computer." }] : [...TOOLS.map(([t, label, letter]) => ({ id: t, name: `${label} (${letter})`, text: HINT[t] })), { id: "stamp", name: "Placing a library shape", text: HINT.stamp }]} current={viewOnly ? "view" : tool} />
        <span style={{ flex: 1 }} />
        <SaveNote save={g.save} retry={g.retry} reload={g.reload} />
        {!viewOnly && <>
          <button className="btn" onClick={g.undo} disabled={!g.canUndo || planting} title="Undo (⌘Z)">Undo</button>
          <button className="btn" onClick={g.redo} disabled={!g.canRedo || planting} title="Redo (⇧⌘Z)">Redo</button>
        </>}
      </div>
      {!viewOnly && (
        <fieldset className="bar gardenbar" disabled={planting}>
          <div className="tools" role="group" aria-label="Tool">
            {TOOLS.map(([t, label, letter]) => <button key={t} className="btn" aria-pressed={tool === t} title={`${label} (${letter})`} onClick={() => setTool(t)}>{label}</button>)}
          </div>
          <label className="inline">Draw as
            <select value={kind} onChange={(e) => setKind(e.target.value as ShapeKind)}>{SHAPE_KINDS.map((k) => <option key={k} value={k}>{SHAPE_KIND_LABEL[k]}</option>)}</select>
          </label>
          <label className="inline">Snap
            <select value={step} onChange={(e) => setStep(Number(e.target.value))}>{STEPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </label>
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={group} disabled={selected.length < 2} title="Group (⌘G)">Group</button>
          <button className="btn" onClick={ungroup} disabled={one?.type !== "group"} title="Ungroup (⇧⌘G)">Ungroup</button>
          <button className="btn" onClick={duplicate} disabled={!selected.length} title="Duplicate (⌘D)">Duplicate</button>
          <button className="btn" onClick={() => arrange("front")} disabled={!selected.length} title="Bring to front ( ] )">To front</button>
          <button className="btn" onClick={() => arrange("back")} disabled={!selected.length} title="Send to back ( [ )">To back</button>
          <button className="btn danger" onClick={remove} disabled={!selected.length} title="Delete (⌫)">Delete</button>
        </fieldset>
      )}
      <div className="gardenbody">
        <div className="mapcol">
          <Canvas ref={canvas} doc={doc} tool={tool} kind={kind} step={step} viewOnly={viewOnly} sel={sel} onSel={setSel} onAdd={add} onNodes={setNodes} onReadout={setReadout}
            bedName={(b) => names.get(b)} bedNote={(b) => readings.get(b)} patches={patches}
            placing={bed && form.value ? { shapeId: bed.id, patch: form.value.patch, name: form.value.name } : null} onPatch={(patch) => form.update({ patch })} onOpenPlanting={openPlanting}
            stamp={tool === "stamp" ? stamping : null} onStamp={stampAt} classes={classes} />
          <Timeline date={date} today={today} onDate={setDate} disabled={planting} count={patches.length} plantings={(plantings.data ?? []).filter((p) => bedIds.has(p.shapeId))} />
          {/* measurements while drawing, and how to move a planting's patch, stay in view; how each tool works is under the help button */}
          {(readout || planting) && <p className="maphint" role="status">{readout || "Drag the patch to move it or its handles to resize it; drag elsewhere in the bed to draw it again. Save in the panel when done."}</p>}
        </div>
        <aside className={bed ? "planting" : undefined}>
          {bed ? (
            <PlantingEditor key={form.draft!.id ?? "new"} gardenId={id} form={form} bed={bed} titleOf={(s) => title(s, (b) => names.get(b))} plantings={plantings.data ?? []} seeds={seeds.data} around={around} today={today}
              onSaved={(p) => { form.close(); const path = pathTo(doc.nodes, p.shapeId); if (path) setSel({ ids: [p.shapeId], scope: path.length > 1 ? path[path.length - 2] : null, points: null, vertex: null }); if (!inGroundOn(p, chosenDate, today)) setDate(p.plantedOn ?? p.date); reloadPlantings(); }}
              onRemoved={() => { form.close(); reloadPlantings(); }} />
          ) : <>
          <Inspector doc={doc} selected={selected} sel={sel} onSel={setSel} change={g.change} viewOnly={viewOnly} beds={beds.data} setBeds={() => void beds.reload()} yard={yard.data}
            ungroup={ungroup} group={group} mayUnbed={mayUnbed} classes={classes}
            plantings={(shape) => <>
              <BedPlantings bed={shape} plantings={plantings.data} error={plantings.error} seeds={seeds.data} today={today} viewOnly={viewOnly} onEdit={form.open} onMark={setMark} reload={reloadPlantings} around={around} />
              <BedWaterPanel key={shape.id} bed={shape} gardenId={id} plantings={plantings.data} seeds={seeds.data} crops={crops.data} today={today} yard={yard.data} viewOnly={viewOnly} />
              <BedSlots bed={shape} plantings={plantings.data} plan={plan.data} seeds={seeds.data} today={today} viewOnly={viewOnly} onEdit={form.open} />
            </>}
            onDeleteCanvas={async () => {
              const n = allShapes(doc.nodes).length;
              const p = plantings.data?.length ?? 0;
              if (!confirm(`Delete the canvas ${doc.name}${n ? ` and the ${n} shape${n > 1 ? "s" : ""} on it` : ""}${p ? `, with ${plural(p)} and their history` : ""}? Sensor beds stay. This can't be undone.`)) return;
              await g.stop();
              try { await api.deleteGarden(id); await onGone(); }
              catch (e) { alert(`Couldn't delete the canvas: ${e instanceof Error ? e.message : String(e)}`); g.reload(); }
            }} />
          <ObjectList nodes={doc.nodes} sel={sel} onSel={setSel} bedName={(b) => names.get(b)} onAdd={viewOnly ? undefined : addHere} addLabel={SHAPE_KIND_LABEL[kind]} classes={classes} />
          {!viewOnly && <ShapeLibrary saved={library.data} error={library.error} builtIn={BUILT_IN_SHAPES} reload={library.reload}
            classes={shapeClasses.data ?? []} classError={shapeClasses.error} reloadClasses={shapeClasses.reload}
            picked={tool === "stamp" ? stampId : null} onPick={pickStamp} selected={selected} suggest={one ? (one.type !== "group" && !one.name && !one.bedId && one.classId && classes.get(one.classId)?.name) || title(one, (b) => names.get(b)) : ""} />}
          </>}
        </aside>
      </div>
      {adviceError && <p className="warn" role="status">Rotation and companion advice may be incomplete: {adviceError}</p>}
      {mark && <MarkDialog mark={mark} today={today} onClose={() => setMark(null)} onDone={() => { setMark(null); reloadPlantings(); }} />}
    </div>
  );
}


/** Drop whatever in the selection no longer exists. */
function tidy(nodes: GardenNode[], s: Selection): Selection {
  const scope = s.scope && findNode(nodes, s.scope)?.type === "group" ? s.scope : null;
  const here = new Set(childrenOf(nodes, scope).map((n) => n.id));
  const ids = s.ids.filter((i) => here.has(i));
  const p = s.points && ids.includes(s.points) ? findNode(nodes, s.points) : null;
  return { scope, ids, points: p?.type === "polygon" ? p.id : null, vertex: p?.type === "polygon" && s.vertex !== null && s.vertex < p.points.length ? s.vertex : null };
}

function SaveNote({ save, retry, reload }: { save: { state: string; error?: string }; retry: () => void; reload: () => void }) {
  if (save.state === "conflict") return <span className="err" role="alert">{save.error} <button className="btn" onClick={() => { if (confirm("Load the saved canvas? Your latest changes here will be lost.")) reload(); }}>Reload canvas</button></span>;
  if (save.state === "failed") return <span className="err" role="alert">Not saved: {save.error} <button className="btn" onClick={retry}>Try again</button></span>;
  return <span className="mute" role="status">{save.state === "saving" ? "Saving…" : "Saved"}</span>;
}
