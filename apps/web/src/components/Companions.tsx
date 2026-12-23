import { useState } from "react";
import { pairKey } from "@seedplan/core";
import type { Companion, CompanionInput, CropProfile } from "@seedplan/core";
import { api } from "../api";
import { useUnsaved } from "../hooks";
import { Status } from "./Status";

type Msg = { text: string; bad?: boolean };
type Props = { crop: CropProfile; crops: CropProfile[]; pairs: Companion[]; error: string | null; reload: () => Promise<boolean>; suggest: () => void; suggestion: Msg | null };
const KIND = { good: "Good neighbours", bad: "Poor neighbours" } as const;

/** Which plants do well or badly beside this one; the garden map warns from this list. */
export function Companions({ crop, crops, pairs, error, reload, suggest, suggestion }: Props) {
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false);
  const name = (id: string) => crops.find((c) => c.id === id)?.name ?? id;
  const other = (p: Companion) => (p.cropA === crop.id ? p.cropB : p.cropA);
  const mine = pairs.filter((p) => p.cropA === crop.id || p.cropB === crop.id).sort((a, b) => name(other(a)).localeCompare(name(other(b))));
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setMsg(null);
    try { await fn(); await reload(); setEditing(null); }
    catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); }
    finally { setBusy(false); }
  };
  return (
    <section className="companions" aria-label="Companions">
      <h3>Companions</h3>
      {error && <p className="err">Couldn't load companion pairs: {error} <button className="btn" onClick={() => void reload()}>Try again</button></p>}
      {!error && mine.length === 0 && editing !== "new" && <p className="mute">Nothing on file for this plant.</p>}
      <ul>
        {mine.map((p) => (
          <li key={p.id}>
            {editing === p.id ? <PairForm crop={crop} crops={crops} pairs={pairs} start={p} busy={busy} onCancel={() => setEditing(null)} onSave={(v) => void run(() => api.saveCompanion(p.id, v))} /> : <>
              <div><b>{name(other(p))}</b> <span className={`chip ${p.kind === "bad" ? "warn" : "ok"}`}>{KIND[p.kind]}</span>{" "}
                {p.source === "llm" ? <span className={`chip ${p.reviewed ? "" : "warn"}`}>AI{p.reviewed ? ", reviewed" : ", unreviewed"}</span> : <span className="chip">yours</span>}</div>
              <div className="mute">{p.reason}</div>
              <div className="bar">
                {!p.reviewed && <button className="btn" disabled={busy} onClick={() => void run(() => api.reviewCompanion(p.id))}>Mark reviewed</button>}
                <button className="btn" aria-label={`Edit pair with ${name(other(p))}`} onClick={() => setEditing(p.id)}>Edit</button>
                <button className="btn danger" disabled={busy} aria-label={`Remove pair with ${name(other(p))}`} onClick={() => confirm(`Remove ${name(other(p))} from ${crop.name}'s companions?`) && void run(() => api.deleteCompanion(p.id))}>Remove</button>
              </div>
            </>}
          </li>
        ))}
      </ul>
      {editing === "new" ? <PairForm crop={crop} crops={crops} pairs={pairs} start={null} busy={busy} onCancel={() => setEditing(null)} onSave={(v) => void run(() => api.addCompanion(v))} />
        : <div className="bar">
          <button className="btn" onClick={() => setEditing("new")}>+ Add a pair</button>
          <button className="btn" title="Asks your AI provider (Settings) about the plants you've placed on the garden map" onClick={suggest}>Suggest pairs (AI)</button>
        </div>}
      <Status msg={msg ?? suggestion} />
    </section>
  );
}

function PairForm({ crop, crops, pairs, start, busy, onSave, onCancel }: { crop: CropProfile; crops: CropProfile[]; pairs: Companion[]; start: Companion | null; busy: boolean; onSave: (v: CompanionInput) => void; onCancel: () => void }) {
  const first = start ? (start.cropA === crop.id ? start.cropB : start.cropA) : "";
  const [with_, setWith] = useState(first);
  const [kind, setKind] = useState<Companion["kind"]>(start?.kind ?? "good");
  const [reason, setReason] = useState(start?.reason ?? "");
  useUnsaved(with_ !== first || reason !== (start?.reason ?? "") || kind !== (start?.kind ?? "good"));
  const used = new Set(pairs.filter((p) => p.id !== start?.id).map((p) => pairKey(p.cropA, p.cropB)));
  const choices = crops.filter((c) => c.id !== crop.id && !used.has(pairKey(crop.id, c.id))).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <form className="pairform" onSubmit={(e) => { e.preventDefault(); onSave({ cropA: crop.id, cropB: with_, kind, reason }); }}>
      <label className="f">Plant<select value={with_} required onChange={(e) => setWith(e.target.value)}><option value="">Choose…</option>{choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label className="f">As neighbours<select value={kind} onChange={(e) => setKind(e.target.value as Companion["kind"])}><option value="good">Good</option><option value="bad">Poor</option></select></label>
      <label className="f grow">Why<input value={reason} maxLength={300} required onChange={(e) => setReason(e.target.value)} /></label>
      <div className="bar"><button className="btn primary" disabled={busy || !with_ || !reason.trim()}>Save pair</button><button type="button" className="btn" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}
