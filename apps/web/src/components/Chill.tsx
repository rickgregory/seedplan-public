import type { ChillView } from "@seedplan/core";
import { YGrid, steppedAxis, useWidth } from "./chartAxis";
import { MONTHS, md, mdy } from "../format";

const n0 = (n: number) => Math.round(n).toLocaleString("en-US");
/** "40 more than", "12 fewer than" or "the same as". */
const versus = (diff: number) => (diff === 0 ? "the same as" : `${n0(Math.abs(diff))} ${diff > 0 ? "more" : "fewer"} than`);

/** Winter chill for fruit trees, berries and bulbs: hours from 32°F to 45°F since October 1, against past seasons. */
export function Chill({ c }: { c: ChillView }) {
  const over = c.today > c.season.end;
  const at = c.days.find((d) => d.date === c.through), full = c.days[c.days.length - 1];
  const monthEnds = c.days.filter((d, i) => i === c.days.length - 1 || c.days[i + 1].date.slice(5, 7) !== d.date.slice(5, 7));
  return (
    <section aria-labelledby="wx-chill">
      <header className="sec">
        <h2 id="wx-chill">Chill hours</h2>
        <span className="note">{over ? "Last season" : "This season"}, {mdy(c.season.start)} to {mdy(c.season.end)}</span>
      </header>
      <div className="cols year">
        <div className="panel-wx">
          <h3>{at ? <>{n0(c.total)} hours through {md(at.date)}</> : "No full day recorded yet"}</h3>
          <p className="chartkey">
            <span><i className="lo" />{over ? "Last season" : "This season"}</span><span><i className="dashed" />Typical</span>
            <span><i className="range" />Past {c.pastSeasons} seasons, low to high</span>
          </p>
          <Chart c={c} />
          <p className="note">
            {at && <>That is {versus(c.modelTotal - at.typical)} a typical season by then ({n0(at.typical)}){c.stationHours > 0 && `, comparing weather history alone (${n0(c.modelTotal)})`}. </>}
            A full season here typically reaches {n0(full.typical)}.
            {c.missingDays > 0 && ` ${c.missingDays} ${c.missingDays === 1 ? "day is" : "days are"} missing readings, so the total may be low.`}
          </p>
        </div>
        <div className="panel-wx">
          <h3>Running total</h3>
          <div className="fit">
            <table className="wxt normals">
              <thead><tr><th>By the end of</th><th>{over ? "Last season" : "This season"}</th><th>Typical</th><th>Range</th></tr></thead>
              <tbody>{monthEnds.map((d) => (
                <tr key={d.date} className={d.date.slice(0, 7) === c.today.slice(0, 7) ? "current" : ""}>
                  <th scope="row">{MONTHS[+d.date.slice(5, 7) - 1]}</th><td>{d.total === null ? "—" : n0(d.total)}</td><td>{n0(d.typical)}</td><td>{n0(d.low)}–{n0(d.high)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <p className="note">
            A chill hour is an hour from 32°F to 45°F. Fruit trees, berries and some bulbs need a certain number before they bloom well; compare with the figure on the plant's label.
            {" "}{c.stationHours > 0 ? `Your station supplied ${n0(c.stationHours)} of the hours counted; the rest come` : "Hours come"} from weather history and, for the last few days, the forecast models.
          </p>
        </div>
      </div>
    </section>
  );
}

function Chart({ c }: { c: ChillView }) {
  const { ref, width: W, narrow } = useWidth();
  const d = c.days, done = d.filter((x) => x.total !== null), last = done[done.length - 1];
  const H = narrow ? 200 : 240, P = { l: 48, r: 8, t: 8, b: 24 };
  const top = Math.max(...d.map((x) => x.high), c.total, 1);
  const { lo, hi, ticks } = steppedAxis(0, top, top > 1500 ? 500 : top > 600 ? 200 : top > 200 ? 100 : 50);
  const x = (i: number) => P.l + (i / (d.length - 1)) * (W - P.l - P.r), y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  const line = (v: number[]) => v.map((n, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(n).toFixed(1)}`).join("");
  const band = line(d.map((r) => r.high)) + d.map((r, i) => `L${x(i).toFixed(1)},${y(r.low).toFixed(1)}`).reverse().join("") + "Z";
  return (
    <div ref={ref}>
      {W > 0 && (
        <svg width={W} height={H} style={{ display: "block" }} role="img" aria-label={`Running total of chill hours${last ? `, ${n0(c.total)} through ${md(last.date)}` : ""}, against the past ${c.pastSeasons} seasons. The table has the figures by month.`}>
          <path d={band} fill="var(--mute)" opacity=".18" />
          <YGrid ticks={ticks} y={y} left={P.l} right={W - P.r} format={n0} />
          <path d={line(d.map((r) => r.typical))} fill="none" stroke="var(--mute)" strokeWidth="1.5" strokeDasharray="5 4" />
          <path d={line(done.map((r) => r.total!))} fill="none" stroke="var(--accent)" strokeWidth="2.5" />
          {last && <circle cx={x(done.length - 1)} cy={y(last.total!)} r={4} fill="var(--accent)" />}
          {d.map((r, i) => r.date.endsWith("-01") && <text key={r.date} x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : "middle"} fontSize="14" fill="var(--mute)">{MONTHS[+r.date.slice(5, 7) - 1]}</text>)}
        </svg>
      )}
    </div>
  );
}
