import { useEffect, useMemo, useState } from "react";
import { useLogin } from "../login";
import { LoginCard } from "./LoginCard";
import { BED_NAME_MAX, SENSOR_NAME_MAX, VPD_STAGES } from "@seedplan/core";
import type { Bed, BedsView, FrostAlertSettings, FrostOverrideSetting, PlantOutRule, GatewaySensor, GatewaySnapshot, HomeKitSettings, LlmSettings, Place, SettingsView, StationSettings, TentSettings } from "@seedplan/core";
import { api } from "../api";
import { useDraft, useSettings, useUnsaved } from "../hooks";
import { LoadError, Status } from "./Status";
import { MONTHS } from "../format";

const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const pretty = (iso?: string) => (iso ? `${MONTHS[+iso.slice(iso.length - 5, iso.length - 3) - 1]} ${+iso.slice(-2)}` : "—");

/** In page order: the first column top to bottom, then the second (which is also the order on a phone). */
const SECTIONS = [
  ["frost", "Frost dates"], ["plantout", "Plant-out"], ["station", "Weather station"], ["tent", "Grow tent"],
  ["gateway", "Gateway monitor"], ["homekit", "Apple Home"], ["beds", "Beds"], ["ai", "AI provider"], ["location", "Location"], ["login", "Login"],
] as const;

function jump(id: string) {
  const el = document.getElementById(`set-${id}`);
  el?.focus({ preventScroll: true });
  el?.scrollIntoView();
}

export function SettingsPage() {
  const { required } = useLogin();
  const { data, error, loadedAt, reload } = useSettings();
  const failed = error && <LoadError error={error} loadedAt={loadedAt} retry={reload} />;
  if (!data) return failed || <p className="mute">Loading…</p>;
  const section = (id: (typeof SECTIONS)[number][0], card: React.ReactNode) => <section id={`set-${id}`} tabIndex={-1} aria-label={SECTIONS.find((s) => s[0] === id)![1]}>{card}</section>;
  return (
    <div className="settings">
      {failed}
      <nav className="jump" aria-label="Settings sections">
        {SECTIONS.filter(([id]) => id !== "login" || required).map(([id, label]) => <button key={id} type="button" className="btn" onClick={() => jump(id)}>{label}</button>)}
      </nav>
      <div className="settingscols">
        <div>
          {section("frost", <><FrostCard s={data} onSaved={reload} /><FrostAlertsCard /></>)}
          {section("plantout", <PlantOutCard s={data} onSaved={reload} />)}
          {section("station", <StationCard s={data.station} onSaved={reload} />)}
          {section("tent", <TentCard s={data.tent} onSaved={reload} />)}
        </div>
        <div>
          {section("gateway", <GatewayCard />)}
          {section("homekit", <HomeKitCard s={data.homekit} onSaved={reload} />)}
          {section("beds", <BedsCard />)}
          {section("ai", <LlmCard s={data.llm} onSaved={reload} />)}
          {section("location", <LocationCard s={data} onSaved={reload} />)}
          {required && section("login", <LoginCard />)}
        </div>
      </div>
    </div>
  );
}

/** Month + day pickers → "MM-DD" (or "" when unset). */
function MonthDay({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const [m, d] = value ? [+value.slice(0, 2), +value.slice(3, 5)] : [0, 0];
  const set = (mm: number, dd: number) => onChange(mm && dd ? `${String(mm).padStart(2, "0")}-${String(Math.min(dd, DAYS_IN[mm - 1])).padStart(2, "0")}` : mm ? `${String(mm).padStart(2, "0")}-01` : "");
  return (
    <span style={{ display: "inline-flex", gap: 4 }}>
      <select aria-label={`${label} month`} value={m} onChange={(e) => set(+e.target.value, d || 1)}>
        <option value={0}>—</option>{MONTHS.map((n, i) => <option key={n} value={i + 1}>{n}</option>)}
      </select>
      <select aria-label={`${label} day`} value={d} disabled={!m} onChange={(e) => set(m, +e.target.value)}>
        {Array.from({ length: m ? DAYS_IN[m - 1] : 0 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
      </select>
    </span>
  );
}

function FrostCard({ s, onSaved }: { s: SettingsView; onSaved: () => Promise<boolean> }) {
  const { draft, setDraft, adopt } = useDraft<FrostOverrideSetting>(s.frost.override);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const rows = [["light", "Light frost (≤ 32°F)"], ["hard", "Hard freeze (≤ 28°F)"]] as const;
  const val = (l: "light" | "hard", k: "lastSpring" | "firstFall") => draft[l]?.[k] ?? "";
  const set = (l: "light" | "hard", k: "lastSpring" | "firstFall", v: string) => setDraft((d) => ({ ...d, [l]: { ...d[l], [k]: v } }));
  async function run(fn: () => Promise<unknown>, ok: string) {
    setMsg(null);
    try { await fn(); if (await onSaved()) adopt(); setMsg({ text: ok }); } catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); }
  }
  return (
    <div className="card">
      <h2>Frost dates</h2>
      <p className="mute" style={{ marginTop: 0 }}>
        Enter the <b>typical (median)</b> dates you observe in your yard. Anything left blank uses the weather history. The year-to-year spread (early/late) is kept from the history.
        {s.frost.source === "config" && " Currently set in config.json; saving here overrides it."}
      </p>
      <div className="scroll"><table className="stacked">
        <thead><tr><th></th><th>Last spring frost</th><th>First fall frost</th></tr></thead>
        <tbody>{rows.map(([l, label]) => (
          <tr key={l}>
            <td>{label}</td>
            {(["lastSpring", "firstFall"] as const).map((k) => (
              <td key={k} data-label={k === "lastSpring" ? "Last spring frost" : "First fall frost"}>
                <MonthDay label={`${label} ${k}`} value={val(l, k)} onChange={(v) => set(l, k, v)} />
                <div className="mute">history says {pretty(s.frost.history?.[l][k])}{val(l, k) && <> · <button type="button" className="linkbtn" aria-label={`Clear ${label} ${k === "lastSpring" ? "last spring frost" : "first fall frost"}`} onClick={() => set(l, k, "")}>clear</button></>}</div>
              </td>))}
          </tr>))}</tbody>
      </table></div>
      <div className="actions">
        <Status msg={msg} />
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => run(() => api.resetFrost(), "Reset to weather history.")}>Reset to history</button>
        <button className="btn primary" onClick={() => run(() => api.saveFrost(draft), "Saved. Planting windows updated.")}>Save</button>
      </div>
    </div>
  );
}

function PlantOutCard({ s, onSaved }: { s: SettingsView; onSaved: () => Promise<boolean> }) {
  const { draft, setDraft, adopt } = useDraft<PlantOutRule>(s.plantOut);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const field = (k: keyof PlantOutRule, label: string, unit: string, step = 1) => (
    <label className="tick" style={{ display: "flex", gap: 8, alignItems: "center", margin: "6px 0" }}>
      <span style={{ minWidth: 190 }}>{label}</span>
      <input type="number" step={step} aria-label={label} style={{ width: 70 }} value={draft[k]} onChange={(e) => setDraft((d) => ({ ...d, [k]: +e.target.value }))} /> {unit}
    </label>
  );
  async function run(fn: () => Promise<unknown>, ok: string) {
    setMsg(null);
    try { await fn(); if (await onSaved()) adopt(); setMsg({ text: ok }); } catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); }
  }
  return (
    <div className="card">
      <h2>Plant-out for tender crops</h2>
      <p className="mute" style={{ marginTop: 0 }}>
        Tomatoes, squash, beans and other frost-tender crops go out once the soil is warm enough for them and the nights around the date are mild.
        Nights are judged by how long they stay cold, from your station where it has readings and from the forecast ahead, so one chilly night or a short dip doesn't hold planting back.
      </p>
      {field("nightF", "A night is cold below", "°F")}
      {field("coldHours", "…for at least", "hours")}
      {field("nightsAllowed", "Cold nights allowed in a week", "")}
      {field("floorF", "Always wait for anything below", "°F")}
      <div className="actions">
        <Status msg={msg} />
        <span style={{ flex: 1 }} />
        <button className="btn primary" onClick={() => run(() => api.savePlantOut(draft), "Saved. Planting windows updated.")}>Save</button>
      </div>
    </div>
  );
}

