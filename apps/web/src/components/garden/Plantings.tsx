import { useState } from "react";
import {
  ACTION_LABEL, FIT_LABEL, HARVEST_UNITS, bedAdvice, canHarvest, describeAmount, harvestOutlook, harvestTotals, METHOD_LABEL, PLANTING_NAME_MAX, PLANTING_STATUSES, PLANT_METHODS, STATUS_LABEL, bounds, checkDates, clashes, diffDays, formatFeet, nextStep, patchOutside,
  placementAdvice, plantCount, plantingProfile, rankBeds, usesSeed,
} from "@seedplan/core";
import type { Advice, BedChoice, Box, Companion, CropProfile, Harvest, HarvestUnit, Planting, PlantingAction, PlantingStatus, PlantMethod, ResolvedProfile, SeedView, Shape } from "@seedplan/core";
import { api } from "../../api";
import { mdy } from "../../format";
import { editPlanting, newPlanting, type PlantingDraft, type PlantingForm } from "../../hooks";
import { Dialog } from "../Dialog";
import { Length } from "./Inspector";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const seedName = (s: { plant: string; variety: string }) => (s.variety ? `${s.plant.replace(/ \(.*\)/, "")} · ${s.variety}` : s.plant);
/** The whole box around a bed: where a new planting starts out. */
const wholeBed = (bed: Shape): Box => { const b = bounds(bed); return { x: 0, y: 0, w: b.w, h: b.h }; };

export type Mark = { plantingId: number; name: string; action: PlantingAction; count: number | null; seedId: number | null; seedsLeft: number | null };

/** What else is on the canvas, and what's known about plants, for judging a spot. */
export type Surroundings = { shapes: Shape[]; crops: CropProfile[]; companions: Companion[] };

const TONE = { alert: "err", warn: "warn", good: "good", note: "mute" } as const;
const FIT_TONE = { match: "good", empty: "mute", unknown: "mute", caution: "warn", conflict: "err" } as const;
/** Where else this could go, for a planting not yet saved. */
function BedChoices({ choices, chosen, title, onUse }: { choices: BedChoice[]; chosen: string; title: (s: Shape) => string; onUse: (s: Shape) => void }) {
  return (
    <>
      <h3>Beds by watering fit</h3>
      <p className="note">Beds on this canvas, for these dates.</p>
      <ul className="bedchoices">{choices.map(({ bed, fit, warnings }) => (
        <li key={bed.id}>
          <div><b>{title(bed)}</b> <span className={FIT_TONE[fit]}>{FIT_LABEL[fit]}</span>
            {warnings.map((w) => <div key={w} className="warn">{w}</div>)}
          </div>
          {bed.id === chosen ? <span className="chip ok">chosen</span> : <button type="button" className="btn" aria-label={`Use ${title(bed)}`} onClick={() => onUse(bed)}>Use</button>}
        </li>
      ))}</ul>
    </>
  );
}

function AdviceList({ items }: { items: Advice[] }) {
  return <>{items.map((a) => (
    <div key={a.text} className={TONE[a.tone]}>{a.text}
      <details><summary>Why</summary><ul className="why">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul></details>
    </div>
  ))}</>;
}

