import { useCallback, useEffect, useState } from "react";
import { ApiClient, ApiError, SOIL_BANDS, agoText, durationText, gatewayProblems, moisturePct, sensorLabel, soilBand, type GatewaySensor, type GatewaySnapshot } from "@seedplan/core";

// At /seedplan/monitor/ the API is Seedplan's, one level up (/seedplan/api). In dev this is "".
const seedplan = import.meta.env.BASE_URL.replace(/monitor\/$/, "").replace(/\/$/, "");
const api = new ApiClient(seedplan);
const REFRESH_MS = 30_000;

function useGateway() {
  const [data, setData] = useState<GatewaySnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const reload = useCallback(async () => {
    try { setData(await api.gateway()); setFetchedAt(Date.now()); setError(null); setSignedOut(false); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setSignedOut(e instanceof ApiError && e.status === 401); }
    setNow(Date.now());
  }, []);
  useEffect(() => {
    void reload();
    const t = setInterval(() => void reload(), REFRESH_MS);
    // Phones pause timers in the background; catch up as soon as the page is looked at again.
    const back = () => { if (!document.hidden) void reload(); };
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", back); };
  }, [reload]);
  return { data, error, signedOut, fetchedAt, now, reload };
}

function Values({ items }: { items: { label: string; value: string }[] }) {
  return <dl className="values">{items.map((x) => <div key={x.label}><dt>{x.label}</dt><dd>{x.value}</dd></div>)}</dl>;
}

/** In the viewer's own time zone, e.g. "Nov 29, 2:14 PM". */
const dateTime = (ms: number) => new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const STATUS = { ok: "OK", warning: "Check", silent: "Silent" } as const;
const BATTERY = { ok: "OK", low: "Low" } as const;

/** Where a soil reading falls, on a 0–100 scale, with every range spelled out so colour isn't the only cue. */
function SoilScale({ pct }: { pct: number }) {
  const now = soilBand(pct);
  let from = 0;
  return (
    <div className="soil">
      <p className="soil-now"><b>{now.label}</b> <span className="mute">at {pct}%</span></p>
      <div className="soil-bar" aria-hidden="true">
        {SOIL_BANDS.map((b) => { const to = Math.min(100, b.below), width = to - from; from = to; return <i key={b.key} className={b.key} style={{ width: `${width}%` }} />; })}
        <span style={{ left: `${Math.min(100, Math.max(0, pct))}%` }} />
      </div>
      <ul>{SOIL_BANDS.map((b) => <li key={b.key} className={b.key === now.key ? "on" : ""}><i className={b.key} />{b.label} <span>{b.range}</span></li>)}</ul>
      <p className="mute">A rule of thumb, not a standard. Your soil's own “full” and “needs water” numbers matter more.</p>
    </div>
  );
}

function SensorCard({ s, now }: { s: GatewaySensor; now: number }) {
  return (
    <section className={`card ${s.status}`}>
      <div className="head">
        <h3>{sensorLabel(s)}</h3>
        <span className={`chip ${s.status}`}>{STATUS[s.status]}</span>
      </div>
      {s.bed && <p>Bed: <b>{s.bed}</b></p>}
      <p className="mute">{s.friendlyName && `${s.name} · `}{s.model.toUpperCase()} · ID {s.id}{!s.listed && " · not registered on the gateway"}</p>
      {s.readings.length > 0 && <>
        {s.status === "silent" && <p className="mute">Last values received:</p>}
        <div className={s.status === "silent" ? "old" : ""}><Values items={s.readings} /></div>
      </>}
      {s.status !== "silent" && moisturePct(s.readings) !== null && <SoilScale pct={moisturePct(s.readings)!} />}
      <dl className="facts">
        <div><dt>Battery</dt><dd className={s.battery.state === "low" ? "bad" : ""}>{s.battery.state === "unknown" ? `reports ${s.battery.raw || "nothing"}` : BATTERY[s.battery.state]}
          {s.battery.volts !== undefined && <span className="mute"> · {s.battery.volts.toFixed(2)} V</span>}</dd></div>
        <div><dt>Signal</dt><dd>
          {s.signal === null ? "—" : <><span className="bars" aria-hidden="true">{[1, 2, 3, 4].map((n) => <i key={n} className={n <= s.signal! ? "on" : ""} />)}</span> {s.signal} of 4</>}
          {s.rssi !== null && <span className="mute"> · {s.rssi} dBm</span>}
        </dd></div>
        <div><dt>Last heard</dt><dd>{s.lastSeen === null ? "never" : dateTime(s.lastSeen)}{s.status === "silent" && s.lastSeen !== null && <span className="mute"> · {agoText(s.lastSeen, now)}</span>}</dd></div>
      </dl>
    </section>
  );
}