const ZONES: string[] = Intl.supportedValuesOf?.("timeZone") ?? [];
function LocationCard({ s, onSaved }: { s: SettingsView; onSaved: () => Promise<boolean> }) {
  const l = s.location;
  const stored = useMemo(() => ({ name: l.name, zip: l.zip ?? "", lat: String(l.lat), lon: String(l.lon), timezone: l.timezone }), [l.name, l.zip, l.lat, l.lon, l.timezone]);
  const { draft, setDraft, adopt, dirty } = useDraft(stored);
  const set = (patch: Partial<typeof stored>) => setDraft((d) => ({ ...d, ...patch }));
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Place[] | null>(null);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState<"search" | "save" | null>(null);
  const ownFrost = !!(s.frost.override.light || s.frost.override.hard);

  async function run(what: "search" | "save", fn: () => Promise<void>) {
    setBusy(what); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); }
    finally { setBusy(null); }
  }
  const search = () => run("search", async () => {
    setFound(null);
    const r = await api.searchPlaces(q.trim());
    setFound(r);
    if (!r.length) setMsg({ text: "No places found. Try a nearby town, or enter the coordinates below.", bad: true });
  });
  const choose = (p: Place) => { set({ name: p.name, zip: p.zip ?? "", lat: String(p.lat), lon: String(p.lon), timezone: p.timezone }); setFound(null); setQ(""); setMsg({ text: "Filled in below. Save to use it." }); };
  const num = (v: string) => (v.trim() === "" ? NaN : Number(v));
  const store = (fn: () => Promise<unknown>, ok: string) => run("save", async () => {
    await fn(); if (await onSaved()) adopt();
    setMsg({ text: `${ok}${ownFrost ? " The frost dates you entered yourself still apply, so check them." : ""}` });
  });
  return (
    <div className="card">
      <h2>Location</h2>
      <p className="mute" style={{ marginTop: 0 }}>
        Sets the weather, frost dates and planting windows. The time zone also sets the clock for watering and frost alerts.
        {s.locationSource === "config" && " Currently set in config.json; saving here overrides it."}
      </p>
      <form onSubmit={(e) => { e.preventDefault(); void search(); }} style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap" }}>
        <label className="f" style={{ flex: "1 1 200px" }}>Find a town or ZIP code<input value={q} maxLength={80} onChange={(e) => setQ(e.target.value)} /></label>
        <button className="btn" disabled={busy !== null || q.trim().length < 2}>{busy === "search" ? "Searching…" : "Search"}</button>
      </form>
      {!!found?.length && (
        <ul aria-label="Places found" style={{ listStyle: "none", margin: "8px 0", padding: 0 }}>
          {found.map((p) => <li key={`${p.lat},${p.lon}`} style={{ padding: "4px 0" }}><button type="button" className="linkbtn" onClick={() => choose(p)}>{p.name}</button> <span className="mute">{[p.country, p.zip].filter(Boolean).join(" · ")}</span></li>)}
        </ul>
      )}
      <div className="grid" style={{ marginTop: 12 }}>
        <label className="f">Name<input value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} /></label>
        <label className="f">ZIP or postal code (optional)<input value={draft.zip} maxLength={12} onChange={(e) => set({ zip: e.target.value })} /></label>
        <label className="f">Latitude<input type="number" step="any" style={{ width: "100%" }} min={-90} max={90} value={draft.lat} onChange={(e) => set({ lat: e.target.value })} /></label>
        <label className="f">Longitude (negative in the Americas)<input type="number" step="any" style={{ width: "100%" }} min={-180} max={180} value={draft.lon} onChange={(e) => set({ lon: e.target.value })} /></label>
        <label className="f">Time zone<input list="timezones" value={draft.timezone} onChange={(e) => set({ timezone: e.target.value })} /></label>
        <datalist id="timezones">{ZONES.map((z) => <option key={z} value={z} />)}</datalist>
      </div>
      {num(draft.lat) < 0 && <p className="warn" style={{ marginBottom: 0 }}>Planting and frost dates are worked out for northern-hemisphere seasons, so they will be wrong here.</p>}
      <p className="mute" style={{ marginBottom: 0 }}>A search gives the middle of the town. For your own yard, enter its coordinates. Searches and coordinates are sent to Open-Meteo, which supplies the weather. The ZIP code is only a label.</p>
      <Status msg={msg} />
      <div className="actions">
        <span style={{ flex: 1 }} />
        <button className="btn" disabled={busy !== null || s.locationSource === "config"} onClick={() => confirm("Go back to the location in config.json?") && store(() => api.resetLocation(), "Reset to config.json.")}>Reset</button>
        <button className="btn primary" disabled={busy !== null || !dirty} onClick={() => store(() => api.saveLocation({ name: draft.name, zip: draft.zip, lat: num(draft.lat), lon: num(draft.lon), timezone: draft.timezone }), "Saved. Weather and planting windows now use this location.")}>{busy === "save" ? "Saving…" : "Save"}</button>
      </div>
    </div>
  );
}

