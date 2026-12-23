import { useEffect, useState } from "react";
import {
  BED_NAME_MAX, CANVAS_MAX_IN, CANVAS_MIN_IN, GARDEN_NAME_MAX, MIN_SIDE_IN, SHAPE_KINDS, SHAPE_KIND_LABEL, SHAPE_NAME_MAX, SUN_LABEL, SUN_LEVELS, allShapes, bounds, boundsOfAll,
  clampMove, formatFeet, mapNodes, parseFeet, pathTo, replaceNode, setBounds, shapeArea, toPolygon, translate, withClass, withKind,
} from "@seedplan/core";
import type { BedsView, Box, GardenDoc, GardenNode, Shape, ShapeKind, YardView } from "@seedplan/core";
import { api } from "../../api";
import { DripForm } from "./BedWater";
import type { Selection } from "./GardenPage";
import { classColours, classOf, readingsText, title, type BedNote, type Classes } from "./shared";

const swatch = (s: Shape, classes: Classes) => { const c = classColours(s, classes); return c && { background: c.fill, borderColor: c.stroke }; };

/** A text field that takes effect on Enter or on leaving it, so one edit is one undo step. */
function Field({ label, value, onCommit, ...input }: { label: string; value: string; onCommit: (text: string) => boolean | void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [text, setText] = useState(value);
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(value); setBad(false); }, [value]);
  const commit = () => { if (text === value) { setBad(false); return; } if (onCommit(text) === false) setBad(true); else setBad(false); };
  return (
    <label className="f">{label}
      <input {...input} value={text} aria-invalid={bad || undefined} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); else if (e.key === "Escape") { setText(value); setBad(false); } }} />
    </label>
  );
}

/** A length in feet and inches. */
export function Length({ label, value, min = -Infinity, max = CANVAS_MAX_IN, onCommit }: { label: string; value: number; min?: number; max?: number; onCommit: (inches: number) => void }) {
  return <Field label={label} value={formatFeet(value)} onCommit={(t) => { const v = parseFeet(t); if (v === null || v < min || v > max) return false; onCommit(v); }} />;
}

type Props = {
  doc: GardenDoc; selected: GardenNode[]; sel: Selection; onSel: (s: Selection) => void; change: (fn: (d: GardenDoc) => GardenDoc) => void; viewOnly: boolean;
  beds: BedsView | null; setBeds: () => void; yard: YardView | null; group: () => void; ungroup: () => void; onDeleteCanvas: () => void;
  /** What's planted in a bed. */
  plantings: (bed: Shape) => React.ReactNode;
  /** Asks before a shape stops being a bed while it has plantings. */
  mayUnbed: (shapeId: string) => boolean;
  /** Shape classes, by id. */
  classes: Classes;
};

export function Inspector(p: Props) {
  const { doc, selected, sel, onSel } = p;
  const bedName = (id: string) => p.beds?.beds.find((b) => b.id === id)?.name;
  const one = selected.length === 1 ? selected[0] : null;
  const path = sel.scope ? pathTo(doc.nodes, sel.scope) : null;
  return (
    <section className="card inspector" aria-label="Details">
      {sel.scope && (
        <p className="note">Editing inside a group.{" "}
          <button className="btn" onClick={() => onSel({ ids: [sel.scope!], scope: path && path.length > 1 ? path[path.length - 2] : null, points: null, vertex: null })}>Done</button>
        </p>
      )}
      {one ? (one.type === "group" ? <GroupDetails key={one.id} {...p} node={one} /> : <ShapeDetails key={one.id} {...p} shape={one} />)
        : selected.length > 1 ? (
          <>
            <h2>{selected.length} objects selected</h2>
            <ul>{selected.map((n) => <li key={n.id}>{title(n, bedName)}</li>)}</ul>
            {!p.viewOnly && <button className="btn primary" onClick={p.group}>Group them</button>}
          </>
        ) : <CanvasDetails {...p} />}
    </section>
  );
}

function CanvasDetails({ doc, change, viewOnly, onDeleteCanvas }: Props) {
  const outside = (() => { const b = boundsOfAll(doc.nodes); return !!b && (b.x < 0 || b.y < 0 || b.x + b.w > doc.widthIn || b.y + b.h > doc.heightIn); })();
  if (viewOnly) return <><h2>{doc.name}</h2><p className="mute">{formatFeet(doc.widthIn)} × {formatFeet(doc.heightIn)} · tap an object for details</p></>;
  return (
    <>
      <h2>Canvas</h2>
      <div className="fields">
        <Field label="Name" value={doc.name} maxLength={GARDEN_NAME_MAX} onCommit={(t) => { if (!t.trim()) return false; change((d) => ({ ...d, name: t.trim() })); }} />
        <div className="pair">
          <Length label="Width" value={doc.widthIn} min={CANVAS_MIN_IN} onCommit={(v) => change((d) => ({ ...d, widthIn: v }))} />
          <Length label="Depth" value={doc.heightIn} min={CANVAS_MIN_IN} onCommit={(v) => change((d) => ({ ...d, heightIn: v }))} />
        </div>
      </div>
      {outside && <p className="warn">Some objects lie beyond the edge of the canvas.</p>}
      <button className="btn danger" onClick={onDeleteCanvas}>Delete canvas</button>
    </>
  );
}

