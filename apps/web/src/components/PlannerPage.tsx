import { useEffect, useMemo, useRef, useState } from "react";
import { ACTION_LABEL, andList, diffDays, nextDeadline, overlaps, PLANT_BY_ALERT_DAYS, plantByAlert, plantByDates, plantsInTimeframe, TIMEFRAMES, timeframeEnd, PESTS } from "@seedplan/core";
import type { TimeframeMonths } from "@seedplan/core";
import type { GardenMark, GardenTask, Kind, PestReminder, PlantBy, PlanSeed, PlanView, PlanWindow } from "@seedplan/core";
import { api } from "../api";
import { usePlan } from "../hooks";
import { useWidth } from "./chartAxis";
import { LoadError } from "./Status";
import { MONTHS, localToday, md, mdy } from "../format";
import { MarkDialog } from "./garden/Plantings";

/**
 * Each kind of calendar bar has its own pattern as well as its own color, so they can be told apart without color:
 * hollow (indoors), solid (transplant), a row of dashes (direct sow), diagonal hatching (harvest). `tint` sits behind
 * black text.
 */
const KIND: Record<Kind, { label: string; verb: string; fill: string; edge?: string; line?: number; tint: string; lane: number }> = {
  startIndoors: { label: "Start indoors", verb: "Start indoors", fill: "var(--indoor-fill)", edge: "var(--indoor)", line: 1.5, tint: "var(--indoor-tint)", lane: 0 },
  transplant: { label: "Transplant out", verb: "Transplant", fill: "var(--trans)", tint: "var(--trans-tint)", lane: 1 },
  directSow: { label: "Direct sow", verb: "Direct sow", fill: "url(#bar-sow)", edge: "var(--direct)", line: 1, tint: "var(--direct-tint)", lane: 2 },
  harvest: { label: "Harvest", verb: "Harvest", fill: "url(#bar-harvest)", edge: "var(--harvest)", line: 1, tint: "var(--harvest-tint)", lane: 3 },
};
const BAR_H = 7;
/** A bed is planted up to three times a year; each planting window says which of those it is. */
const SLOT_NAME: Record<NonNullable<PlanWindow["slot"]>, string> = { "1": "Slot 1 · spring", "2": "Slot 2 · summer", "3a": "Slot 3 · fall harvest", "3b": "Slot 3 · overwinter" };
const longText = (s: PlanSeed) => s.bedTime?.long ? `Long season · ${s.bedTime.label}` : null;

/** One bar of the calendar or its key, drawn inside the same box whether or not it has an edge. */
function Bar({ kind, x, y, width, children }: { kind: Kind; x: number; y: number; width: number; children?: React.ReactNode }) {
  const k = KIND[kind], inset = (k.line ?? 0) / 2;
  return <rect x={x + inset} y={y + inset} width={width - inset * 2} height={BAR_H - inset * 2} rx={3 - inset} fill={k.fill} stroke={k.edge} strokeWidth={k.line}>{children}</rect>;
}

function BarPatterns() {
  return (
    <svg width="0" height="0" aria-hidden="true" style={{ position: "absolute" }}>
      <defs>
        <pattern id="bar-sow" width="6" height="8" patternUnits="userSpaceOnUse"><rect width="6" height="8" fill="var(--card)" /><rect width="3" height="8" fill="var(--direct)" /></pattern>
        <pattern id="bar-harvest" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="var(--harvest)" /><rect width="1.75" height="5" fill="var(--card)" /></pattern>
      </defs>
    </svg>
  );
}
const planned = (m: GardenMark) => `Planned in ${m.bed}: ${KIND[m.kind].verb.toLowerCase()} ${mdy(m.date)}`;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const name = (s: { plant: string; variety: string }) => (s.variety ? `${s.plant.replace(/ \(.*\)/, "")} · ${s.variety}` : s.plant);

type View = "todo" | "deadlines" | "calendar";
type SeedRef = { seedId: number; plant: string; variety: string };