function LlmCard({ s, onSaved }: { s: LlmSettings; onSaved: () => Promise<boolean> }) {
  const stored = useMemo(() => ({ provider: s.provider as string, model: s.model, baseUrl: s.baseUrl ?? "", keyEnv: s.keyEnv }), [s.provider, s.model, s.baseUrl, s.keyEnv]);
  const { draft, setDraft, adopt } = useDraft(stored);
  const { provider, model, baseUrl, keyEnv } = draft;
  const set = (patch: Partial<typeof stored>) => setDraft((d) => ({ ...d, ...patch }));
  const [apiKey, setApiKey] = useState("");
  useUnsaved(apiKey !== "");
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const compat = provider === "openai-compatible";

  async function run(fn: () => Promise<{ keyDropped?: boolean } | void>, ok: string) {
    setBusy(true); setMsg(null);
    try {
      const r = await fn();
      if (await onSaved()) adopt(); setApiKey("");
      setMsg({ text: r && "keyDropped" in r && r.keyDropped ? `${ok} The saved key was removed because the endpoint changed — enter it again.` : ok });
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); }
    finally { setBusy(false); }
  }
  const save = (extra: object = {}) => api.saveLlm({ provider, model, baseUrl: compat ? baseUrl : undefined, apiKeyEnv: keyEnv, apiKey: apiKey || undefined, ...extra });
  async function test() {
    setBusy(true); setMsg(null);
    try {
      await save(); if (await onSaved()) adopt(); setApiKey("");
      const r = await api.testLlm();
      setMsg(r.ok ? { text: `Connected. The model replied: “${r.reply}”` } : { text: `Test failed: ${r.error}`, bad: true });
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); }
    finally { setBusy(false); }
  }
  const keyLine = s.keySource === "settings" ? <span className="ok">A key is saved in Settings.</span>
    : s.keySource === "env" ? <span className="ok">Using the key from the <code>{s.keyEnv}</code> environment variable.</span>
    : s.configured ? <span className="mute">No key needed for this local endpoint.</span>
    : <span className="warn">No key yet — Enrich won't work until you add one.</span>;
  return (
    <div className="card">
      <h2>AI provider <span className="mute">· used by “Enrich” on unknown plants</span></h2>
      <div className="grid">
        <label className="f">Provider
          <select value={provider} onChange={(e) => set({ provider: e.target.value, keyEnv: e.target.value === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY" })}>
            <option value="anthropic">Anthropic (Claude)</option>
            <option value="openai-compatible">OpenAI-compatible (Hermes, Ollama, LM Studio, OpenRouter…)</option>
          </select></label>
        <label className="f">Model<input value={model} onChange={(e) => set({ model: e.target.value })} placeholder={compat ? "e.g. hermes-3, llama3.1" : "claude-sonnet-5-5"} /></label>
        {compat && <label className="f">Endpoint URL<input value={baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} placeholder="http://localhost:11434/v1" /></label>}
        <label className="f">API key
          <input type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)}
            placeholder={s.keySource === "settings" ? "•••••••• saved — type to replace" : "paste key"} /></label>
      </div>
      {s.error && <p className="warn" style={{ margin: "8px 0 0" }}>This provider can't be used until it is corrected and saved, or reset: {s.error}</p>}
      <p style={{ margin: "8px 0 0" }}>{keyLine}</p>
      <details style={{ marginTop: 8 }}>
        <summary className="mute">Advanced</summary>
        <label className="f" style={{ maxWidth: 320, marginTop: 8 }}>Environment variable for the key, when none is saved (a name of your own also has to be in config.json)
          <input value={keyEnv} onChange={(e) => set({ keyEnv: e.target.value })} /></label>
      </details>
      <p className="mute" style={{ marginBottom: 0 }}>The key is stored in this app's local database and is never shown again or sent to the browser. If you change the provider or endpoint, the saved key is removed so it can't be sent to a new address by accident.</p>
      <Status msg={msg} />
      <div className="actions">
        <button className="btn danger" disabled={busy || s.keySource !== "settings"} onClick={() => confirm("Remove the saved API key?") && run(() => save({ apiKey: undefined, clearKey: true }), "Saved key removed.")}>Remove saved key</button>
        <span style={{ flex: 1 }} />
        <button className="btn" disabled={busy} onClick={() => run(() => api.resetLlm(), "Reset to defaults.")}>Reset</button>
        <button className="btn" disabled={busy} onClick={test}>Save &amp; test</button>
        <button className="btn primary" disabled={busy} onClick={() => run(() => save(), "Saved.")}>Save</button>
      </div>
    </div>
  );
}

const CHANNELS = [1, 2, 3, 4, 5, 6, 7, 8];
function ChannelSelect({ label, value, onChange }: { label: string; value: number | null; onChange: (v: number | null) => void }) {
  return (
    <label className="f">{label}
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : +e.target.value)}>
        <option value="">None</option>{CHANNELS.map((c) => <option key={c} value={c}>Channel {c}</option>)}
      </select></label>
  );
}

