import { VPD_STAGES } from "@seedplan/core";
import type { TentStatus } from "@seedplan/core";
import { useTent } from "../hooks";
import { LoadError } from "./Status";
import { Src } from "./Yard";
import { VpdChart } from "./VpdChart";
import { XTicks, YGrid, hourLabel, steppedAxis, timeTicks, useWidth } from "./chartAxis";
import { dateTime } from "../format";

const fmtTime = (ts: number | null) => (ts ? dateTime(ts) : "—");
const ago = (sec: number) => (sec < 90 ? "just now" : sec < 5400 ? `${Math.round(sec / 60)} min ago` : `${Math.round(sec / 3600)} h ago`);

export function TentPage() {
  const { data: t, error, loading, loadedAt, reload } = useTent(30_000);
  const failed = error && <LoadError error={error} loadedAt={loadedAt} retry={reload} />;
  if (!t) return failed || <p className="mute">{loading ? "Loading…" : "No data."}</p>;
  if (!t.enabled) {
    return <>{failed}<div className="card"><h2>Grow tent</h2><p className="mute" style={{ marginBottom: 0 }}>Monitoring is off. Turn it on and choose your sensors under <b>Settings → Grow tent</b> to track temperature, humidity and light, with alerts to your phone.</p></div></>;
  }
  return (
    <div className="wx">
      {failed}
      <TentNow t={t} error={error} />
      <section aria-labelledby="tent-history">
        <header className="sec"><h2 id="tent-history">History</h2></header>
        <Charts t={t} />
        <div className="cols pair">
          <VpdChart range="24h" />
          <VpdChart range="30d" />
        </div>
      </section>
    </div>
  );
}

/** The tent at this moment: freshness, active alerts and the reading tiles. `compact` leaves out the light tile. */
export function TentNow({ t, error, compact = false }: { t: TentStatus; error: string | null; compact?: boolean }) {
  const n = t.now, bad = (...keys: string[]) => (t.alerts.some((a) => keys.includes(a.key)) ? "bad" : "");
  const th = t.thresholds, leaf = th.leafOffsetF;
  return (
    <section aria-labelledby="tent-now">
      <header className="sec">
        <h2 id="tent-now">{t.name}</h2>
        {t.sensors.length > 0 && <span className="note"><Src own /> {t.sensors.join(", ") === t.name ? "your sensor" : t.sensors.join(", ")}</span>}
        {/* a silent sensor is already an alert below, so it isn't repeated here */}
        <span className="state">
          {t.alerts.length === 0 && !error && <span className="chip ok">all good</span>}
          {!n ? "no readings yet" : !n.stale ? `updated ${ago(n.ageSec)}` : bad("stale") ? "" : <span className="warn">last reading {ago(n.ageSec)}</span>}
        </span>
      </header>
      {t.alerts.map((a) => (
        <div className="alertbox" key={a.key} role="alert"><b>{a.label}</b> · {a.detail}{!/since/i.test(a.detail) && <span className="mute"> Since {fmtTime(a.since)}.</span>}</div>
      ))}
      {!n ? <p className="mute">Waiting for the first reading. Check the sensor fields in Settings → Grow tent (or send readings to the API).</p> : (
        <div className="panel-wx">
          <dl className={`strip four${compact ? " three" : ""}`}>
            <div className={bad("temp")}><dt>Temperature</dt><dd className="value">{n.tempF === null ? "—" : `${n.tempF.toFixed(0)}°F`}</dd><dd className="note">alert below {th.minTempF}°F</dd></div>
            <div className={bad("humidity")}><dt>Humidity</dt><dd className="value">{n.humidity === null ? "—" : `${n.humidity.toFixed(0)}%`}</dd><dd className="note">alert below {th.minHumidity}%</dd></div>
            <div className={bad("vpdLow", "vpdHigh")}>
              <dt>{leaf ? "Leaf VPD" : "VPD"}</dt>
              <dd className="value">{n.vpdKpa === null ? "—" : `${n.vpdKpa.toFixed(2)} kPa`}</dd>
              <dd className="note">{vpdState(t, n.vpdKpa)}</dd>
              {!!leaf && n.airVpdKpa !== null && <dd className="note">air {n.airVpdKpa.toFixed(2)} · leaf {Math.abs(leaf)}°F {leaf < 0 ? "cooler" : "warmer"}</dd>}
            </div>
            {!compact && (
              <div className={bad("light")}>
                <dt>Light, 24 h</dt>
                <dd className="value">{t.light ? `${(Math.floor(t.light.hours24 * 10) / 10).toFixed(1)} h` : "—"}</dd>
                <dd className="note">{n.lightOn === null ? "no light sensor" : `lights ${n.lightOn ? "on" : "off"} · alert below ${th.minLightHours} h`}</dd>
                {t.light && !t.light.ready && <dd className="note">{t.light.historyHours.toFixed(1)} of 24 h collected; alert starts after a day</dd>}
              </div>
            )}
          </dl>
        </div>
      )}
    </section>
  );
}

const stageName = (t: TentStatus) => (t.thresholds.vpdStage === "custom" ? "your range" : VPD_STAGES[t.thresholds.vpdStage].label.toLowerCase());
function vpdState(t: TentStatus, v: number | null) {
  const { minVpd, maxVpd, vpdAlerts } = t.thresholds, target = `target ${minVpd}–${maxVpd}${t.thresholds.vpdStage === "custom" ? "" : ` for ${stageName(t)}`}`;
  if (v === null) return `${target}${vpdAlerts ? "" : " (alerts off)"}`;
  const where = v < minVpd ? "too low (humid/cool)" : v > maxVpd ? "too high (dry/warm)" : "in range";
  return `${where} · ${target}${vpdAlerts ? "" : " (alerts off)"}`;
}