export function PlannerPage({ openCrop }: { openCrop: (id: string) => void }) {
  const { data: plan, error, loading, loadedAt, reload } = usePlan();
  const [sel, setSel] = useState<number | null>(null);
  /** Phones show one pane at a time; wider screens show all three and hide this switch. */
  const [view, setView] = useState<View>("todo");
  if (!plan && error) return <LoadError error={error} loadedAt={loadedAt} retry={reload} />;
  if (loading || !plan) return <p className="mute">Building plan from weather history… (first load can take a few seconds)</p>;
  const seed = plan.seeds.find((s) => s.seedId === sel) ?? null;
  const due = new Set(plan.seeds.flatMap((s) => plantByDates(s.windows).filter((p) => plantByAlert(p, plan.today)).map((p) => JSON.stringify(p)))).size;
  const tabs: [View, string][] = [["todo", "To do"], ["deadlines", "Deadlines"], ["calendar", "Calendar"]];
  return (
    <>
    {error && <LoadError error={error} loadedAt={loadedAt} retry={reload} />}
    <div className="plan" data-view={view}>
      <div className="planviews" role="group" aria-label="Show">
        {tabs.map(([id, label]) => (
          <button key={id} aria-pressed={view === id} onClick={() => setView(id)}>
            {label}{id === "deadlines" && due > 0 && <span className="count" aria-label={`${due} due soon`}>{due}</span>}
          </button>))}
      </div>
      <div className="planrail">
        <ToDo plan={plan} select={setSel} reload={reload} />
        <Deadlines plan={plan} select={setSel} />
      </div>
      <Gantt plan={plan} sel={sel} select={setSel} />
      {seed && <Detail key={seed.seedId} seed={seed} today={plan.today} openCrop={openCrop} close={() => setSel(null)} />}
    </div>
    </>
  );
}

const rel = (today: string, d: string) => { const n = diffDays(d, today); return n === 0 ? "today" : n > 0 ? `in ${n} d` : `${-n} d ago`; };
const deg = (n: number) => `${Math.round(n)}°F`;

const SeedLink = ({ s, select }: { s: SeedRef; select: (id: number) => void }) =>
  <button className="seedlink" onClick={() => select(s.seedId)}>{name(s)}</button>;
const KindChip = ({ kind, children }: { kind: Kind; children?: React.ReactNode }) =>
  <span className="kind" style={{ background: KIND[kind].tint }}>{children ?? KIND[kind].verb}</span>;

const TODO_SHOWN = 12;