function StationCard({ s, onSaved }: { s: StationSettings; onSaved: () => Promise<boolean> }) {
  const stored = useMemo(() => ({ enabled: s.enabled, port: String(s.port), soilT: s.soilTempChannel, soilM: s.soilMoistureChannel }), [s.enabled, s.port, s.soilTempChannel, s.soilMoistureChannel]);
  const { draft, setDraft, adopt } = useDraft(stored);
  const { enabled, port, soilT, soilM } = draft;
  const set = (patch: Partial<typeof stored>) => setDraft((d) => ({ ...d, ...patch }));
  const [passkey, setPasskey] = useState("");
  useUnsaved(!s.paired && passkey.trim() !== "");
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  // While waiting for a gateway to show up, check every few seconds.
  useEffect(() => {
    if (!s.enabled || !s.listening || s.paired) return;
    const t = setInterval(() => void onSaved(), 5000);
    return () => clearInterval(t);
  }, [s.enabled, s.listening, s.paired, onSaved]);

  async function run(fn: () => Promise<unknown>, ok: string, saved = false) {
    setMsg(null);
    try { await fn(); if ((await onSaved()) && saved) adopt(); setMsg({ text: ok }); } catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); }
  }
  const ago = s.lastReportAt ? Math.max(0, Math.round((Date.now() - s.lastReportAt) / 60000)) : null;
  return (
    <div className="card">
      <h2>Weather station <span className="mute">· Ecowitt gateway (GW1100 / GW2000 …)</span></h2>
      <p className="mute" style={{ marginTop: 0 }}>
        Your station pushes readings to this app over your home network — no cloud account or subscription. Real yard temperatures and soil temperature
        then correct the forecast and feed the planting windows.
      </p>
      <label style={{ display: "block", marginBottom: 8 }}><input type="checkbox" checked={enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Receive data from my station</label>
      {enabled && (
        <>
          <div className="grid">
            <label className="f">Receiver port<input type="number" value={port} onChange={(e) => set({ port: e.target.value })} /></label>
            <ChannelSelect label="Soil temperature probe (WN34)" value={soilT} onChange={(v) => set({ soilT: v })} />
            <ChannelSelect label="Soil moisture sensor (WH51)" value={soilM} onChange={(v) => set({ soilM: v })} />
          </div>
          <h3>1 · Point the gateway at this app</h3>
          <p style={{ margin: 0 }}>In the Ecowitt app (WS View Plus): your gateway → <i>Weather Services</i> → <i>Customized</i> (menu names vary by app version), then:</p>
          <ul style={{ margin: "8px 0" }}>
            <li>Protocol: <b>Ecowitt</b></li>
            <li>Server IP / host: {s.endpoint.addresses.length ? s.endpoint.addresses.map((a) => <code key={a} style={{ marginRight: 8 }}>{a}</code>) : <span className="warn">couldn't detect this computer's address</span>}</li>
            <li>Path: <code>{s.endpoint.path}</code> · Port: <code>{s.port}</code> · Upload interval: 60 seconds</li>
          </ul>
          <h3>2 · Pair</h3>
          {s.paired ? (
            <p style={{ margin: 0 }}><span className="ok">Paired with gateway {s.passkeyHint}.</span>{" "}
              {ago === null ? "No report yet." : ago < 1 ? "Last report just now." : `Last report ${ago} min ago.`}{" "}
              <button type="button" className="linkbtn" onClick={() => { if (confirm("Unpair this gateway? Stored readings are kept.")) void run(() => api.unpairStation(), "Unpaired. Stored readings are kept."); }}>Unpair</button></p>
          ) : s.unpaired ? (
            <p style={{ margin: 0 }}>Gateway found: <b>{s.unpaired.stationType || "Ecowitt"}</b> ({s.unpaired.passkeyHint}, {s.unpaired.ip}){" "}
              <button className="btn primary" onClick={() => run(() => api.pairStation(), "Paired.")}>Pair this gateway</button></p>
          ) : (
            <p className="mute" style={{ margin: 0 }}>{s.listening ? "Waiting for a gateway to report… (checks every few seconds)" : "Save to start listening."} Or enter its PASSKEY manually:{" "}
              <input aria-label="Gateway PASSKEY" value={passkey} onChange={(e) => setPasskey(e.target.value)} placeholder="PASSKEY" style={{ width: 240 }} />{" "}
              <button className="btn" disabled={!passkey.trim()} onClick={() => run(() => api.pairStation(passkey.trim()), "Paired.")}>Pair</button></p>
          )}
          {s.error && <p className="err" style={{ marginBottom: 0 }}>{s.error}. Pick another port and save.</p>}
          <p className="mute" style={{ marginBottom: 0 }}>
            This opens port {s.port} on your network. It accepts only the paired gateway, and the only thing it can do is store weather readings. Everything else in the app stays local-only.
          </p>
        </>
      )}
      <Status msg={msg} />
      <div className="actions">
        <span style={{ flex: 1 }} />
        <button className="btn primary" onClick={() => run(() => api.saveStation({ enabled, port: +port, soilTempChannel: soilT, soilMoistureChannel: soilM }), enabled ? "Saved." : "Station receiver off.", true)}>Save</button>
      </div>
    </div>
  );
}