/** Records that a step happened. Seeds come out of the packet only if the box is ticked. */
export function MarkDialog({ mark, today, onClose, onDone }: { mark: Mark; today: string; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState(today);
  const [subtract, setSubtract] = useState(false);
  const [seeds, setSeeds] = useState(mark.count === null ? "" : String(mark.count));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const label = ACTION_LABEL[mark.action];
  const packet = usesSeed(mark.action) && mark.seedId !== null && mark.seedsLeft !== null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(seeds);
    if (subtract && !(Number.isInteger(n) && n > 0)) { setError("Enter how many seeds you used, as a whole number."); return; }
    setBusy(true); setError(null);
    api.advancePlanting(mark.plantingId, { action: mark.action, date, ...(subtract ? { seeds: n } : {}) }).then(onDone, (x) => { setError(message(x)); setBusy(false); });
  };
  return (
    <Dialog title={`${label.done}: ${mark.name}`} dirty={false} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="f">Date it happened<input type="date" value={date} max={today} required onChange={(e) => setDate(e.target.value)} /></label>
        {packet && <>
          <p><label><input type="checkbox" checked={subtract} onChange={(e) => setSubtract(e.target.checked)} />Subtract seeds from the packet</label> <span className="mute">({mark.seedsLeft} left)</span></p>
          {subtract && <label className="f">Seeds used<input inputMode="numeric" value={seeds} onChange={(e) => setSeeds(e.target.value)} /></label>}
          {subtract && Number(seeds) > mark.seedsLeft! && <p className="warn">That's more than the packet has; it will be set to 0.</p>}
        </>}
        {usesSeed(mark.action) && mark.seedId !== null && mark.seedsLeft === null && <p className="note">This packet has no remaining count, so nothing is subtracted.</p>}
        {error && <p className="err" role="alert">{error}</p>}
        <div className="bar" style={{ marginBottom: 0 }}>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{label.done}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** Logs a pick. The amount is optional: the date alone is what later predictions need. */
function HarvestDialog({ planting, today, onClose, onDone }: { planting: Planting; today: string; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<HarvestUnit>(planting.harvests.filter((h) => h.amount !== null).at(-1)?.unit ?? "lb");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const n = amount.trim() === "" ? null : Number(amount);
    if (n !== null && !(n > 0)) { setError("Enter the amount as a number, or leave it empty."); return; }
    setBusy(true); setError(null);
    api.addHarvest(planting.id, { date, amount: n, unit }).then(onDone, (x) => { setError(message(x)); setBusy(false); });
  };
  return (
    <Dialog title={`Log a harvest: ${planting.name}`} dirty={amount.trim() !== ""} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="f">Date picked<input type="date" value={date} min={planting.plantedOn ?? undefined} max={today} required onChange={(e) => setDate(e.target.value)} /></label>
        <div className="pair">
          <label className="f">Amount (optional)<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
          <label className="f">Unit<select value={unit} onChange={(e) => setUnit(e.target.value as HarvestUnit)}>{HARVEST_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</select></label>
        </div>
        {error && <p className="err" role="alert">{error}</p>}
        <div className="bar" style={{ marginBottom: 0 }}>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>Log harvest</button>
        </div>
      </form>
    </Dialog>
  );
}

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
/** Predicted and actual first harvest, and what has been picked so far. */
function HarvestLog({ p, profile, all, onRemove }: { p: Planting; profile: ResolvedProfile | null; all: Planting[]; onRemove: (h: Harvest) => void }) {
  const { expected, own, actual } = harvestOutlook(p, profile, all);
  const record = own && `${mdy(own.date)} going by your ${own.record.plantings === 1 ? "last one" : `last ${own.record.plantings}`} (${days(own.record.days)})`;
  const predicted = [expected && `${mdy(expected)} by the plant profile`, record].filter(Boolean).join(", ");
  if (!actual) return p.status !== "removed" && predicted ? <div className="mute">First harvest expected about {predicted}.</div> : null;
  const off = expected ? diffDays(actual, expected) : null, { totals, unmeasured } = harvestTotals(p.harvests);
  return (
    <>
      <div>First pick {mdy(actual)}{off !== null && <span className="mute"> · {off === 0 ? "the day the profile expected" : `${days(Math.abs(off))} ${off < 0 ? "earlier" : "later"} than the profile expected`}</span>}</div>
      <details><summary>{p.harvests.length} pick{p.harvests.length === 1 ? "" : "s"}{totals.length > 0 && `: ${totals.map(describeAmount).join(", ")}`}{totals.length > 0 && unmeasured > 0 && ` + ${unmeasured} without an amount`}</summary>
        <ul className="picks">{p.harvests.map((h, i) => (
          <li key={i}><span>{mdy(h.date)}{h.amount !== null && ` · ${describeAmount({ amount: h.amount, unit: h.unit })}`}</span>
            <button type="button" className="btn" aria-label={`Remove the pick of ${mdy(h.date)}`} onClick={() => onRemove(h)}>Remove</button></li>
        ))}</ul>
        {predicted && <p className="note">First harvest was expected about {predicted}.</p>}
      </details>
    </>
  );
}

function when(p: Planting): string {
  if (p.status === "removed") return `${mdy(p.plantedOn ?? p.date)} to ${mdy(p.removedOn ?? p.endDate ?? p.date)}`;
  const from = p.status === "planned" && p.method === "indoors" && p.startDate ? `Start indoors ${mdy(p.startDate)}, plant out ${mdy(p.date)}`
    : p.plantedOn ? `In since ${mdy(p.plantedOn)}` : `${p.method === "direct" ? "Sow" : "Plant"} ${mdy(p.date)}`;
  return `${from} · ${p.endDate ? `clear ${mdy(p.endDate)}` : "no clear-out date"}`;
}

type ListProps = {
  bed: Shape; plantings: Planting[] | null; error: string | null; seeds: SeedView[]; today: string; viewOnly: boolean;
  onEdit: (d: PlantingDraft) => void; onMark: (m: Mark) => void; reload: () => void; around: Surroundings;
};

/** What's planted, planned and past in one bed. */
export function BedPlantings({ bed, plantings, error, seeds, today, viewOnly, onEdit, onMark, reload, around }: ListProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const [picking, setPicking] = useState<Planting | null>(null);
  if (!plantings) return <div className="plantings"><h3>Plantings</h3><p className={error ? "err" : "mute"}>{error ? `Couldn't load plantings: ${error}` : "Loading…"}</p>{error && <button className="btn" onClick={reload}>Try again</button>}</div>;
  const here = plantings.filter((p) => p.shapeId === bed.id).sort((a, b) => a.date.localeCompare(b.date));
  const current = here.filter((p) => p.status !== "removed"), past = here.filter((p) => p.status === "removed");
  const profileOf = (o: Planting) => plantingProfile(o, seeds, around.crops);
  // Within one bed the plant alone usually names a planting ("Beets", not "Beets · Boldor"); the variety stays where two would read alike.
  const plant = (n: string) => n.split(" · ")[0];
  const short = (n: string) => current.filter((o) => plant(o.name) === plant(n) && o.name !== n).length ? n : plant(n);
  // Said once for the bed, not under each planting: one sun note for all of them, each watering clash once for the pair.
  const attention = bedAdvice(current.map((p) => {
    const outside: Advice[] = patchOutside(bed, p.patch) ? [{ tone: "warn", text: "Its patch is now outside the bed.", reasons: ["Move or resize the patch from Edit, or redraw the bed."] }] : [];
    const ground: Advice[] = clashes(p, here, today).map((o) => {
      const [a, b] = [short(p.name), short(o.name)].sort();
      return { tone: "warn", text: `Same ground at the same time as ${o.name}.`, reasons: ["Their patches overlap and their dates do too."], shared: { key: `ground:${a}|${b}`, text: `${a} and ${b} are on the same ground at the same time.` } };
    });
    // Advice is worded with the names it's given, so it's worked out with the short ones.
    const named = (o: Planting) => ({ ...o, name: short(o.name) });
    const advice = placementAdvice(named(p), { ...around, bed, plantings: plantings.map((o) => (o.shapeId === bed.id ? named(o) : o)), profile: profileOf(p), profileOf, today });
    return { name: short(p.name), advice: [...outside, ...ground, ...advice] };
  }));
  const urgent = attention.filter((a) => a.tone === "alert" || a.tone === "warn"), quiet = attention.filter((a) => a.tone === "good" || a.tone === "note");
  const row = (p: Planting) => {
    const step = nextStep(p), count = plantCount(p.patch, p.spacingIn);
    const seedsLeft = seeds.find((s) => s.id === p.seedId)?.remainingQuantity ?? null;
    const late = step && step.due < today;
    return (
      <li key={p.id}>
        <div className="top"><b>{p.name}</b><span className="chip">{STATUS_LABEL[p.status]}</span></div>
        <div className="mute">{when(p)}{count !== null && ` · ${count} plant${count > 1 ? "s" : ""}`}</div>
        {p.notes && <div className="mute">{p.notes}</div>}
        <HarvestLog p={p} profile={profileOf(p)} all={plantings} onRemove={(h) => { if (!confirm(`Remove the pick of ${mdy(h.date)} from the log?`)) return; setFailed(null); api.removeHarvest(p.id, h).then(reload, (e) => setFailed(message(e))); }} />
        {late && <div className="warn">{ACTION_LABEL[step.action].verb} was due {mdy(step.due)}.</div>}
        <div className="bar">
          {step && <button className={late ? "btn primary" : "btn"} onClick={() => onMark({ plantingId: p.id, name: p.name, action: step.action, count, seedId: p.seedId, seedsLeft })}>{ACTION_LABEL[step.action].done}</button>}
          {canHarvest(p) && <button className="btn" onClick={() => { setFailed(null); setPicking(p); }}>Log harvest</button>}
          {!viewOnly && <button className="btn" aria-label={`Edit ${p.name}`} onClick={() => onEdit(editPlanting(p))}>Edit</button>}
        </div>
      </li>
    );
  };
  return (
    <div className="plantings">
      {attention.length > 0 && (
        <div className="attention">
          <h3>{urgent.length ? "Needs attention" : "Notes"}</h3>
          <AdviceList items={urgent} />
          {quiet.length > 0 && <div className="quiet"><AdviceList items={quiet} /></div>}
        </div>
      )}
      <h3>Plantings</h3>
      {current.length === 0 ? <p className="mute">Nothing planned or growing here.</p> : <ul>{current.map(row)}</ul>}
      {failed && <p className="err" role="alert">{failed}</p>}
      {!viewOnly && <button className="btn primary" onClick={() => onEdit(newPlanting(bed.id, wholeBed(bed)))}>Add planting</button>}
      {past.length > 0 && <details><summary>Past plantings ({past.length})</summary><ul>{past.map(row)}</ul></details>}
      {picking && <HarvestDialog planting={picking} today={today} onClose={() => setPicking(null)} onDone={() => { setPicking(null); reload(); }} />}
    </div>
  );
}

type FormProps = { gardenId: number; form: PlantingForm; bed: Shape; titleOf: (s: Shape) => string; plantings: Planting[]; seeds: SeedView[]; around: Surroundings; today: string; onSaved: (p: Planting) => void; onRemoved: () => void };

export function PlantingEditor({ gardenId, form, bed, titleOf, plantings, seeds, around, today, onSaved, onRemoved }: FormProps) {
  const d = form.draft!, v = form.value!, u = form.update;
  const { crops } = around;
  /** Nothing to judge until something is chosen. */
  const chosen = !!v.name.trim() && !!v.date;
  const spot = { ...around, plantings, profile: form.profile, profileOf: (o: Planting) => plantingProfile(o, seeds, crops), today };
  const advice = chosen ? placementAdvice({ ...v, id: d.id ?? undefined }, { ...spot, bed }) : [];
  const choices = chosen && d.id === null ? rankBeds(v, spot) : [];
  const [source, setSource] = useState<"seed" | "other">(d.id !== null && d.seedId === null ? "other" : "seed");
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const size = bounds(bed);
  const count = plantCount(v.patch, v.spacingIn);
  const left = form.seed?.remainingQuantity ?? null;
  const others = clashes({ ...v, id: d.id ?? undefined }, plantings, today);
  /** Once the seed is out of the packet, or the plant in the ground, there is nothing left to warn about. */
  const ahead = v.status === "planned" || v.status === "started";
  const warnings = form.windows && v.date && ahead ? checkDates(form.windows, v.method, v.date, v.startDate, today) : [];
  const matches = seeds.filter((s) => `${s.plant} ${s.variety} ${s.supplier}`.toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => seedName(a).localeCompare(seedName(b)));
  const waiting = d.id === null && form.windows === null;
  const patch = (to: Partial<Box>) => u({ patch: { ...d.patch, ...to } });
  const cancel = () => { if (!form.dirty || confirm("Discard your changes to this planting?")) form.close(); };
  const choose = (id: number) => { const s = seeds.find((x) => x.id === id); if (s) u({ seedId: id, cropId: s.cropId, name: seedName(s).slice(0, PLANTING_NAME_MAX), method: null, spacing: null, date: null, startDate: null, endDate: null, stays: false }); };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!v.name.trim()) { setError(source === "seed" ? "Choose a seed." : "Say what's being planted."); return; }
    if (!v.date) { setError("Give the date it goes in."); return; }
    setBusy(true); setError(null);
    (d.id === null ? api.addPlanting(gardenId, v) : api.savePlanting(d.id, v)).then(onSaved, (x) => { setError(message(x)); setBusy(false); });
  };
  const remove = () => {
    if (!confirm(`Delete the planting ${v.name}? Its history goes too. To keep the history, set its status to Removed instead.`)) return;
    setBusy(true);
    api.deletePlanting(d.id!).then(onRemoved, (x) => { setError(message(x)); setBusy(false); });
  };
  const date = (label: string, value: string | null, set: (v: string | null) => void) =>
    <label className="f">{label}<input type="date" value={value ?? ""} onChange={(e) => set(e.target.value || null)} /></label>;

  return (
    <section className="card inspector plantform" aria-label="Planting">
      <h2>{d.id === null ? "Add planting" : "Edit planting"} <span className="mute">· {titleOf(bed)}</span></h2>
      <form onSubmit={save} noValidate>
        <div className="fields">
          {d.id === null && (
            <div className="tools" role="group" aria-label="Plant from">
              {([["seed", "Seed inventory"], ["other", "Another plant"]] as const).map(([k, label]) =>
                <button key={k} type="button" className="btn" aria-pressed={source === k} onClick={() => { if (k === source) return; setSource(k); u({ seedId: null, cropId: null, name: "", method: null, spacing: null, date: null, startDate: null, endDate: null }); }}>{label}</button>)}
            </div>
          )}
          {source === "seed" ? <>
            {d.id === null && <>
              <label className="f">Search seeds<input type="search" value={search} placeholder="plant, variety or supplier" onChange={(e) => setSearch(e.target.value)} /></label>
              <label className="f">Seed
                <select size={6} value={d.seedId ?? ""} ref={(el) => { if (el && d.seedId === null) el.selectedIndex = -1; /* or the first seed looks chosen when it isn't */ }} onChange={(e) => choose(Number(e.target.value))}>
                  {matches.map((s) => <option key={s.id} value={s.id}>{seedName(s)}</option>)}
                </select>
              </label>
              {matches.length === 0 && <p className="mute">No seed matches.</p>}
            </>}
            {d.seedId !== null && <p><b>{v.name}</b>{!form.seed && <span className="warn"> This packet is no longer in the inventory.</span>}</p>}
          </> : <>
            <label className="f">Plant<input value={d.name} maxLength={PLANTING_NAME_MAX} placeholder="e.g. Garlic, or Meyer lemon" onChange={(e) => u({ name: e.target.value })} /></label>
            <label className="f">Dates and spacing from
              <select value={d.cropId ?? ""} onChange={(e) => { const c = crops.find((x) => x.id === e.target.value); u({ cropId: c?.id ?? null, name: d.name || c?.name || "", method: null, spacing: null, date: null, startDate: null, endDate: null }); }}>
                <option value="">No plant profile</option>
                {[...crops].sort((a, b) => a.name.localeCompare(b.name)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          </>}
          <label className="f">How
            <select value={v.method} onChange={(e) => u({ method: e.target.value as PlantMethod, startDate: null, ...(d.id === null ? { date: null, endDate: null } : {}) })}>
              {PLANT_METHODS.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
            </select>
          </label>

          {choices.length > 1 && <BedChoices choices={choices} chosen={bed.id} title={titleOf} onUse={(s) => u({ shapeId: s.id, patch: wholeBed(s) })} />}

          <h3>Patch</h3>
          <p className="note">Drag the patch or its handles on the map, or type it.</p>
          <div className="pair">
            <Length label="From bed's left" value={d.patch.x} min={0} onCommit={(x) => patch({ x })} />
            <Length label="From bed's top" value={d.patch.y} min={0} onCommit={(y) => patch({ y })} />
          </div>
          <div className="pair">
            <Length label="Patch width" value={d.patch.w} min={1} onCommit={(w) => patch({ w })} />
            <Length label="Patch depth" value={d.patch.h} min={1} onCommit={(h) => patch({ h })} />
          </div>
          <button type="button" className="btn" onClick={() => u({ patch: wholeBed(bed) })}>Whole bed ({formatFeet(size.w)} × {formatFeet(size.h)})</button>
          {patchOutside(bed, d.patch) && <p className="warn">The patch reaches outside the bed.</p>}
          <label className="f">Spacing (inches)<input inputMode="decimal" value={d.spacing ?? (v.spacingIn === null ? "" : String(v.spacingIn))} onChange={(e) => u({ spacing: e.target.value })} /></label>
          <p role="status">
            {count === null ? <span className="mute">Enter a spacing to count the plants.</span> : <>
              <b>{count} plant{count > 1 ? "s" : ""}</b> fit.{" "}
              {d.seedId === null || v.status !== "planned" ? null : left === null ? <span className="mute">How many seeds are left is unknown.</span>
                : count > left ? <span className="warn">The packet has {left}: {count - left} short.</span> : <span className="mute">The packet has {left}.</span>}
            </>}
          </p>

          <h3>Dates</h3>
          {form.windows === null && <p className="mute">Working out dates…</p>}
          {form.windowsError && <p className="warn">Dates can't be suggested or checked right now ({form.windowsError}). Enter them yourself.</p>}
          {!form.profile && (d.seedId !== null || source === "other") && <p className="note">No plant profile, so dates aren't suggested or checked.</p>}
          {v.method === "indoors" && date("Start indoors", v.startDate, (x) => u({ startDate: x ?? "" }))}
          {date(v.method === "direct" ? "Sow in the bed" : "Plant in the bed", v.date, (x) => u({ date: x ?? "" }))}
          {!d.stays && date("Clear out", v.endDate, (x) => u({ endDate: x ?? "" }))}
          {!d.stays && d.endDate === null && form.suggestedEnd && <p className="note">Suggested: {form.suggestedEnd.how}.</p>}
          <label><input type="checkbox" checked={d.stays} onChange={(e) => u({ stays: e.target.checked, endDate: null })} />Stays in place (no clear-out date)</label>
          {warnings.map((w) => (
            <div key={w.text} className="warn">{w.text}
              {w.reasons.length > 0 && <details><summary>Why</summary><ul className="why">{w.reasons.map((r) => <li key={r}>{r}</li>)}</ul></details>}
            </div>
          ))}
          {others.length > 0 && <p className="warn">Same ground at the same time as {others.map((o) => `${o.name} (${mdy(o.plantedOn ?? o.date)} to ${o.endDate ? mdy(o.endDate) : "staying"})`).join(", ")}.</p>}

          {advice.length > 0 && <>
            <h3>This spot</h3>
            <AdviceList items={advice} />
          </>}

          {d.id !== null && <>
            <h3>What has happened</h3>
            <label className="f">Status<select value={d.status} onChange={(e) => u({ status: e.target.value as PlantingStatus })}>{PLANTING_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></label>
            {d.status !== "planned" && v.method === "indoors" && date("Actually started", d.startedOn, (x) => u({ startedOn: x }))}
            {d.status !== "planned" && d.status !== "started" && date("Actually went in", d.plantedOn, (x) => u({ plantedOn: x }))}
            {d.status === "removed" && date("Actually removed", d.removedOn, (x) => u({ removedOn: x }))}
          </>}
          <label className="f">Notes<textarea rows={2} maxLength={500} value={d.notes} onChange={(e) => u({ notes: e.target.value })} /></label>
        </div>
        <div className="savebar">
          {error && <p className="err" role="alert">{error}</p>}
          <p className="note">{d.id === null ? "Not on the map until you save." : form.dirty ? "You have unsaved changes." : "No changes yet."}</p>
          <div className="bar">
            <button className="btn primary" disabled={busy || waiting}>{d.id === null ? "Save to map" : "Save changes"}</button>
            <button type="button" className="btn" onClick={cancel}>Cancel</button>
            {d.id !== null && <button type="button" className="btn danger" disabled={busy} onClick={remove}>Delete</button>}
          </div>
        </div>
      </form>
    </section>
  );
}
