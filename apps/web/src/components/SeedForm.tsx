import { useState } from "react";
import { PLANT_TYPES, plantTypeLabel, sameValue, type SeedInput, type SeedView } from "@seedplan/core";
import { Dialog } from "./Dialog";

const empty: SeedInput = { plant: "", plantType: "Other", variety: "", packetType: "Seed", supplier: "", remainingQuantity: null, initialQuantity: null, expirationDate: "", purchaseDate: "", notes: "" };

export function SeedForm({ seed, onClose, onSave, onDelete }: {
  seed: SeedView | null; onClose: () => void;
  onSave: (s: SeedInput, id?: number) => Promise<void>; onDelete: (id: number) => Promise<void>;
}) {
  const [start] = useState<SeedInput>(() => (seed ? { ...seed } : empty));
  const [s, setS] = useState(start);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = <K extends keyof SeedInput>(k: K, v: SeedInput[K]) => setS((x) => ({ ...x, [k]: v }));
  const text = (k: keyof SeedInput, label: string, type = "text", ph?: string) => (
    <label className="f">{label}<input type={type} placeholder={ph} value={(s[k] as string) ?? ""} onChange={(e) => set(k, e.target.value as never)} /></label>
  );
  const numField = (k: "remainingQuantity" | "initialQuantity", label: string) => (
    <label className="f">{label}<input type="number" value={s[k] ?? ""} onChange={(e) => set(k, e.target.value === "" ? null : Number(e.target.value))} /></label>
  );
  async function attempt(fn: () => Promise<void>) {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); }
  }
  async function submit() {
    if (!s.plant.trim()) { setErr("Plant is required"); return; }
    await attempt(() => onSave({ plant: s.plant, plantType: s.plantType, variety: s.variety.trim() === "-" ? "" : s.variety, packetType: s.packetType, supplier: s.supplier, remainingQuantity: s.remainingQuantity, initialQuantity: s.initialQuantity, expirationDate: s.expirationDate, purchaseDate: s.purchaseDate, notes: s.notes }, seed?.id));
  }
  return (
    <Dialog title={seed ? "Edit seed packet" : "Add seed packet"} dirty={!sameValue(s, start)} onClose={onClose}>
      <form noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="grid">
          {text("plant", "Plant *", "text", "e.g. Kale")}{text("variety", "Variety")}{text("supplier", "Supplier")}
          <label className="f">Plant type<select value={s.plantType} onChange={(e) => set("plantType", e.target.value)}>
            {PLANT_TYPES.map((t) => <option key={t} value={t}>{plantTypeLabel(t)}</option>)}</select></label>
          {text("packetType", "Packet type")}{numField("remainingQuantity", "Remaining qty")}{numField("initialQuantity", "Initial qty")}
          {text("expirationDate", "Expiration (YYYY-MM)", "text", "2026-01")}{text("purchaseDate", "Purchase date (YYYY-MM-DD)", "text", "2026-02-14")}
        </div>
        <label className="f" style={{ marginTop: 12 }}>Notes<textarea value={s.notes} onChange={(e) => set("notes", e.target.value)} /></label>
        {seed?.warning && <p className="warn">{seed.warning}</p>}
        {err && <p className="err" role="alert">{err}</p>}
        <div className="actions">
          {seed && <button type="button" className="btn danger" disabled={busy} onClick={() => confirm(`Delete ${seed.plant} ${seed.variety}?`) && void attempt(() => onDelete(seed.id))}>Delete</button>}
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>Save</button>
        </div>
      </form>
    </Dialog>
  );
}
