import { weatherLabel } from "@seedplan/core";
import type { ClimateView, DailyWeather, RefinedDay, WeatherView } from "@seedplan/core";
import { useChill, useClimate, useStation, useWeather, useWeekly } from "../hooks";
import { Chill } from "./Chill";
import { Weekly } from "./Weekly";
import { Src, Yard } from "./Yard";
import { YGrid, steppedAxis, useWidth } from "./chartAxis";
import { LoadError } from "./Status";
import { MONTHS, md } from "../format";

/** A date that never wraps between month and day. */
const whole = (iso: string) => md(iso).replace(" ", "\u00a0");
const dow = (iso: string) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(iso + "T12:00:00Z").getUTCDay()];
const r0 = (n: number | null | undefined) => (n === null || n === undefined ? "—" : Math.round(n));
const MODEL_NAMES: Record<string, string> = { ecmwf_ifs025: "ECMWF", icon_seamless: "ICON", gem_seamless: "GEM", gfs_seamless: "GFS" };
const sign = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(1)}`;

export function WeatherPage() {
  const w = useWeather(), c = useClimate(), k = useWeekly(), h = useChill();
  const d = w.data;
  return (
    <div className="wx">
      {w.error && <LoadError what="the forecast" error={w.error} loadedAt={w.loadedAt} retry={w.reload} />}
      {c.error && <LoadError what="the typical year" error={c.error} loadedAt={c.loadedAt} retry={c.reload} />}

      <RightNow w={d} />

      {w.loading && <p className="mute">Loading from Open-Meteo… (first load downloads 10 years of history and can take a few seconds)</p>}
      {d && (
        <section aria-labelledby="wx-ahead">
          <SectionHead id="wx-ahead" title="Forecast" meta={`Past 2 weeks vs normal: lows ${sign(d.anomaly.tmin)}°, highs ${sign(d.anomaly.tmax)}°, soil ${sign(d.anomaly.soil)}°F`} />
          <div className="cols ahead">
            <Outlook w={d} />
            <Forecast w={d} />
          </div>
        </section>
      )}

      {c.data && <Climate c={c.data} month={d ? +d.today.slice(5, 7) : null} />}

      {h.error && <LoadError what="chill hours" error={h.error} loadedAt={h.loadedAt} retry={h.reload} />}
      {h.data && <Chill c={h.data} />}

      {k.error && <LoadError what="the weekly averages" error={k.error} loadedAt={k.loadedAt} retry={k.reload} />}
      {k.data && <Weekly k={k.data} />}
    </div>
  );
}

/** What your sensors and the forecast model say about the yard at this moment. */
export function RightNow({ w }: { w: WeatherView | null }) {
  const { data: station } = useStation();
  const sky = w ? { sky: weatherLabel(w.current.weatherCode), humidity: w.current.humidity, soilF: w.current.soil, soilMeasured: w.soilMeasured, soilSensor: station?.sensors.soilTemp ?? null } : null;
  return (
    <section aria-labelledby="wx-now">
      <SectionHead id="wx-now" title="Right now" meta={w ? `${w.location.name} · ${dow(w.today)} ${md(w.today)}` : undefined}>
        <span className="key"><Src own /> your sensors <Src own={false} /> forecast model</span>
      </SectionHead>
      <Yard st={station} sky={sky} />
    </section>
  );
}

function SectionHead({ id, title, meta, children }: { id: string; title: string; meta?: string; children?: React.ReactNode }) {
  return (
    <header className="sec">
      <h2 id={id}>{title}</h2>
      {meta && <span className="note">{meta}</span>}
      {children}
    </header>
  );
}

/** A stretch of the outlook in words: its range of highs and lows, and the coldest night. */
function span(title: string, days: RefinedDay[]) {
  if (!days.length) return null;
  const highs = days.map((d) => d.tmax), coldest = days.reduce((a, b) => (b.tmin < a.tmin ? b : a)), frosts = days.filter((d) => d.tmin <= 32).length;
  return `${title}: highs ${r0(Math.min(...highs))}–${r0(Math.max(...highs))}°, lows ${r0(coldest.tmin)}–${r0(Math.max(...days.map((d) => d.tmin)))}°, coldest ${md(coldest.date)}${frosts ? `, ${frosts} night${frosts > 1 ? "s" : ""} at or below 32°` : ""}.`;
}

/** 30-day outlook: refined highs and lows (with the lows' uncertainty) against the frost line. */
function Outlook({ w }: { w: WeatherView }) {
  const d: RefinedDay[] = w.refined;
  const { ref, width: W, narrow } = useWidth();
  const H = narrow ? 200 : 360, P = { l: 36, r: 8, t: 8, b: 24 };
  const { lo, hi, ticks } = steppedAxis(Math.min(...d.map((x) => x.tmin - x.tminSd), 30), Math.max(...d.map((x) => x.tmax)), 10);
  const x = (i: number) => P.l + (i / (d.length - 1)) * (W - P.l - P.r), y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  const line = (f: (r: RefinedDay) => number) => d.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(f(r)).toFixed(1)}`).join("");
  const band = d.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(r.tmin + r.tminSd).toFixed(1)}`).join("") +
    [...d].reverse().map((r, i) => `L${x(d.length - 1 - i).toFixed(1)},${y(r.tmin - r.tminSd).toFixed(1)}`).join("") + "Z";
  const split = d.findIndex((r) => r.source === "climate");
  return (
    <div className="panel-wx">
      <h3>Next 30 days</h3>
      <p className="chartkey"><span><i className="hi" />High</span><span><i className="lo" />Low ±1σ</span><span><i className="fr" />32°F</span><span><i className="est" />Estimate</span></p>
      <div ref={ref}>
        {W > 0 && (
          <svg width={W} height={H} style={{ display: "block" }} role="img" aria-label="Refined daily highs and lows for the next 30 days">
            {split > 0 && <rect x={x(split)} y={P.t} width={W - P.r - x(split)} height={H - P.t - P.b} fill="var(--ink)" opacity=".05" />}
            {split > 0 && <line x1={x(split)} x2={x(split)} y1={P.t} y2={H - P.b} stroke="var(--mute)" strokeDasharray="2 3" />}
            <YGrid ticks={ticks} y={y} left={P.l} right={W - P.r} format={(v) => `${v}°`} />
            <line x1={P.l} x2={W - P.r} y1={y(32)} y2={y(32)} stroke="var(--bad)" strokeDasharray="4 3" />
            <path d={band} fill="var(--accent)" opacity=".18" />
            <path d={line((r) => r.tmax)} fill="none" stroke="var(--warn)" strokeWidth="2" />
            <path d={line((r) => r.tmin)} fill="none" stroke="var(--accent)" strokeWidth="2" />
            {[0, 7, 14, 21, 28].map((i) => d[i] && <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : W - P.r - x(i) < 20 ? "end" : "middle"} fontSize="14" fill="var(--mute)">{md(d[i].date)}</text>)}
          </svg>
        )}
      </div>
      <p className="note">{span("Days 1–16", d.slice(0, 16))}{d.length > 16 && <> {span(`Days 17–${d.length}`, d.slice(16))}</>}</p>
      <p className="note">
        Estimates are seasonal normals nudged by recent weather. Forecast shifted {sign(w.bias.tmin)}° lows, {sign(w.bias.tmax)}° highs to match {w.bias.source === "station" ? "your station" : "history"} ({w.bias.days} days).
      </p>
    </div>
  );
}

function Forecast({ w }: { w: WeatherView }) {
  const refined = new Map(w.refined.map((d) => [d.date, d]));
  return (
    <div className="panel-wx">
      <h3>Next 16 days{w.soilMeasured && <span className="note"> · soil anchored to your sensor <Src own /></span>}</h3>
      <div className="fit">
        <table className="wxt days">
          <thead><tr><th>Day</th><th className="wide">Sky</th><th>High</th><th>Low</th><th title="What the planner uses">Refined</th><th>Soil</th><th>Rain</th></tr></thead>
          <tbody>{w.forecast.map((d: DailyWeather) => {
            const r = refined.get(d.date), frost = d.tmin <= 32;
            return (
              <tr key={d.date} className={frost ? "frost" : ""}>
                <td>{dow(d.date)} {md(d.date)}<span className="narrow note">{weatherLabel(w.weatherCode[d.date])}</span></td>
                <td className="wide">{weatherLabel(w.weatherCode[d.date])}</td>
                <td>{r0(d.tmax)}°</td><td className={frost ? "err" : ""}>{r0(d.tmin)}°</td>
                <td className="mute">{r ? <>{r0(r.tmin)}°<small> ±{r0(r.tminSd)}</small></> : "—"}</td>
                <td>{w.soilMeasured && r?.soil != null ? `${r0(r.soil)}°` : d.soil !== null ? `${r0(d.soil)}°` : <span className="mute" title="Model soil forecast ends ~8 days out; estimate from normals">~{r0(r?.soil)}°</span>}</td>
                <td>{d.precip.toFixed(2)}″<small className="pop"> {w.popMax[d.date] ?? "–"}%</small></td>
              </tr>);
          })}</tbody>
        </table>
      </div>
      <p className="note">
        Open-Meteo{w.forecastModels.length > 1 ? `, average of ${w.forecastModels.map((m) => MODEL_NAMES[m] ?? m).join(", ")}` : ""}. Refined is the planner's low, corrected to history.
        {w.forecast.some((d) => d.tmin <= 32) && " Tinted rows reach 32°F."}
      </p>
    </div>
  );
}

function Climate({ c, month }: { c: ClimateView; month: number | null }) {
  const spread = (f: { p10: string; p50: string; p90: string }, yours?: boolean) => (
    <>
      <b>{md(f.p50)}</b>{yours && <span className="chip ok" title="Median set in config.json">your date</span>}
      <span className="note">{whole(f.p10)} – {whole(f.p90)}</span>
    </>
  );
  return (
    <section aria-labelledby="wx-year">
      <SectionHead id="wx-year" title="Typical year" meta={`${c.historyYears} years of history · ${c.location.name}`} />
      <div className="cols year">
        <div className="panel-wx">
          <h3>Frost dates</h3>
          <table className="wxt frostdates">
            <thead><tr><th>Threshold</th><th>Last spring</th><th>First fall</th><th>Free days</th></tr></thead>
            <tbody>{([["Light, 32°F", c.frost.light], ["Hard, 28°F", c.frost.hard]] as const).map(([label, f]) => (
              <tr key={label}><th scope="row">{label}</th>
                <td>{spread(f.lastSpring, f.overridden?.lastSpring)}</td>
                <td>{spread(f.firstFall, f.overridden?.firstFall)}</td>
                <td>{f.frostFreeDays}</td></tr>))}</tbody>
          </table>
          <p className="note">Bold is the median; the range covers 8 years in 10. {c.note}</p>
        </div>
        <div className="panel-wx">
          <h3>Monthly normals, °F</h3>
          <div className="fit">
            <table className="wxt normals">
              <thead><tr><th>Month</th><th>High</th><th>Low</th><th>Soil 0–7 cm</th><th title="Cumulative growing degree days, base 50°F">GDD 50</th></tr></thead>
              <tbody>{c.monthly.map((m) => (
                <tr key={m.month} className={m.month === month ? "current" : ""}><th scope="row">{MONTHS[m.month - 1]}</th><td>{r0(m.tmaxAvg)}</td><td>{r0(m.tminAvg)}</td><td>{r0(m.soilAvg)}</td><td>{m.gddEndOfMonth}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
