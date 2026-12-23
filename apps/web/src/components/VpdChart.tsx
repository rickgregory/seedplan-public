import { useRef, useState } from "react";
import type { VpdHistory, VpdRange } from "@seedplan/core";
import { useTentVpd } from "../hooks";
import { XTicks, YGrid, hourLabel, steppedAxis, timeTicks, useWidth } from "./chartAxis";
import { dateTime } from "../format";
import { LoadError } from "./Status";

const P = { l: 36, r: 8, t: 10, b: 24 };
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const when = (ms: number) => new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric" });

const VIEW = {
  "24h": { title: "last 24 hours", period: "15-minute", refreshMs: 60_000, tickHours: { wide: 3, narrow: 6 }, label: hourLabel, since: dateTime },
  "30d": { title: "last 30 days", period: "2-hour", refreshMs: 5 * 60_000, tickHours: { wide: 5 * 24, narrow: 10 * 24 }, label: day, since: when },
} as const;

/** VPD over a day (15-minute values) or a month (2-hour values), with the target range shaded. */
export function VpdChart({ range }: { range: VpdRange }) {
  const view = VIEW[range];
  const { data, error, loading, loadedAt, reload } = useTentVpd(range, view.refreshMs);
  return (
    <div className="panel-wx">
      <h3>{data?.leafOffsetF ? "Leaf VPD" : "VPD"} (kPa), {view.title}</h3>
      {error && <LoadError what="this chart" error={error} loadedAt={loadedAt} retry={reload} />}
      {!data ? !error && <p className="mute">{loading ? "Loading…" : "No data."}</p> : data.points.length === 0
        ? <p className="note">No readings {range === "24h" ? "in the last 24 hours" : "yet"}. The chart fills in as the tent sensor reports.</p>
        : <Chart h={data} />}
    </div>
  );
}

