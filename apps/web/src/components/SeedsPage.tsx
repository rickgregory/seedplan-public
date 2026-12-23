import { useMemo, useState } from "react";
import { PLANT_TYPES, plantTypeLabel, type SeedInput, type SeedView } from "@seedplan/core";
import { api } from "../api";
import { useSeeds } from "../hooks";
import { ImportDialog } from "./ImportDialog";
import { SeedForm } from "./SeedForm";
import { LoadError, Status } from "./Status";

function methodLabel(p: NonNullable<SeedView["profile"]>) {
  const wk = p.weeksIndoors ? `${p.weeksIndoors.min}–${p.weeksIndoors.max} wk` : "";
  if (p.directSow && p.transplant) return <>Direct/transplant{wk && <> <span className="mute sub">{wk}</span></>}</>;
  if (p.transplant) return <>Transplant{wk && <> <span className="mute sub">{wk}</span></>}</>;
  return <>Direct sow</>;
}

function harvestLabel(p: NonNullable<SeedView["profile"]>) {
  const h = p.harvestDays;
  if (!h) return <span className="mute" title="Fill it in on Plant profiles">unknown</span>;
  const t = h.max < 21 ? `${h.min}–${h.max} days` : `${Math.round(h.min / 7)}–${Math.round(h.max / 7)} wk`;
  return <>{t}{(p.harvestSource === "estimate" || p.harvestSource === "llm") && <span className="mute" title={p.harvestSource === "llm" ? "AI estimate" : "Rough estimate: no sourced figure"}> est.</span>}</>;
}

function hardyLabel(p: NonNullable<SeedView["profile"]>) {
  if (p.frostTolerance === "tender") return "Not hardy";
  if (p.hardyToF == null) return <span className="mute" title="No sourced figure. You can enter one on Plant profiles.">No figure</span>;
  return <span title={["For established plants; seedlings are more tender.", p.hardyNote].filter(Boolean).join(" ")}>Hardy to {p.hardyToF}°F</span>;
}

type SortKey = "plant" | "plantType" | "variety" | "supplier";

