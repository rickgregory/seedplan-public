import { createContext, useContext } from "react";

/** How the API client reaches the login screen: LoginGate listens, api.ts calls. */
type Listener = { expired: () => void; confirm: (done: (ok: boolean) => void) => void };
let listener: Listener | null = null;
export const listen = (l: Listener) => { listener = l; return () => { if (listener === l) listener = null; }; };

export const expired = () => listener?.expired();

/** Asks for the password or a passkey again. Requests that arrive while it's open share the one answer. */
let asking: Promise<boolean> | null = null;
export function confirmOwner(): Promise<boolean> {
  const l = listener;
  if (!l) return Promise.resolve(false);
  return (asking ??= new Promise<boolean>((done) => l.confirm(done)).finally(() => { asking = null; }));
}

export const LoginContext = createContext<{ required: boolean; signedOut: () => void }>({ required: false, signedOut: () => {} });
export const useLogin = () => useContext(LoginContext);