function TentCard({ s, onSaved }: { s: TentSettings; onSaved: () => Promise<boolean> }) {
  const stored = useMemo(() => ({ ...s, provider: (s.notify.provider ?? "") as string, server: s.notify.ntfyServer }), [s]);
  const { draft: f, setDraft: setF, adopt } = useDraft(stored);
  const { provider, server } = f;
  const [topic, setTopic] = useState(""), [pUser, setPUser] = useState(""), [pToken, setPToken] = useState("");
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  useUnsaved(!!(topic || pUser || pToken));
  const set = <K extends keyof typeof stored>(k: K, v: (typeof stored)[K]) => setF((x) => ({ ...x, [k]: v }));
  const num = (k: "lightOnAbove" | "minTempF" | "minHumidity" | "minLightHours" | "sustainMinutes" | "staleMinutes" | "renotifyHours" | "minVpd" | "maxVpd" | "leafOffsetF" | "vpdSustainMinutes", label: string, step = 1) => (
    <label className="f">{label}<input type="number" step={step} value={f[k]} onChange={(e) => set(k, Number(e.target.value))} /></label>
  );
  const field = (k: "tempField" | "humidityField" | "lightField", label: string) => (
    <label className="f">{label}
      <input list="tent-fields" value={f[k] ?? ""} placeholder="none — readings are pushed" onChange={(e) => set(k, e.target.value)} />
    </label>
  );
  const body = () => ({
    enabled: f.enabled, name: f.name, tempField: f.tempField ?? "", humidityField: f.humidityField ?? "", lightField: f.lightField ?? "",
    lightOnAbove: f.lightOnAbove, minTempF: f.minTempF, minHumidity: f.minHumidity, minLightHours: f.minLightHours,
    sustainMinutes: f.sustainMinutes, staleMinutes: f.staleMinutes, renotifyHours: f.renotifyHours,
    vpdAlerts: f.vpdAlerts, vpdStage: f.vpdStage, minVpd: f.minVpd, maxVpd: f.maxVpd, leafOffsetF: f.leafOffsetF, vpdSustainMinutes: f.vpdSustainMinutes,
    notify: { provider: provider || null, ntfyServer: server, ntfyTopic: topic, pushoverUser: pUser, pushoverToken: pToken },
  });
  async function run(fn: () => Promise<{ ok: boolean; text: string }>, saved = false) {
    setMsg(null);
    try { const r = await fn(); if ((await onSaved()) && saved) adopt(); setTopic(""); setPUser(""); setPToken(""); setMsg({ text: r.text, bad: !r.ok }); }
    catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); }
  }
  const TOPIC_DROPPED = "The saved ntfy topic was removed because the server changed — enter it again.";
  const save = () => run(async () => { const r = await api.saveTent(body()); return { ok: true, text: r.ntfyTopicDropped ? `Saved. ${TOPIC_DROPPED}` : "Saved." }; }, true);
  const test = () => run(async () => {
    if ((await api.saveTent(body())).ntfyTopicDropped) return { ok: false, text: `Saved, but no test was sent. ${TOPIC_DROPPED}` };
    const r = await api.testTent();
    return r.ok ? { ok: true, text: "Test alert sent — check your phone." } : { ok: false, text: `Test failed: ${r.error}` };
  }, true);
  const apiUrl = `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, "")}/api/tent/readings`;
  return (
    <div className="card">
      <h2>Grow tent <span className="mute">· indoor temperature, humidity and light alerts</span></h2>
      <label style={{ display: "block", marginBottom: 8 }}><input type="checkbox" checked={f.enabled} onChange={(e) => set("enabled", e.target.checked)} /> Monitor my grow tent</label>
      {f.enabled && (
        <>
          <label className="f" style={{ maxWidth: 280 }}>Name<input value={f.name} onChange={(e) => set("name", e.target.value)} /></label>
          <h3>Sensors</h3>
          <p className="mute" style={{ marginTop: 0 }}>
            Pick the Ecowitt report fields your tent sensors send (the list shows what your gateway is sending now), or leave blank and send readings from anything else (below).
            Temperature must be in °F. For light, use a lux or radiation reading, or an on/off value from a smart plug on the lights.
          </p>
          <datalist id="tent-fields">{s.fields.map((x) => <option key={x.name} value={x.name}>{`${x.name} = ${x.value}`}</option>)}</datalist>
          <div className="grid">
            {field("tempField", "Temperature field (°F)")}{field("humidityField", "Humidity field (%)")}{field("lightField", "Light field")}
            {num("lightOnAbove", "Lights count as ON when light ≥", 1)}
          </div>
          <h3>Alert when</h3>
          <div className="grid">
            {num("minTempF", "Temperature below (°F)")}{num("minHumidity", "Humidity below (%)")}{num("minLightHours", "Light in last 24 h below (hours)", 0.5)}
            {num("sustainMinutes", "…for at least (minutes)")}{num("staleMinutes", "No readings for (minutes)")}{num("renotifyHours", "Repeat until fixed every (hours)", 0.5)}
          </div>
          <h3>Vapor pressure deficit (VPD)</h3>
          <p className="mute" style={{ marginTop: 0 }}>
            VPD combines temperature and humidity into one number for how strongly the air pulls water from leaves: too low invites mold and slow growth, too high stresses plants.
            Pick what the tent is being used for; you can adjust the range.
          </p>
          <label style={{ display: "block", marginBottom: 8 }}><input type="checkbox" checked={f.vpdAlerts} onChange={(e) => set("vpdAlerts", e.target.checked)} /> Alert when VPD leaves the target range</label>
          <div className="grid">
            <label className="f">Plant stage
              <select value={f.vpdStage} onChange={(e) => {
                const st = e.target.value as TentSettings["vpdStage"];
                setF((x) => ({ ...x, vpdStage: st, ...(st !== "custom" ? { minVpd: VPD_STAGES[st].min, maxVpd: VPD_STAGES[st].max } : {}) }));
              }}>
                {(Object.keys(VPD_STAGES) as (keyof typeof VPD_STAGES)[]).map((k) => <option key={k} value={k}>{VPD_STAGES[k].label} ({VPD_STAGES[k].min}–{VPD_STAGES[k].max} kPa)</option>)}
                <option value="custom">Custom range</option>
              </select></label>
            {num("minVpd", "Alert below (kPa)", 0.05)}{num("maxVpd", "Alert above (kPa)", 0.05)}
            {num("vpdSustainMinutes", "…for at least (minutes)")}{num("leafOffsetF", "Leaf temperature vs air (°F)", 0.5)}
          </div>
          <p className="mute">
            {f.vpdStage !== "custom" ? VPD_STAGES[f.vpdStage].note : "Your own range."} A leaf offset of 0 gives “air VPD”, which is what most meters show; a transpiring canopy often runs a few °F cooler (use a negative number).
            If low humidity or low temperature has already alerted, you won’t get a second VPD alert for the same problem.
          </p>
          <h3>Phone alerts</h3>
          <div className="grid">
            <label className="f">Send alerts with
              <select value={provider} onChange={(e) => set("provider", e.target.value)}>
                <option value="">Banner in the app only</option><option value="ntfy">ntfy (free app + topic)</option><option value="pushover">Pushover</option>
              </select></label>
            {provider === "ntfy" && <>
              <label className="f">ntfy topic <span className="mute">(treat like a password)</span><input type="password" autoComplete="off" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder={s.notify.ntfyTopicSet ? `saved ${s.notify.ntfyTopicHint} — type to replace` : "e.g. my-tent-random-words"} /></label>
              <label className="f">ntfy server<input value={server} onChange={(e) => set("server", e.target.value)} /></label>
            </>}
            {provider === "pushover" && <>
              <label className="f">Pushover user key<input type="password" autoComplete="off" value={pUser} onChange={(e) => setPUser(e.target.value)} placeholder={s.notify.pushoverSet ? "saved — type to replace" : ""} /></label>
              <label className="f">Pushover app token<input type="password" autoComplete="off" value={pToken} onChange={(e) => setPToken(e.target.value)} placeholder={s.notify.pushoverSet ? "saved — type to replace" : ""} /></label>
            </>}
          </div>
          <p className="mute">Install the ntfy app (or Pushover), subscribe to your topic, then press “Save &amp; send test”. Keys are stored only in this app’s database and never shown again.
            {s.notify.configured && <> <button type="button" className="linkbtn" onClick={() => { if (confirm("Remove the saved notification keys? Phone alerts stop until you enter them again.")) void run(async () => { await api.saveTent({ notify: { clear: true } }); return { ok: true, text: "Saved notification keys removed." }; }); }}>Remove saved keys</button></>}</p>
          <details>
            <summary className="mute">Send readings from another sensor (Home Assistant, ESP32, Shortcuts…)</summary>
            <p className="mute">POST JSON to <code>{apiUrl}</code>, for example <code>{`{"tempF": 68, "humidity": 55, "lightOn": true}`}</code> (any of <code>tempF</code>, <code>humidity</code>, <code>light</code>, <code>lightOn</code>). A HomeKit sensor can reach this through Home Assistant.</p>
          </details>
        </>
      )}
      <Status msg={msg} />
      <div className="actions">
        <span style={{ flex: 1 }} />
        {f.enabled && <button className="btn" onClick={test}>Save &amp; send test</button>}
        <button className="btn primary" onClick={save}>Save</button>
      </div>
    </div>
  );
}

