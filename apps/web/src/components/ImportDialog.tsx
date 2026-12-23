import { useState } from "react";
import type { ImportPreview } from "@seedplan/core";
import { api } from "../api";
import { Dialog } from "./Dialog";

export function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<unknown> }) {
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function run(apply: boolean) {
    setErr(null); setBusy(true);
    try {
      const r = await api.importCsv(csv, apply);
      setPreview(r);
      if (apply) { setDone(true); await onDone(); }
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function pick(f: File | undefined) { if (f) { setCsv(await f.text()); setPreview(null); setDone(false); } }

  return (
    <Dialog title="Import seed CSV" dirty={!!csv.trim() && !done} onClose={onClose}>
        <p className="mute">Adds new packets and updates quantities/dates for packets that match on Plant + Variety + Supplier. Nothing is ever deleted; blank cells don't overwrite existing values.</p>
        <input type="file" aria-label="CSV file" accept=".csv,text/csv" onChange={(e) => pick(e.target.files?.[0])} />
        <textarea aria-label="CSV text" style={{ marginTop: 8, minHeight: 100 }} placeholder="…or paste CSV here" value={csv} onChange={(e) => { setCsv(e.target.value); setPreview(null); setDone(false); }} />
        {err && <p className="err" role="alert">{err}</p>}
        {preview && (
          <div className="diff" role="status">
            <p><b>{preview.summary.added}</b> new · <b>{preview.summary.changed}</b> changed · {preview.summary.unchanged} unchanged{done && " — applied ✓"}</p>
            {preview.added.length > 0 && <><h3>New</h3><ul>{preview.added.map((s, i) => <li key={i}>{s.plant} — {s.variety || "(no variety)"} <span className="mute">({s.supplier})</span></li>)}</ul></>}
            {preview.changed.length > 0 && <><h3>Changed</h3><ul>{preview.changed.map((c) => <li key={c.id}>{c.before.plant} — {c.before.variety || "(no variety)"}: {c.fields.map((f) => `${f} ${String((c.before as never)[f] ?? "")} → ${String((c.after as never)[f] ?? "")}`).join("; ")}</li>)}</ul></>}
          </div>
        )}
        <div className="actions">
          <button className="btn" onClick={onClose}>{done ? "Close" : "Cancel"}</button>
          <button className="btn" disabled={busy || !csv.trim()} onClick={() => run(false)}>Preview</button>
          <button className="btn primary" disabled={busy || !preview || done || preview.summary.added + preview.summary.changed === 0} onClick={() => run(true)}>Apply</button>
        </div>
    </Dialog>
  );
}
