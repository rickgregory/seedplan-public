import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { z } from "zod";
import type { AuthDetails, AuthStatus, TokenScope } from "@seedplan/core";
import type { Db } from "./db";
import { deleteSetting, getSetting, setSetting } from "./settings";

/**
 * The login: one owner, signed in by password or passkey, plus tokens for the Mac app and the packet script.
 *
 * Every route needs a login unless it is in PUBLIC, so a route added later is protected without anyone remembering to.
 * Nothing here is kept in memory except failed attempts and passkey challenges, so `npm run password` takes effect at once.
 */
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const SESSION_MS = 30 * DAY, CONFIRM_MS = 10 * MIN;
const TOUCH_MS = HOUR, CHALLENGE_MS = 5 * MIN;
export const MIN_PASSWORD = 12, MAX_PASSWORD = 200;

const route = (method: string, url: string) => `${method} ${url}`;
export const PUBLIC = new Set([
  route("GET", "/api/auth/status"),
  route("POST", "/api/auth/login"),
  route("POST", "/api/auth/passkeys/login-options"),
  route("POST", "/api/auth/passkeys/login"),
]);
/** These also need the password or a passkey given in the last few minutes. Stopping and pausing watering never do. */
export const CONFIRM = new Set([
  route("PUT", "/api/irrigation/gateway"),
  route("POST", "/api/irrigation/zones/:id/apply-suggestion"),
  route("PUT", "/api/irrigation/zones/:id"),
  route("DELETE", "/api/irrigation/zones/:id"),
  route("PUT", "/api/irrigation/mode"),
  route("PUT", "/api/irrigation/paused"), // only to resume; see needsConfirm
  route("POST", "/api/irrigation/verify"),
  route("POST", "/api/irrigation/zones/:id/water"),
  route("PUT", "/api/settings/llm"),
  route("DELETE", "/api/settings/llm"),
  route("PUT", "/api/settings/station"),
  route("POST", "/api/settings/station/pair"),
  route("DELETE", "/api/settings/station/pair"),
  route("PUT", "/api/settings/tent"),
  route("PUT", "/api/settings/homekit"),
  route("POST", "/api/settings/homekit/reset"),
  route("PUT", "/api/settings/gateway"),
  route("PUT", "/api/auth/password"),
  route("POST", "/api/auth/passkeys/add-options"),
  route("POST", "/api/auth/passkeys/add"),
  route("DELETE", "/api/auth/passkeys/:id"),
  route("POST", "/api/auth/tokens"),
]);
/** The one route each kind of token can call. */
export const TOKEN_ROUTES: Record<TokenScope, string> = {
  tent: route("GET", "/api/tent"),
  packets: route("POST", "/api/packets/ingest"),
};
const needsConfirm = (r: string, body: unknown) =>
  CONFIRM.has(r) && !(r === route("PUT", "/api/irrigation/paused") && (body as { paused?: unknown } | null)?.paused === true);

// ---- secrets ----
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const secret = () => randomBytes(32).toString("base64url");

type Hash = { N: number; r: number; p: number; salt: string; hash: string };
const COST = { N: 2 ** 17, r: 8, p: 1 };
const derive = (password: string, salt: Buffer, { N, r, p }: Pick<Hash, "N" | "r" | "p">) => new Promise<Buffer>((ok, fail) =>
  scrypt(password.normalize("NFKC"), salt, 32, { N, r, p, maxmem: 256 * N * r }, (e, key) => (e ? fail(e) : ok(key))));
const PASSWORD = "auth.password", USER_ID = "auth.userId";

export function checkNewPassword(password: unknown): string {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) throw new Error(`Use at least ${MIN_PASSWORD} characters`);
  if (password.length > MAX_PASSWORD) throw new Error(`Use at most ${MAX_PASSWORD} characters`);
  return password;
}
export const isSetUp = (db: Db) => getSetting<Hash>(db, PASSWORD) !== undefined;

