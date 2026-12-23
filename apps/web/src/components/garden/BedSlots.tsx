import { useState } from "react";
import { LATE_DAYS, STATUS_LABEL, bedPlan, bounds, freeText, shareText } from "@seedplan/core";
import type { BedCandidate, BedSlot, Box, FreePart, PlanView, Planting, SeedView, Shape, SlotFit } from "@seedplan/core";
import { md, mdy } from "../../format";
import { newPlanting, type PlantingDraft } from "../../hooks";
import { seedName } from "./Plantings";

type Props = { bed: Shape; plantings: Planting[] | null; plan: PlanView | null; seeds: SeedView[]; today: string; viewOnly: boolean; onEdit: (d: PlantingDraft) => void };

/** The bed's season in three slots: what fills each, and for an empty one, when it's free and which seeds fit. */
export function BedSlots({ bed, plantings, plan, seeds, today, viewOnly, onEdit }: Props) {
  const years = plan?.slots.map((b) => b.year) ?? [];
  // Once fall growth has stopped, the season worth planning is next year's.
  const current = plan?.slots.find((b) => b.growthEnd >= today)?.year ?? years[years.length - 1];
  const [picked, setYear] = useState<number | null>(null);
  if (!plan || !plantings || current === undefined) return null;
  const year = picked !== null && years.includes(picked) ? picked : current;
  const box = bounds(bed);
  const byId = new Map(seeds.map((s) => [s.id, s]));
  const candidates: BedCandidate[] = plan.seeds.flatMap((p) => {
    const s = byId.get(p.seedId);
    return s?.profile && s.remainingQuantity !== 0 ? [{ seedId: s.id, name: seedName(s), profile: s.profile, windows: p.windows }] : [];
  });
  const result = bedPlan(plantings.filter((p) => p.shapeId === bed.id), box, plan.slots, year, today, candidates);
  if (!result) return null;
  const use = (f: SlotFit, patch: Box) => {
    const s = byId.get(f.seedId)!;
    onEdit({ ...newPlanting(bed.id, patch), seedId: s.id, cropId: s.cropId, name: seedName(s), method: f.method, date: f.date });
  };
  return (
    <div className="plantings bedslots">
      <h3>
        Season plan{" "}
        {years.length > 1
          ? <select aria-label="Season" value={year} onChange={(e) => setYear(+e.target.value)}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
          : year}
      </h3>
      <ol>{result.slots.map((s) => <SlotRow key={s.id} slot={s} year={year} today={today} viewOnly={viewOnly} onUse={use} />)}</ol>
      {result.notes.map((n) => <p key={n} className="note">{n}</p>)}
    </div>
  );
}

const share = (x: number) => (x >= 0.9 ? "" : ` · ${shareText(x).replace(/^About /, "")} of the bed`);

/** A slot is one line until opened: what's in it, and whether there's room. Its gaps and the seeds that fit are inside. */
function SlotRow({ slot: s, year, today, viewOnly, onUse }: { slot: BedSlot; year: number; today: string; viewOnly: boolean; onUse: (f: SlotFit, patch: Box) => void }) {
  // The year only when it isn't the season's (garlic in since last fall, or a crop picked into next spring).
  const d = (iso: string) => (+iso.slice(0, 4) === year ? md(iso) : mdy(iso));
  // The plant alone ("Beets"), unless two in the slot would then read alike.
  const plant = (n: string) => n.split(" · ")[0];
  const all = [...new Set(s.plantings.map((p) => p.name))];
  const names = all.map((n) => (all.some((o) => o !== n && plant(o) === plant(n)) ? n : plant(n)));
  const room = !s.free.length ? (names.length ? "full" : s.to < today ? "nothing was planted" : "no time left")
    : s.free.length === 1 && s.free[0].share >= 0.9 ? "all free" : "room free";
  const gist = names.length ? `${names.join(", ")} · ${room}` : s.free.length ? `Nothing planned · ${room}` : room[0].toUpperCase() + room.slice(1);
  return (
    <li>
      <details>
        <summary>
          <span className="top"><b>{s.name}</b><span className="mute">{md(s.from)} – {md(s.to)}</span></span>
          <span className="gist">{gist}</span>
        </summary>
        {s.plantings.map((p) => (
          <div key={p.id}>
            {p.name}
            {p.carried && <span className="mute"> · in since last season</span>}
            {p.spans && <span className="chip long">{p.spans}</span>}
            <span className="mute"> · {d(p.from)} – {p.to ? d(p.to) : "stays"}{share(p.share)}{p.status !== "planned" ? ` · ${STATUS_LABEL[p.status]}` : ""}</span>
          </div>
        ))}
        {!s.plantings.length && !s.free.length && <div className="mute">{s.to < today ? "Nothing was planted." : "Nothing planned, and no time left in this slot."}</div>}
        {s.free.map((f) => <FreeRow key={`${f.freeFrom}|${f.freeUntil}`} slot={s} part={f} d={d} viewOnly={viewOnly} onUse={onUse} />)}
      </details>
    </li>
  );
}

function FreeRow({ slot, part: f, d, viewOnly, onUse }: { slot: BedSlot; part: FreePart; d: (iso: string) => string; viewOnly: boolean; onUse: (f: SlotFit, patch: Box) => void }) {
  return (
    <div className="freepart">
      <div>{freeText(slot, f)}</div>
      {f.fits.length
        ? <details>
            <summary>{f.fits.length === 1 ? "1 seed fits" : `${f.fits.length} seeds fit`}</summary>
            <ul className="fits">{f.fits.map((x) => (
              <li key={x.seedId}>
                <div>
                  <b>{x.name}</b>{x.spans && <span className="chip long">takes {x.spans}</span>}
                  {!x.spans && x.late > LATE_DAYS && <span className="chip long">{x.late} days into {x.lateInto}</span>}
                  <div className="mute">{x.method === "direct" ? "Sow" : "Plant out"} {d(x.date)}, done about {d(x.until)}</div>
                </div>
                {!viewOnly && <button type="button" className="btn" aria-label={`Plan ${x.name} here`} onClick={() => onUse(x, f.patch)}>Plan</button>}
              </li>
            ))}</ul>
          </details>
        : <div className="mute">No seeds in your inventory fit this gap.</div>}
    </div>
  );
}
