import { useEffect, useMemo, useRef, useState } from "react";
import { blankFields, familyFromLatin, safeHref } from "@seedplan/core";
import type { CropProfile, VarietyProfile } from "@seedplan/core";
import { api } from "../api";
import { discardUnsaved, hasUnsaved, useCompanions, useCrops, useDraft, useUnsaved, useVarieties } from "../hooks";
import { Fold, ProfileForm } from "./ProfileForm";
import { BulkProfiles } from "./BulkProfiles";
import { Companions } from "./Companions";
import { LoadError, Status } from "./Status";

type Msg = { text: string; bad?: boolean };
type Run = (fn: () => Promise<unknown>, ok: string, after?: () => void) => Promise<void>;
const fail = (e: unknown): Msg => ({ text: e instanceof Error ? e.message : String(e), bad: true });
const SOURCE: Record<CropProfile["source"], string> = { curated: "curated", llm: "AI", user: "yours" };

export function CropsPage({ focus }: { focus: string | null }) {
  const crops = useCrops(), varieties = useVarieties(), companions = useCompanions();
  const [suggestion, setSuggestion] = useState<Msg | null>(null);
  async function suggest() {
    setSuggestion({ text: "Asking about the plants on your map…" });
    try { const r = await api.suggestCompanions(); await companions.reload(); setSuggestion({ text: r.message }); }
    catch (e) { setSuggestion(fail(e)); }
  }
  const [sel, setSel] = useState<string | null>(focus);
  /** One plant's whole profile, or every plant's "When to plant" fields in a table. */
  const [mode, setMode] = useState<"one" | "bulk">(() => { try { return localStorage.getItem("seedplan.cropsMode") === "bulk" ? "bulk" : "one"; } catch { return "one"; } });
  const switchTo = (m: "one" | "bulk") => {
    if (m === mode || (hasUnsaved() && !confirm("Switch views without saving your changes?"))) return false;
    discardUnsaved(); setMode(m);
    try { localStorage.setItem("seedplan.cropsMode", m); } catch { /* ignore */ }
    return true;
  };
  const [msg, setMsg] = useState<Msg | null>(null);
  /** Bumped to rebuild the editors from stored values, dropping any edits. */
  const [epoch, setEpoch] = useState(0);

  const show = (id: string) => {
    setSel(id); setMsg(null);
    window.history.replaceState(null, "", `#crops/${encodeURIComponent(id)}`);
    window.dispatchEvent(new Event("seedplan:address"));
  };
  const pick = (id: string) => {
    if (id === sel || (hasUnsaved() && !confirm("Switch plants without saving your changes?"))) return;
    discardUnsaved(); show(id);
  };
  useEffect(() => { if (focus) setSel(focus); }, [focus]);
  useEffect(() => { if (crops.data.length && !crops.data.some((c) => c.id === sel)) show(crops.data[0].id); }, [crops.data, sel]); // eslint-disable-line react-hooks/exhaustive-deps

  const reloadAll = async () => { const a = await crops.reload(), b = await varieties.reload(); return a && b; };
  const run: Run = async (fn, ok, after) => {
    setMsg(null);
    try { await fn(); if (await reloadAll()) after?.(); setMsg({ text: ok }); } catch (e) { setMsg(fail(e)); }
  };
  async function fillHarvest() {
    setMsg({ text: "Looking up harvest lengths…" });
    try {
      const r = await api.fillHarvest();
      await reloadAll();
      setMsg({ text: r.message ?? `Harvest length filled for ${r.filled.length} plant(s)${r.failed.length ? `; ${r.failed.length} failed: ${r.failed[0].error}` : ""}.`, bad: r.failed.length > 0 });
    } catch (e) { setMsg(fail(e)); }
  }
  async function fillWater() {
    setMsg({ text: "Looking up watering needs…" });
    try {
      const r = await api.fillWater();
      await reloadAll();
      setMsg({ text: r.message ?? `Watering need filled for ${r.filled.length} plant(s)${r.failed.length ? `; ${r.failed.length} failed: ${r.failed[0].error}` : ""}.`, bad: r.failed.length > 0 });
    } catch (e) { setMsg(fail(e)); }
  }
  const crop = crops.data.find((c) => c.id === sel);
  const mine = varieties.data.filter((v) => v.cropId === sel);
  const error = crops.error ?? varieties.error;

  const modes = (
    <div className="bar cropmodes" role="group" aria-label="Plant profiles view">
      <button className={`btn${mode === "one" ? " primary" : ""}`} aria-pressed={mode === "one"} onClick={() => switchTo("one")}>One plant</button>
      <button className={`btn${mode === "bulk" ? " primary" : ""}`} aria-pressed={mode === "bulk"} onClick={() => switchTo("bulk")}>Bulk edit</button>
    </div>
  );
  if (mode === "bulk") return (
    <>
      {modes}
      {error && <LoadError what="the plant profiles" error={error} loadedAt={crops.loadedAt} retry={reloadAll} />}
      <BulkProfiles crops={crops.data} reload={reloadAll} open={(id) => { if (switchTo("one")) show(id); }} />
    </>
  );
  return (
    <>
    {modes}
    <div className="split">
      <div className="cropnav">
        {/* on a narrow screen the long list becomes a menu, so the profile is right there */}
        <label className="f croppick">Plant
          <select value={sel ?? ""} onChange={(e) => pick(e.target.value)}>
            {crops.data.map((c) => <option key={c.id} value={c.id}>{c.name}{c.reviewed ? " (reviewed)" : c.source === "llm" ? " (AI)" : ""}</option>)}
          </select>
        </label>
        <div className="list">
          {crops.data.map((c) => (
            <button key={c.id} className={c.id === sel ? "on" : ""} aria-current={c.id === sel ? "true" : undefined} onClick={() => pick(c.id)}>
              {c.name} {c.reviewed ? <Reviewed /> : c.source === "llm" && <span className="chip warn">AI</span>}
            </button>
          ))}
        </div>
        <div className="croptools">
        <Fold title="Tools for all plants">
        <p><button className="btn" title="Asks your AI provider (Settings) for plants that have no harvest length yet" onClick={fillHarvest}>Fill missing harvest lengths (AI)</button></p>
        <p><button className="btn" title="Asks your AI provider (Settings) for plants that have no watering need yet; your edits are left alone" onClick={fillWater}>Fill missing watering needs (AI)</button></p>
        <p><button className="btn" onClick={() => confirm("Discard all your edits to curated profiles and restore the bundled defaults?") && run(() => api.resetCurated(), "Curated defaults restored.", () => setEpoch((n) => n + 1))}>Restore curated defaults</button></p>
        </Fold>
        </div>
      </div>
      <div className="cropmain">
        {error && <LoadError what="the plant profiles" error={error} loadedAt={crops.loadedAt} retry={reloadAll} />}
        {crop && (
          <div className="card profilecard">
            <CropEditor key={`${crop.id}:${epoch}`} crop={crop} msg={msg} setMsg={setMsg} run={run} />
            <Companions key={`pairs:${crop.id}`} crop={crop} crops={crops.data} pairs={companions.data} error={companions.error} reload={companions.reload} suggest={suggest} suggestion={suggestion} />
            <h3>Varieties</h3>
            {mine.length === 0 && <p className="mute">None yet; seeds of any variety use the profile above.</p>}
            {mine.map((v) => <VarietyEditor key={`${v.id}:${epoch}`} v={v} run={run} />)}
            <NewVariety key={crop.id} cropId={crop.id} onCreate={(nv) => run(() => api.saveVariety(nv), `Added ${nv.name}.`)} />
          </div>
        )}
      </div>
    </div>
    </>
  );
}

