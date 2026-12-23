import { useMemo, useRef, useState, type MutableRefObject } from "react";
import { SUGGESTED_KEYS } from "@seedplan/core";
import type { GatewayValve, IrrigationSuggestions, SuggestedRules, ZoneSuggestion, IrrigationMode, IrrigationStatus, IrrigationZoneStatus, ZoneConfig } from "@seedplan/core";
import { api } from "../api";
import { useDraft, useIrrigation, useUnsaved, useZoneSuggestions } from "../hooks";
import { LoadError, Status } from "./Status";
import { Src } from "./Yard";

const MODEL: Record<number, string> = { 1: "WFC01 timer", 2: "AC1100 plug", 3: "WFC02 valve" };
const clock = (ms: number) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const ago = (ms: number) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

export function IrrigationPage() {
  const { data: st, error, loadedAt, reload } = useIrrigation();
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const suggest = useZoneSuggestions(st?.config.zones);
  const failed = error && <LoadError error={error} loadedAt={loadedAt} retry={reload} />;
  if (!st) return failed || <p className="mute">Loading…</p>;
  /** True once the change is made and the page shows it. */
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setMsg(null);
    try { await fn(); const shown = await reload(); if (ok) setMsg({ text: ok }); return shown; }
    catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); return false; }
  };
  const zones = st.zones.map((z) => <ZoneCard key={z.zone.id} z={z} st={st} act={act} suggest={suggest.data} suggestError={suggest.error} />);
  const empty = st.config.zones.length === 0;
  const mode = <ModeCard st={st} act={act} />, gateway = <GatewayCard st={st} act={act} beds={suggest.data?.beds} />;
  return (
    <div className="wx">
      {failed}
      <Status msg={msg} className="notice" />
      <header className="sec">
        <h2>Irrigation</h2>
        {st.config.paused && <span className="chip bad">paused</span>}
        {st.config.failures > 0 && !st.config.paused && <span className="chip warn">{st.config.failures} recent failure{st.config.failures > 1 ? "s" : ""}</span>}
        <span className="state"><button className="btn" onClick={() => void act(() => api.irrigationPaused(!st.config.paused), st.config.paused ? "Resumed." : "Paused: no automatic runs until you resume.")}>{st.config.paused ? "Resume automation" : "Pause automation"}</button></span>
      </header>
      {/* with no zones there is only setting up to do, so mode and gateway sit side by side */}
      {empty ? <div className="cols pair">{mode}{gateway}</div> : <>{mode}{zones}</>}
      {empty ? <LogCard st={st} /> : <div className="cols pair">{gateway}<LogCard st={st} /></div>}
    </div>
  );
}

