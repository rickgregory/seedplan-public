import { startRegistration } from "@simplewebauthn/browser";
import { useCallback, useEffect, useState } from "react";
import { ApiError, type AuthDetails, type TokenScope } from "@seedplan/core";
import { api } from "../api";
import { useLogin } from "../login";
import { LoadError, Status } from "./Status";

const SCOPES: Record<TokenScope, string> = { tent: "Read the grow tent (Mac app)", packets: "Add seed packets (script)" };
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const used = (ms: number | null) => (ms ? `last used ${day(ms)}` : "never used");
/** "Safari on Mac", from the browser's own description of itself. */
export function browserName(agent: string) {
  const b = /Edg/.test(agent) ? "Edge" : /Firefox|FxiOS/.test(agent) ? "Firefox" : /Chrome|CriOS/.test(agent) ? "Chrome" : /Safari/.test(agent) ? "Safari" : "A browser";
  const os = /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? "Android" : /Mac OS X/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : "";
  return os ? `${b} on ${os}` : b;
}

export function LoginCard() {
  const { signedOut } = useLogin();
  const [d, setD] = useState<AuthDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [keyName, setKeyName] = useState("");
  const [tokenName, setTokenName] = useState("");
  const [scope, setScope] = useState<TokenScope>("tent");
  const [token, setToken] = useState<string | null>(null);
  const reload = useCallback(async () => { try { setD(await api.auth()); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } }, []);
  useEffect(() => { void reload(); window.addEventListener("seedplan:signedin", reload); return () => window.removeEventListener("seedplan:signedin", reload); }, [reload]);

  async function run(fn: () => Promise<string | void>) {
    setBusy(true); setMsg(null);
    try { const text = await fn(); if (text) setMsg({ text }); } catch (e) { setMsg({ text: e instanceof Error ? e.message : String(e), bad: true }); }
    finally { setBusy(false); }
  }
  const change = () => run(async () => {
    if (password !== again) throw new Error("The two passwords don't match.");
    setD(await api.changePassword(password)); setPassword(""); setAgain("");
    return "Password changed. Other browsers have been signed out.";
  });
  const addKey = () => run(async () => {
    const optionsJSON = (await api.passkeyAddOptions()) as Parameters<typeof startRegistration>[0]["optionsJSON"];
    let answer;
    try { answer = await startRegistration({ optionsJSON }); }
    catch (e) { throw new Error(e instanceof Error && e.name === "InvalidStateError" ? "This device already has a passkey for Seedplan." : "No passkey was added."); }
    setD(await api.passkeyAdd(keyName.trim(), answer)); setKeyName("");
    return "Passkey added.";
  });
  const addToken = () => run(async () => { const r = await api.createToken(tokenName.trim(), scope); setToken(r.token); setD(r.details); setTokenName(""); });
  const copy = () => run(async () => {
    try { await navigator.clipboard.writeText(token!); } catch { throw new Error("Couldn't copy. Select the token and copy it."); }
    return "Copied.";
  });
  const remove = (what: string, fn: () => Promise<AuthDetails>) => { if (confirm(what)) void run(async () => { setD(await fn()); }); };
  const leave = (fn: () => Promise<unknown>) => run(async () => {
    try { await fn(); } catch (e) { if (!(e instanceof ApiError && e.status === 401)) throw e; }
    signedOut();
  });

  if (!d) return <div className="card"><h2>Login</h2>{error ? <LoadError error={error} loadedAt={null} retry={reload} what="the login settings" /> : <p className="mute">Loading…</p>}</div>;
  return (
    <div className="card logincard">
      <h2>Login</h2>
      <Status msg={msg} />

      <h3>Password</h3>
      <form onSubmit={(e) => { e.preventDefault(); void change(); }}>
        <input type="text" name="username" autoComplete="username" value="Seedplan owner" readOnly hidden />
        <div className="grid">
          <label className="f">New password<input type="password" autoComplete="new-password" minLength={12} maxLength={200} required aria-describedby="pw-rule" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <label className="f">New password again<input type="password" autoComplete="new-password" maxLength={200} required value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        </div>
        <p className="mute" id="pw-rule">At least 12 characters. Changing it signs out your other browsers.</p>
        <div className="actions"><button className="btn" disabled={busy || !password || !again}>Change password</button></div>
      </form>

      <h3>Passkeys</h3>
      <p className="mute">Sign in with a fingerprint, face or device PIN. A passkey works only at the address where you add it.</p>
      <ul className="keys">
        {d.passkeys.map((k) => <li key={k.id}><span><b>{k.name}</b> <span className="mute">{k.site} · {used(k.lastUsed)}</span></span>
          <button type="button" className="linkbtn" disabled={busy} aria-label={`Remove passkey ${k.name}`} onClick={() => remove(`Remove the passkey “${k.name}”?`, () => api.deletePasskey(k.id))}>Remove</button></li>)}
      </ul>
      {d.canAddPasskey ? (
        <form className="addrow" onSubmit={(e) => { e.preventDefault(); void addKey(); }}>
          <label className="f">Name for this passkey<input value={keyName} maxLength={60} required placeholder="My laptop" onChange={(e) => setKeyName(e.target.value)} /></label>
          <button className="btn" disabled={busy || !keyName.trim()}>Add a passkey</button>
        </form>
      ) : <p>To add one, open Seedplan over HTTPS at a host name rather than an IP address.</p>}

      <h3>Access tokens</h3>
      <p className="mute">For programs that can't sign in. Each token can do only the one thing you choose.</p>
      <ul className="keys">
        {d.tokens.map((t) => <li key={t.id}><span><b>{t.name}</b> <span className="mute">{SCOPES[t.scope]} · {used(t.lastUsed)}</span></span>
          <button type="button" className="linkbtn" disabled={busy} aria-label={`Remove token ${t.name}`} onClick={() => remove(`Remove the token “${t.name}”? Whatever uses it will stop working.`, () => api.deleteToken(t.id))}>Remove</button></li>)}
      </ul>
      {token && (
        <div className="newtoken" role="status">
          <p><b>Copy this token now.</b> It won't be shown again.</p>
          <code>{token}</code>
          <div className="actions"><button type="button" className="btn primary" onClick={() => void copy()}>Copy</button><button type="button" className="btn" onClick={() => setToken(null)}>Done</button></div>
        </div>
      )}
      <form className="addrow" onSubmit={(e) => { e.preventDefault(); void addToken(); }}>
        <label className="f">Name for this token<input value={tokenName} maxLength={60} required placeholder="Menu bar app" onChange={(e) => setTokenName(e.target.value)} /></label>
        <label className="f">What it can do<select value={scope} onChange={(e) => setScope(e.target.value as TokenScope)}>{Object.entries(SCOPES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <button className="btn" disabled={busy || !tokenName.trim()}>Create token</button>
      </form>

      <h3>Signed-in browsers</h3>
      <ul className="keys">
        {d.sessions.map((s) => <li key={s.id}><span><b>{browserName(s.agent)}</b> <span className="mute">{s.current ? "this browser" : used(s.lastSeen)} · signed in {day(s.created)}</span></span>
          {!s.current && <button type="button" className="linkbtn" disabled={busy} aria-label={`Sign out ${browserName(s.agent)}, signed in ${day(s.created)}`} onClick={() => void run(async () => { setD(await api.endSession(s.id)); })}>Sign out</button>}</li>)}
      </ul>
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void leave(() => api.logout())}>Sign out</button>
        <button type="button" className="btn" disabled={busy} onClick={() => { if (confirm("Sign out every browser, including this one?")) void leave(() => api.logoutAll()); }}>Sign out everywhere</button>
      </div>
    </div>
  );
}