/** The read-only HomeKit bridge: on/off, the setup code, and what it publishes. */
function HomeKitCard({ s, onSaved }: { s: HomeKitSettings; onSaved: () => Promise<boolean> }) {
  const stored = useMemo(() => ({ enabled: s.enabled, port: String(s.port), alerts: s.alerts }), [s.enabled, s.port, s.alerts]);
  const { draft, setDraft, adopt } = useDraft(stored);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // While waiting for the Home app to pair, check every few seconds.
  useEffect(() => {
    if (!s.running || s.paired) return;
    const t = setInterval(() => void onSaved(), 5000);
    return () => clearInterval(t);
  }, [s.running, s.paired, onSaved]);
  async function run(fn: () => Promise<SettingsView>, ok: string, saved = false) {
    setBusy(true); setMsg(null);
    try {
      const { homekit } = await fn();
      if ((await onSaved()) && saved) adopt();
      setMsg(homekit.error ? { text: `The bridge didn't start: ${homekit.error}`, bad: true } : { text: ok });
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>Apple Home <span className="mute">· see your sensors and alerts in the Home app</span></h2>
      <p className="mute" style={{ marginTop: 0 }}>
        Publishes the grow tent and soil moisture sensors to HomeKit. It's read-only: nothing, including irrigation, can be controlled from Home or Siri.
      </p>
      <label style={{ display: "block", marginBottom: 8 }}><input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))} /> Publish to Apple Home</label>
      {draft.enabled && <div className="grid"><label className="f">Bridge port<input type="number" value={draft.port} onChange={(e) => setDraft((d) => ({ ...d, port: e.target.value }))} /></label></div>}
      {draft.enabled && <>
        <label style={{ display: "block", marginTop: 8 }}><input type="checkbox" checked={draft.alerts} onChange={(e) => setDraft((d) => ({ ...d, alerts: e.target.checked }))} /> Also publish alerts</label>
        <p className="mute" style={{ marginTop: 4 }}>Home has no alert type, so each alert (such as low temperature or dry soil) appears as its own sensor, open while the problem lasts. Useful for Home automations; turning this off removes them, along with any automations that use them.</p>
      </>}
      {s.error && <p className="err">{s.error}</p>}
      {s.running && (s.paired ? (
        <p><span className="ok">Paired with Apple Home.</span>{" "}
          <button type="button" className="linkbtn" disabled={busy} onClick={() => { if (confirm("Reset HomeKit pairing? Then remove the old Seedplan bridge in the Home app; its rooms and automations will need setting up again.")) void run(() => api.resetHomeKit(), "Reset. Add the bridge again with the new code."); }}>Reset pairing</button></p>
      ) : (
        <>
          <h3>Add it in the Home app</h3>
          <p style={{ margin: 0 }}>On your iPhone, on the same network: <i>Home</i> → <i>+</i> → <i>Add Accessory</i> → <i>More options</i> → <b>Seedplan</b>. Say <i>Add Anyway</i> to the uncertified-accessory warning, then enter:</p>
          <p style={{ fontSize: "1.5rem", margin: "8px 0" }}><code>{s.setupCode}</code></p>
        </>
      ))}
      {s.running && <p className="mute">{s.accessories.length ? `Publishing: ${s.accessories.join(", ")}.` : "Nothing to publish yet. Turn on the Grow tent or the Gateway monitor."}</p>}
      <Status msg={msg} />
      <div className="actions">
        <span style={{ flex: 1 }} />
        <button className="btn primary" disabled={busy} onClick={() => void run(() => api.saveHomeKit({ enabled: draft.enabled, port: +draft.port, alerts: draft.alerts }), draft.enabled ? "Saved." : "Apple Home bridge off.", true)}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </div>
  );
}