/** A list that starts short, so one busy month doesn't bury what comes after it. */
function Capped<T>({ items, render }: { items: T[]; render: (item: T) => React.ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <ul className="agenda">{(all ? items : items.slice(0, TODO_SHOWN)).map(render)}</ul>
      {items.length > TODO_SHOWN && <button className="btn more" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${items.length}`}</button>}
    </>
  );
}

/** What to do in the coming month, then the first things after it. */
export function ToDo({ plan, select, reload }: { plan: PlanView; select: (id: number) => void; reload: () => Promise<boolean> }) {
  const { items, transplants, next, conditions: c, from, until } = plan.news;
  const noProfile = plan.seeds.filter((s) => s.needsData).length;
  const later = useMemo(() => plan.seeds
    .flatMap((s) => s.windows.filter((w) => w.kind !== "harvest" && w.state === "upcoming" && w.start > until).map((w) => ({ s, w })))
    .sort((a, b) => (a.w.start < b.w.start ? -1 : 1)).slice(0, 4), [plan, until]);
  const when = (a: string, b: string) => <span className="when">{a === from ? "Now" : md(a)} – {md(b)}</span>;
  const extra = (closes: string, to: string, marginal: boolean) => <>
    {closes > to && <span className="mute">open until {md(closes)}</span>}
    {marginal && <span className="warn">tight window</span>}</>;
  return (
    <section className="card pane pane-todo">
      <div className="panehead">
        <h2>To do <span className="mute">{md(from)} – {md(until)}</span></h2>
      </div>
      <div className="panebody">
        <p className="mute conditions">
          {plan.location.name}. {c.now && <>Now {deg(c.now.temp)}{c.now.soil !== null && <>, soil {deg(c.now.soil)}{c.now.soilMeasured && " (your sensor)"}</>}. </>}
          Next {c.days} days: lows to {deg(c.low)}, highs to {deg(c.high)}, soil averaging {deg(c.soil)}.
        </p>
        <GardenToDo tasks={plan.garden.tasks} today={plan.today} select={select} reload={reload} />
        <PestToDo reminders={plan.pests} today={plan.today} reload={reload} />
        <h3>Seeds to start</h3>
        {items.length === 0 ? (
          <p className="none">
            No seeds need starting in the next month.
            {next && <> Next up: {next.method === "indoors" ? "start indoors" : "sow directly outdoors"} <SeedLink s={next} select={select} /> from <b>{md(next.date)}</b>.</>}
          </p>
        ) : <>
          <Capped items={items} render={(i) => (
            <li key={`${i.seedId}|${i.method}|${i.closes}`}>
              <div className="top"><SeedLink s={i} select={select} />{when(i.from, i.to)}</div>
              <div className="facts">
                <KindChip kind={i.method === "indoors" ? "startIndoors" : "directSow"} />
                {extra(i.closes, i.to, i.marginal)}
                {i.plantOut && <span className="mute">plant out {md(i.plantOut.start)} – {md(i.plantOut.end)}</span>}
              </div>
              {i.weather && <div className={i.weather.caution ? "warn" : "mute"}>{i.weather.note}</div>}
            </li>)} />
          {items.some((i) => i.method === "indoors") && <p className="mute fine">Indoor starts assume ideal warmth and light.</p>}
        </>}
        <h3>Seedlings to plant out</h3>
        {transplants.length === 0 ? <p className="none">Nothing is due to go outside in the next month.</p> : (
          <Capped items={transplants} render={(t) => (
            <li key={`${t.seedId}|${t.closes}`}>
              <div className="top"><SeedLink s={t} select={select} />{when(t.from, t.to)}</div>
              <div className="facts"><KindChip kind="transplant" />{extra(t.closes, t.to, t.marginal)}</div>
              <div className={t.weather.caution ? "warn" : "mute"}>{t.weather.note}</div>
            </li>)} />)}
        {later.length > 0 && <>
          <h3>Coming up</h3>
          <ul className="agenda">{later.map(({ s, w }) => (
            <li key={`${s.seedId}|${w.kind}|${w.start}`}>
              <div className="top"><SeedLink s={s} select={select} /><span className="when">{md(w.start)} – {md(w.end)}</span></div>
              <div className="facts"><KindChip kind={w.kind} /><span className="mute">opens {rel(plan.today, w.start)}</span></div>
            </li>))}</ul>
        </>}
        {noProfile > 0 && <p className="mute fine">{noProfile} seed{noProfile > 1 ? "s have" : " has"} no plant profile and can't be scheduled.</p>}
      </div>
    </section>
  );
}

/** Plantings drawn on the garden map that are overdue or due within a month. */
function GardenToDo({ tasks, today, select, reload }: { tasks: GardenTask[]; today: string; select: (id: number) => void; reload: () => Promise<boolean> }) {
  const [mark, setMark] = useState<GardenTask | null>(null);
  if (!tasks.length) return null;
  return (
    <>
      <h3>In your garden</h3>
      <Capped items={tasks} render={(t) => (
        <li key={t.plantingId}>
          <div className="top">
            {t.seedId === null ? <b>{t.name}</b> : <button className="seedlink" onClick={() => select(t.seedId!)}>{t.name}</button>}
            <span className="when">{mdy(t.due)}</span>
          </div>
          <div className="facts">
            <KindChip kind={t.action === "start" ? "startIndoors" : t.action === "sow" ? "directSow" : t.action === "plant" ? "transplant" : "harvest"}>{ACTION_LABEL[t.action].verb}</KindChip>
            <span className="mute">{t.bed}{t.count !== null && t.action !== "clear" && ` · ${t.count} plant${t.count > 1 ? "s" : ""}`}</span>
            {t.due < today && <span className="warn">overdue</span>}
          </div>
          <div className="actions">
            <button className="btn" onClick={() => setMark(t)}>{ACTION_LABEL[t.action].done}</button>
            <a href={`#garden/${t.gardenId}:${t.shapeId}`} aria-label={`Show ${t.bed} on the map`}>Map</a>
          </div>
        </li>)} />
      {mark && <MarkDialog mark={mark} today={localToday()} onClose={() => setMark(null)} onDone={() => { setMark(null); void reload(); }} />}
    </>
  );
}