/** Position and size, the same for a shape or a group. */
function Placement({ node, doc, change }: { node: GardenNode; doc: GardenDoc; change: Props["change"] }) {
  const b = bounds(node);
  const edit = (fn: (n: GardenNode) => GardenNode) => change((d) => ({ ...d, nodes: mapNodes(d.nodes, new Set([node.id]), fn) }));
  const size = (to: Partial<Box>) => edit((n) => setBounds(n, { ...bounds(n), ...to }));
  const place = (dx: number, dy: number) => edit((n) => { const off = clampMove(bounds(n), dx, dy, doc); return translate(n, off.x, off.y); });
  return (
    <>
      <div className="pair">
        <Length label="From left" value={b.x} onCommit={(v) => place(v - b.x, 0)} />
        <Length label="From top" value={b.y} onCommit={(v) => place(0, v - b.y)} />
      </div>
      <div className="pair">
        <Length label="Width" value={b.w} min={MIN_SIDE_IN} onCommit={(v) => size({ w: v })} />
        <Length label="Depth" value={b.h} min={MIN_SIDE_IN} onCommit={(v) => size({ h: v })} />
      </div>
    </>
  );
}

const squareFeet = (s: Shape) => { const a = shapeArea(s) / 144; return `${a < 10 ? a.toFixed(1) : Math.round(a).toLocaleString()} sq ft`; };

function GroupDetails(p: Props & { node: Extract<GardenNode, { type: "group" }> }) {
  const { node, doc, change } = p;
  const shapes = allShapes([node]);
  if (p.viewOnly) return <><h2>{node.name || "Group"}</h2><p className="mute">{shapes.length} shapes · {formatFeet(bounds(node).w)} × {formatFeet(bounds(node).h)}</p></>;
  return (
    <>
      <h2>Group <span className="mute">· {node.children.length} objects</span></h2>
      <div className="fields">
        <Field label="Name" value={node.name} maxLength={SHAPE_NAME_MAX} placeholder="optional" onCommit={(t) => change((d) => ({ ...d, nodes: replaceNode(d.nodes, { ...node, name: t.trim() }) }))} />
        <Placement node={node} doc={doc} change={change} />
      </div>
      <div className="bar">
        <button className="btn" onClick={p.ungroup}>Ungroup</button>
        <button className="btn" onClick={() => p.onSel({ scope: node.id, ids: [], points: null, vertex: null })}>Edit inside</button>
      </div>
    </>
  );
}

