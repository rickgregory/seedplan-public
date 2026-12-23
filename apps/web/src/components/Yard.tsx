import { agoText, bedGroups, soilBand } from "@seedplan/core";
import type { BedReading, Measured, SoilKind, StationView, YardBed, YardView } from "@seedplan/core";
import { useYard } from "../hooks";
import { LoadError } from "./Status";
import { md } from "../format";

const num = (v: number | null | undefined, d = 0, unit = "") => (v === null || v === undefined ? "—" : `${v.toFixed(d)}${unit}`);
const hm = (hours: number) => { const m = Math.round(hours * 60); return `${Math.floor(m / 60)} h ${m % 60} m`; };

/** Marks where a number came from: filled for something you measured, hollow for a model's estimate. */
export function Src({ own }: { own: boolean }) {
  const text = own ? "measured by your sensor" : "forecast model estimate";
  return <i className={`src ${own ? "own" : ""}`} role="img" aria-label={text} title={text} />;
}

/** What the location's forecast says about right now, for the readings the yard overview doesn't carry. */
export type SkyNow = { sky: string; humidity: number; soilF: number | null; soilMeasured: boolean; soilSensor: string | null };

/** Right now: conditions in one strip, then the beds. */
export function Yard({ st, sky }: { st: StationView | null; sky: SkyNow | null }) {
  const { data: y, error, loadedAt, reload } = useYard();
  return (
    <>
      {error && <LoadError what="your yard" error={error} loadedAt={loadedAt} retry={reload} />}
      {y && <><Conditions y={y} st={st} sky={sky} /><Beds y={y} /></>}
    </>
  );
}

function Cell({ label, value, note, from }: { label: string; value: string; note?: string; from?: Measured | boolean }) {
  return (
    <div>
      <dt>{label}{from !== undefined && from !== null && <Src own={typeof from === "boolean" ? from : from.source === "station"} />}</dt>
      <dd className="value">{value}</dd>
      {note && <dd className="note">{note}</dd>}
    </div>
  );
}

function Conditions({ y, st, sky }: { y: YardView; st: StationView | null; sky: SkyNow | null }) {
  const g = y.general;
  return (
    <div className="panel-wx">
      <dl className="strip">
        <Cell label="Air" value={num(g.airTempF?.value, 0, "°F")} note={sky?.sky} from={g.airTempF} />
        <Cell label="Soil" value={num(sky?.soilF, 0, "°F")} note={sky ? (sky.soilMeasured ? sky.soilSensor ?? "your sensor" : "area estimate") : undefined} from={sky ? sky.soilMeasured : undefined} />
        <Cell label="Humidity" value={num(sky?.humidity, 0, "%")} from={sky ? false : undefined} />
        <Cell label="Wind" value={num(g.windMph?.value, 0, " mph")} note={g.gustMph !== null ? `gusts ${num(g.gustMph)}` : undefined} from={g.windMph} />
        <Cell label="Rain today" value={num(g.rainTodayIn?.value, 2, "″")} note="so far" from={g.rainTodayIn} />
        <Cell label="Rain, 7 days" value={num(g.rain7dIn?.value, 2, "″")} note="incl. today" from={g.rain7dIn} />
        <Cell label="Daylight" value={hm(g.daylightHours)} note={g.sunshineHours === null ? undefined : `${g.sunshineHours.toFixed(1)} h sun forecast`} />
      </dl>
      {st?.configured && <StationHistory st={st} />}
    </div>
  );
}

const KINDS: [SoilKind, string][] = [["moisture", "Soil moisture"], ["temp", "Soil temp"]];

/** Beds grouped by the garden map they are on: side by side on a wide screen, stacked on a phone. */
function Beds({ y }: { y: YardView }) {
  const areas = bedGroups(y.beds);
  return (
    <div className="bedblock">
      {y.beds.length === 0 && <div className="panel-wx"><h3>Beds</h3><p className="note">No beds yet. Add them under Settings → Beds and tick the soil sensors in each.</p></div>}
      <div className="bedareas">
        {areas.map((a) => <Area key={a.key} title={a.title} beds={a.beds} now={y.now} />)}
      </div>
      {y.unassignedSoilSensors > 0 && <p className="note">{y.unassignedSoilSensors} soil sensor{y.unassignedSoilSensors > 1 ? "s aren't" : " isn't"} in a bed yet (Settings → Beds)</p>}
    </div>
  );
}

