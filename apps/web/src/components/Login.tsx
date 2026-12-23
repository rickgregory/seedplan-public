import { startAuthentication } from "@simplewebauthn/browser";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, type AuthStatus } from "@seedplan/core";
import { authApi } from "../api";
import { discardUnsaved } from "../hooks";
import { LoginContext, listen } from "../login";
import { Status } from "./Status";

const say = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** The browser's own words for "you closed the passkey window" are long and technical. */
export const passkeyProblem = (e: unknown) => (e instanceof ApiError ? e.message : "The passkey wasn't used. Try again, or use your password.");

/** Shows the app once signed in. If the login expires later, it's asked for on top, so nothing being edited is lost. */
export function LoginGate({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inside, setInside] = useState(false);
  const [lapsed, setLapsed] = useState(false);
  const [confirming, setConfirming] = useState<((ok: boolean) => void) | null>(null);

  const check = useCallback(async () => {
    setError(null);
    try { const s = await authApi.authStatus(); setStatus(s); if (s.signedIn) setInside(true); }
    catch (e) { setError(say(e)); }
  }, []);
  useEffect(() => { void check(); }, [check]);
  useEffect(() => listen({ expired: () => setLapsed(true), confirm: (done) => setConfirming(() => done) }), []);
  // A passkey may have been added since the page opened.
  const asking = lapsed || !!confirming;
  useEffect(() => { if (asking) void authApi.authStatus().then(setStatus, () => {}); }, [asking]);

  const context = useMemo(() => ({ required: !!status?.required, signedOut: () => { discardUnsaved(); window.location.reload(); } }), [status?.required]);
  const answer = (ok: boolean) => { confirming?.(ok); setConfirming(null); };

  if (!inside) {
    return (
      <main className="login">
        <div className="card">
          <h1>Seedplan</h1>
          {error ? <><p className="err" role="alert">{error}</p><button type="button" className="btn" onClick={() => void check()}>Try again</button></>
            : !status ? <p className="mute">Loading…</p>
            : !status.setUp ? <SetUp retry={check} />
            : <SignIn status={status} label="Sign in" onDone={() => setInside(true)} />}
        </div>
      </main>
    );
  }
  return (
    <LoginContext.Provider value={context}>
      {children}
      {confirming && !lapsed && status && (
        <Ask title="Confirm it's you" onClose={() => answer(false)}>
          <p>This change needs your password{status.passkeys ? " or a passkey" : ""}. You won't be asked again for 10 minutes.</p>
          <SignIn status={status} label="Confirm" onDone={() => answer(true)} onCancel={() => answer(false)} />
        </Ask>
      )}
      {lapsed && status && (
        <Ask title="Sign in again">
          <p>You've been signed out. Anything you were editing is still here.</p>
          <SignIn status={status} label="Sign in" onDone={() => { setLapsed(false); window.dispatchEvent(new Event("seedplan:signedin")); }} />
        </Ask>
      )}
    </LoginContext.Provider>
  );
}

function SetUp({ retry }: { retry: () => Promise<void> }) {
  return (
    <>
      <p>No password has been set yet. On the computer Seedplan runs on, open its folder in a terminal and run:</p>
      <pre><code>npm run password</code></pre>
      <p className="mute">Run it as the same user Seedplan runs as.</p>
      <button type="button" className="btn primary" onClick={() => void retry()}>I've set it</button>
    </>
  );
}

function SignIn({ status, label, onDone, onCancel }: { status: AuthStatus; label: string; onDone: () => void; onCancel?: () => void }) {
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus(); }, []);

  async function run(fn: () => Promise<unknown>, problem = say) {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ text: problem(e), bad: true }); setBusy(false); field.current?.focus(); return; }
    setBusy(false); setPassword(""); onDone();
  }
  const passkey = () => run(async () => {
    const optionsJSON = (await authApi.passkeyLoginOptions()) as Parameters<typeof startAuthentication>[0]["optionsJSON"];
    await authApi.passkeyLogin(await startAuthentication({ optionsJSON }));
  }, passkeyProblem);

  return (
    <form className="signin" onSubmit={(e) => { e.preventDefault(); void run(() => authApi.login(password)); }}>
      {!status.secure && <p className="warnbox">This connection isn't encrypted. Others on your network could read your password.</p>}
      {/* lets a password manager file the password under a name */}
      <input type="text" name="username" autoComplete="username" value="Seedplan owner" readOnly hidden />
      <label className="f">Password<input ref={field} type="password" name="password" autoComplete="current-password" required maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <Status msg={msg} />
      <div className="actions">
        <button className="btn primary" disabled={busy || !password}>{busy ? "Checking…" : label}</button>
        {status.passkeys && <button type="button" className="btn" disabled={busy} onClick={() => void passkey()}>Use a passkey</button>}
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
      </div>
      {!onCancel && <p className="mute">Forgot it? Run <code>npm run password</code> on the server to set a new one.</p>}
    </form>
  );
}

/** A modal over whatever is open, other dialogs included. Without `onClose` it stays until it's answered. */
function Ask({ title, onClose, children }: { title: string; onClose?: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current!, opener = document.activeElement;
    d.showModal();
    return () => { d.close(); if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, []);
  return (
    <dialog ref={ref} className="dlg ask" aria-label={title}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); onClose?.(); } }}
      onCancel={(e) => { e.preventDefault(); onClose?.(); }}
      onClose={() => { const d = ref.current; if (d && !d.open && !onClose) d.showModal(); }}>
      <div className="panel"><h2>{title}</h2>{children}</div>
    </dialog>
  );
}