function Chart({ h }: { h: VpdHistory }) {
  const { ref, width: W, narrow } = useWidth();
  const H = narrow ? 200 : 220;
  const view = VIEW[h.range], bucket = h.bucketMinutes * 60_000, end = h.now, start = end - h.hours * 3600_000, pts = h.points;
  const leaf = h.leafOffsetF !== 0, air = leaf ? pts.map((p) => p.airVpd) : [];
  const lowest = Math.max(0, Math.min(h.minVpd, ...pts.map((p) => p.min), ...air)), highest = Math.max(h.maxVpd, ...pts.map((p) => p.max), ...air);
  // gridlines every 0.2 kPa, or every 0.5 when the readings spread too far for that to stay readable
  const { lo, hi, ticks: levels } = steppedAxis(lowest, highest, highest - lowest > 2.4 ? 0.5 : 0.2);
  // each value is drawn at the middle of its period
  const x = (t: number) => P.l + ((Math.min(end, Math.max(start, t + bucket / 2)) - start) / (end - start)) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  // split into unbroken runs so a gap in the data stays a gap
  const runs: (typeof pts)[] = [];
  for (const p of pts) { const run = runs[runs.length - 1]; if (run && p.t - run[run.length - 1].t === bucket) run.push(p); else runs.push([p]); }
  const inRange = pts.filter((p) => p.vpd >= h.minVpd && p.vpd <= h.maxVpd).length;
  const periods = Math.floor((end - pts[0].t) / bucket) + 1;
  /** The period picked out by a tap or the arrow keys, by its time so a refresh doesn't move it; null follows the newest. */
  const [picked, setPicked] = useState<number | null>(null);
  const found = pts.findIndex((p) => p.t === picked), at = found < 0 ? pts.length - 1 : found, p = pts[at];
  const pick = (i: number) => setPicked(i >= pts.length - 1 ? null : pts[Math.max(0, i)].t);
  const pickAt = (e: React.PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    pick(pts.reduce((best, q, i) => (Math.abs(x(q.t) - px) < Math.abs(x(pts[best].t) - px) ? i : best), 0));
  };
  /** A mouse reads wherever it is. A finger reads on a tap or a sideways drag, never while it is scrolling past. */
  const touch = useRef<{ x: number; y: number; sideways: boolean } | null>(null);
  const pointer = {
    onPointerDown: (e: React.PointerEvent<SVGSVGElement>) => { if (e.pointerType === "touch") touch.current = { x: e.clientX, y: e.clientY, sideways: false }; else pickAt(e); },
    onPointerMove: (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.pointerType !== "touch") return pickAt(e);
      const t = touch.current;
      if (!t) return;
      const dx = Math.abs(e.clientX - t.x), dy = Math.abs(e.clientY - t.y);
      if (!t.sideways && dx > 8 && dx > dy) t.sideways = true;
      if (t.sideways) pickAt(e);
    },
    onPointerUp: (e: React.PointerEvent<SVGSVGElement>) => { const t = touch.current; touch.current = null; if (t && Math.hypot(e.clientX - t.x, e.clientY - t.y) < 8) pickAt(e); },
    onPointerCancel: () => { touch.current = null; },
  };
  const keys = (e: React.KeyboardEvent) => {
    const to = ({ ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, PageDown: at - 10, PageUp: at + 10, Home: 0, End: pts.length - 1 } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault(); pick(to);
  };
  const reading = `${view.since(p.t)}: ${p.vpd.toFixed(2)} kPa (range ${p.min.toFixed(2)}–${p.max.toFixed(2)})${leaf ? ` · air VPD ${p.airVpd.toFixed(2)}` : ""} · ${p.tempF.toFixed(0)}°F, ${p.humidity.toFixed(0)}% humidity${p.vpd < h.minVpd || p.vpd > h.maxVpd ? " · outside target" : ""}`;
  return (
    <>
      <p className="chartkey">
        <span><i className="solid" />{leaf ? "Leaf" : "VPD"}</span>
        {leaf && <span><i className="dashed" />Air</span>}
        <span><i className="target" />Target {h.minVpd}–{h.maxVpd}</span>
        <span><i className="out" />Outside it</span>
      </p>
      <div ref={ref}>
      {W > 0 && <svg className="readable" width={W} height={H} tabIndex={0} role="slider" onKeyDown={keys} {...pointer}
        aria-label={`Vapor pressure deficit, ${view.period} values over the ${view.title}. Arrow keys step through them.`}
        aria-valuemin={0} aria-valuemax={pts.length - 1} aria-valuenow={at} aria-valuetext={reading}>
        <rect x={P.l} y={y(h.maxVpd)} width={W - P.l - P.r} height={Math.max(0, y(h.minVpd) - y(h.maxVpd))} fill="var(--direct)" opacity=".16" />
        <YGrid ticks={levels} y={y} left={P.l} right={W - P.r} format={(v) => v.toFixed(1)} />
        <XTicks ticks={timeTicks(start, end, narrow ? view.tickHours.narrow : view.tickHours.wide)} x={(t) => P.l + ((t - start) / (end - start)) * (W - P.l - P.r)} top={P.t} bottom={H - P.b} left={P.l} right={W - P.r} label={view.label} />
        {[h.minVpd, h.maxVpd].map((v) => <line key={v} x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke="var(--direct)" />)}
        {runs.map((r) => r.length > 1 && (
          <path key={`band${r[0].t}`} fill="var(--trans)" opacity=".18"
            d={r.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.max).toFixed(1)}`).join("") + [...r].reverse().map((p) => `L${x(p.t).toFixed(1)},${y(p.min).toFixed(1)}`).join("") + "Z"} />
        ))}
        {leaf && runs.map((r) => <path key={`air${r[0].t}`} d={r.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.airVpd).toFixed(1)}`).join("")} fill="none" stroke="var(--mute)" strokeWidth="1.5" strokeDasharray="5 4" />)}
        {runs.map((r) => <path key={r[0].t} d={r.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.vpd).toFixed(1)}`).join("")} fill="none" stroke="var(--trans)" strokeWidth="2.5" />)}
        <line x1={x(p.t)} x2={x(p.t)} y1={P.t} y2={H - P.b} stroke="var(--mute)" />
        {pts.map((q) => (
          <circle key={q.t} cx={x(q.t)} cy={y(q.vpd)} r={pts.length < 80 ? 3 : 1.5} fill={q.vpd < h.minVpd || q.vpd > h.maxVpd ? "var(--bad)" : "var(--trans)"} />
        ))}
        <circle cx={x(p.t)} cy={y(p.vpd)} r={5} fill="none" stroke="var(--ink)" strokeWidth="1.5" />
      </svg>}
      </div>
      <p className="readout">{reading}</p>
      <p className="note">
        {inRange} of {pts.length} periods in range · {view.period} averages, shaded low to high{leaf && ` · leaf taken as ${Math.abs(h.leafOffsetF)}°F ${h.leafOffsetF < 0 ? "cooler" : "warmer"} than air`} · data since {view.since(pts[0].t)}
        {pts.length < periods && `, ${periods - pts.length} missing`}
      </p>
    </>
  );
}
