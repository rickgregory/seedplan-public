import { useLayoutEffect, useRef, useState } from "react";

/**
 * Charts are drawn at the container's real pixel width, so text stays its stated size on a phone instead of shrinking
 * with a scaled-down viewBox.
 */
export function useWidth<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const o = new ResizeObserver(() => setWidth(el.clientWidth));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return { ref, width, narrow: width > 0 && width < 520 };
}

/** An axis running from a multiple of `step` to a multiple of `step`, covering min..max, with every gridline between. */
export function steppedAxis(min: number, max: number, step: number) {
  const first = Math.floor(min / step + 1e-9), last = Math.max(first + 1, Math.ceil(max / step - 1e-9));
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => +((first + i) * step).toFixed(4));
  return { lo: ticks[0], hi: ticks[ticks.length - 1], ticks };
}

export function YGrid({ ticks, y, left, right, format, size = 14 }: { ticks: number[]; y: (v: number) => number; left: number; right: number; format: (v: number) => string; size?: number }) {
  return <>{ticks.map((v) => (
    <g key={v}>
      <line x1={left} x2={right} y1={y(v)} y2={y(v)} stroke="var(--line)" />
      <text x={left - 6} y={y(v) + 5} textAnchor="end" fontSize={size} fill="var(--mute)">{format(v)}</text>
    </g>
  ))}</>;
}

/** Local-time ticks on round hours (every `everyHours`), or on midnights for steps of a day or more. */
export function timeTicks(start: number, end: number, everyHours: number): number[] {
  const d = new Date(start), days = everyHours >= 24 ? Math.round(everyHours / 24) : 0;
  d.setMinutes(0, 0, 0);
  if (days) d.setHours(0);
  const next = () => (days ? d.setDate(d.getDate() + days) : d.setHours(d.getHours() + everyHours));
  if (!days) d.setHours(Math.ceil(d.getHours() / everyHours) * everyHours);
  while (d.getTime() < start) next();
  const out: number[] = [];
  while (d.getTime() <= end) { out.push(d.getTime()); next(); }
  return out;
}

/** Vertical time markers with labels under the plot; labels at the edges are pulled inside so they aren't cut off. */
export function XTicks({ ticks, x, top, bottom, left, right, label }: { ticks: number[]; x: (t: number) => number; top: number; bottom: number; left: number; right: number; label: (t: number) => string }) {
  return <>{ticks.map((t) => (
    <g key={t}>
      <line x1={x(t)} x2={x(t)} y1={top} y2={bottom} stroke="var(--line)" />
      <text x={x(t)} y={bottom + 16} textAnchor={x(t) - left < 20 ? "start" : right - x(t) < 20 ? "end" : "middle"} fontSize="14" fill="var(--mute)">{label(t)}</text>
    </g>
  ))}</>;
}

export const hourLabel = (t: number) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric" });
