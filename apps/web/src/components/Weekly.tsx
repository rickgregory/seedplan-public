import { useEffect, useRef, useState } from "react";
import type { WeekValues, WeeklyView } from "@seedplan/core";
import { md } from "../format";

const COLUMNS: { key: keyof WeekValues; label: string; digits: number; wide?: boolean }[] = [
  { key: "tmax", label: "High °F", digits: 0 },
  { key: "tmin", label: "Low °F", digits: 0 },
  { key: "tmean", label: "Mean °F", digits: 0, wide: true },
  { key: "soil", label: "Soil °F", digits: 0 },
  { key: "dli", label: "DLI", digits: 1 },
];
const hm = (h: number) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; };

/** Week by week: temperatures, light and day length, typical or as they came this year. */
export function Weekly({ k }: { k: WeeklyView }) {
  const [thisYear, setThisYear] = useState(false);
  // Only once your own light sensor has a week to show.
  const own = thisYear && k.weeks.some((w) => w.stationDli !== null);
  const box = useRef<HTMLDivElement>(null);
  const now = k.weeks.reduce((n, w, i) => (w.start <= k.today ? i : n), 0);
  // Open on the current week, with a few before it for context. Only the box scrolls, never the page.
  useEffect(() => {
    const row = box.current?.querySelectorAll("tbody tr")[Math.max(0, now - 3)] as HTMLElement | undefined;
    const head = box.current?.querySelector("thead") as HTMLElement | null | undefined;
    if (box.current && row && head) box.current.scrollTop = row.offsetTop - head.offsetHeight;
  }, [now]);
  return (
    <section aria-labelledby="wx-weeks">
      <header className="sec">
        <h2 id="wx-weeks">Week by week</h2>
        <span className="note">Temperature, light and day length</span>
      </header>
      <div className="panel-wx">
        <div className="weekviews" role="group" aria-label="Which averages">
          <button className="btn" aria-pressed={!thisYear} onClick={() => setThisYear(false)}>Typical</button>
          <button className="btn" aria-pressed={thisYear} onClick={() => setThisYear(true)}>{k.year}</button>
        </div>
        <div className="weekbox" ref={box} tabIndex={0} role="region" aria-label="Weekly averages">
          <table className="wxt weekly">
            <thead>
              <tr>
                <th>Week of</th>
                {COLUMNS.map((c) => <th key={c.key} className={c.wide ? "wide" : ""}>{c.label}</th>)}
                {own && <th title="DLI measured by your station's light sensor">Your DLI</th>}
                <th title="Sunrise to sunset, hours:minutes">Daylight</th>
                <th className="wide" title="Morning to evening civil twilight">With twilight</th>
              </tr>
            </thead>
            <tbody>{k.weeks.map((w, i) => (
              <tr key={w.week} className={i === now ? "current" : ""}>
                <th scope="row">{md(w.start)}</th>
                {COLUMNS.map((c) => {
                  const v = (thisYear ? w.actual : w.typical)[c.key], t = w.typical[c.key];
                  const diff = thisYear && v !== null && t !== null ? +(v - t).toFixed(c.digits) : null;
                  return (
                    <td key={c.key} className={c.wide ? "wide" : ""}>
                      {v === null ? "—" : v.toFixed(c.digits)}
                      {diff !== null && <small>{diff > 0 ? "+" : diff < 0 ? "−" : "±"}{Math.abs(diff).toFixed(c.digits)}</small>}
                    </td>
                  );
                })}
                {own && <td>{w.stationDli === null ? "—" : w.stationDli.toFixed(1)}</td>}
                <td>{hm(w.daylight)}</td>
                <td className="wide">{hm(w.photoperiod)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p className="note">
          Typical is the average of the past {k.historyYears} years. {thisYear && `Small figures compare ${k.year} with typical; the latest weeks fill in a few days late. `}
          DLI (daily light integral, mol/m²/day) is estimated from solar radiation on open, level ground; a shaded bed gets less. {own ? "Your DLI is measured by your station; the other figures come from weather history." : "All figures come from weather history, not your sensors."}
        </p>
      </div>
    </section>
  );
}
