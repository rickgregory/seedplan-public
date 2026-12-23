import { useEffect, useMemo, useRef, useState } from "react";
import { SEASON_LABEL, addDays, diffDays, inGroundOn, seasonOn, seasonSpans, type PlantingInput, type SeasonSpan } from "@seedplan/core";
import { mdy } from "../../format";
import { useWidth } from "../chartAxis";

/** The range input's thumb width; the drawing is inset by half of it so its marks line up with the thumb's centre. */
const THUMB = 16;
const BARS = 30, AXIS = 18, HEIGHT = BARS + 6 + AXIS;
const WEEK = 7;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
/** An instant as the calendar day it is here. */
const localDay = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const monthDay = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
/** How long a season change stays called out after the day crosses into it. */
const CALLOUT_MS = 2800;

/** The words for crossing from one season into another, short for the chip and in full for a screen reader. */
function crossing(was: SeasonSpan, now: SeasonSpan): { text: string; said: string } {
  const name = SEASON_LABEL[now.season], on = new Date(`${now.from}T12:00:00`).toLocaleDateString("en-US", { month: "long", day: "numeric" });
  return now.from > was.from ? { text: `${name} begins`, said: `${name} begins ${on}` } : { text: `Back to ${name.toLowerCase()}`, said: `Back to ${name.toLowerCase()}, which began ${on}` };
}

function fromToday(date: string, today: string) {
  const d = diffDays(date, today), n = Math.abs(d);
  if (d === 0) return "today";
  const span = n < 45 ? `${n} day${n === 1 ? "" : "s"}` : `${Math.round(n / 30.44)} months`;
  return d > 0 ? `in ${span}` : `${span} ago`;
}

/**
 * Picks the day the map shows, on a two-year strip: how full the beds are week by week, the months, and today.
 * A native range input does the picking, so keyboard, touch and screen readers work as they always have.
 */
