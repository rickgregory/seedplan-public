import { useState } from "react";
import { SHAPE_KINDS, SHAPE_KIND_LABEL, SHAPE_NAME_MAX, allShapes, formatFeet, itemSize, polygonPath } from "@seedplan/core";
import type { GardenNode, LibraryItem, Shape, ShapeClass, ShapeClassInput, ShapeKind } from "@seedplan/core";
import { api } from "../../api";
import { Dialog } from "../Dialog";
import { classColours, type Classes } from "./shared";

/** The outline of a shape in canvas inches, for a thumbnail drawn with a viewBox. */
function path(s: Shape) {
  if (s.type === "polygon") return polygonPath(s.points, s.smooth);
  if (s.type === "rect") return `M ${s.x} ${s.y} h ${s.w} v ${s.h} h ${-s.w} Z`;
  const rx = s.w / 2, ry = s.h / 2;
  return `M ${s.x} ${s.y + ry} a ${rx} ${ry} 0 1 0 ${s.w} 0 a ${rx} ${ry} 0 1 0 ${-s.w} 0 Z`;
}

function Thumb({ item, classes }: { item: LibraryItem; classes: Classes }) {
  const b = itemSize(item), side = Math.max(b.w, b.h, 1), pad = side * 0.08;
  // Square, with the item centred in it, so a long bed still reads as long.
  const x = b.x - (side - b.w) / 2 - pad, y = b.y - (side - b.h) / 2 - pad;
  return (
    <svg className="thumb" viewBox={`${x} ${y} ${side + pad * 2} ${side + pad * 2}`} aria-hidden="true">
      {allShapes(item.nodes).map((s, i) => <path key={i} d={path(s)} className={s.kind} style={classColours(s, classes)} />)}
    </svg>
  );
}

const Swatch = ({ c }: { c: { fill: string; stroke: string } }) => <i className="classswatch" aria-hidden="true" style={{ background: c.fill, borderColor: c.stroke }} />;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** The one shape an item or selection is, if it is a single shape rather than several or a group. */
const single = (nodes: GardenNode[]): Shape | null => (nodes.length === 1 && nodes[0].type !== "group" ? nodes[0] : null);

