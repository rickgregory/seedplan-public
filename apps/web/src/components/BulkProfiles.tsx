import { useEffect, useMemo, useRef, useState } from "react";
import { MATURITY_FROM_LABEL, PLANT_TYPES, blankFields, guessPlantType, nextPlanting, profilesFromCsv, profilesToCsv, sameValue } from "@seedplan/core";
import type { CropProfile, PlantBy } from "@seedplan/core";
import { api } from "../api";
import { useUnsaved } from "../hooks";
import { md, localToday } from "../format";
import { Status } from "./Status";

type Msg = { text: string; bad?: boolean };
const SEASONS = [["spring", "Sp"], ["summer", "Su"], ["fall", "Fa"], ["winter", "Wi"]] as const;
const FROST = ["tender", "half-hardy", "hardy", "very-hardy"] as const;
const MMDD = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** Calculated plant-by dates per plant: undefined while being worked out. */
type Calc = Record<string, PlantBy[] | { error: string } | undefined>;

/**
 * Calculated plant-by dates for every row, as the table shows it (unsaved edits included). Stored profiles are
 * worked out once; an edited row again a moment after its last change.
 */
function useCalculated(crops: CropProfile[], edits: Record<string, CropProfile>): Calc {
  const [calc, setCalc] = useState<Calc>({});
  const ask = (ps: CropProfile[], live: () => boolean) => {
    const ready = ps.filter((p) => !blankFields(p).length);
    const blank = ps.filter((p) => blankFields(p).length);
    setCalc((c) => ({ ...c, ...Object.fromEntries(ready.map((p) => [p.id, undefined])), ...Object.fromEntries(blank.map((p) => [p.id, { error: "Fill in the blank fields to see dates" }])) }));
    if (!ready.length) return;
    api.plantByMany(Object.fromEntries(ready.map((p) => [p.id, p]))).then(
      (r) => live() && setCalc((c) => ({ ...c, ...r })),
      (e) => live() && setCalc((c) => ({ ...c, ...Object.fromEntries(ready.map((p) => [p.id, { error: e instanceof Error ? e.message : String(e) }])) })));
  };
  const storedKey = JSON.stringify(crops);
  useEffect(() => { let on = true; ask(crops, () => on); return () => { on = false; }; }, [storedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const editKey = JSON.stringify(edits);
  const asked = useRef<Record<string, string>>({});
  useEffect(() => {
    // Rows whose edits were discarded go back to the stored profile's dates.
    const dropped = Object.keys(asked.current).filter((id) => !edits[id]);
    for (const id of dropped) delete asked.current[id];
    const due = [...Object.values(edits).filter((p) => asked.current[p.id] !== JSON.stringify(p)), ...crops.filter((c) => dropped.includes(c.id))];
    if (!due.length) return;
    let on = true;
    const t = setTimeout(() => { for (const p of due) if (edits[p.id]) asked.current[p.id] = JSON.stringify(p); ask(due, () => on); }, 400);
    return () => { on = false; clearTimeout(t); };
  }, [editKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return calc;
}

/**
 * Every plant's "When to plant" fields in one editable table. Edits stay in the table until saved; saving a row
 * marks that profile reviewed, as saving it on its own does.
 */
export function BulkProfiles({ crops, reload, open }: { crops: CropProfile[]; reload: () => Promise<unknown>; open: (id: string) => void }) {
  const [edits, setEdits] = useState<Record<string, CropProfile>>({});
  const [filter, setFilter] = useState("");
  // Same type the seed inventory would give the plant, guessed from its name.
  const [type, setType] = useState(() => localStorage.getItem("seedplan.bulkType") ?? "");
  const pickType = (t: string) => { setType(t); localStorage.setItem("seedplan.bulkType", t); };
  const [msg, setMsg] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false);
  const byId = useMemo(() => new Map(crops.map((c) => [c.id, c])), [crops]);
  const changed = Object.keys(edits).filter((id) => byId.has(id) && !sameValue(edits[id], byId.get(id)));
  useUnsaved(changed.length > 0);
  const f = filter.trim().toLowerCase();
  const typeOf = useMemo(() => new Map(crops.map((c) => [c.id, guessPlantType(c.name)])), [crops]);
  const types = PLANT_TYPES.filter((t) => [...typeOf.values()].includes(t));
  const shownType = types.includes(type as never) ? type : "";
  const rows = crops.filter((c) => (!shownType || typeOf.get(c.id) === shownType) && (!f || c.name.toLowerCase().includes(f) || c.aliases.some((a) => a.toLowerCase().includes(f))));

  const calc = useCalculated(crops, edits);
  const file = useRef<HTMLInputElement>(null);
  const [problems, setProblems] = useState<string[]>([]);
  /** The whole table as it stands, unsaved edits included. */
  const current = () => crops.map((c) => edits[c.id] ?? c);
  const exportCsv = () => {
    const done = Object.fromEntries(Object.entries(calc).flatMap(([id, v]) => (Array.isArray(v) ? [[id, v]] : [])));
    const url = URL.createObjectURL(new Blob([profilesToCsv(current(), done)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = `plant-profiles-${localToday()}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMsg({ text: changed.length ? `Exported ${crops.length} plants, with your ${changed.length} unsaved change${changed.length === 1 ? "" : "s"}.` : `Exported ${crops.length} plants.` });
  };
  const importCsv = async (f: File) => {
    const r = profilesFromCsv(await f.text(), current());
    const n = Object.keys(r.changed).length;
    setEdits((e) => ({ ...e, ...r.changed }));
    setProblems(r.problems);
    setMsg({ text: `${f.name}: ${n ? `${n} plant${n === 1 ? "" : "s"} changed, highlighted and not saved yet` : "nothing to change"}${r.same ? `; ${r.same} unchanged` : ""}${r.problems.length ? `; ${r.problems.length} problem${r.problems.length === 1 ? "" : "s"} (below)` : ""}.`, bad: !n && r.problems.length > 0 });
  };
  const set = (c: CropProfile, patch: Partial<CropProfile>) => setEdits((e) => ({ ...e, [c.id]: { ...(e[c.id] ?? c), ...patch } }));
  async function save() {
    const bad = changed.flatMap((id) => {
      const d = edits[id], blank = blankFields(d);
      const dates = [d.plantFrom, d.plantBy, d.plantFromFall, d.plantByFall, d.sowByFall].filter((x) => x && !MMDD.test(x));
      return blank.length || dates.length ? [`${d.name}: ${[...blank, ...dates.map((x) => `"${x}" isn't MM-DD`)].join(", ")}`] : [];
    });
    if (bad.length) { setMsg({ text: `Nothing saved. Fix ${bad.join("; ")}.`, bad: true }); return; }
    setBusy(true); setMsg({ text: `Saving ${changed.length}…` });
    const failed = new Map<string, string>();
    for (const id of changed) {
      try { await api.saveCrop({ ...edits[id], reviewed: true }); } catch (e) { failed.set(id, `${edits[id].name}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    await reload();
    // Keep only the rows that didn't save, so they can be fixed and tried again.
    setEdits((e) => Object.fromEntries(Object.entries(e).filter(([id]) => failed.has(id))));
    setBusy(false);
    setMsg(failed.size ? { text: `Saved ${changed.length - failed.size}. Not saved: ${[...failed.values()].join("; ")}`, bad: true } : { text: `Saved ${changed.length} plant${changed.length === 1 ? "" : "s"}.` });
  }

  return (
    <div className="card bulk">
      <div className="bar">
        <h2 className="grow">When to plant, all plants</h2>
        <select aria-label="Filter by plant type" value={shownType} onChange={(e) => pickType(e.target.value)}>
          <option value="">All types</option>
          {types.map((t) => <option key={t} value={t}>{t}</option>)}</select>
        <input type="search" aria-label="Filter plants" placeholder="Filter by name" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="btn" title="Every plant's When to plant fields, with any unsaved changes" onClick={exportCsv}>Export CSV</button>
        <button className="btn" title="Read a CSV exported from here back in; changes show in the table to review before saving" disabled={busy} onClick={() => file.current?.click()}>Import CSV</button>
        <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importCsv(f); }} />
      </div>
      <p className="note">Changed rows are highlighted. Saving marks them reviewed. Importing a CSV changes the table only; nothing is saved until you save. Calculated planting dates are read-only. Varieties keep their own overrides: edit those one plant at a time.</p>
      <div className="bulkscroll">
        <table className="bulktable">
          <thead>
            <tr>
              <th className="name">Plant</th><th>Seasons</th><th>Direct sow</th><th>Trans&shy;plant</th><th title="Your first spring planting date, MM-DD">Plant from, spring</th><th title="Your last spring planting date, MM-DD">Plant by, spring</th><th title="Your first fall planting date, MM-DD">Plant from, fall</th><th title="Your last fall planting date, MM-DD">Plant by, fall</th><th title="Your last fall direct-sowing date, when it differs from the transplant one, MM-DD">Direct sow by, fall</th>
              <th title="First and last planting dates that work, from your climate, the forecast, your soil readings and this profile">Calculated planting</th><th>Frost tolerance</th><th title="Keeps growing through a mild summer">Summer</th>
              <th>Hardy to °F</th><th>Weeks indoors</th><th>Days to maturity</th><th title="Whether days to maturity count from sowing in the bed or from transplanting">Maturity counted from</th><th>Harvest days</th><th title="Sow again this often">Succes&shy;sion days</th>
              <th title="Extra days to maturity for a fall crop">Fall delay days</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => <Row key={c.id} v={edits[c.id] ?? c} calc={calc[c.id]} dirty={changed.includes(c.id)} set={(p) => set(c, p)} open={() => open(c.id)} />)}
          </tbody>
        </table>
        {!rows.length && <p className="mute">No plant matches{shownType ? ` the type ${shownType}` : ""}{shownType && f ? " and" : ""}{f ? ` “${filter}”` : ""}.</p>}
      </div>
      {problems.length > 0 && (
        <details className="importproblems" open={problems.length <= 5}>
          <summary>{problems.length} import problem{problems.length === 1 ? "" : "s"}</summary>
          <ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
          <button className="btn" onClick={() => setProblems([])}>Dismiss</button>
        </details>
      )}
      <div className="actions">
        <Status msg={msg} />
        <span style={{ flex: 1 }} />
        {changed.length > 0 && <span className="mute">{changed.length} unsaved</span>}
        <button className="btn" disabled={!changed.length || busy} onClick={() => { setEdits({}); setMsg(null); setProblems([]); }}>Discard changes</button>
        <button className="btn primary" disabled={!changed.length || busy} onClick={() => void save()}>Save {changed.length || ""} {changed.length === 1 ? "change" : "changes"}</button>
      </div>
    </div>
  );
}

const SEASON_NAME = { spring: "Spring", summer: "Summer", fall: "Fall" } as const;
function Calculated({ calc }: { calc: PlantBy[] | { error: string } | undefined }) {
  if (calc === undefined) return <span className="mute">Working out…</span>;
  if (!Array.isArray(calc)) return <span className="mute" title={calc.error}>Not available</span>;
  const next = nextPlanting(calc);
  const seasons = (["spring", "summer", "fall"] as const).filter((s) => next[s]);
  if (!seasons.length) return <span className="mute">No window fits</span>;
  return <>{seasons.map((s) => {
    const { from, by } = next[s]!;
    return <div key={s}><span className="mute">{SEASON_NAME[s]}</span> {from && from !== by ? `${md(from)} – ` : "by "}{md(by)}{by.slice(0, 4) !== localToday().slice(0, 4) ? `, ${by.slice(0, 4)}` : ""}</div>;
  })}</>;
}

function Row({ v, calc, dirty, set, open }: { v: CropProfile; calc: PlantBy[] | { error: string } | undefined; dirty: boolean; set: (p: Partial<CropProfile>) => void; open: () => void }) {
  const name = v.name;
  /** A blank number is held as NaN, never 0, so saving can ask for the required ones. */
  const num = (label: string, val: number | undefined, on: (n: number) => void, disabled = false) => (
    <input type="number" step="any" aria-label={`${name} ${label}`} disabled={disabled} value={!disabled && Number.isFinite(val) ? val : ""}
      onChange={(e) => on(e.target.value === "" ? NaN : Number(e.target.value))} />
  );
  const pair = (r: { min: number; max: number }) => (Number.isFinite(r.min) || Number.isFinite(r.max) ? r : undefined);
  const weeks = (k: "min" | "max", n: number) => set({ weeksIndoors: pair({ min: v.weeksIndoors?.min ?? n, max: v.weeksIndoors?.max ?? n, [k]: n }) });
  const harvest = (k: "min" | "max", n: number) => {
    const r = { min: v.harvestDays?.min ?? n, max: v.harvestDays?.max ?? n, [k]: n };
    const next = pair(r);
    set({ harvestDays: next, harvestSource: next ? "user" : undefined });
  };
  const tender = v.frostTolerance === "tender";
  const date = (label: string, key: "plantFrom" | "plantBy" | "plantFromFall" | "plantByFall" | "sowByFall") => (
    <input className="date" aria-label={`${name} ${label} (MM-DD)`} placeholder="MM-DD" disabled={tender} value={tender ? "" : v[key] ?? ""}
      onChange={(e) => set({ [key]: e.target.value.trim() || undefined })} />
  );
  return (
    <tr className={dirty ? "dirty" : undefined}>
      <th className="name" scope="row"><button type="button" className="link" title="Edit this plant on its own" onClick={open}>{name}</button>{!v.reviewed && <span className="chip warn">{v.source === "llm" ? "AI" : "unreviewed"}</span>}</th>
      <td className="seasons">{SEASONS.map(([s, short]) => (
        <label key={s} title={s}><input type="checkbox" aria-label={`${name} ${s}`} checked={v.seasons.includes(s)}
          onChange={(e) => set({ seasons: e.target.checked ? [...v.seasons, s] : v.seasons.filter((x) => x !== s) })} />{short}</label>
      ))}</td>
      <td className="c"><input type="checkbox" aria-label={`${name} direct sow`} checked={v.directSow} onChange={(e) => set({ directSow: e.target.checked })} /></td>
      <td className="c"><input type="checkbox" aria-label={`${name} transplant`} checked={v.transplant} onChange={(e) => set({ transplant: e.target.checked })} /></td>
      <td>{date("plant from, spring", "plantFrom")}</td>
      <td>{date("plant by, spring", "plantBy")}</td>
      <td>{date("plant from, fall", "plantFromFall")}</td>
      <td>{date("plant by, fall", "plantByFall")}</td>
      <td>{date("direct sow by, fall", "sowByFall")}</td>
      <td className="calc"><Calculated calc={calc} /></td>
      <td><select aria-label={`${name} frost tolerance`} value={v.frostTolerance} onChange={(e) => set({ frostTolerance: e.target.value as CropProfile["frostTolerance"] })}>{FROST.map((x) => <option key={x}>{x}</option>)}</select></td>
      <td className="c"><input type="checkbox" aria-label={`${name} grows through summer`} disabled={tender} checked={!tender && !!v.summerTolerant} onChange={(e) => set({ summerTolerant: e.target.checked })} /></td>
      <td>
        {/* blank stays blank: 0°F is a real answer */}
        <input type="number" step="any" aria-label={`${name} hardy to °F`} disabled={tender} value={tender ? "" : v.hardyToF ?? ""}
          onChange={(e) => set({ hardyToF: e.target.value === "" ? null : Number(e.target.value), hardyNote: undefined, hardySource: undefined })} />
      </td>
      <td className="pair">{num("weeks indoors min", v.weeksIndoors?.min, (n) => weeks("min", n), !v.transplant)}–{num("weeks indoors max", v.weeksIndoors?.max, (n) => weeks("max", n), !v.transplant)}</td>
      <td className="pair">
        {num("days to maturity min", v.daysToMaturity.min, (n) => set({ daysToMaturity: { ...v.daysToMaturity, min: n } }))}–{num("days to maturity max", v.daysToMaturity.max, (n) => set({ daysToMaturity: { ...v.daysToMaturity, max: n } }))}
      </td>
      <td>
        <select aria-label={`${name} maturity counted from`} value={v.daysToMaturity.from} onChange={(e) => set({ daysToMaturity: { ...v.daysToMaturity, from: e.target.value as "sow" | "transplant" } })}>
          {(["sow", "transplant"] as const).map((k) => <option key={k} value={k}>{MATURITY_FROM_LABEL[k]}</option>)}</select>
      </td>
      <td className="pair">{num("harvest days min", v.harvestDays?.min, (n) => harvest("min", n))}–{num("harvest days max", v.harvestDays?.max, (n) => harvest("max", n))}</td>
      <td>{num("succession days", v.successionDays, (n) => set({ successionDays: Number.isFinite(n) ? n : undefined }))}</td>
      <td>{num("fall delay days", v.fallDaysAdjust, (n) => set({ fallDaysAdjust: n }))}</td>
    </tr>
  );
}