/** Marks the few that have been checked, rather than labelling all the ones that haven't. */
const Reviewed = () => (
  <span className="reviewed" title="Reviewed"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg><span className="vh">reviewed</span></span>
);

function CropEditor({ crop, msg, setMsg, run }: { crop: CropProfile; msg: Msg | null; setMsg: (m: Msg) => void; run: Run }) {
  const { draft, setDraft, adopt, dirty } = useDraft(crop);
  /** Kept as typed, so a trailing comma or space survives until saving. */
  const [aliases, setAliases] = useState<string | null>(null);
  const form = useRef<HTMLDivElement>(null);
  const save = () => {
    const blank = blankFields(draft);
    if (blank.length) {
      // a blank field may be inside a closed group
      for (const label of blank) { const fold = form.current?.querySelector(`[aria-label="${label}"]`)?.closest("details"); if (fold) fold.open = true; }
      setMsg({ text: `Not saved. Fill in: ${blank.join(", ")}.`, bad: true }); return;
    }
    void run(() => api.saveCrop({ ...draft, reviewed: true }), "Saved.", () => { setAliases(null); adopt(); });
  };
  return (
    <>
      <div className="bar">
        <h2 className="grow">{draft.name} <span className="mute">{draft.latin}</span></h2>
        <span className={`chip ${draft.reviewed ? "ok" : "warn"}`}>{SOURCE[draft.source]}, {draft.reviewed ? "reviewed" : "unreviewed"}</span>
      </div>
      <div ref={form}><ProfileForm value={draft} onChange={setDraft} /></div>
      <Fold title="Names and family" gist={[draft.aliases.join(", "), draft.family || familyFromLatin(draft.latin)].filter(Boolean).join(" · ")}>
      <label className="pf wide" title="Comma-separated">
        <span className="lbl">Inventory names</span>
        <input value={aliases ?? draft.aliases.join(", ")} onChange={(e) => { setAliases(e.target.value); setDraft({ ...draft, aliases: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) }); }} /></label>
      <label className="pf wide" title="Used to warn about crop rotation on the garden map">
        <span className="lbl">Plant family</span>
        <input value={draft.family ?? ""} maxLength={60} placeholder={familyFromLatin(draft.latin) ? `${familyFromLatin(draft.latin)} (from the Latin name)` : "unknown"}
          onChange={(e) => setDraft({ ...draft, family: e.target.value || undefined })} /></label>
      </Fold>
      {draft.refs.length > 0 && <Fold title="References" gist={String(draft.refs.length)}>{draft.refs.map((r) => { const href = safeHref(r); return <div key={r}>{href ? <a className="standalone" href={href} target="_blank" rel="noreferrer">{r}</a> : r}</div>; })}</Fold>}
      <div className="actions">
        <Status msg={msg} />
        <span style={{ flex: 1 }} />
        {dirty && <span className="mute">Unsaved changes</span>}
        {/* saving also marks it reviewed, so only one of the two is ever the next step */}
        {!dirty && !crop.reviewed ? <button className="btn primary" onClick={() => run(() => api.reviewCrop(crop.id), "Marked reviewed.")}>Mark reviewed</button>
          : <button className="btn primary" disabled={!dirty} onClick={save}>Save</button>}
      </div>
    </>
  );
}