/** Phone alerts for frost tonight, through the service set up under Grow tent. */
function FrostAlertsCard() {
  const [s, setS] = useState<FrostAlertSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  useEffect(() => { api.frostAlerts().then(setS, fail); }, []);
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <h2>Frost tonight</h2>
      <p className="mute" style={{ marginTop: 0 }}>The Home page warns when the coming night may hurt something in the ground. A phone alert can go out too, once a night between 8 am and 10 pm, naming the plants and beds.</p>
      <label><input type="checkbox" disabled={!s} checked={s?.alerts ?? false} onChange={(e) => { setError(null); api.saveFrostAlerts(e.target.checked).then(setS, fail); }} /> Send phone alerts</label>
      {s?.alerts && !s.notifyConfigured && <p className="warn">No notification service is set up yet (see Grow tent), so the warning only shows on the Home page.</p>}
      {error && <p className="err" role="alert">{error}</p>}
    </div>
  );
}

/** Address and alert switch for the view-only gateway monitor (its own page at monitor/ when deployed). */
function GatewayCard() {
  const [s, setS] = useState<GatewaySnapshot | null>(null);
  const [host, setHost] = useState(""), [alerts, setAlerts] = useState(true);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const show = (n: GatewaySnapshot) => { setS(n); setHost(n.host ?? ""); setAlerts(n.alertsEnabled); };
  const fail = (e: unknown) => setMsg({ text: e instanceof Error ? e.message : String(e), bad: true });
  useEffect(() => { api.gateway().then(show, fail); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useUnsaved(!!s && (host !== (s.host ?? "") || alerts !== s.alertsEnabled));
  async function run(fn: () => Promise<GatewaySnapshot>) {
    setBusy(true); setMsg(null);
    try {
      const n = await fn();
      show(n);
      setMsg(!n.configured ? { text: "Gateway monitor off." } : n.reachable ? { text: `Saved. Found ${n.gateway?.model ?? "the gateway"} with ${n.sensors.length} sensor(s).` } : { text: `Saved, but the gateway didn't answer: ${n.error ?? "no reply"}`, bad: true });
    } catch (e) { fail(e); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h2>Gateway monitor <span className="mute">· view the gateway and its sensors, with alerts</span></h2>
      <p className="mute" style={{ marginTop: 0 }}>
        Reads your Ecowitt gateway every minute; it never changes anything on it. You get a phone alert if the gateway or a sensor goes quiet, or a battery or signal runs low,
        using the notification service set up under Grow tent. Leave the address blank to turn it off.
      </p>
      <div className="grid">
        <label className="f">Gateway IP address<input value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.0.50" /></label>
      </div>
      <label style={{ display: "block", marginTop: 8 }}><input type="checkbox" checked={alerts} onChange={(e) => setAlerts(e.target.checked)} /> Send phone alerts</label>
      {s?.configured && !s.notifyConfigured && alerts && <p className="warn">No notification service is set up yet, so problems only show on the monitor page.</p>}
      <Status msg={msg} />
      <div className="actions">
        {import.meta.env.BASE_URL !== "/" && <a className="standalone" href={`${import.meta.env.BASE_URL}monitor/`}>Open monitor</a>}
        <span style={{ flex: 1 }} />
        <button className="btn primary" disabled={busy} onClick={() => void run(() => api.saveGateway({ host, alerts }))}>{busy ? "Checking…" : "Save"}</button>
      </div>
      {s && s.sensors.length > 0 && <>
        <h3>Sensor names</h3>
        <p className="mute" style={{ marginTop: 0 }}>Shown on the monitor, in alerts and on the Grow tent, Irrigation and Weather &amp; Climate pages. Leave a name blank to use the gateway's.</p>
        {s.sensors.map((x) => <SensorName key={x.key} x={x} onSaved={setS} />)}
      </>}
    </div>
  );
}

/** One sensor's friendly name, saved on its own so it doesn't depend on the gateway answering. */
function SensorName({ x, onSaved }: { x: GatewaySensor; onSaved: (s: GatewaySnapshot) => void }) {
  const [name, setName] = useState(x.friendlyName ?? "");
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const fail = (e: unknown) => setMsg({ text: e instanceof Error ? e.message : String(e), bad: true });
  const changed = name.trim() !== (x.friendlyName ?? "");
  useUnsaved(changed);
  return (
    <form style={{ marginBottom: 8 }} onSubmit={(e) => { e.preventDefault(); void api.renameGatewaySensor(x.key, name).then((n) => { onSaved(n); setName(name.trim()); setMsg({ text: "Saved." }); }, fail); }}>
      <div className="bar">
        <label className="f grow">{x.name} <span className="mute">{x.model.toUpperCase()} · ID {x.id}{!x.listed && " · no longer registered on the gateway"}</span>
          <input value={name} maxLength={SENSOR_NAME_MAX} placeholder="Friendly name" onChange={(e) => { setName(e.target.value); setMsg(null); }} />
        </label>
        <button className="btn" disabled={!changed}>Save name</button>
        {!x.listed && <button type="button" className="btn" onClick={() => { if (confirm(`Forget ${x.friendlyName ?? x.name}? Its name is removed.`)) void api.forgetGatewaySensor(x.key).then(onSaved, fail); }}>Forget it</button>}
      </div>
      <Status msg={msg} />
    </form>
  );
}

/** Named beds and which soil sensors are in each; their readings show on the Weather & climate page. */
function BedsCard() {
  const [v, setV] = useState<BedsView | null>(null);
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  useUnsaved(name.trim() !== "");
  const fail = (e: unknown) => setErr(e instanceof Error ? e.message : String(e));
  const show = (n: BedsView) => { setV(n); setErr(null); };
  // Sensors can be renamed or discovered in the card above, so refresh when this one is used.
  const load = () => { api.beds().then(show, fail); };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="card" onFocus={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) load(); }}>
      <h2>Beds <span className="mute">· soil moisture and temperature by place</span></h2>
      <p className="mute" style={{ marginTop: 0 }}>
        Name each bed and tick the soil sensors in it. A sensor can be in one bed. Low-moisture alerts go to your phone when <b>Send phone alerts</b> is on under Gateway monitor,
        after the bed has stayed below the level for 30 minutes.
      </p>
      {v && v.sensors.length === 0 && <p className="warn">No soil sensors yet. They appear here once the gateway monitor above has seen them.</p>}
      {v?.beds.map((b) => <BedForm key={b.id} bed={b} view={v} onChange={show} />)}
      <form className="bar" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); api.addBed({ name }).then((n) => { show(n); setName(""); }, fail); }}>
        <label className="f grow">New bed<input value={name} maxLength={BED_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="e.g. Front Yard Tomato" /></label>
        <button className="btn primary" disabled={!name.trim()}>Add bed</button>
      </form>
      {err && <p className="err" role="alert">{err}</p>}
    </div>
  );
}