function ShapeDetails(p: Props & { shape: Shape }) {
  const { shape: s, doc, change, sel, onSel, viewOnly } = p;
  const [error, setError] = useState<string | null>(null);
  const bed = s.bedId ? p.beds?.beds.find((b) => b.id === s.bedId) : undefined;
  const name = bed?.name ?? s.name;
  const edit = (fn: (s: Shape) => Shape) => change((d) => ({ ...d, nodes: mapNodes(d.nodes, new Set([s.id]), (n) => fn(n as Shape)) }));
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const rename = (t: string) => {
    const next = t.trim();
    setError(null);
    if (!bed) { edit((x) => ({ ...x, name: next })); return; }
    if (!next) return false;
    // A linked bed has one name, kept with the bed.
    api.saveBed(bed.id, { name: next }).then(() => { edit((x) => ({ ...x, name: next })); p.setBeds(); }, fail);
  };
  const setKind = (kind: ShapeKind) => { if (s.kind === "bed" && kind !== "bed" && !p.mayUnbed(s.id)) return; edit((x) => withKind(x, kind, [...p.classes.values()])); };
  const cls = classOf(s, p.classes);
  const setClass = (id: string) => {
    const c = p.classes.get(id) ?? null;
    if (c && s.kind === "bed" && c.kind !== "bed" && !p.mayUnbed(s.id)) return;
    edit((x) => withClass(x, c));
  };
  const note = s.bedId ? readingsText(p.yard).get(s.bedId) : undefined;
  const kindAndClass = <>
    <label className="f">Kind<select value={s.kind} onChange={(e) => setKind(e.target.value as ShapeKind)}>{SHAPE_KINDS.map((k) => <option key={k} value={k}>{SHAPE_KIND_LABEL[k]}</option>)}</select></label>
    <label className="f">Class
      <select value={cls?.id ?? ""} onChange={(e) => setClass(e.target.value)}>
        <option value="">None ({SHAPE_KIND_LABEL[s.kind].toLowerCase()} colours)</option>
        {[...p.classes.values()].map((c) => <option key={c.id} value={c.id}>{c.name}{c.kind !== s.kind ? ` (${SHAPE_KIND_LABEL[c.kind].toLowerCase()})` : ""}</option>)}
      </select>
    </label>
  </>;
  const pointsBar = <>
    <div className="bar">
      {s.type === "polygon" ? <>
        <button className="btn" aria-pressed={sel.points === s.id} onClick={() => onSel({ ...sel, ids: [s.id], points: sel.points === s.id ? null : s.id, vertex: null })}>{sel.points === s.id ? "Done editing points" : "Edit points"}</button>
        <label><input type="checkbox" checked={s.smooth} onChange={(e) => edit((x) => ({ ...x, smooth: e.target.checked }) as Shape)} />Smooth curve</label>
      </> : <button className="btn" onClick={() => { edit(toPolygon); onSel({ ...sel, ids: [s.id], points: s.id, vertex: null }); }}>Edit points</button>}
    </div>
    {sel.points === s.id && <p className="note">Drag a point to move it, or a small dot between two points to add one. Backspace removes the selected point.</p>}
  </>;

  if (s.kind === "bed") return <BedDetails {...p} name={name} cls={cls} note={note} settings={<>
    <div className="fields">
      <Field label={bed ? "Bed name" : "Name"} value={name} maxLength={bed ? BED_NAME_MAX : SHAPE_NAME_MAX} placeholder="optional" onCommit={rename} />
      {kindAndClass}
      <label className="f">Sun it gets
        <select value={s.sun ?? ""} onChange={(e) => edit((x) => { const { sun: _was, ...rest } = x; void _was; return (e.target.value ? { ...rest, sun: e.target.value } : rest) as Shape; })}>
          <option value="">Not set (no sun warnings)</option>
          {SUN_LEVELS.map((l) => <option key={l} value={l}>{SUN_LABEL[l]}</option>)}
        </select>
      </label>
      <Placement node={s} doc={doc} change={change} />
    </div>
    {error && <p className="err" role="alert">{error}</p>}
    {pointsBar}
    <DripForm key={JSON.stringify(s.drip ?? null)} drip={s.drip} onDrip={(drip) => edit((x) => { const { drip: _was, ...rest } = x; void _was; return (drip ? { ...rest, drip } : rest) as Shape; })} />
    <BedLink {...p} link={(bedId, bedName) => edit((x) => ({ ...x, bedId, name: bedName }))} unlink={() => edit((x) => { const { bedId: _gone, ...rest } = x; void _gone; return rest as Shape; })} />
  </>} />;

  if (viewOnly) {
    return (
      <>
        <h2>{name || cls?.name || SHAPE_KIND_LABEL[s.kind]}</h2>
        <p className="mute">{cls?.name ?? SHAPE_KIND_LABEL[s.kind]} · {formatFeet(bounds(s).w)} × {formatFeet(bounds(s).h)} · {squareFeet(s)}</p>
        {note && <p className={note.low ? "err" : ""}>Soil: {note.text}</p>}
      </>
    );
  }
  return (
    <>
      <h2>{cls?.name ?? SHAPE_KIND_LABEL[s.kind]} <span className="mute">· {squareFeet(s)}</span></h2>
      <div className="fields">
        <Field label={bed ? "Bed name" : "Name"} value={name} maxLength={bed ? BED_NAME_MAX : SHAPE_NAME_MAX} placeholder="optional" onCommit={rename} />
        {kindAndClass}
        <Placement node={s} doc={doc} change={change} />
      </div>
      {error && <p className="err" role="alert">{error}</p>}
      {pointsBar}
    </>
  );
}

/**
 * A bed leads with what's in it and what needs doing; its name, shape, sun and sensor link are set under Bed settings,
 * open at first only for a bed with no name yet or while its points are being edited.
 */
function BedDetails(p: Props & { shape: Shape; name: string; cls: ReturnType<typeof classOf>; note: BedNote | undefined; settings: React.ReactNode }) {
  const { shape: s, name, cls, note, viewOnly } = p;
  const editingPoints = p.sel.points === s.id;
  const [open, setOpen] = useState(!name);
  const b = bounds(s);
  const facts = [cls?.name ?? SHAPE_KIND_LABEL[s.kind], `${formatFeet(b.w)} × ${formatFeet(b.h)}`, squareFeet(s), s.sun ? SUN_LABEL[s.sun] : "sun not set"];
  return (
    <>
      <h2>{name || cls?.name || SHAPE_KIND_LABEL[s.kind]}</h2>
      <p className="bedfacts">{facts.join(" · ")}</p>
      {note && <p className={note.low ? "err" : undefined}>Soil: {note.text}</p>}
      {p.plantings(s)}
      {!viewOnly && (
        <details className="bedsettings" open={open || editingPoints} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>Bed settings</summary>
          {p.settings}
        </details>
      )}
    </>
  );
}