/** Sets the password and signs out every browser except `keep`. */
export async function setPassword(db: Db, password: string, keep = -1) {
  const salt = randomBytes(16), hash = await derive(checkNewPassword(password), salt, COST);
  setSetting(db, PASSWORD, { ...COST, salt: salt.toString("base64"), hash: hash.toString("base64") } satisfies Hash);
  db.prepare("DELETE FROM auth_sessions WHERE id <> ?").run(keep);
}
export function revokeAll(db: Db) {
  db.exec("DELETE FROM auth_sessions; DELETE FROM auth_passkeys; DELETE FROM auth_tokens;");
  deleteSetting(db, USER_ID);
}
async function passwordMatches(db: Db, password: string) {
  const h = getSetting<Hash>(db, PASSWORD);
  if (!h) return false;
  const same = timingSafeEqual(await derive(password, Buffer.from(h.salt, "base64"), h), Buffer.from(h.hash, "base64"));
  return same && getSetting<Hash>(db, PASSWORD)?.hash === h.hash; // not if it was changed meanwhile
}

// ---- where a request came from ----
const PRIVATE = new BlockList();
for (const [net, bits] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["127.0.0.0", 8], ["169.254.0.0", 16], ["100.64.0.0", 10]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::1", 128], ["fc00::", 7], ["fe80::", 10]] as const) PRIVATE.addSubnet(net, bits, "ipv6");
const plainIp = (ip: string) => ip.replace(/%.*$/, "").replace(/^::ffff:(?=\d+\.)/i, "");
export const isPrivate = (raw: string) => { const ip = plainIp(raw), v = isIP(ip); return v !== 0 && PRIVATE.check(ip, v === 4 ? "ipv4" : "ipv6"); };

const PROXY_HEADERS = ["x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "x-real-ip", "forwarded", "via"];
const wasForwarded = (req: FastifyRequest) => PROXY_HEADERS.some((h) => req.headers[h] !== undefined);
const isHttps = (req: FastifyRequest) => req.protocol === "https";
/** The address a proxy vouched for is on the local network. Without X-Forwarded-For there's no telling, so no. */
const fromHome = (req: FastifyRequest) => req.headers["x-forwarded-for"] !== undefined && isPrivate(req.ip);
const hostname = (req: FastifyRequest) => { try { return new URL(`http://${req.headers.host}`).hostname; } catch { return ""; } };
const originOf = (req: FastifyRequest) => `${req.protocol}://${req.headers.host}`;
/** The web app or the monitor, opened from its development server on this computer. */
export const isDevPage = (origin: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):517[34]$/i.test(origin);
/**
 * With no login there is no cookie to withhold, so a page on any site could send changes to localhost. Browsers label those
 * requests; the menu bar app, scripts and curl send neither label, nor a form's content type.
 */
function crossSite(req: FastifyRequest): { code: number; error: string } | null {
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== originOf(req) && !isDevPage(origin)) return { code: 403, error: "Forbidden origin" };
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return null;
  if (req.headers["sec-fetch-site"] === "cross-site") return { code: 403, error: "Forbidden cross-site request" };
  const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  return type && type !== "application/json" ? { code: 415, error: "Content-Type must be application/json" } : null;
}
/** Passkeys need a name (not an IP address) and a connection the browser counts as secure. */
const passkeysPossible = (req: FastifyRequest) => {
  const h = hostname(req);
  return h !== "" && !h.startsWith("[") && !isIP(h) && (isHttps(req) || h === "localhost");
};

// ---- guessing ----
const FREE_TRIES = 5, FIRST_WAIT = 30_000, LONGEST_WAIT = 15 * MIN, MAX_QUEUE = 8;
class TryLater extends Error { constructor(readonly seconds: number, message: string) { super(message); } }

export function createThrottle(now: () => number) {
  const seen = new Map<string, { fails: number; until: number }>();
  /** One home or office usually holds a whole IPv6 /64. */
  const who = (raw: string) => {
    const ip = plainIp(raw);
    if (isIP(ip) !== 6) return ip;
    const [head, tail] = ip.split("::"), a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
    return [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b].slice(0, 4).join(":");
  };
  return {
    /** Counts the try as a failure until `passed` says otherwise, so a burst sent at once can't slip through. */
    begin(ip: string) {
      const key = who(ip), t = now();
      if (seen.size > 5000) for (const [k, v] of seen) if (v.until + HOUR < t) seen.delete(k);
      const old = seen.get(key), e = old && old.until + HOUR > t ? old : { fails: 0, until: 0 };
      if (e.until > t && e.fails >= FREE_TRIES) {
        const s = Math.ceil((e.until - t) / 1000);
        throw new TryLater(s, `Too many tries. Wait ${s < 90 ? `${s} seconds` : `${Math.ceil(s / 60)} minutes`}, then try again.`);
      }
      e.fails++;
      e.until = t + (e.fails >= FREE_TRIES ? Math.min(LONGEST_WAIT, FIRST_WAIT * 2 ** (e.fails - FREE_TRIES)) : 0);
      seen.delete(key); seen.set(key, e);
      return { passed: () => { seen.delete(key); } };
    },
  };
}

type Session = { id: number; created: number; last_seen: number; confirmed: number; agent: string };
export type AuthOptions = { now?: () => number };

export function protect(app: FastifyInstance, db: Db, { now = () => Date.now() }: AuthOptions = {}) {
  // --local (npm run dev:server) turns the login off, but only for requests made on this computer. The Host header isn't
  // proof of that, since a visitor can send any Host through a proxy, so anything a proxy touched still needs a login.
  const local = process.env.SEEDPLAN_LOCAL === "1" && !process.env.SEEDPLAN_ALLOWED_HOSTS?.trim();
  const isLocal = (req: FastifyRequest) => local && !wasForwarded(req) && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname(req));

  const routes: string[] = [];
  app.addHook("onRoute", (r) => { for (const m of [r.method].flat()) routes.push(route(m, r.url)); });

  const throttle = createThrottle(now);
  let queue: Promise<unknown> = Promise.resolve(), waiting = 0;
  /** Each check takes 128 MB for a moment, so they run one at a time. */
  function checkPassword(password: string) {
    if (waiting >= MAX_QUEUE) throw new TryLater(10, "Too many people are signing in. Try again in a moment.");
    waiting++;
    const r = queue.then(() => passwordMatches(db, password)).finally(() => { waiting--; });
    queue = r.catch(() => undefined);
    return r;
  }

  // ---- sessions ----
  const cookieName = (req: FastifyRequest) => (isHttps(req) ? "__Host-seedplan" : "seedplan");
  function setCookie(req: FastifyRequest, reply: FastifyReply, value: string, maxAge: number) {
    reply.header("set-cookie", `${cookieName(req)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${isHttps(req) ? "; Secure" : ""}`);
  }
  function cookie(req: FastifyRequest) {
    const start = `${cookieName(req)}=`;
    return (req.headers.cookie ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(start))?.slice(start.length);
  }
  function session(req: FastifyRequest, reply: FastifyReply): Session | null {
    const value = cookie(req);
    if (!value) return null;
    const s = db.prepare("SELECT id, created, last_seen, confirmed, agent FROM auth_sessions WHERE hash = ?").get(sha(value)) as Session | undefined;
    const t = now();
    if (!s || s.last_seen + SESSION_MS <= t) return null;
    if (s.last_seen + TOUCH_MS <= t) {
      db.prepare("UPDATE auth_sessions SET last_seen = ? WHERE id = ?").run(t, s.id);
      setCookie(req, reply, value, SESSION_MS / 1000);
    }
    return s;
  }
  /** After a password or passkey check: confirms the session that's already there, or starts one. */
  function signIn(req: FastifyRequest, reply: FastifyReply) {
    const t = now(), have = session(req, reply);
    if (have) { db.prepare("UPDATE auth_sessions SET confirmed = ? WHERE id = ?").run(t, have.id); return; }
    const value = secret();
    db.prepare("DELETE FROM auth_sessions WHERE last_seen <= ?").run(t - SESSION_MS);
    db.prepare("INSERT INTO auth_sessions (hash, created, last_seen, confirmed, agent) VALUES (?, ?, ?, ?, ?)").run(sha(value), t, t, t, String(req.headers["user-agent"] ?? "").slice(0, 300));
    setCookie(req, reply, value, SESSION_MS / 1000);
  }
  const current = new WeakMap<FastifyRequest, Session>();

  // ---- the guard ----
  const deny = (reply: FastifyReply, code: number, error: string, reason?: string) => reply.code(code).send({ error, ...(reason && { code: reason }) });
  app.addHook("onRequest", async (req, reply) => {
    if (isLocal(req)) { const no = crossSite(req); return no ? deny(reply, no.code, no.error) : undefined; }
    reply.header("cache-control", "no-store");
    if (wasForwarded(req) && !isHttps(req) && !fromHome(req)) return deny(reply, 403, "Seedplan needs HTTPS when it's reached from outside your home network.", "https");
    const method = req.method === "HEAD" ? "GET" : req.method, r = route(method, req.routeOptions.url ?? "");

    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
    if (bearer) {
      const t = db.prepare("SELECT id, scope, last_used FROM auth_tokens WHERE hash = ?").get(sha(bearer)) as { id: number; scope: TokenScope; last_used: number | null } | undefined;
      if (!t) return deny(reply, 401, "This access token isn't valid. It may have been removed in Settings.");
      if (TOKEN_ROUTES[t.scope] !== r) return deny(reply, 403, "This access token isn't allowed to do that.");
      if (now() - (t.last_used ?? 0) > MIN) db.prepare("UPDATE auth_tokens SET last_used = ? WHERE id = ?").run(now(), t.id);
      return;
    }
    // Browsers send Origin with every request that changes something; another site's page can't fake it.
    if (method !== "GET" && req.headers.origin !== originOf(req)) return deny(reply, 403, "This request came from another site, or the web server isn't passing on the address and protocol it was reached by.");
    if (PUBLIC.has(r)) return;
    const s = session(req, reply);
    if (!s) return deny(reply, 401, "Sign in to Seedplan.");
    current.set(req, s);
  });
  app.addHook("preHandler", async (req, reply) => {
    const s = current.get(req);
    if (s && needsConfirm(route(req.method, req.routeOptions.url ?? ""), req.body) && s.confirmed + CONFIRM_MS <= now()) return deny(reply, 403, "Confirm it's you to make this change.", "reauth");
  });

  // ---- signing in and out ----
  const passkeysHere = (req: FastifyRequest) => db.prepare("SELECT id, public_key, counter, transports FROM auth_passkeys WHERE rp_id = ?").all(hostname(req)) as { id: string; public_key: Uint8Array; counter: number; transports: string }[];
  app.get("/api/auth/status", async (req, reply): Promise<AuthStatus> => {
    const required = !isLocal(req), secure = isHttps(req);
    return { required, setUp: isSetUp(db), signedIn: !required || !!session(req, reply), secure, passkeys: required && passkeysPossible(req) && passkeysHere(req).length > 0 };
  });

  const tryLater = (reply: FastifyReply, e: unknown) => {
    if (!(e instanceof TryLater)) throw e;
    return deny(reply.header("retry-after", e.seconds), 429, e.message);
  };
  app.post("/api/auth/login", async (req, reply) => {
    const body = z.object({ password: z.string().min(1).max(MAX_PASSWORD) }).safeParse(req.body);
    if (!body.success) return deny(reply, 400, "Enter your password.");
    if (!isHttps(req) && !fromHome(req)) return deny(reply, 403, "The web server in front of Seedplan has to send X-Forwarded-For and X-Forwarded-Proto. See docs/deploying.md.");
    if (!isSetUp(db)) return deny(reply, 409, "No password has been set yet.");
    let tried;
    try { tried = throttle.begin(req.ip); if (!(await checkPassword(body.data.password))) { console.warn(`failed sign-in from ${req.ip}`); return deny(reply, 401, "That password isn't right."); } }
    catch (e) { return tryLater(reply, e); }
    tried.passed();
    signIn(req, reply);
    return { ok: true };
  });
  app.post("/api/auth/logout", async (req, reply) => {
    const s = current.get(req);
    if (s) db.prepare("DELETE FROM auth_sessions WHERE id = ?").run(s.id);
    setCookie(req, reply, "", 0);
    return { ok: true };
  });
  app.post("/api/auth/logout-all", async (req, reply) => {
    db.exec("DELETE FROM auth_sessions");
    setCookie(req, reply, "", 0);
    return { ok: true };
  });

  // ---- what Settings shows and changes ----
  const details = (req: FastifyRequest): AuthDetails => ({
    canAddPasskey: passkeysPossible(req),
    sessions: (db.prepare("SELECT id, created, last_seen, agent FROM auth_sessions WHERE last_seen > ? ORDER BY last_seen DESC").all(now() - SESSION_MS) as Session[])
      .map((s) => ({ id: s.id, created: s.created, lastSeen: s.last_seen, agent: s.agent, current: s.id === current.get(req)?.id })),
    passkeys: (db.prepare("SELECT id, name, rp_id, created, last_used FROM auth_passkeys ORDER BY created").all() as { id: string; name: string; rp_id: string; created: number; last_used: number | null }[])
      .map((p) => ({ id: p.id, name: p.name, site: p.rp_id, created: p.created, lastUsed: p.last_used })),
    tokens: (db.prepare("SELECT id, name, scope, created, last_used FROM auth_tokens ORDER BY created").all() as { id: number; name: string; scope: TokenScope; created: number; last_used: number | null }[])
      .map((t) => ({ id: t.id, name: t.name, scope: t.scope, created: t.created, lastUsed: t.last_used })),
  });
  const Name = z.string().trim().min(1, "Give it a name").max(60);
  const invalid = (reply: FastifyReply, e: unknown) => deny(reply, 400, e instanceof z.ZodError ? e.issues[0].message : e instanceof Error ? e.message : String(e));

  app.get("/api/auth", async (req) => details(req));
  app.put("/api/auth/password", async (req, reply) => {
    let password: string;
    try { password = checkNewPassword((req.body as { password?: unknown } | null)?.password); } catch (e) { return invalid(reply, e); }
    await setPassword(db, password, current.get(req)?.id);
    return details(req);
  });
  app.delete<{ Params: { id: string } }>("/api/auth/sessions/:id", async (req) => { db.prepare("DELETE FROM auth_sessions WHERE id = ?").run(Number(req.params.id)); return details(req); });
  app.post("/api/auth/tokens", async (req, reply) => {
    const body = z.object({ name: Name, scope: z.enum(["tent", "packets"]) }).safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const token = `seedplan_${secret()}`;
    db.prepare("INSERT INTO auth_tokens (hash, name, scope, created) VALUES (?, ?, ?, ?)").run(sha(token), body.data.name, body.data.scope, now());
    return { token, details: details(req) };
  });
  app.delete<{ Params: { id: string } }>("/api/auth/tokens/:id", async (req) => { db.prepare("DELETE FROM auth_tokens WHERE id = ?").run(Number(req.params.id)); return details(req); });

  // ---- passkeys ----
  /** Challenges waiting for an answer: each works once, for a few minutes, for the purpose and session it was made for. */
  const challenges = new Map<string, { use: string; until: number }>();
  const ask = (challenge: string, use: string) => {
    for (const [k, v] of challenges) if (v.until <= now() || challenges.size >= 500) challenges.delete(k);
    challenges.set(challenge, { use, until: now() + CHALLENGE_MS });
  };
  const answered = (use: string) => (challenge: string) => {
    const c = challenges.get(challenge);
    if (!c || c.use !== use) return false;
    challenges.delete(challenge);
    return c.until > now();
  };
  const noPasskeys = (reply: FastifyReply) => deny(reply, 400, "Passkeys need HTTPS and a host name rather than an IP address.");

  app.post("/api/auth/passkeys/login-options", async (req, reply) => {
    if (!passkeysPossible(req)) return noPasskeys(reply);
    const o = await generateAuthenticationOptions({ rpID: hostname(req), userVerification: "required" });
    ask(o.challenge, "login");
    return o;
  });
  app.post("/api/auth/passkeys/login", async (req, reply) => {
    if (!passkeysPossible(req)) return noPasskeys(reply);
    const answer = (req.body as { answer?: { id?: unknown } } | null)?.answer;
    const key = passkeysHere(req).find((k) => k.id === answer?.id);
    try {
      if (!key) throw new Error("unknown passkey");
      const v = await verifyAuthenticationResponse({
        response: answer as never, expectedChallenge: answered("login"), expectedOrigin: originOf(req), expectedRPID: hostname(req), requireUserVerification: true,
        credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter },
      });
      if (!v.verified) throw new Error("not verified");
      db.prepare("UPDATE auth_passkeys SET counter = ?, last_used = ? WHERE id = ?").run(v.authenticationInfo.newCounter, now(), key.id);
    } catch (e) {
      console.warn(`failed passkey sign-in from ${req.ip}: ${e instanceof Error ? e.message : e}`);
      return deny(reply, 401, "That passkey didn't work here. Try again, or use your password.");
    }
    signIn(req, reply);
    return { ok: true };
  });
  const addUse = (req: FastifyRequest) => `add:${current.get(req)?.id}`;
  app.post("/api/auth/passkeys/add-options", async (req, reply) => {
    if (!passkeysPossible(req)) return noPasskeys(reply);
    let user = getSetting<string>(db, USER_ID);
    if (!user) setSetting(db, USER_ID, (user = secret()));
    const o = await generateRegistrationOptions({
      rpName: "Seedplan", rpID: hostname(req), userName: "Seedplan owner", userID: new Uint8Array(Buffer.from(user, "base64url")), attestationType: "none",
      excludeCredentials: passkeysHere(req).map((k) => ({ id: k.id, transports: JSON.parse(k.transports) })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    ask(o.challenge, addUse(req));
    return o;
  });
  app.post("/api/auth/passkeys/add", async (req, reply) => {
    if (!passkeysPossible(req)) return noPasskeys(reply);
    const body = z.object({ name: Name, answer: z.looseObject({}) }).safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      const v = await verifyRegistrationResponse({ response: body.data.answer as never, expectedChallenge: answered(addUse(req)), expectedOrigin: originOf(req), expectedRPID: hostname(req), requireUserVerification: true });
      if (!v.verified) throw new Error("not verified");
      const c = v.registrationInfo.credential;
      db.prepare("INSERT INTO auth_passkeys (id, name, rp_id, public_key, counter, transports, created) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(c.id, body.data.name, hostname(req), c.publicKey, c.counter, JSON.stringify(c.transports ?? []), now());
    } catch (e) {
      console.warn("adding a passkey failed:", e instanceof Error ? e.message : e);
      return deny(reply, 400, "That passkey couldn't be added. Try again.");
    }
    return details(req);
  });
  app.delete<{ Params: { id: string } }>("/api/auth/passkeys/:id", async (req) => { db.prepare("DELETE FROM auth_passkeys WHERE id = ?").run(req.params.id); return details(req); });

  return { routes };
}