function BedForm({ bed, view, onChange }: { bed: Bed; view: BedsView; onChange: (v: BedsView) => void }) {
  const [name, setName] = useState(bed.name);
  const [low, setLow] = useState(bed.lowMoisture === null ? "" : String(bed.lowMoisture));
  const [keys, setKeys] = useState(bed.sensorKeys);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const fail = (e: unknown) => setMsg({ text: e instanceof Error ? e.message : String(e), bad: true });
  useUnsaved(name.trim() !== bed.name || low !== (bed.lowMoisture === null ? "" : String(bed.lowMoisture)) || [...keys].sort().join() !== [...bed.sensorKeys].sort().join());
  // Another bed can take a sensor away from this one.
  useEffect(() => setKeys(bed.sensorKeys), [bed.sensorKeys.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = name.trim() !== bed.name || low !== (bed.lowMoisture === null ? "" : String(bed.lowMoisture)) || [...keys].sort().join() !== [...bed.sensorKeys].sort().join();
  return (
    <form className="bededit" onSubmit={(e) => { e.preventDefault(); api.saveBed(bed.id, { name, sensorKeys: keys, lowMoisture: low === "" ? null : Number(low) }).then((n) => { onChange(n); setName(name.trim()); setMsg({ text: "Saved." }); }, fail); }} onChange={() => setMsg(null)}>
      <div className="grid">
        <label className="f">Bed name<input value={name} maxLength={BED_NAME_MAX} onChange={(e) => setName(e.target.value)} /></label>
        <label className="f">Alert when moisture is below (%)<input type="number" min={1} max={99} value={low} onChange={(e) => setLow(e.target.value)} placeholder="no alert" /></label>
      </div>
      <fieldset>
        <legend className="mute">Sensors in this bed</legend>
        {view.sensors.map((s) => {
          const other = s.bedId && s.bedId !== bed.id ? view.beds.find((b) => b.id === s.bedId)?.name : null;
          return (
            <label key={s.key}>
              <input type="checkbox" checked={keys.includes(s.key)} onChange={(e) => setKeys(e.target.checked ? [...keys, s.key] : keys.filter((k) => k !== s.key))} />{" "}
              {s.label} <span className="mute">· soil {s.kind === "temp" ? "temperature" : "moisture"} · {s.model.toUpperCase()}{other ? ` · now in ${other}` : ""}</span>
            </label>
          );
        })}
      </fieldset>
      <div className="bar" style={{ marginBottom: 0 }}>
        <Status msg={msg} />
        <span style={{ flex: 1 }} />
        <button type="button" className="btn danger" onClick={() => { if (confirm(`Delete the bed ${bed.name}? Its sensors stay.`)) api.deleteBed(bed.id).then(onChange, fail); }}>Delete</button>
        <button className="btn primary" disabled={!changed}>Save bed</button>
      </div>
    </form>
  );
}
