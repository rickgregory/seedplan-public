import { useState } from "react";
import { DripLayout, bedWater, bedWaterReasons, describeWater, dripInchesPerHour, gallons, plantingProfile, shapeArea } from "@seedplan/core";
import type { CropProfile, Planting, SeedView, Shape, YardView } from "@seedplan/core";

const list = (names: string[]) => [...new Set(names)].join(", ");

type Props = {
  bed: Shape; gardenId: number; plantings: Planting[] | null; seeds: SeedView[]; crops: CropProfile[]; today: string; yard: YardView | null;
  /** The drip layout is set under Bed settings; where the drawing can't be changed it is shown here instead. */
  viewOnly: boolean;
};

/** This week's water for one bed, and what that means in drip run time. */
export function BedWaterPanel({ bed, gardenId, plantings, seeds, crops, today, yard, viewOnly }: Props) {
  if (!plantings) return null;
  const evaporation = yard?.general.evaporation ?? null;
  const here = plantings.filter((p) => p.shapeId === bed.id);
  const rate = bed.drip ? dripInchesPerHour(bed.drip) : null;
  const valve = yard?.irrigation.find((x) => x.gardenId === gardenId && x.shapeId === bed.id);
  const givenIn = valve && rate !== null ? (valve.minutes / 60) * rate : null;
  const { water: w, unknown, unmarked } = bedWater(here, (p) => plantingProfile(p, seeds, crops), today, { rainIn: yard?.general.rain7dIn?.value ?? null, evaporation, givenIn });
  const minutes = w && rate ? (w.targetIn / rate) * 60 : null;
  const each = w && minutes !== null ? Math.round(minutes / w.runs) : 0;
  return (
    <div className="bedwater">
      <h3>Water this week</h3>
      {!w ? <p className="mute">{unknown.length ? "Nothing in the ground here has a known watering need." : "Nothing is marked as in the ground here."}</p>
        : !yard ? <p className="mute">Waiting for the weather…</p> : <>
          {w.driver.need.amount === "none" ? <p><b>Stop watering:</b> {w.driver.name} is drying off.</p>
            : w.targetIn < 0.005 ? <p><b>None needed</b>{w.rainIn || w.givenIn ? <span className="mute"> · the last week's {[w.rainIn ? "rain" : "", w.givenIn ? "watering" : ""].filter(Boolean).join(" and ")} {w.rainIn && w.givenIn ? "cover" : "covers"} it</span> : null}</p>
            : <p><b>{w.targetIn.toFixed(2)} in</b> {w.givenIn ? "still to give" : "to give"} <span className="mute">(about {Math.round(gallons(w.targetIn, shapeArea(bed) / 144))} gal)</span></p>}
          {w.targetIn > 0 && (minutes === null ? <p className="mute">{viewOnly ? "With a drip layout this would show as run time." : "Add the drip layout under Bed settings to see this as run time."}</p>
            : <p>Drip: <b>{Math.round(minutes)} min</b> {w.givenIn ? "more this week" : w.runs > 1 && each >= 1 ? `this week, as ${w.runs} runs of ${each} min` : "this week, in one deep run"}.</p>)}
          {w.handWater.length > 0 && <p className="note">Hand-water while establishing: {list(w.handWater)}.</p>}
          {w.tooMuch.length > 0 && w.targetIn >= 0.005 && <p className="warn">May be too much for {list(w.tooMuch)}.</p>}
          <details><summary>Why</summary>
            <ul className="why">
              {bedWaterReasons(w, evaporation).map((r) => <li key={r}>{r}</li>)}
              {valve && rate === null && valve.minutes > 0 && <li>The valve ran {valve.minutes} min over the last 7 days. Without a drip layout that can't be turned into inches, so none is taken off.</li>}
              {valve && valve.unconfirmed > 0 && <li>Another {valve.unconfirmed} min of runs couldn't be confirmed, so they aren't taken off.</li>}
              {rate !== null && <li>The drip layout gives {rate.toFixed(2)} in an hour.</li>}
              {w.needs.map((x, i) => <li key={i}>{x.name}: {x.stage}, {describeWater(x.need)}.</li>)}
            </ul>
          </details>
        </>}
      {unknown.length > 0 && <p className="note">Not counted, watering need unknown: {list(unknown)}.</p>}
      {unmarked.length > 0 && <p className="note">Not counted until marked as sown or planted: {list(unmarked)}.</p>}
      {viewOnly && bed.drip && <p className="mute">Drip: {bed.drip.gph} gal/h emitters every {bed.drip.emitterIn}″, lines {bed.drip.lineIn}″ apart.</p>}
    </div>
  );
}

const FIELDS = [["emitterIn", "Emitter spacing (inches)"], ["lineIn", "Line spacing (inches)"], ["gph", "Gallons per hour, each emitter"]] as const;
/** A bed's drip emitters and lines, from which watering is worked out as run time. */
export function DripForm({ drip, onDrip }: { drip: DripLayout | undefined; onDrip: (d: DripLayout | undefined) => void }) {
  const [text, setText] = useState({ emitterIn: String(drip?.emitterIn ?? ""), lineIn: String(drip?.lineIn ?? ""), gph: String(drip?.gph ?? "") });
  const [error, setError] = useState<string | null>(null);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const r = DripLayout.safeParse({ emitterIn: Number(text.emitterIn), lineIn: Number(text.lineIn), gph: Number(text.gph) });
    if (!r.success) { setError("Fill in all three. Spacings are up to 120 inches, flow up to 20 gallons an hour."); return; }
    setError(null); onDrip(r.data);
  };
  return (
    <div className="driplayout">
      <h3>Drip layout</h3>
      <form className="fields" onSubmit={save} noValidate>
        {FIELDS.map(([k, label]) => <label key={k} className="f">{label}<input inputMode="decimal" value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} /></label>)}
        {error && <p className="err" role="alert">{error}</p>}
        <div className="bar">
          <button className="btn primary">Save layout</button>
          {drip && <button type="button" className="btn" onClick={() => onDrip(undefined)}>Remove</button>}
        </div>
      </form>
    </div>
  );
}