/** Covers to put on or take off for the three flies there are local dates for. */
function PestToDo({ reminders, today, reload }: { reminders: PestReminder[]; today: string; reload: () => Promise<boolean> }) {
  const [ticked, setTicked] = useState<PestReminder | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const names = (r: PestReminder) => andList([...new Set(r.plants.map((p) => p.name))]);
  const mark = async (r: PestReminder, done: boolean) => {
    setBusy(true); setError("");
    try { await api.markPest(r, done); setTicked(done ? r : null); await reload(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  if (!reminders.length && !ticked) return null;
  return (
    <>
      <h3>Pest covers</h3>
      {ticked && <p className="mute" role="status">
        {names(ticked)} in {ticked.bed} marked {ticked.action === "cover" ? "covered" : "uncovered"}. <button className="btn" disabled={busy} onClick={() => void mark(ticked, false)}>Undo</button>
      </p>}
      {error && <p className="warn" role="alert">{error}</p>}
      {reminders.length > 0 && <Capped items={reminders} render={(r) => {
        const pest = PESTS[r.pest], on = r.action === "cover";
        return (
          <li key={`${r.gardenId}|${r.shapeId}|${r.pest}|${r.gen}|${r.action}`}>
            <div className="top"><b>{on ? "Cover" : "OK to uncover"} {names(r)}</b><span className="when">{r.due <= today ? "Now" : `${on ? "by" : "from"} ${md(r.due)}`}</span></div>
            <div className="facts">
              <span className="mute">{r.bed} · {pest.name}</span>
              {on && <span className="mute">{r.until ? `until about ${md(r.until)}` : "until harvest"}</span>}
              {on && r.waiting && <span className="mute">once it's in the ground</span>}
            </div>
            {on && r.before.length > 0 && <div className="warn">{andList(r.before)} grew in this bed within the past year, so flies may come up from the soil under the cover.</div>}
            <details className="fine"><summary>Regional estimate</summary>
              <p className="mute">{pest.harm} {on && "Use insect netting or row cover with the edges sealed. "}{pest.basis} <a href={pest.source.url} target="_blank" rel="noreferrer">{pest.source.label}</a></p>
            </details>
            <div className="actions">
              <button className="btn" disabled={busy} onClick={() => void mark(r, true)}>{on ? "Mark covered" : "Mark uncovered"}</button>
              <a href={`#garden/${r.gardenId}:${r.shapeId}`} aria-label={`Show ${r.bed} on the map`}>Map</a>
            </div>
          </li>);
      }} />}
    </>
  );
}

const DEADLINES_SHOWN = 8;

/** Last dates to start seeds and to plant. Seeds that share all their dates share a row. */
function Deadlines({ plan, select }: { plan: PlanView; select: (id: number) => void }) {
  const [all, setAll] = useState(false);
  const [range, setRange] = useTimeframe("seedplan.deadlineTimeframe");
  const label = TIMEFRAMES.find((t) => t.months === range)!.label.toLowerCase();
  const rows = useMemo(() => {
    const until = timeframeEnd(plan.today, range);
    const groups = new Map<string, { p: PlantBy; seeds: PlanSeed[] }>();
    for (const s of plan.seeds) for (const p of plantByDates(s.windows)) {
      if (nextDeadline(p) > until) continue; // in the timeframe when its next date to act on is
      const key = JSON.stringify(p);
      (groups.get(key) ?? groups.set(key, { p, seeds: [] }).get(key)!).seeds.push(s);
    }
    return [...groups.values()].map((g) => ({ ...g, alert: plantByAlert(g.p, plan.today) }))
      .sort((a, b) => Number(!a.alert) - Number(!b.alert) || (a.alert?.due ?? nextDeadline(a.p)).localeCompare(b.alert?.due ?? nextDeadline(b.p)));
  }, [plan, range]);
  const alerts = rows.filter((r) => r.alert).length;
  const shown = all ? rows : rows.slice(0, Math.max(DEADLINES_SHOWN, alerts));
  return (
    <section className="card pane pane-deadlines">
      <div className="panehead">
        <h2>Plant-by deadlines</h2>
        <TimeframeSelect label="Deadline timeframe" value={range} onChange={setRange} />
      </div>
      <div className="panebody">
        <p className={alerts ? "warn summary" : "mute summary"} role={alerts ? "alert" : undefined}>
          {alerts ? `${alerts} deadline${alerts > 1 ? "s" : ""} within ${PLANT_BY_ALERT_DAYS} days.` : `Nothing due within ${PLANT_BY_ALERT_DAYS} days.`}
        </p>
        {rows.length === 0 && <p className="none">No deadlines in the {label}. Pick a longer timeframe to see later ones.</p>}
        <ul className="agenda deadlines">{shown.map(({ p, seeds, alert }) => {
          const startSeeds = !!p.indoors && !p.indoors.passed && alert?.kind !== "plant";
          const date = alert?.due ?? nextDeadline(p);
          return (
            <li key={`${seeds[0].seedId}|${p.season}|${p.year}`} className={alert ? "due" : undefined}>
              <div className="date">
                <b>{md(date)}</b>
                <span>{startSeeds ? "start seeds" : "plant by"}</span>
                {alert && <span className="warn">{rel(plan.today, alert.due)}</span>}
              </div>
              <div className="what">
                <div>{seeds.map((s) => <div key={s.seedId}><SeedLink s={s} select={select} /></div>)}</div>
                <div className="mute">
                  {p.season} {p.year}
                  {startSeeds && <> · {p.indoors!.from <= plan.today ? "can start now" : `can start ${md(p.indoors!.from)}`}</>}
                  {p.indoors?.passed && <> · seed-start date passed {md(p.indoors.by)}</>}
                </div>
                <div className="mute">
                  {[p.transplantBy && `Transplant ${p.transplantFrom && p.transplantFrom !== p.transplantBy ? `${md(p.transplantFrom)} – ` : "by "}${md(p.transplantBy)}`,
                    p.sowBy && `Direct sow ${p.sowFrom && p.sowFrom !== p.sowBy ? `${md(p.sowFrom)} – ` : "by "}${md(p.sowBy)}`].filter(Boolean).join(" · ")}
                </div>
              </div>
            </li>);
        })}</ul>
        {rows.length > shown.length && <button className="btn more" onClick={() => setAll(true)}>Show all {rows.length}</button>}
        {all && rows.length > DEADLINES_SHOWN && <button className="btn more" onClick={() => setAll(false)}>Show fewer</button>}
      </div>
    </section>
  );
}

/** Remembers the chosen timeframe in this browser (a convenience; falls back silently if storage is unavailable). */
function useTimeframe(key: string): [TimeframeMonths, (m: TimeframeMonths) => void] {
  const [months, set] = useState<TimeframeMonths>(() => {
    try { const v = Number(localStorage.getItem(key)); if (TIMEFRAMES.some((t) => t.months === v)) return v as TimeframeMonths; } catch { /* ignore */ }
    return 12;
  });
  return [months, (m) => { set(m); try { localStorage.setItem(key, String(m)); } catch { /* ignore */ } }];
}

function TimeframeSelect({ label, value, onChange }: { label: string; value: TimeframeMonths; onChange: (m: TimeframeMonths) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(+e.target.value as TimeframeMonths)}>
      {TIMEFRAMES.map((t) => <option key={t.months} value={t.months}>{t.label}</option>)}
    </select>
  );
}

function Gantt({ plan, sel, select }: { plan: PlanView; sel: number | null; select: (id: number) => void }) {
  const [showAll, setShowAll] = useState(false);
  const [range, setRange] = useTimeframe("seedplan.timeframe");
  const end = timeframeEnd(plan.today, range);
  const span = Math.max(1, diffDays(end, plan.today));
  const label = TIMEFRAMES.find((t) => t.months === range)!.label.toLowerCase();
  // A seed is in the timeframe if its start-indoors, transplant or direct-sow window is; then show all of its windows that touch the timeframe.
  const rows = useMemo(() => plan.seeds
    .map((s) => ({ s, ws: s.windows.filter((w) => w.state !== "closed" && overlaps(w, plan.today, end)), inRange: plantsInTimeframe(s.windows, plan.today, end) || plan.garden.marks.some((m) => m.seedId === s.seedId && m.date >= plan.today && m.date <= end) }))
    .filter((r) => r.inRange || showAll)
    .sort((a, b) => ((a.ws[0]?.start ?? "9") < (b.ws[0]?.start ?? "9") ? -1 : 1)), [plan, showAll, end]);
  const nextPlanting = useMemo(() => plan.seeds
    .flatMap((sd) => sd.windows.filter((w) => w.kind !== "harvest" && w.state !== "closed" && w.start > end).map((w) => ({ sd, w })))
    .sort((a, b) => (a.w.start < b.w.start ? -1 : 1))[0], [plan, end]);
  const slots = plan.slots?.find((b) => b.growthEnd >= plan.today) ?? plan.slots?.[0];
  const { ref, width } = useWidth();
  // On a phone each name sits above its bars, so the whole timeframe fits the screen with no sideways scrolling.
  const narrow = width > 0 && width < 520;
  const L = narrow ? 4 : 196, W = narrow ? width - 2 : Math.max(640, width - 2), R = narrow ? 4 : 8, HEAD = 28, T = 4, RH = narrow ? 62 : 44, TOP = narrow ? 22 : 4;
  const H = T + rows.length * RH + 4;
  const x = (iso: string) => L + (Math.max(0, Math.min(span, diffDays(iso, plan.today))) / span) * (W - L - R);
  const months: { iso: string }[] = [];
  for (let d = plan.today.slice(0, 8) + "01"; d <= end; d = `${+d.slice(5, 7) === 12 ? +d.slice(0, 4) + 1 : d.slice(0, 4)}-${String((+d.slice(5, 7) % 12) + 1).padStart(2, "0")}-01`) if (d > plan.today) months.push({ iso: d });
  const tight = (W - L - R) / range < 34; // too little room for "Mar": use the initial
  const monthLabel = (iso: string) => {
    const m = MONTHS[+iso.slice(5, 7) - 1];
    if (tight) return m[0];
    return iso.slice(5, 7) !== "01" ? m : W < 1000 ? iso.slice(0, 4) : `Jan ${iso.slice(0, 4)}`;
  };
  // winter frost season for the shown year: from median first fall light frost to median last spring light frost
  const y = +plan.today.slice(0, 4);
  const bands = [[`${y}${plan.frost.light.firstFall.p50.slice(4)}`, `${y + 1}${plan.frost.light.lastSpring.p50.slice(4)}`], [`${y - 1}${plan.frost.light.firstFall.p50.slice(4)}`, `${y}${plan.frost.light.lastSpring.p50.slice(4)}`], [`${y + 1}${plan.frost.light.firstFall.p50.slice(4)}`, `${y + 2}${plan.frost.light.lastSpring.p50.slice(4)}`]];
  return (
    <section className="card pane pane-calendar">
      <div className="panehead">
        <h2>Planting calendar</h2>
        <TimeframeSelect label="Calendar timeframe" value={range} onChange={setRange} />
        <label className="other"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> show other seeds</label>
      </div>
      <BarPatterns />
      <div className="legend">
        {(Object.keys(KIND) as Kind[]).map((k) => <span key={k} title={k === "harvest" ? "First picks to the end of production, from days to maturity and harvest length" : undefined}><svg width="22" height={BAR_H} aria-hidden="true"><Bar kind={k} x={0} y={0} width={22} /></svg>{KIND[k].label}</span>)}
        {plan.garden.marks.length > 0 && <span><svg width="12" height="12" aria-hidden="true"><path className="planned" d="M 6 0.5 l 5.5 5.5 l -5.5 5.5 l -5.5 -5.5 Z" /></svg>planned on the garden map</span>}
        <span><i style={{ background: "var(--frostband)", boxShadow: "inset 0 0 0 1px var(--frost-edge)" }} />typical frost season (32°F, median dates)</span>
        {slots && <span title={slots.reasons.join("\n")}>Bed slots {slots.year}: 1 from {md(slots.open)} · 2 from {md(slots.plantOut)} · 3 from {md(slots.handoff23)}</span>}
      </div>
      {rows.length === 0 && (
        <p className="none">
          Nothing to start, sow or transplant in the {label}.
          {nextPlanting && <> The next planting window opens <b>{md(nextPlanting.w.start)}</b>: {KIND[nextPlanting.w.kind].verb.toLowerCase()} <b>{name(nextPlanting.sd)}</b>. Pick a longer timeframe to see it.</>}
        </p>
      )}
      {/* always mounted, so its width is known before the first rows are drawn */}
      <div ref={ref} className="measure" />
      {rows.length > 0 && width > 0 && <div className="scroll ganttbox">
      <svg className="gantt months" width={W} height={HEAD} aria-hidden="true">
        {!narrow && <text x={L - 8} y={19} textAnchor="end" style={{ fill: "var(--accent)" }}>today</text>}
        {months.map((m) => <g key={m.iso}><line x1={x(m.iso)} x2={x(m.iso)} y1={HEAD - 8} y2={HEAD} stroke="var(--line)" />{x(m.iso) + (tight ? 12 : 30) <= W && <text x={x(m.iso) + (tight ? 2 : 4)} y={19}>{monthLabel(m.iso)}</text>}</g>)}
      </svg>
      <svg className="gantt" width={W} height={H}>
        {bands.map(([a, b], i) => {
          if (b <= plan.today || a >= end) return null;
          const from = x(a < plan.today ? plan.today : a), to = x(b > end ? end : b);
          return (
            <g key={i}>
              <rect x={from} y={0} width={Math.max(0, to - from)} height={H} fill="var(--frostband)" opacity=".6" />
              {[a > plan.today && from, b < end && to].map((at, j) => at !== false && <line key={j} x1={at} x2={at} y1={0} y2={H} stroke="var(--frost-edge)" strokeDasharray="2 3" />)}
            </g>);
        })}
        {months.map((m) => <line key={m.iso} x1={x(m.iso)} x2={x(m.iso)} y1={0} y2={H} stroke="var(--line)" />)}
        {rows.map(({ s, ws }, r) => {
          const y0 = T + r * RH;
          return (
            <g className="row" key={s.seedId} onClick={() => select(s.seedId)} tabIndex={0} role="button" aria-label={[name(s), ...plan.garden.marks.filter((m) => m.seedId === s.seedId).map(planned)].join(". ")}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(s.seedId); } }}>
              <rect className={`hit ${sel === s.seedId ? "sel" : ""}`} x={0} y={y0} width={W} height={RH} fill="transparent" />
              {plan.garden.marks.filter((m) => m.seedId === s.seedId && m.date >= plan.today && m.date <= end).map((m, i) => (
                <path key={`p${i}`} className="planned" d={`M ${x(m.date)} ${y0 + TOP + KIND[m.kind].lane * 9 - 2} l 5.5 5.5 l -5.5 5.5 l -5.5 -5.5 Z`}>
                  <title>{`${planned(m)}`}</title>
                </path>))}
              <text className="lab" x={narrow ? L : 6} y={y0 + (narrow ? 16 : longText(s) ? 20 : 26)}>{clip(name(s), narrow ? Math.floor(width / 8) - (longText(s) ? 8 : 0) : 25)}{narrow && longText(s) && <tspan className="longtag"> · long season</tspan>}</text>
              {!narrow && longText(s) && <text className="longtag" x={6} y={y0 + 36}>{longText(s)}</text>}
              {ws.map((w, i) => (
                <Bar key={i} kind={w.kind} x={x(w.start)} y={y0 + TOP + KIND[w.kind].lane * 9} width={Math.max(3, x(w.end) - x(w.start))}>
                  <title>{`${KIND[w.kind].label}: ${md(w.start)} – ${md(w.end)}${w.marginal ? " (tight)" : ""}`}</title>
                </Bar>))}
            </g>);
        })}
        <line x1={narrow ? 1 : L} x2={narrow ? 1 : L} y1={0} y2={H} stroke="var(--accent)" strokeWidth="2" />
      </svg></div>}
    </section>
  );
}

