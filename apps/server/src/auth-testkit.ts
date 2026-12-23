import { afterEach, beforeEach, expect, vi } from "vitest";
import { setPassword } from "./auth";
import * as D from "./db";
import { buildApp } from "./index";

/** Shared by the login tests: a server that wants a login, reached through a proxy, at a fixed time. */
export const SITE = "garden.example.com", PASS = "correct horse battery";
/** As nginx sends them: from the internet over HTTPS unless told otherwise. */
export const via = (h: Record<string, string> = {}): Record<string, string> => ({ host: SITE, "x-forwarded-for": "203.0.113.9", "x-forwarded-proto": "https", ...h });
export const from = (h: Record<string, string> = {}) => via({ origin: `https://${SITE}`, ...h });
export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

export let db: D.Db, app: ReturnType<typeof buildApp>;
beforeEach(() => {
  vi.stubEnv("SEEDPLAN_LOCAL", "");
  vi.stubEnv("SEEDPLAN_ALLOWED_HOSTS", SITE);
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T12:00:00Z") });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  db = D.openDb(":memory:"); app = buildApp(db);
});
afterEach(async () => { await app.close(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
export const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

export const send = (method: string, url: string, headers: Record<string, string>, payload?: unknown) =>
  app.inject({ method: method as "GET", url, headers, ...(payload !== undefined && { payload: payload as object }) });
export const login = (password = PASS, headers = from()) => send("POST", "/api/auth/login", headers, { password });
export const cookieOf = (r: Awaited<ReturnType<typeof login>>) => String(r.headers["set-cookie"]).split(";")[0];
export async function signedIn() { await setPassword(db, PASS); const r = await login(); expect(r.statusCode).toBe(200); return cookieOf(r); }
export const split = (r: string) => { const [method, url] = r.split(" "); return { method, url: url.replace(/:\w+/g, "1") }; };
/** For a test that needs the server started with other settings. */
export const restart = () => { app = buildApp(db); };