type Act = (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;

function ModeCard({ st, act }: { st: IrrigationStatus; act: Act }) {
  const c = st.config;
  const anyManual = st.log.some((l) => /Started .*\(manual\)/.test(l.detail));
  const mode = (m: IrrigationMode, label: string, help: string, disabled = false) => (
    <label className={`modeopt ${disabled ? "off" : ""}`}>
      <input type="radio" name="mode" checked={c.mode === m} disabled={disabled} onChange={() => void act(() => api.irrigationMode(m))} /> <b>{label}</b> <span className="mute">· {help}</span>
    </label>
  );
  return (
    <div className="panel-wx">
      <h3>Mode</h3>
      {mode("off", "Off", "no evaluation")}
      {mode("advise", "Advice only", "says when and why a zone needs water; never opens a valve (default)")}
      {mode("automatic", "Automatic", c.verified ? "timed runs when a zone is dry, with no rain or freeze expected" : "locked until you've confirmed a test run", !c.verified)}
      {!c.verified && (
        <>
          <h3 className="sub">Unlock automatic watering</h3>
          <ol className="steps">
            <li>Add the gateway and a zone</li>
            <li>Press <i>Water now</i> for 1–2 minutes and <b>stand at the valve</b></li>
            <li>Check it opens, and closes <b>by itself</b></li>
            <li>Confirm here</li>
          </ol>
          <button className="btn primary" disabled={!anyManual} onClick={() => void act(() => api.irrigationVerify({ confirm: true }), "Confirmed. You can now choose Automatic.")}>I watched a timed test run open and close by itself</button>
        </>
      )}
      {c.verified && <p className="note">Test run confirmed. <button type="button" className="linkbtn" onClick={() => { if (confirm("Clear the test-run confirmation? Automatic watering locks again and the mode returns to advice only.")) void act(() => api.irrigationVerify({ revoke: true }), "Cleared; back to advice only."); }}>Clear confirmation</button> (also returns to advice only).</p>}
      <details>
        <summary className="note">Every run is timed and the valve closes itself. Safety limits</summary>
        <p className="note">Longer than 2 hours is impossible, and a check after each run sends a stop if the valve is still open. Stale or missing sensor data, rain, freezing, cooldowns and daily limits all block automatic runs. Three failures in a row pause automation.</p>
      </details>
    </div>
  );
}

function ZoneCard({ z, st, act, suggest, suggestError }: { z: IrrigationZoneStatus; st: IrrigationStatus; act: Act; suggest: IrrigationSuggestions | null; suggestError: string | null }) {
  const [minutes, setMinutes] = useState(String(Math.min(5, z.zone.rules.maxMinutes)));
  const [edit, setEdit] = useState(false);
  const unsavedZone = useRef(false);
  const d = z.decision;
  const tone = z.running ? "ok" : d.action === "water" ? "ok" : d.needsWater ? "warn" : "mute";
  return (
    <div className="panel-wx zone">
      <div className="bar">
        <h3 className="grow">{z.zone.name} {!z.zone.enabled && <span className="chip">disabled</span>}</h3>
        {z.running ? <span className="chip ok">running until {new Date(z.running.endsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
          : <span className={`chip ${d.needsWater ? "warn" : "ok"}`}>{d.needsWater ? "dry" : "ok"}</span>}
      </div>
      <dl className="strip four">
        <div><dt>Soil moisture{z.moisturePct !== null && <Src own />}</dt><dd className="value">{z.moisturePct === null ? "—" : `${z.moisturePct.toFixed(0)}%`}</dd><dd className="note">{[z.sensorNames.join(", "), z.dataAgeMin === null ? "" : z.dataAgeMin < 1 ? "just now" : `${Math.round(z.dataAgeMin)} min ago`].filter(Boolean).join(" · ")}</dd></div>
        <div><dt>Waters below</dt><dd className="value">{z.zone.rules.startBelowPct}%</dd></div>
        <div><dt>Watered today</dt><dd className="value">{z.minutesToday} min</dd><dd className="note">max {Math.min(z.zone.rules.maxDailyMinutes, st.maxDailyMinutes)}</dd></div>
        <div><dt>Last run</dt><dd className="value">{z.lastRun ? new Date(z.lastRun.startedAt).toLocaleDateString([], { month: "short", day: "numeric" }) : "never"}</dd>{z.lastRun && <dd className="note">{new Date(z.lastRun.startedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} · {z.lastRun.minutes} min, {z.lastRun.source}, {z.lastRun.status}</dd>}</div>
      </dl>
      <p className={tone} style={{ marginBottom: 4 }}>{d.reasons.map((r, i) => <span key={i} style={{ display: "block" }}>{i > 0 ? "• " : ""}{r}</span>)}</p>
      {z.notes.map((n, i) => <p key={i} className="mute" style={{ margin: "0 0 4px" }}>ⓘ {n}</p>)}
      <div className="bar" style={{ marginTop: 8 }}>
        {z.running
          ? <button className="btn danger" onClick={() => void act(() => api.irrigationStop(z.zone.id), "Stop sent.")}>Stop now</button>
          : <>
            <label>Water now for <input type="number" min={1} max={z.zone.rules.maxMinutes} value={minutes} onChange={(e) => setMinutes(e.target.value)} style={{ width: 70 }} /> min</label>
            <button className="btn primary" disabled={!z.zone.enabled} onClick={() => {
              const m = Math.round(Number(minutes));
              if (confirm(`Open the valve for ${z.zone.name} for ${m} minute${m === 1 ? "" : "s"}? It will close by itself when the time is up.`)) void act(() => api.irrigationWater(z.zone.id, m), `Started ${z.zone.name} for ${m} min.`);
            }}>Water now…</button>
          </>}
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => { if (!edit || mayDrop(unsavedZone)) setEdit(!edit); }}>{edit ? "Close" : "Edit zone"}</button>
      </div>
      {suggestError ? <p className="warn">Suggestions from the garden map aren't available: {suggestError}</p>
        : suggest && <Suggestion zone={z.zone} s={suggest.zones[z.zone.id]} automatic={st.config.mode === "automatic"} editing={edit} act={act} />}
      {edit && <ZoneForm zone={z.zone} soil={st.soilSensors} beds={suggest?.beds} act={act} unsaved={unsavedZone} onDone={() => setEdit(false)} />}
    </div>
  );
}

const RULE_LABEL: Record<keyof SuggestedRules, [string, string]> = { startBelowPct: ["Water below", "%"], minutes: ["Run length", " min"], minHoursBetween: ["Wait between runs", " h"] };

/** Rules suggested from what's planted in the zone's beds. Nothing changes until Apply is pressed and confirmed. */
function Suggestion({ zone, s, automatic, editing, act }: { zone: ZoneConfig; s: ZoneSuggestion | undefined; automatic: boolean; editing: boolean; act: Act }) {
  if (!s) return <p className="note">For rules suggested from what's planted, link this zone to its beds under <b>Edit zone</b>.</p>;
  const rules = s.rules;
  const changes = rules ? SUGGESTED_KEYS.filter((k) => rules[k] !== zone.rules[k]) : [];
  const line = (k: keyof SuggestedRules) => `${RULE_LABEL[k][0]}: ${zone.rules[k]}${RULE_LABEL[k][1]} → ${rules![k]}${RULE_LABEL[k][1]}`;
  const apply = () => {
    if (!rules || !confirm(`Change the rules for ${zone.name}?\n\n${changes.map(line).join("\n")}${automatic ? "\n\nAutomatic watering is on and will use these." : ""}`)) return;
    void act(() => api.irrigationApply(zone.id, rules), "Suggested rules applied.");
  };
  return (
    <div className="suggestion">
      <h3>Suggested from what's planted</h3>
      {!rules ? <p className="mute">No suggestion right now.</p>
        : !changes.length ? <p className="ok">The zone's rules already match the suggestion.</p>
        : <ul>{changes.map((k) => <li key={k}>{RULE_LABEL[k][0]}: <span className="mute">{zone.rules[k]}{RULE_LABEL[k][1]} →</span> <b>{rules[k]}{RULE_LABEL[k][1]}</b></li>)}</ul>}
      {s.notes.map((n) => <p key={n} className="warn">{n}</p>)}
      {s.reasons.length > 0 && <details><summary className="note">Why</summary><ul>{s.reasons.map((r) => <li key={r} className="note">{r}</li>)}</ul></details>}
      {changes.length > 0 && <><button className="btn" disabled={editing} onClick={apply}>Apply suggestion…</button>{editing && <span className="note"> Close the zone editor first.</span>}</>}
    </div>
  );
}

/** Asks before closing a form that holds typing; the form keeps the ref up to date. */
const mayDrop = (unsaved: MutableRefObject<boolean>) => !unsaved.current || confirm("Discard what you've entered?");

function ZoneForm({ zone, act, onDone, valves, soil, beds, unsaved }: { soil: IrrigationStatus["soilSensors"]; beds?: IrrigationSuggestions["beds"]; zone?: ZoneConfig; act: Act; onDone: () => void; valves?: GatewayValve[]; unsaved: MutableRefObject<boolean> }) {
  const [name, setName] = useState(zone?.name ?? "");
  const [valveId, setValveId] = useState(String(zone?.valve.id ?? ""));
  const [model, setModel] = useState(String(zone?.valve.model ?? 1));
  const [channels, setChannels] = useState((zone?.moistureChannels ?? [1]).join(", "));
  const [enabled, setEnabled] = useState(zone?.enabled ?? true);
  const bedKey = (b: { gardenId: number; shapeId: string }) => `${b.gardenId}:${b.shapeId}`;
  const [linked, setLinked] = useState(() => (zone?.beds ?? []).map(bedKey).sort());
  const r = zone?.rules;
  const [below, setBelow] = useState(String(r?.startBelowPct ?? 30));
  const [mins, setMins] = useState(String(r?.minutes ?? 20));
  const [maxMin, setMaxMin] = useState(String(r?.maxMinutes ?? 45));
  const [daily, setDaily] = useState(String(r?.maxDailyMinutes ?? 60));
  const [gap, setGap] = useState(String(r?.minHoursBetween ?? 12));
  const [ws, setWs] = useState(r?.window.start ?? "05:00");
  const [we, setWe] = useState(r?.window.end ?? "09:00");
  const [rain, setRain] = useState(String(r?.skipRainIn ?? 0.1));
  const [freeze, setFreeze] = useState(String(r?.freezeF ?? 34));
  const [age, setAge] = useState(String(r?.maxDataAgeMin ?? 30));
  const typed = JSON.stringify([name, valveId, model, channels, enabled, below, mins, maxMin, daily, gap, ws, we, rain, freeze, age, linked]);
  const [opened] = useState(typed);
  unsaved.current = typed !== opened;
  useUnsaved(unsaved.current);
  const num = (label: string, v: string, set: (s: string) => void, w = 80, step: string | number = "any") => <label className="f">{label}<input type="number" step={step} style={{ width: w }} value={v} onChange={(e) => set(e.target.value)} /></label>;
  const save = () => act(async () => {
    const id = zone?.id ?? slug(name);
    await api.irrigationSaveZone(id, {
      name: name.trim(), enabled, valve: { id: Number(valveId), model: Number(model) },
      moistureChannels: channels.split(/[,\s]+/).filter(Boolean).map(Number),
      // Only said when the list of beds is on screen; otherwise the server keeps the links.
      beds: beds && beds.filter((b) => linked.includes(bedKey(b))).map(({ gardenId, shapeId }) => ({ gardenId, shapeId })),
      rules: { startBelowPct: +below, minutes: +mins, maxMinutes: +maxMin, maxDailyMinutes: +daily, minHoursBetween: +gap, window: { start: ws, end: we }, skipRainIn: +rain, freezeF: +freeze, maxDataAgeMin: +age },
    } as never);
    onDone();
  }, "Zone saved.");
  return (
    <div style={{ marginTop: 12 }}>
      <div className="grid">
        <label className="f">Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Raised beds" /></label>
        <label className="f">Valve{valves && valves.length > 0
          ? <select value={`${valveId}:${model}`} onChange={(e) => { const [i, m] = e.target.value.split(":"); setValveId(i); setModel(m); }}><option value=":1">choose…</option>{valves.map((v) => <option key={`${v.id}:${v.model}`} value={`${v.id}:${v.model}`}>{v.nickname || "device"} · {MODEL[v.model] ?? `model ${v.model}`} · id {v.id}</option>)}</select>
          : <span style={{ display: "flex", gap: 4 }}><input type="number" placeholder="id" style={{ width: 70 }} value={valveId} onChange={(e) => setValveId(e.target.value)} /><select value={model} onChange={(e) => setModel(e.target.value)}><option value="1">WFC01 timer</option><option value="3">WFC02 valve</option></select></span>}</label>
        <label className="f">Soil-moisture channels (e.g. 1, 2)<input value={channels} onChange={(e) => setChannels(e.target.value)} />
          {soil.length > 0 && <span className="mute">{soil.map((s) => `${s.channel} = ${s.name}`).join(" · ")}</span>}</label>
        <label className="f" style={{ justifyContent: "flex-end" }}><span><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> enabled</span></label>
      </div>
      {beds && beds.length > 0 && (
        <fieldset className="zonebeds"><legend>Beds this zone waters (for suggestions)</legend>
          {beds.map((b) => <label key={bedKey(b)} className="tick"><input type="checkbox" checked={linked.includes(bedKey(b))} onChange={(e) => setLinked((l) => (e.target.checked ? [...l, bedKey(b)] : l.filter((k) => k !== bedKey(b))).sort())} /> {b.label}</label>)}
        </fieldset>
      )}
      <h3>When to water</h3>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))" }}>
        {num("Water below (% moisture)", below, setBelow, 70)}{num("Run length (min)", mins, setMins, 70, 1)}{num("Longest run (min)", maxMin, setMaxMin, 70, 1)}{num("Max per day (min)", daily, setDaily, 70, 1)}
        {num("Wait between runs (h)", gap, setGap, 70)}
        <label className="f">Window start<input type="time" value={ws} onChange={(e) => setWs(e.target.value)} /></label>
        <label className="f">Window end<input type="time" value={we} onChange={(e) => setWe(e.target.value)} /></label>
        {num("Skip if rain ≥ (inches)", rain, setRain, 70)}{num("Skip if freezing ≤ (°F)", freeze, setFreeze, 70)}{num("Distrust readings older than (min)", age, setAge, 70, 1)}
      </div>
      <p className="mute">Soil-moisture percentages depend on your soil and sensor calibration; start with the defaults, watch a few days of readings, then tune the trigger.</p>
      <div className="actions">
        {zone && <button className="btn danger" onClick={() => confirm(`Delete zone ${zone.name}?`) && void act(() => api.irrigationDeleteZone(zone.id), "Zone deleted.")}>Delete</button>}
        <span style={{ flex: 1 }} /><button className="btn primary" disabled={!name.trim() || valveId === ""} onClick={() => void save()}>Save zone</button>
      </div>
    </div>
  );
}

function GatewayCard({ st, act, beds }: { st: IrrigationStatus; act: Act; beds?: IrrigationSuggestions["beds"] }) {
  const g = st.config.gateway;
  const stored = useMemo(() => ({ host: g?.host ?? "", user: g?.user ?? "" }), [g?.host, g?.user]);
  const { draft: { host, user }, setDraft, adopt } = useDraft(stored);
  const setHost = (v: string) => setDraft((d) => ({ ...d, host: v })), setUser = (v: string) => setDraft((d) => ({ ...d, user: v }));
  const [pw, setPw] = useState("");
  useUnsaved(pw !== "");
  const unsavedZone = useRef(false);
  const [valves, setValves] = useState<GatewayValve[] | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <div className="panel-wx">
      <h3>Gateway &amp; zones</h3>
      {st.config.zones.length === 0 && <p><b>No zones yet.</b> Save the gateway, find your valves, then add a zone linking a valve to its soil sensor(s).</p>}
      <p className="note">Needs a GW1200, GW2000 or GW3000 on your home network with a WFC01/WFC02 valve paired. Its local API is unofficial, so <b>do the supervised test run</b> before trusting it.</p>
      <div className="bar">
        <label className="f">Gateway address<input value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.0.50" style={{ width: 170 }} /></label>
        <label className="f">User (only if you set one)<input value={user} onChange={(e) => setUser(e.target.value)} style={{ width: 130 }} /></label>
        <label className="f">Password<input type="password" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} placeholder={g?.hasPassword ? "saved" : ""} style={{ width: 130 }} /></label>
        <button className="btn" disabled={!host.trim()} onClick={() => void act(() => api.irrigationGateway({ host: host.trim(), user: user.trim() || undefined, password: pw || undefined }), "Gateway saved.").then((saved) => { if (saved) { setPw(""); adopt(); } })}>Save</button>
        <button className="btn" disabled={!g} onClick={() => void act(async () => { setValves(await api.irrigationDiscover()); }, "Gateway answered.")}>Find valves</button>
      </div>
      {valves && (valves.length === 0 ? <p className="warn">The gateway answered but has no IoT devices paired.</p> : (
        <div className="scroll"><table><thead><tr><th>Device</th><th>Type</th><th>Id</th><th>Online</th><th>Battery</th><th>Running</th></tr></thead>
          <tbody>{valves.map((v) => <tr key={`${v.id}:${v.model}`}><td>{v.nickname ?? "—"}</td><td>{MODEL[v.model] ?? `model ${v.model}`}</td><td>{v.id}</td><td>{v.online ? "yes" : <span className="warn">no</span>}</td><td>{v.battery ?? "—"}</td><td>{v.running === null ? "not reported" : v.running ? "yes" : "no"}</td></tr>)}</tbody></table></div>
      ))}
      <div className="actions"><span style={{ flex: 1 }} /><button className="btn" disabled={!g} onClick={() => { if (!adding || mayDrop(unsavedZone)) setAdding(!adding); }}>{adding ? "Cancel" : "+ Add zone"}</button></div>
      {adding && <ZoneForm soil={st.soilSensors} beds={beds} act={act} valves={valves ?? undefined} unsaved={unsavedZone} onDone={() => setAdding(false)} />}
    </div>
  );
}

function LogCard({ st }: { st: IrrigationStatus }) {
  const kind: Record<string, string> = { run: "watered", stop: "stopped", alert: "alert", error: "error", advice: "advice", info: "info" };
  return (
    <div className="panel-wx">
      <h3>Activity</h3>
      {st.log.length === 0 ? <p className="note">Nothing yet</p> : (
        <table className="wxt log"><tbody>{st.log.map((l) => (
          <tr key={l.id}><td className="mute" title={clock(l.ts)}>{ago(l.ts)}</td><td className={l.kind === "alert" || l.kind === "error" ? "err" : "mute"}>{kind[l.kind] ?? l.kind}</td><td className={l.kind === "alert" || l.kind === "error" ? "err" : ""}>{l.detail}</td></tr>
        ))}</tbody></table>
      )}
    </div>
  );
}
