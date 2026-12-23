import { ApiClient } from "@seedplan/core";
import { expired, confirmOwner } from "./login";

// Hosted under a path prefix (e.g. /seedplan/) Vite exposes BASE_URL = "/seedplan/"; strip the
// trailing slash so API calls become /seedplan/api/... At the root (base "/") this stays "" —
// no behaviour change for the normal dev/prod build.
export const base = import.meta.env.BASE_URL.replace(/\/$/, "");

/** For signing in itself: a refusal here is an answer to show, not a reason to ask for a login. */
export const authApi = new ApiClient(base);

/** Everything else: shows the login when it has expired, and asks for the password again when a change needs it. */
export const api = new ApiClient(base, async (url, init) => {
  const send = () => fetch(url, init);
  const res = await send();
  if (res.status === 401) expired();
  if (res.status !== 403) return res;
  const reason = await res.clone().json().then((j: { code?: string }) => j.code, () => undefined);
  if (reason !== "reauth") return res;
  if (!(await confirmOwner())) return new Response(JSON.stringify({ error: "Not changed: it needs your password or a passkey." }), { status: 403, headers: { "content-type": "application/json" } });
  return send();
});