/** Ties a bed on the map to one of the named beds that soil sensors are assigned to. */
function BedLink({ shape: s, doc, beds, setBeds, yard, link, unlink }: Props & { shape: Shape; link: (id: string, name: string) => void; unlink: () => void }) {
  const [name, setName] = useState(s.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!beds) return <p className="mute">Loading beds…</p>;
  const bed = beds.beds.find((b) => b.id === s.bedId);
  if (bed) {
    const note = readingsText(yard).get(bed.id);
    return (
      <div className="bedlink">
        <h3>Sensor bed</h3>
        <p className={note?.low ? "err" : ""}>{note ? `Soil: ${note.text}` : bed.sensorKeys.length ? "Waiting for readings." : "No soil sensor in this bed yet."}</p>
        <p className="note">Sensors and alerts are set under <a href="#settings">Settings → Beds</a>.</p>
        <button className="btn" onClick={unlink}>Unlink</button>
      </div>
    );
  }
  const taken = new Set(allShapes(doc.nodes).flatMap((x) => (x.bedId ? [x.bedId] : [])));
  const free = beds.beds.filter((b) => !taken.has(b.id));
  const create = (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    api.addBed({ name }).then((v) => {
      const wanted = name.replace(/\s+/g, " ").trim(), made = v.beds.find((b) => b.name === wanted);
      if (made) link(made.id, made.name);
      setBeds();
    }, (x) => setError(x instanceof Error ? x.message : String(x))).finally(() => setBusy(false));
  };
  return (
    <div className="bedlink">
      <h3>Sensor bed</h3>
      {s.bedId && <p className="warn">The bed this shape was linked to has been deleted.</p>}
      <p className="note">Link this shape to a named bed so it can show soil readings.</p>
      <form className="bar" onSubmit={create}>
        <label className="f grow">New bed<input value={name} maxLength={BED_NAME_MAX} placeholder="e.g. Back Yard Greens" onChange={(e) => setName(e.target.value)} /></label>
        <button className="btn primary" disabled={!name.trim() || busy}>Create</button>
      </form>
      {free.length > 0 && (
        <label className="f">Or link an existing bed
          <select value="" onChange={(e) => { const b = free.find((x) => x.id === e.target.value); if (b) link(b.id, b.name); }}>
            <option value="">Choose…</option>
            {free.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}
      {error && <p className="err" role="alert">{error}</p>}
    </div>
  );
}

/** Everything on the canvas, front-most first: the way to select without a mouse, and to reach covered objects. */
export function ObjectList({ nodes, sel, onSel, bedName, onAdd, addLabel, classes }: { nodes: GardenNode[]; sel: Selection; onSel: (s: Selection) => void; bedName: (id: string) => string | undefined; onAdd?: () => void; addLabel: string; classes: Classes }) {
  const rows = (list: GardenNode[], scope: string | null): React.ReactNode => [...list].reverse().map((n) => {
    const on = sel.scope === scope && sel.ids.includes(n.id);
    return (
      <li key={n.id}>
        <button aria-pressed={on} onClick={(e) => {
          const more = (e.shiftKey || e.metaKey) && sel.scope === scope;
          onSel({ scope, ids: more ? (on ? sel.ids.filter((i) => i !== n.id) : [...sel.ids, n.id]) : [n.id], points: null, vertex: null });
        }}>
          {n.type !== "group" && <i className={`swatch ${n.kind}`} aria-hidden="true" style={swatch(n, classes)} />}
          <span>{title(n, bedName)}</span>
          {n.type !== "group" && <span className="mute">{classOf(n, classes)?.name ?? SHAPE_KIND_LABEL[n.kind]}</span>}
        </button>
        {n.type === "group" && <ul>{rows(n.children, n.id)}</ul>}
      </li>
    );
  });
  return (
    <section className="card objects" aria-label="Objects">
      <h2>Objects</h2>
      {nodes.length === 0 ? <p className="mute">Nothing drawn yet.</p> : <ul>{rows(nodes, null)}</ul>}
      {onAdd && <><button className="btn" onClick={onAdd}>Add a rectangle</button> <span className="note">as {addLabel.toLowerCase()}</span><p className="note">Shift-click to select several.</p></>}
    </section>
  );
}