export function Timeline({ date, today, onDate, disabled, count, plantings }: {
  date: string; today: string; onDate: (d: string) => void; disabled: boolean; count: number; plantings: PlantingInput[];
}) {
  const year = +today.slice(0, 4), from = `${year}-01-01`, to = `${year + 1}-12-31`, max = diffDays(to, from);
  const value = Math.max(0, Math.min(max, diffDays(date, from)));
  const { ref, width } = useWidth();
  const x = (day: number) => THUMB / 2 + (day / max) * Math.max(0, width - THUMB);

  /** Plantings in the ground at the middle of each week. */
  const weeks = useMemo(() => Array.from({ length: Math.ceil((max + 1) / WEEK) }, (_, i) => {
    const mid = addDays(from, Math.min(max, i * WEEK + 3));
    return plantings.filter((p) => inGroundOn(p, mid, today)).length;
  }), [plantings, from, max, today]);
  const most = Math.max(1, ...weeks);
  const now = diffDays(today, from);

  /** Seasons over the strip, and over the chosen day if it lies outside it. */
  const spans = useMemo(() => seasonSpans(Math.min(year, +date.slice(0, 4)), Math.max(year + 1, +date.slice(0, 4)), localDay), [year, date.slice(0, 4)]); // eslint-disable-line react-hooks/exhaustive-deps
  const season = seasonOn(spans, date);
  // A change of season, called out for a moment; nothing on first showing.
  const shown = useRef(season);
  const [callout, setCallout] = useState<{ text: string; said: string; key: string } | null>(null);
  useEffect(() => {
    const was = shown.current;
    shown.current = season;
    if (!was || !season || was.from === season.from) return;
    setCallout({ ...crossing(was, season), key: season.from });
    const t = setTimeout(() => setCallout(null), CALLOUT_MS);
    return () => clearTimeout(t);
  }, [season?.from]); // eslint-disable-line react-hooks/exhaustive-deps
  const bands = spans.filter((s) => s.to > from && s.from <= to).map((s) => ({ ...s, x1: x(Math.max(0, diffDays(s.from, from))), x2: x(Math.min(max, diffDays(s.to, from))) }));
  const months = Array.from({ length: 24 }, (_, i) => ({ i, day: diffDays(`${year + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`, from) }));
  // Narrow strips shorten month names to a letter, and the narrowest keep only the quarters.
  const short = width > 0 && width / 24 < 30, tiny = width > 0 && width / 24 < 18;
  const monthLabel = (i: number) => {
    const m = i % 12;
    if (m === 0) return String(year + i / 12);
    if (tiny) return m % 3 === 0 ? MONTHS[m][0] : "";
    return short ? (m === 1 ? "" : MONTHS[m][0]) : MONTHS[m];
  };

  return (
    <fieldset className={`timeline${season ? ` in-${season.season}` : ""}`} disabled={disabled}>
      <div className="timehead">
        <p className="when"><b>{longDate(date)}</b></p>
        <span className="rel">{fromToday(date, today)}</span>
        {season && (
          <p className="season" title={`${SEASON_LABEL[season.season]}: ${monthDay(season.from)} to ${monthDay(addDays(season.to, -1))}`}>
            {/* keyed on the season, so a new one arrives rather than the old one changing its words */}
            <span key={callout?.key ?? season.from} className={callout ? "called" : undefined}>{callout?.text ?? SEASON_LABEL[season.season]}</span>
          </p>
        )}
        <span className="vh" aria-live="polite">{callout?.said ?? ""}</span>
        <div className="goto">
          <label className="inline"><span className="vh">Go to</span><input type="date" value={date} onChange={(e) => { if (e.target.value) onDate(e.target.value); }} /></label>
          <button className="btn" onClick={() => onDate(today)} disabled={date === today}>Today</button>
        </div>
      </div>
      <div className="track" ref={ref}>
        {width > 0 && (
          <svg width={width} height={HEIGHT} aria-hidden="true">
            {bands.map((b) => <rect key={b.from} className={`band ${b.season}${b.from === season?.from ? " on" : ""}`} x={b.x1} width={Math.max(0, b.x2 - b.x1)} y={0} height={BARS + 6} />)}
            {bands.filter((b) => b.from === season?.from).map((b) => <line key={b.from} className="reign" x1={b.x1 + 1.5} x2={Math.max(b.x1 + 1.5, b.x2 - 1.5)} y1={1.5} y2={1.5} />)}
            {months.map(({ i, day }) => (
              <g key={i} className={i % 12 === 0 ? "year" : undefined}>
                <line x1={x(day)} x2={x(day)} y1={0} y2={BARS + 6} />
                <text x={x(day) + 3} y={HEIGHT - 4}>{monthLabel(i)}</text>
              </g>
            ))}
            {weeks.map((n, i) => n > 0 && (
              <rect key={i} className={"bar " + (i * WEEK + WEEK <= now ? "past" : "ahead")} x={x(i * WEEK) + 0.5} width={Math.max(1, x(Math.min(max, i * WEEK + WEEK)) - x(i * WEEK) - 1)}
                y={BARS - (n / most) * BARS + 6} height={(n / most) * BARS} />
            ))}
            <line className="base" x1={x(0)} x2={x(max)} y1={BARS + 6} y2={BARS + 6} />
            {now >= 0 && now <= max && <g className="today"><line x1={x(now)} x2={x(now)} y1={0} y2={BARS + 6} /></g>}
            <g className="pick" transform={`translate(${x(value)} 0)`}>
              <line y1={0} y2={BARS + 6} />
              <circle cy={BARS + 6} r={6} />
            </g>
          </svg>
        )}
        <input type="range" aria-label="Day shown on the map" aria-valuetext={mdy(date)} min={0} max={max} value={value} onChange={(e) => onDate(addDays(from, Number(e.target.value)))} />
      </div>
      <p className="mute fine" role="status">{count ? `${count} in the ground` : "Nothing in the ground"} · bars show how full the beds are each week · dashed is planned, solid has happened</p>
    </fieldset>
  );
}