function Area({ title, beds, now }: { title: string; beds: YardBed[]; now: number }) {
  const sensed = beds.filter((b) => b.readings.length > 0), bare = beds.filter((b) => b.readings.length === 0);
  return (
    <div className="panel-wx">
      <h3>{title}</h3>
      {sensed.length > 0 && (
        <table className="wxt bedtable">
          <thead><tr><th>Bed</th>{KINDS.map(([k, h]) => <th key={k}>{h}</th>)}</tr></thead>
          <tbody>{sensed.map((b) => <BedRow key={b.id} bed={b} now={now} />)}</tbody>
        </table>
      )}
      {bare.length > 0 && <p className="bare"><span>No sensor yet</span>{bare.map((b) => <b key={b.id}>{b.name}</b>)}</p>}
    </div>
  );
}

const isDry = (bed: YardBed, r: BedReading) => r.kind === "moisture" && !r.stale && r.value !== null && bed.lowMoisture !== null && r.value < bed.lowMoisture;

/** Where moisture sits on 0–100, with a tick at the bed's alert level. */
function Meter({ pct, low }: { pct: number; low: number | null }) {
  return (
    <span className="meter" aria-hidden="true">
      <i className={soilBand(pct).key} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
      {low !== null && <b style={{ left: `${low}%` }} title={`alert below ${low}%`} />}
    </span>
  );
}

function BedRow({ bed, now }: { bed: YardBed; now: number }) {
  return (
    <tr>
      <th scope="row">
        {bed.name}
        {bed.readings.some((r) => isDry(bed, r)) && <span className="chip bad">low</span>}
      </th>
      {KINDS.map(([kind]) => {
        const mine = bed.readings.filter((r) => r.kind === kind);
        return (
          <td key={kind}>
            {mine.length === 0 && <span className="note">no sensor</span>}
            {mine.map((r) => (
              <div className="reading" key={r.key}>
                <span className={`line ${r.stale ? "old" : ""}`}>
                  <span className={`value ${isDry(bed, r) ? "err" : ""}`}>{kind === "moisture" ? num(r.value, 0, "%") : num(r.value, 0, "°F")}</span>
                  {kind === "moisture" && r.value !== null && <><span className="band">{soilBand(r.value).label}</span><Meter pct={r.value} low={bed.lowMoisture} /></>}
                </span>
                <span className="note">{r.label}</span>
                {r.stale && <span className="warn">silent · {agoText(r.lastSeen, now)}</span>}
              </div>
            ))}
          </td>
        );
      })}
    </tr>
  );
}

/** What your own outdoor sensors have recorded; shows nothing until they've measured something. */
function StationHistory({ st }: { st: StationView }) {
  const days = st.days.filter((d) => d.tmin !== null || d.soil !== null || d.rainIn !== null).slice(-7).reverse();
  const cmp = st.comparison, f = st.frost;
  const diff = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}°F`);
  const line = (label: string, x: { lastSpring: string | null; firstFall: string | null }) =>
    `${label}: last spring ${x.lastSpring ? md(x.lastSpring) : "none recorded"}, first fall ${x.firstFall ? md(x.firstFall) : "none yet"}`;
  return (
    <>
      {st.stale && <p className="warn">Your station hasn't reported recently, so these come from the forecast model.</p>}
      {cmp && cmp.days >= 3 && (
        <p className="note">
          Over the last {cmp.days} full days your yard ran {diff(cmp.tmin)} (lows), {diff(cmp.tmax)} (highs){cmp.soil !== null && <>, soil {diff(cmp.soil)}</>} versus the forecast model
          {cmp.days >= 7 ? " — the forecast below is corrected to match your station." : ` — forecasts switch to your station's readings after 7 full days (${cmp.days} so far).`}
        </p>
      )}
      {f.since && (
        <p className="note">
          Frost recorded at your station in {f.year} (since {md(f.since)}): {line("32°F", f.light)}; {line("28°F", f.hard)}.
          {" "}After a full year, use these to set your own dates under Settings → Frost dates.
        </p>
      )}
      {days.length > 0 && (
        <details>
          <summary className="note">Your station, {days.length === 1 ? "today so far" : `last ${days.length} days`}</summary>
          <div className="scroll"><table className="wxt">
            <thead><tr><th>Day</th><th>Low</th><th>High</th><th>Soil avg</th><th>Rain</th></tr></thead>
            <tbody>{days.map((d) => <tr key={d.date}><td>{md(d.date)}{!d.complete && <span className="mute"> (partial)</span>}</td><td>{num(d.tmin, 0, "°")}</td><td>{num(d.tmax, 0, "°")}</td><td>{num(d.soil, 0, "°")}</td><td>{num(d.rainIn, 2, "″")}</td></tr>)}</tbody>
          </table></div>
        </details>
      )}
    </>
  );
}
