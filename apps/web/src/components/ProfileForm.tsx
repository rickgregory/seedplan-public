import { firstPlanting, AMOUNT_LABEL, DRY_OFF_DAYS, ESTABLISHING_DAYS, RHYTHM_LABEL, WATER_INCHES, WATER_STAGES, WaterAmount, WaterRhythm, blankWater, safeHref } from "@seedplan/core";
import type { PlantBy, ProfileFields, WaterNeed, WaterStageName, WaterStageNeed } from "@seedplan/core";
import { usePlantBy } from "../hooks";
import { md } from "../format";

const SEASONS = ["spring", "summer", "fall", "winter"] as const;
type Props<T extends ProfileFields> = { value: T; onChange: (v: T) => void };

/** One labelled line: every label and every control starts in the same column, so nothing sits unevenly. */
function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="pf" role="group" aria-label={label} title={hint}>
      <span className="lbl">{label}</span>
      <span className="ctl">{children}</span>
    </div>
  );
}

/** A group that is tuned now and then: closed, its one-line gist still shows the values. */
export function Fold({ title, gist, children }: { title: React.ReactNode; gist?: React.ReactNode; children: React.ReactNode }) {
  return (
    <details className="fold">
      <summary>{title}{gist && <span className="gist mute">{gist}</span>}</summary>
      <div className="foldbody">{children}</div>
    </details>
  );
}

const span = (from: string | undefined, by: string) => (from && from !== by ? `${md(from)} – ${md(by)}` : `by ${md(by)}`);
function describe(p: PlantBy) {
  const parts = [p.indoors && (p.indoors.passed ? "too late to start seeds" : `start seeds ${span(p.indoors.from, p.indoors.by)}`),
    p.transplantBy && `transplant ${span(p.transplantFrom, p.transplantBy)}`, p.sowBy && `direct sow ${span(p.sowFrom, p.sowBy)}`];
  const said = parts.filter(Boolean) as string[];
  // a single method has the same dates as the line above it, so only the method is worth saying
  return said.length === 1 ? said[0].replace(` ${span(firstPlanting(p), p.date)}`, "") : said.join(" · ");
}

/** The answer this page exists for: first and last planting dates per season, with optional overrides for spring and fall. */
function PlantingDates({ value: v, set }: { value: ProfileFields; set: (patch: Partial<ProfileFields>) => void }) {
  const { dates, error } = usePlantBy(v);
  const tender = v.frostTolerance === "tender";
  const seasons = (["spring", "summer", "fall"] as const).filter((s) => dates?.some((d) => d.season === s) || (!tender && s !== "summer" && v.seasons.includes(s)));
  if (!seasons.length) return <p className="mute">{error ?? (dates ? "No planting window fits this profile" : "Working out dates…")}</p>;
  const own = tender ? [] : seasons.filter((s) => s !== "summer");
  const limits = (name: string, from?: string, by?: string) => (from || by) && `${name} ${[from && `from ${from}`, by && `until ${by}`].filter(Boolean).join(" ")}`;
  const typed = [
    own.includes("spring") && limits("spring", v.plantFrom, v.plantBy),
    own.includes("fall") && limits("fall", v.plantFromFall, v.plantByFall),
    own.includes("fall") && v.directSow && v.transplant && limits("fall direct sow", undefined, v.sowByFall),
  ].filter(Boolean);
  const date = (key: "plantFrom" | "plantBy" | "plantFromFall" | "plantByFall" | "sowByFall", name: string) => (
    <input aria-label={`${name} (MM-DD)`} className="date" placeholder="MM-DD" value={v[key] ?? ""} onChange={(e) => set({ [key]: e.target.value.trim() || undefined })} />
  );
  return (
    <>
      {seasons.map((season) => {
        const next = dates?.find((d) => d.season === season);
        return (
          <Row key={season} label={`Plant in ${season}`} hint="First and last planting dates that work, from your climate, the forecast and your soil readings, and this profile">
            <span className="by">{next ? <><b>{span(firstPlanting(next), next.date)}, {next.date.slice(0, 4)}</b><span className="mute">{describe(next)}</span></>
              : <span className="mute">{error ?? (dates ? "No planting window fits" : "Working out dates…")}</span>}</span>
          </Row>
        );
      })}
      {own.length > 0 && (
        <Fold title="Your own dates" gist={typed.join(" · ") || "none set"}>
          {own.map((season) => (
            <Row key={season} label={`First – last, ${season}`} hint="MM-DD; blank uses the worked-out date">
              {season === "spring" ? date("plantFrom", "Plant from, spring") : date("plantFromFall", "Plant from, fall")}
              <span aria-hidden="true" className="dash">–</span>
              {season === "spring" ? date("plantBy", "Plant by, spring") : date("plantByFall", "Plant by, fall")}
            </Row>
          ))}
          {own.includes("fall") && v.directSow && v.transplant && <Row label="Last fall direct sow" hint="MM-DD; blank uses the worked-out date">{date("sowByFall", "Direct sow by, fall")}</Row>}
        </Fold>
      )}
    </>
  );
}