/** Choose a class, or none. */
function ClassPicker({ value, onChange, classes, label = "Class" }: { value: string; onChange: (id: string) => void; classes: ShapeClass[]; label?: string }) {
  return (
    <label className="f">{label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">None</option>
        {classes.map((c) => <option key={c.id} value={c.id}>{c.name} ({SHAPE_KIND_LABEL[c.kind].toLowerCase()})</option>)}
      </select>
    </label>
  );
}

type Props = {
  saved: LibraryItem[] | null; error: string | null; builtIn: LibraryItem[]; reload: () => Promise<boolean>;
  /** Shape classes, in name order, and loading them again after a change. */
  classes: ShapeClass[]; classError: string | null; reloadClasses: () => Promise<boolean>;
  /** The item being placed, if the stamp tool is on. */
  picked: string | null; onPick: (item: LibraryItem, byKeyboard: boolean) => void;
  /** What is selected on the map, which can be saved; and a name to offer for it. */
  selected: GardenNode[]; suggest: string;
};

export function ShapeLibrary({ saved, error, builtIn, reload, classes, classError, reloadClasses, picked, onPick, selected, suggest }: Props) {
  const [editing, setEditing] = useState<LibraryItem | null>(null);
  const [classForm, setClassForm] = useState<ShapeClass | "new" | null>(null);
  const byId: Classes = new Map(classes.map((c) => [c.id, c]));
  const row = (item: LibraryItem) => {
    const b = itemSize(item), one = single(item.nodes), cls = one?.classId ? byId.get(one.classId) : undefined;
    const size = `${formatFeet(b.w)} × ${formatFeet(b.h)}`;
    return (
      <li key={item.id}>
        <button aria-pressed={picked === item.id} onClick={(e) => onPick(item, e.detail === 0)} title={`Place ${item.name}${item.builtIn ? "" : ` (${cls ? `${cls.name}, ` : ""}${size})`}`}>
          <Thumb item={item} classes={byId} />
          <span>{item.name}</span>
          {!item.builtIn && <span className="mute">{size}</span>}
        </button>
        {!item.builtIn && <>
          <button className="icon" aria-label={`Rename or change the class of ${item.name}`} title="Rename or change class" onClick={() => setEditing(item)}>Edit</button>
          <button className="icon remove" aria-label={`Delete ${item.name} from the library`} title="Delete from the library" onClick={async () => {
            if (!confirm(`Delete ${item.name} from the library? Copies already on a canvas stay.`)) return;
            try { await api.deleteFromLibrary(item.id); } catch (e) { alert(`Couldn't delete it: ${message(e)}`); }
            await reload();
          }}>×</button>
        </>}
      </li>
    );
  };
  return (
    <section className="card library" aria-label="Shape library">
      <h2>Shape library</h2>
      <p className="note">Pick a shape, then click the map to place it at its real size, or press Enter to put it in the middle. Keep placing more; Esc to stop.</p>
      <h3>Yours</h3>
      {error && <p className="err" role="alert">Couldn't load your saved shapes: {error}</p>}
      {saved && saved.length > 0 ? <ul>{saved.map(row)}</ul> : !error && <p className="note">Select things on the map and save them here to reuse on any canvas.</p>}
      {selected.length > 0 && <SaveForm key={selected.map((n) => n.id).join()} selected={selected} suggest={suggest} saved={saved ?? []} classes={classes} reload={reload} />}
      <details className="classes">
        <summary>Classes <span className="mute">· {classes.length}</span></summary>
        <p className="note">Shapes in the same class share a background and border, wherever they are. Change a class and all of them change.</p>
        {classError && <p className="err" role="alert">Couldn't load classes: {classError}</p>}
        <ul>
          {classes.map((c) => (
            <li key={c.id}>
              <button onClick={() => setClassForm(c)} title={`Edit ${c.name}`}>
                <Swatch c={c} /><span>{c.name}</span><span className="mute">{SHAPE_KIND_LABEL[c.kind]}</span>
              </button>
            </li>
          ))}
        </ul>
        <button className="btn" onClick={() => setClassForm("new")}>New class</button>
      </details>
      <h3>Ready-made</h3>
      <ul>{builtIn.map(row)}</ul>
      {editing && <EditItem item={editing} saved={saved ?? []} classes={classes} onClose={() => setEditing(null)} reload={reload} />}
      {classForm && <ClassForm cls={classForm === "new" ? null : classForm} classes={classes} onClose={() => setClassForm(null)} reload={async () => { await reloadClasses(); await reload(); return true; }} />}
    </section>
  );
}

function SaveForm({ selected, suggest, saved, classes, reload }: { selected: GardenNode[]; suggest: string; saved: LibraryItem[]; classes: ShapeClass[]; reload: () => Promise<boolean> }) {
  const one = single(selected);
  const [name, setName] = useState(suggest.slice(0, SHAPE_NAME_MAX));
  // Follows the class the shape has on the map (which can change while the form is open) until one is picked here.
  const [chosen, setClassId] = useState<string | null>(null);
  const classId = chosen ?? (one?.classId && classes.some((c) => c.id === one.classId) ? one.classId : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const taken = saved.some((i) => i.name.toLowerCase() === name.trim().toLowerCase());
  return (
    <form className="savelib" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true); setError(null);
      try { await api.addToLibrary({ name: name.trim(), nodes: selected, ...(one ? { classId: classId || null } : {}) }); await reload(); setDone(name.trim()); }
      catch (x) { setError(message(x)); }
      finally { setBusy(false); }
    }}>
      <label className="f">Save the selection as
        <input value={name} maxLength={SHAPE_NAME_MAX} onChange={(e) => { setName(e.target.value); setDone(null); }} placeholder="e.g. Bed with trellis" aria-invalid={taken || undefined} />
      </label>
      {one && <ClassPicker value={classId} onChange={(id) => { setClassId(id); setDone(null); }} classes={classes} />}
      <button className="btn" disabled={!name.trim() || taken || busy}>Save to library</button>
      {taken && !done && <p className="note">There's already a shape with that name.</p>}
      {done && <p className="note" role="status">Saved {done}.</p>}
      {error && <p className="err" role="alert">{error}</p>}
      {!done && !taken && <p className="note">Links to sensor beds and sun settings aren't saved; plantings stay on this canvas.</p>}
    </form>
  );
}

function EditItem({ item, saved, classes, onClose, reload }: { item: LibraryItem; saved: LibraryItem[]; classes: ShapeClass[]; onClose: () => void; reload: () => Promise<boolean> }) {
  const one = single(item.nodes);
  const was = one?.classId && classes.some((c) => c.id === one.classId) ? one.classId : "";
  const [name, setName] = useState(item.name);
  const [classId, setClassId] = useState(was);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const taken = saved.some((i) => i.id !== item.id && i.name.toLowerCase() === name.trim().toLowerCase());
  return (
    <Dialog title={`Edit ${item.name}`} dirty={name !== item.name || classId !== was} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true); setError(null);
        try { await api.saveLibraryItem(item.id, { name: name.trim(), ...(one ? { classId: classId || null } : {}) }); await reload(); onClose(); }
        catch (x) { setError(message(x)); setBusy(false); }
      }}>
        <div className="grid">
          <label className="f">Name<input value={name} maxLength={SHAPE_NAME_MAX} onChange={(e) => setName(e.target.value)} aria-invalid={taken || undefined} /></label>
          {one ? <ClassPicker value={classId} onChange={setClassId} classes={classes} />
            : <p className="note">This holds {allShapes(item.nodes).length} shapes, so it has no class of its own. Each shape keeps the class it had when saved.</p>}
        </div>
        {taken && <p className="err">There's already a shape with that name.</p>}
        {error && <p className="err" role="alert">{error}</p>}
        <p className="note">Copies already on a canvas don't change.</p>
        <div className="bar" style={{ marginBottom: 0 }}>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!name.trim() || taken || busy}>Save</button>
        </div>
      </form>
    </Dialog>
  );
}