export function SeedsPage({ openCrop }: { openCrop: (id: string) => void }) {
  const { data: seeds, error, loadedAt, reload } = useSeeds();
  const [q, setQ] = useState("");
  const [season, setSeason] = useState("");
  const [type, setType] = useState("");
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: "plant", dir: 1 });
  const [editing, setEditing] = useState<SeedView | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return seeds
      .filter((s) => !n || `${s.plant} ${s.variety} ${s.supplier} ${s.plantType}`.toLowerCase().includes(n))
      .filter((s) => !type || s.plantType === type)
      .filter((s) => !season || s.profile?.seasons.includes(season as never))
      .sort((a, b) => {
        const av = a[sort.k] ?? "", bv = b[sort.k] ?? "";
        return (av < bv ? -1 : av > bv ? 1 : 0) * sort.dir;
      });
  }, [seeds, q, season, type, sort]);

  const th = (k: SortKey, label: string, col: string) => (
    <th className={`sortable ${col}`} aria-sort={sort.k === k ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
      <button type="button" onClick={() => setSort((s) => ({ k, dir: s.k === k ? (-s.dir as 1 | -1) : 1 }))}>
        {label}{sort.k === k && <span aria-hidden="true">{sort.dir === 1 ? " ▲" : " ▼"}</span>}
      </button>
    </th>
  );

  async function enrich(s: SeedView) {
    setBusy(s.id); setMsg(null);
    try { await api.enrich(s.id); await reload(); setMsg(`Filled in ${s.plant} with AI-generated data. Please review it in Plant profiles.`); }
    catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  async function save(input: SeedInput, id?: number) {
    if (id) await api.updateSeed(id, input); else await api.addSeed(input);
    setEditing(null); await reload();
  }

  return (
    <div className="seedsview">
      <h2 className="vh">Seed inventory</h2>
      <div className="bar">
        <input type="search" aria-label="Search plant, variety, supplier" placeholder="Search plant, variety, supplier…" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 240 }} />
        <select aria-label="Plant type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {PLANT_TYPES.map((t) => <option key={t} value={t}>{plantTypeLabel(t)}</option>)}
        </select>
        <select aria-label="Season" value={season} onChange={(e) => setSeason(e.target.value)}>
          <option value="">All seasons</option>
          {["spring", "summer", "fall", "winter"].map((s) => <option key={s}>{s}</option>)}
        </select>
        {/* sorting is also a menu wherever sortable headers are missing: phones, and widths without the Type column */}
        <select className="sortmenu" aria-label="Sort by" value={`${sort.k}:${sort.dir}`} onChange={(e) => { const [k, dir] = e.target.value.split(":"); setSort({ k: k as SortKey, dir: Number(dir) as 1 | -1 }); }}>
          {(["plant", "plantType", "variety", "supplier"] as const).flatMap((k) => [<option key={k} value={`${k}:1`}>Sort: {k} A–Z</option>, <option key={`${k}-z`} value={`${k}:-1`}>Sort: {k} Z–A</option>])}
        </select>
        <span className="mute grow count">{rows.length} of {seeds.length} packets<span className="wide-only"> · * profile not reviewed</span></span>
        <span className="seedactions">
          <button className="btn" onClick={() => setImporting(true)}>Import CSV…</button>
          <a className="btn" href={api.exportCsvUrl()}>Export CSV</a>
          <button className="btn primary" onClick={() => setEditing("new")}>+ Add seed</button>
        </span>
      </div>
      {error && <LoadError what="your seeds" error={error} loadedAt={loadedAt} retry={reload} />}
      <Status msg={msg ? { text: msg } : null} className="notice" />
      <div className="seedbox">
        <table className="seeds">
          <thead><tr>
            {th("plant", "Plant", "c-plant")}{th("plantType", "Type", "c-type")}{th("variety", "Variety", "c-variety")}
            <th className="c-seasons">Plant in</th><th className="c-method" title="Weeks shown are the time indoors">Sow method</th><th className="c-days">Days to maturity</th><th className="c-harvest">Harvest</th><th className="c-feeder">Feeder · light</th><th className="c-temps" title="Lowest soil temperature to germinate, then the air temperature range for growing">Germ / grow °F</th><th className="c-hardy" title="Established plants; seedlings are more tender">Hardiness</th><th className="c-status">Status</th><th className="c-action" aria-label="Actions"></th>
          </tr></thead>
          <tbody>
            {rows.map((s) => {
              const p = s.profile;
              return (
                <tr key={s.id} className="row" onClick={() => setEditing(s)}>
                  <td className="c-plant"><button type="button" className="rowopen" aria-label={`${s.plant} ${s.variety}: edit packet${p && !p.reviewed ? " (profile not reviewed)" : ""}`} onClick={(e) => { e.stopPropagation(); setEditing(s); }}>{s.plant}{p && !p.reviewed && <span className="star" title={`Profile not reviewed${p.source === "llm" ? " (AI-generated)" : ""}${s.varietyNeedsData ? "; variety uses crop defaults" : ""}`}>*</span>}</button></td>
                  <td className="c-type">{s.plantType || <span className="mute">—</span>}</td>
                  <td className="c-variety">{s.variety || <span className="mute">—</span>}</td>
                  <td className="c-seasons">{p ? p.seasons.map((x) => <span className="chip" key={x}>{x}</span>) : "—"}</td>
                  <td className="c-method">{p ? <>{methodLabel(p)}</> : "—"}</td>
                  <td className="c-days" data-label="Matures">{p ? <>{p.daysToMaturity.min === p.daysToMaturity.max ? p.daysToMaturity.min : `${p.daysToMaturity.min}–${p.daysToMaturity.max}`} <span className="mute sub">from {p.daysToMaturity.from}</span></> : "—"}</td>
                  <td className="c-harvest" data-label="Harvest">{p ? harvestLabel(p) : "—"}</td>
                  <td className="c-feeder">{p ? `${p.fertility.level} · ${p.light.need === "full-sun" ? "sun" : p.light.need.replace("-", " ")}` : "—"}</td>
                  <td className="c-temps" data-label="°F germ / grow">{p ? <>{p.germSoilTemp.min}+ / {p.growTemp.min}–{p.growTemp.max}</> : "—"}</td>
                  <td className="c-hardy">{p ? hardyLabel(p) : "—"}</td>
                  <td className="c-status">
                    {s.needsData ? <span className="chip bad">needs data</span>
                      : <>
                        {p?.source === "llm" && <span className="chip warn">AI</span>}
                        {p && !p.reviewed && <span className="chip warn">unreviewed</span>}
                        {p?.reviewed && <span className="chip ok">reviewed</span>}
                        {s.varietyNeedsData && <span className="chip warn">variety: crop defaults</span>}
                      </>}
                  </td>
                  <td className="c-action" onClick={(e) => e.stopPropagation()}>
                    {s.needsData
                      ? <button className="btn" disabled={busy === s.id} onClick={() => enrich(s)}>{busy === s.id ? "Looking up…" : "Enrich"}</button>
                      : <button className="btn" onClick={() => openCrop(s.cropId!)}>Profile</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editing && (
        <SeedForm seed={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSave={save}
          onDelete={async (id) => { await api.deleteSeed(id); setEditing(null); await reload(); }} />
      )}
      {importing && <ImportDialog onClose={() => setImporting(false)} onDone={reload} />}
    </div>
  );
}