const STAGE_LABEL: Record<WaterStageName, string> = { establishing: "Establishing", growing: "Growing", finishing: "Finishing" };
const STAGE_HINT: Record<WaterStageName, string> = {
  establishing: "While germinating or just transplanted", growing: "Between establishing and finishing", finishing: "From first harvest, or while drying off before it",
};
const SOURCE_LABEL: Record<WaterNeed["source"], string> = { researched: "sourced", estimate: "estimate", llm: "AI estimate", user: "yours" };

/** For example "Moderate, then low · estimate". */
const waterGist = (w: WaterNeed | null | undefined) => {
  if (!w) return "not set";
  const amounts = WATER_STAGES.map((k) => AMOUNT_LABEL[w[k].amount]).filter((a, i, all) => a !== all[i - 1]);
  return `${amounts.map((a, i) => (i ? a.toLowerCase() : a)).join(", then ")} · ${SOURCE_LABEL[w.source]}`;
};

/** Watering need by growth stage. Changing anything makes it the user's own figure. */
function WaterRows({ value, onChange }: { value: WaterNeed | null | undefined; onChange: (w: WaterNeed | null) => void }) {
  if (!value) return (
    <Row label="Watering need"><span className="mute">Unknown</span><button type="button" className="btn" onClick={() => onChange(blankWater())}>Set watering need</button></Row>
  );
  const w = value;
  const set = (patch: Partial<WaterNeed>) => onChange({ ...w, ...patch, source: "user", refs: [] });
  const stage = (k: WaterStageName, patch: Partial<WaterStageNeed>) => set({ [k]: { ...w[k], ...patch } });
  /** Blank means the default shown as the placeholder. */
  const blankable = (s: string) => (s === "" ? undefined : Number(s));
  const days = (label: string, key: "establishingDays" | "dryOffDays", fallback: number, hint: string, disabled = false) => (
    <Row label={label} hint={hint}>
      <input type="number" min="1" step="1" aria-label={label} placeholder={String(fallback)} disabled={disabled} value={disabled ? "" : w[key] ?? ""} onChange={(e) => set({ [key]: blankable(e.target.value) })} />
    </Row>
  );
  return (
    <>
      <p className="mute">Amount, rhythm, and inches a week in typical summer weather.</p>
      {WATER_STAGES.map((k) => {
        const s = w[k], none = s.amount === "none", name = STAGE_LABEL[k];
        return (
          <Row key={k} label={name} hint={STAGE_HINT[k]}>
            <select aria-label={`${name} water amount`} value={s.amount} onChange={(e) => stage(k, { amount: e.target.value as WaterStageNeed["amount"], inchesPerWeek: undefined })}>
              {[...(k === "finishing" ? ["none" as const] : []), ...WaterAmount.options].map((a) => <option key={a} value={a}>{AMOUNT_LABEL[a]}</option>)}</select>
            <select aria-label={`${name} watering rhythm`} disabled={none} value={s.rhythm} onChange={(e) => stage(k, { rhythm: e.target.value as WaterStageNeed["rhythm"] })}>
              {WaterRhythm.options.map((r) => <option key={r} value={r}>{RHYTHM_LABEL[r]}</option>)}</select>
            <label className="own mute"><input type="number" min="0" step="any" aria-label={`${name} inches per week`} disabled={none} placeholder={String(WATER_INCHES[s.amount])}
              value={none ? "" : s.inchesPerWeek ?? ""} onChange={(e) => stage(k, { inchesPerWeek: blankable(e.target.value) })} /> in/week</label>
          </Row>
        );
      })}
      {days("Establishing days", "establishingDays", ESTABLISHING_DAYS, "How long after sowing or planting out a plant counts as establishing")}
      {days("Dry-off days", "dryOffDays", DRY_OFF_DAYS, "Only for crops that stop being watered: how long before clear-out", w.finishing.amount !== "none")}
      <label className="f">Watering notes<textarea value={w.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
      <Row label="Source">
        <span className={`chip ${w.source === "estimate" || w.source === "llm" ? "warn" : "ok"}`}>{SOURCE_LABEL[w.source]}</span>
        {w.refs.map((r, i) => { const href = safeHref(r); return href ? <a key={r} className="standalone" href={href} target="_blank" rel="noreferrer" title={r}>reference {i + 1}</a> : null; })}
        <button type="button" className="btn" onClick={() => onChange(null)}>Clear</button>
      </Row>
    </>
  );
}

export function ProfileForm<T extends ProfileFields>({ value: v, onChange }: Props<T>) {
  const tender = v.frostTolerance === "tender";
  const set = (patch: Partial<ProfileFields>) => onChange({ ...v, ...patch });
  /** A blank field is held as NaN, never turned into 0; saving asks for the ones that are required. */
  const num = (name: string, val: number | undefined, on: (n: number) => void, disabled = false) => (
    <input type="number" step="any" aria-label={name} placeholder={name.split(" ").pop()} disabled={disabled} value={Number.isFinite(val) ? val : ""} onChange={(e) => on(e.target.value === "" ? NaN : Number(e.target.value))} />
  );
  const optional = (n: number) => (Number.isFinite(n) ? n : undefined);
  /** A min–max pair that may be absent altogether: clearing both removes it. */
  const pair = (r: { min: number; max: number }) => (Number.isFinite(r.min) || Number.isFinite(r.max) ? r : undefined);
  const weeks = (k: "min" | "max", n: number) => set({ weeksIndoors: pair({ min: v.weeksIndoors?.min ?? n, max: v.weeksIndoors?.max ?? n, [k]: n }) });
  /** Keeps max at or above min once both are filled in. */
  const harvest = (k: "min" | "max", n: number) => {
    const r = { min: v.harvestDays?.min ?? n, max: v.harvestDays?.max ?? n, [k]: n };
    if (r.max < r.min) r[k === "min" ? "max" : "min"] = n;
    const next = pair(r);
    set({ harvestDays: next, harvestSource: next ? "user" : undefined });
  };
  const temp = (label: string, key: "germSoilTemp" | "growTemp") => (
    <Row label={label}>
      {(["min", "opt", "max"] as const).map((k) => <span key={k}>{num(`${label} ${k}`, v[key][k], (n) => set({ [key]: { ...v[key], [k]: n } }))}</span>)}
    </Row>
  );
  const shown = (n: number) => (Number.isFinite(n) ? n : "?");
  const range = (r: { min: number; max: number }) => `${shown(r.min)}–${shown(r.max)} °F`;
  const timing = [
    !tender && v.hardyToF != null && `hardy to ${v.hardyToF} °F`,
    !tender && v.summerTolerant && "grows through summer",
    v.successionDays && `sow again every ${v.successionDays} days`,
    Number.isNaN(v.fallDaysAdjust) ? "fall delay blank" : v.fallDaysAdjust ? `fall crop ${v.fallDaysAdjust} days slower` : "",
  ].filter(Boolean);
  return (
    <>
      <div className="profile">
        <section>
          <h3>When to plant</h3>
          <PlantingDates value={v} set={set} />
          <Row label="Seasons">
            {SEASONS.map((s) => (
              <label key={s} className="tick"><input type="checkbox" checked={v.seasons.includes(s)}
                onChange={(e) => set({ seasons: e.target.checked ? [...v.seasons, s] : v.seasons.filter((x) => x !== s) })} /> {s}</label>
            ))}
          </Row>
          <Row label="Methods">
            <label className="tick"><input type="checkbox" checked={v.directSow} onChange={(e) => set({ directSow: e.target.checked })} /> direct sow</label>
            <label className="tick"><input type="checkbox" checked={v.transplant} onChange={(e) => set({ transplant: e.target.checked })} /> transplant</label>
          </Row>
          <Row label="Frost tolerance">
            <select aria-label="Frost tolerance" value={v.frostTolerance} onChange={(e) => set({ frostTolerance: e.target.value as never })}>
              {["tender", "half-hardy", "hardy", "very-hardy"].map((x) => <option key={x}>{x}</option>)}</select>
          </Row>
          {/* always shown, so ticking "transplant" doesn't shift everything below it */}
          <Row label="Weeks indoors" hint={v.transplant ? "min / max" : "Only for transplanting"}>
            {num("Weeks indoors min", v.transplant ? v.weeksIndoors?.min : undefined, (n) => weeks("min", n), !v.transplant)}
            <span aria-hidden="true" className="dash">–</span>
            {num("Weeks indoors max", v.transplant ? v.weeksIndoors?.max : undefined, (n) => weeks("max", n), !v.transplant)}
          </Row>
          <Row label="Days to maturity" hint="min / max, counted from sowing or transplanting">
            {num("Days to maturity min", v.daysToMaturity.min, (n) => set({ daysToMaturity: { ...v.daysToMaturity, min: n } }))}
            <span aria-hidden="true" className="dash">–</span>
            {num("Days to maturity max", v.daysToMaturity.max, (n) => set({ daysToMaturity: { ...v.daysToMaturity, max: n } }))}
            <select aria-label="Days to maturity counted from" value={v.daysToMaturity.from} onChange={(e) => set({ daysToMaturity: { ...v.daysToMaturity, from: e.target.value as never } })}>
              <option value="sow">from sow</option><option value="transplant">from transplant</option></select>
          </Row>
          <Row label="Harvest days" hint="How many days one planting keeps producing: min / max">
            {num("Harvest days min", v.harvestDays?.min, (n) => harvest("min", n))}
            <span aria-hidden="true" className="dash">–</span>
            {num("Harvest days max", v.harvestDays?.max, (n) => harvest("max", n))}
            {v.harvestDays && v.harvestSource && <span className={`chip ${v.harvestSource === "estimate" || v.harvestSource === "llm" ? "warn" : "ok"}`}>{{ researched: "sourced", estimate: "estimate", llm: "AI estimate", user: "yours" }[v.harvestSource]}</span>}
          </Row>
        </section>
        <section>
          <h3>Growing</h3>
          <Row label="Light">
            <select aria-label="Light" value={v.light.need} onChange={(e) => set({ light: { ...v.light, need: e.target.value as never } })}>
              {["full-sun", "part-sun", "part-shade", "shade-tolerant"].map((x) => <option key={x}>{x}</option>)}</select>
          </Row>
          <Row label="Min sun hours">{num("Min sun hours", v.light.hoursMin, (n) => set({ light: { ...v.light, hoursMin: optional(n) } }))}</Row>
          <Row label="Spacing, inches">{num("Spacing inches", v.spacingIn, (n) => set({ spacingIn: optional(n) }))}</Row>
          <Row label="Sowing depth, inches">{num("Sowing depth inches", v.depthIn, (n) => set({ depthIn: optional(n) }))}</Row>
          <Row label="Seed viability, years">{num("Seed viability years", v.viabilityYears, (n) => set({ viabilityYears: optional(n) }))}</Row>
          <label className="f">Notes
            <textarea value={v.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
        </section>
      </div>
      <Fold title="Hardiness and repeat sowing" gist={timing.join(" · ") || "nothing set"}>
          {!tender && (
            <Row label="Summer" hint="Keeps growing through a mild summer instead of bolting, so spring planting can run on until the fall window">
              <label className="tick"><input type="checkbox" checked={!!v.summerTolerant} onChange={(e) => set({ summerTolerant: e.target.checked })} /> grows through summer</label>
            </Row>
          )}
          <Row label="Hardy to, °F" hint={tender ? "Tender plants are not hardy" : v.hardyNote ?? "Lowest temperature an established plant survives; blank if unknown"}>
            {/* not num(): blank must stay blank here, because 0°F is a real answer */}
            <input type="number" step="any" aria-label="Hardy to, °F" disabled={tender} value={tender ? "" : v.hardyToF ?? ""}
              onChange={(e) => set({ hardyToF: e.target.value === "" ? null : Number(e.target.value), hardyNote: undefined, hardySource: undefined })} />
            {!tender && v.hardyToF != null && (safeHref(v.hardySource)
              ? <a className="chip ok" href={safeHref(v.hardySource)} target="_blank" rel="noreferrer">sourced</a>
              : <span className="chip ok">{v.hardySource ? "sourced" : "yours"}</span>)}
          </Row>
          <Row label="Succession days" hint="Sow again this often">{num("Succession days", v.successionDays, (n) => set({ successionDays: optional(n) }))}</Row>
          <Row label="Fall delay days" hint="Extra days to maturity for a fall crop">{num("Fall delay days", v.fallDaysAdjust, (n) => set({ fallDaysAdjust: n }))}</Row>
      </Fold>
      <Fold title="Temperature and feeding" gist={`soil ${range(v.germSoilTemp)} · air ${range(v.growTemp)} · ${v.fertility.level} feeder`}>
          <p className="mute">Temperatures in °F: minimum, optimum, maximum.</p>
          {temp("Germination soil", "germSoilTemp")}
          {temp("Growing air", "growTemp")}
          <Row label="Feeder level">
            <select aria-label="Feeder level" value={v.fertility.level} onChange={(e) => set({ fertility: { ...v.fertility, level: e.target.value as never } })}>
              {["light", "moderate", "heavy"].map((x) => <option key={x}>{x}</option>)}</select>
          </Row>
          <label className="f">Feeding notes
            <textarea value={v.fertility.notes} onChange={(e) => set({ fertility: { ...v.fertility, notes: e.target.value } })} /></label>
      </Fold>
      <Fold title="Watering" gist={waterGist(v.water)}>
        <WaterRows value={v.water} onChange={(water) => set({ water })} />
      </Fold>
    </>
  );
}