function VarietyEditor({ v, run }: { v: VarietyProfile; run: Run }) {
  const stored = useMemo(() => ({ notes: v.notes, json: JSON.stringify(v.overrides, null, 1) }), [v]);
  const { draft, setDraft, adopt, dirty } = useDraft(stored);
  const [msg, setMsg] = useState<Msg | null>(null);
  const save = () => {
    let overrides: VarietyProfile["overrides"];
    try { overrides = JSON.parse(draft.json); } catch { setMsg({ text: "Not saved. Overrides must be valid JSON.", bad: true }); return; }
    setMsg(null);
    void run(() => api.saveVariety({ ...v, notes: draft.notes, overrides, reviewed: true }), `Saved ${v.name}.`, adopt);
  };
  return (
    <details className="fold">
      <summary>{v.name} {v.overrides.daysToMaturity && <span className="mute">{v.overrides.daysToMaturity.min}–{v.overrides.daysToMaturity.max} days</span>} {!v.reviewed && <span className="chip warn">{v.source === "llm" ? "AI" : "unreviewed"}</span>}</summary>
      <div className="foldbody">
      <label className="f" style={{ marginTop: 8 }}>Overrides (JSON; any crop profile field — e.g. daysToMaturity, germSoilTemp, seasons)
        <textarea style={{ minHeight: 110, fontFamily: "monospace" }} value={draft.json} onChange={(e) => setDraft({ ...draft, json: e.target.value })} /></label>
      <label className="f" style={{ marginTop: 8 }}>Notes<textarea value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></label>
      {v.refs.map((r) => { const href = safeHref(r); return <div key={r}>{href ? <a className="standalone" href={href} target="_blank" rel="noreferrer">{r}</a> : r}</div>; })}
      <div className="actions"><Status msg={msg} />{!dirty && !v.reviewed ? <button className="btn" onClick={() => run(() => api.reviewVariety(v.id), "Marked reviewed.")}>Mark reviewed</button>
        : <button className="btn" disabled={!dirty} onClick={save}>Save variety</button>}</div>
      </div>
    </details>
  );
}

function NewVariety({ cropId, onCreate }: { cropId: string; onCreate: (v: VarietyProfile) => void }) {
  const [name, setName] = useState("");
  useUnsaved(name.trim() !== "");
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return (
    <div className="bar">
      <input aria-label="New variety name" placeholder="New variety name" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="btn" disabled={!slug} onClick={() => { onCreate({ id: `${cropId}-${slug}`, cropId, name: name.trim(), matchPlants: [], overrides: {}, notes: "", source: "user", reviewed: true, refs: [] }); setName(""); }}>+ Add variety</button>
    </div>
  );
}