export function App() {
  const { data, error, signedOut, fetchedAt, now, reload } = useGateway();
  const problems = data ? gatewayProblems(data) : [];
  const g = data?.gateway;
  return (
    <>
      <header>
        <h1>Gateway monitor</h1>
        <a href={`${seedplan}/`}>Seedplan</a>
      </header>
      <main>
        {signedOut && <div className="problem bad" role="alert">You're signed out. <a href={`${seedplan}/`}>Sign in to Seedplan</a>, then come back here.</div>}
        {error && !signedOut && <div className="problem bad" role="alert">Can't reach the server ({error}).{fetchedAt && ` Showing data from ${agoText(fetchedAt, now)}.`}</div>}
        {problems.map((p) => <div key={p.text} className={`problem ${p.level}`} role="alert">{p.text}</div>)}
        {!data ? (!error && <p className="mute">Loading…</p>)
          : !data.configured ? <p>No gateway address is set yet. Add it in Seedplan under <b>Settings → Gateway monitor</b>.</p>
          : <>
            <div className="bar">
              <span className="mute">{data.checkedAt === null ? "Checking the gateway…" : `Gateway checked ${agoText(data.checkedAt, data.now)}`}</span>
              <button onClick={() => void reload()}>Refresh</button>
            </div>
            <section className={`card ${data.checkedAt !== null && !data.reachable ? "silent" : "ok"}`}>
              <div className="head">
                <h2>{g?.model ?? "Gateway"}</h2>
                {data.checkedAt !== null && <span className={`chip ${data.reachable ? "ok" : "silent"}`}>{data.reachable ? "Online" : "Not answering"}</span>}
              </div>
              <p className="mute">{data.host}{g && ` · firmware ${g.firmware}`}{g?.uptimeSec != null && ` · up ${durationText(g.uptimeSec)}`}</p>
              {data.error && <p className="bad">{data.error}</p>}
              {g && g.indoor.length > 0 && <><h3>At the gateway</h3><Values items={g.indoor} /></>}
              {g?.updateAvailable && <details><summary>Firmware update available</summary><p className="notes">{g.updateNotes ?? "No notes from the gateway."}</p></details>}
            </section>

            <h2 className="group">Sensors ({data.sensors.length})</h2>
            {data.sensors.length === 0 && <p className="mute">No sensors are registered on the gateway{data.reachable ? "." : " (or it hasn't been read yet)."}</p>}
            <div className="cards">{data.sensors.map((s) => <SensorCard key={s.key} s={s} now={data.now} />)}</div>

            {data.valves.length > 0 && <>
              <h2 className="group">Valves</h2>
              <div className="cards">{data.valves.map((v) => (
                <section key={v.id} className="card">
                  <div className="head"><h3>{v.name}</h3><span className={`chip ${v.online ? "ok" : "silent"}`}>{v.online ? "Online" : "Offline"}</span></div>
                  <p className="mute">{v.running === null ? "" : v.running ? "Watering now. " : "Closed. "}Battery {v.battery ?? "—"} · signal {v.signal ?? "—"}</p>
                </section>))}</div>
            </>}

            <p className="mute foot">
              View only. {data.alertsEnabled ? data.notifyConfigured ? "Phone alerts are on." : "Phone alerts need a notification service (Seedplan → Settings → Grow tent)." : "Phone alerts are off."} Refreshes every 30 seconds.
            </p>
          </>}
      </main>
    </>
  );
}