function ClassForm({ cls, classes, onClose, reload }: { cls: ShapeClass | null; classes: ShapeClass[]; onClose: () => void; reload: () => Promise<boolean> }) {
  const start: ShapeClassInput = cls ?? { name: "", kind: "bed", fill: "#d9bd93", stroke: "#5f664c" };
  const [v, setV] = useState<ShapeClassInput>(start);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (to: Partial<ShapeClassInput>) => setV((o) => ({ ...o, ...to }));
  const taken = classes.some((c) => c.id !== cls?.id && c.name.toLowerCase() === v.name.trim().toLowerCase());
  const dirty = JSON.stringify(v) !== JSON.stringify(start);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); await reload(); onClose(); } catch (x) { setError(message(x)); setBusy(false); }
  };
  return (
    <Dialog title={cls ? `Edit ${cls.name}` : "New class"} dirty={dirty} onClose={onClose}>
      <form className="classform" onSubmit={(e) => { e.preventDefault(); void run(() => (cls ? api.saveShapeClass(cls.id, { ...v, name: v.name.trim() }) : api.addShapeClass({ ...v, name: v.name.trim() }))); }}>
        <div className="grid">
          <label className="f">Name<input value={v.name} maxLength={SHAPE_NAME_MAX} placeholder="e.g. Raised bed" onChange={(e) => set({ name: e.target.value })} aria-invalid={taken || undefined} /></label>
          <label className="f">Kind<select value={v.kind} onChange={(e) => set({ kind: e.target.value as ShapeKind })}>{SHAPE_KINDS.map((k) => <option key={k} value={k}>{SHAPE_KIND_LABEL[k]}</option>)}</select></label>
          <label className="f">Background<input type="color" value={v.fill} onChange={(e) => set({ fill: e.target.value })} /></label>
          <label className="f">Border<input type="color" value={v.stroke} onChange={(e) => set({ stroke: e.target.value })} /></label>
        </div>
        <div className="preview" aria-hidden="true"><Swatch c={v} /><span>{v.name.trim() || "Preview"}</span></div>
        {cls && cls.kind !== v.kind && <p className="note">A new kind applies to shapes you place from now on. Shapes already on a canvas keep their kind until you choose this class for them again.</p>}
        {taken && <p className="err">There's already a class with that name.</p>}
        {error && <p className="err" role="alert">{error}</p>}
        <div className="bar" style={{ marginBottom: 0 }}>
          {cls && <button type="button" className="btn danger" disabled={busy} onClick={() => {
            if (confirm(`Delete the class ${cls.name}? Its shapes stay, in the plain colours of their kind.`)) void run(() => api.deleteShapeClass(cls.id));
          }}>Delete class</button>}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!v.name.trim() || taken || busy}>{cls ? "Save" : "Add class"}</button>
        </div>
      </form>
    </Dialog>
  );
}