const P = { l: 48, r: 8, t: 12, b: 24 };
const DAY_MS = 24 * 3600_000;

/** One reading over the last 24 hours, with gridlines every `step` and the alert limit dashed. */
function DayLine({ t, field, step, span, limit, color, unit, name }: {
  t: TentStatus; field: "tempF" | "humidity"; step: number; span: [number, number]; limit: number; color: string; unit: string; name: string;
}) {
  const { ref, width: W, narrow } = useWidth();
  const end = t.now ? t.now.at : 0, start = end - DAY_MS, H = narrow ? 180 : 200;
  const pts = t.history.filter((h) => h[field] !== null && h.t >= start);
  const vals = pts.map((p) => p[field] as number);
  const { lo, hi, ticks } = steppedAxis(Math.min(span[0], limit - 2, ...vals), Math.max(span[1], limit + 2, ...vals), step);
  const x = (ts: number) => P.l + ((ts - start) / DAY_MS) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  let d = "", prev: number | null = null;
  for (const p of pts) { d += `${prev !== null && p.t - prev <= 20 * 60_000 ? "L" : "M"}${x(p.t).toFixed(1)},${y(p[field] as number).toFixed(1)}`; prev = p.t; }
  const at = (p: (typeof pts)[number]) => `${Math.round(p[field] as number)}${unit} at ${new Date(p.t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
  const low = pts.reduce((a, b) => ((b[field] as number) < (a[field] as number) ? b : a), pts[0]);
  const high = pts.reduce((a, b) => ((b[field] as number) > (a[field] as number) ? b : a), pts[0]);
  const under = vals.filter((v) => v < limit).length;
  const summary = pts.length ? `Low ${at(low)}, high ${at(high)}, latest ${Math.round(vals[vals.length - 1])}${unit}. ${under ? `Below the ${limit}${unit} alert level for part of the day.` : `Stayed at or above ${limit}${unit}.`}` : "No readings in the last 24 hours.";
  return (
    <div ref={ref}>
      {W > 0 && (
        <svg width={W} height={H} style={{ display: "block" }} role="img" aria-label={`${name}, last 24 hours`}>
          <YGrid ticks={ticks} y={y} left={P.l} right={W - P.r} format={(v) => `${v}${unit}`} />
          <XTicks ticks={timeTicks(start, end, narrow ? 6 : 3)} x={x} top={P.t} bottom={H - P.b} left={P.l} right={W - P.r} label={hourLabel} />
          <line x1={P.l} x2={W - P.r} y1={y(limit)} y2={y(limit)} stroke="var(--bad)" strokeDasharray="5 4" />
          <text x={P.l + 4} y={y(limit) - 5} fontSize="14" fill="var(--bad)">alert below {limit}{unit}</text>
          <path d={d} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" />
        </svg>
      )}
      <p className="note">{summary}</p>
    </div>
  );
}

function Lights({ t }: { t: TentStatus }) {
  const { ref, width: W, narrow } = useWidth();
  const end = t.now ? t.now.at : 0, start = end - DAY_MS;
  const x = (ts: number) => P.l + ((ts - start) / DAY_MS) * (W - P.l - P.r);
  const bars = t.history.filter((h) => h.lightOn !== null && h.t >= start);
  return (
    <div ref={ref}>
      {W > 0 && (
        <svg width={W} height={52} style={{ display: "block" }} role="img" aria-label="Lights on over the last 24 hours">
          <rect x={P.l} y={6} width={W - P.l - P.r} height={22} fill="var(--chip)" rx={3} />
          {bars.map((b) => <rect key={b.t} x={x(b.t)} y={6} width={Math.max(1.5, (W - P.l - P.r) * (5 * 60_000) / DAY_MS)} height={22} fill="var(--trans)" opacity={b.lightOn ?? 0} />)}
          {timeTicks(start, end, narrow ? 6 : 3).map((ts) => <text key={ts} x={x(ts)} y={46} textAnchor={x(ts) - P.l < 20 ? "start" : W - P.r - x(ts) < 20 ? "end" : "middle"} fontSize="14" fill="var(--mute)">{hourLabel(ts)}</text>)}
        </svg>
      )}
    </div>
  );
}

function Charts({ t }: { t: TentStatus }) {
  if (!t.history.length) return null;
  return (
    <>
      <div className="cols pair">
        <div className="panel-wx">
          <h3>Temperature, last 24 hours</h3>
          <DayLine t={t} field="tempF" step={10} span={[55, 80]} limit={t.thresholds.minTempF} color="var(--accent)" unit="°" name="Temperature" />
        </div>
        <div className="panel-wx">
          <h3>Relative humidity, last 24 hours</h3>
          <DayLine t={t} field="humidity" step={20} span={[40, 70]} limit={t.thresholds.minHumidity} color="var(--warn)" unit="%" name="Relative humidity" />
        </div>
      </div>
      {t.history.some((h) => h.lightOn !== null) && <div className="panel-wx" style={{ marginBottom: 8 }}><h3>Lights, last 24 hours</h3><Lights t={t} /></div>}
    </>
  );
}