/** One seed's windows and the reasons for them, in a side sheet (full screen on a phone) over wherever you are. */
export function Detail({ seed, today, openCrop, close }: { seed: PlanSeed; today: string; openCrop: (id: string) => void; close: () => void }) {
  const [closed, setClosed] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  const ws = seed.windows.filter((w) => closed || w.state !== "closed");
  return (
    <dialog ref={ref} className="sheet" aria-labelledby="sheet-title" onClose={close} onClick={(e) => { if (e.target === ref.current) ref.current.close(); }}>
      <div className="sheethead">
        <h2 id="sheet-title">{name(seed)}</h2>
        <button className="btn" onClick={() => ref.current?.close()}>Close</button>
      </div>
      <div className="sheetbody">
        <div className="bar">
          {seed.cropId && <button className="btn" onClick={() => openCrop(seed.cropId!)}>Edit profile</button>}
          {!seed.reviewed && <span className="chip warn">profile unreviewed</span>}
          {longText(seed) && <span className="chip long">{longText(seed)}</span>}
          <span className="grow" />
          <label><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> include closed</label>
        </div>
        {seed.bedTime?.long && <p className="longnote">{seed.bedTime.why}. It can't share the bed with both a spring and a fall planting.</p>}
        {seed.needsData && <p className="warn">No plant profile yet — add one under Plant profiles (or use Enrich on the Seed inventory page).</p>}
        {ws.length === 0 && !seed.needsData && <p className="mute">No planting windows in the next 12 months for this profile in this climate.</p>}
        <ul className="agenda">{ws.map((w: PlanWindow, i) => (
          <li key={i}>
            <div className="top"><KindChip kind={w.kind}>{KIND[w.kind].label}</KindChip><span className="when">{md(w.start)} – {md(w.end)}</span></div>
            <div className="facts">
              <span className="mute">{w.slot ? SLOT_NAME[w.slot] : w.season} · {w.year}</span>
              {w.state === "open" ? <span className="ok">open · closes {rel(today, w.end)}</span> : <span className="mute">{w.state === "upcoming" ? `opens ${rel(today, w.start)}` : "closed"}</span>}
              {w.optimalStart && <span className="mute">best from {md(w.optimalStart)}</span>}
              {w.repeatEveryDays && <span className="mute">repeat every {w.repeatEveryDays} d</span>}
              {w.marginal && <span className="warn">tight window</span>}
            </div>
            <ul className="why">{w.reasons.map((r, j) => <li key={j}>{r}</li>)}</ul>
          </li>))}</ul>
      </div>
    </dialog>
  );
}
