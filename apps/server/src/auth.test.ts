import { describe, expect, it, vi } from "vitest";
import { CONFIRM, PUBLIC, TOKEN_ROUTES, checkNewPassword, createThrottle, isPrivate, setPassword } from "./auth";
import { DAY, PASS, SITE, app, cookieOf, db, from, login, restart, send, signedIn, split, via, wait } from "./auth-testkit";

describe("what needs a login", () => {
  it("refuses every route but the public ones", async () => {
    await setPassword(db, PASS);
    const routes = app.auth.routes.filter((r) => !r.startsWith("OPTIONS "));
    expect(routes.length).toBeGreaterThan(80);
    for (const r of [...PUBLIC, ...CONFIRM, ...Object.values(TOKEN_ROUTES)]) expect(routes).toContain(r);
    for (const r of routes) {
      const { method, url } = split(r), open = PUBLIC.has(r.replace(/^HEAD /, "GET "));
      const res = await send(method, url, from(), method === "GET" || method === "HEAD" ? undefined : {});
      if (open) expect([200, 400, 401], r).toContain(res.statusCode); else expect(res.statusCode, r).toBe(401);
      if (!open && method !== "HEAD") expect(res.json().error, r).toBe("Sign in to Seedplan.");
    }
  });
  it("refuses addresses that don't exist, and odd spellings of ones that do", async () => {
    for (const url of ["/api/nope", "/api/seeds/", "//api/seeds", "/api/%73eeds", "/api/auth/status/../../seeds"]) expect((await send("GET", url, from())).statusCode, url).toBe(401);
  });
  it("stays locked until a password is set", async () => {
    expect((await send("GET", "/api/auth/status", via())).json()).toMatchObject({ required: true, setUp: false, signedIn: false });
    expect((await login("")).statusCode).toBe(400);
    expect((await login()).statusCode).toBe(409);
    expect((await send("GET", "/api/seeds", via())).statusCode).toBe(401);
  });
});

describe("local development", () => {
  const status = async (headers: Record<string, string>) => (await send("GET", "/api/seeds", headers)).statusCode;
  it("needs --local, not just a localhost address", async () => { expect(await status({ host: "localhost:8787" })).toBe(401); });
  it("skips the login only for requests made on this computer", async () => {
    vi.stubEnv("SEEDPLAN_LOCAL", "1"); vi.stubEnv("SEEDPLAN_ALLOWED_HOSTS", "");
    restart();
    expect(await status({ host: "localhost:8787" })).toBe(200);
    expect(await status(via({ host: "localhost" }))).toBe(401); // a made-up Host sent through a proxy
    expect(await status({ host: "localhost", "x-real-ip": "203.0.113.9" })).toBe(403);
    expect(await status({ host: "evil.example" })).toBe(403);
  });
  it("takes changes only from Seedplan's own pages and from programs", async () => {
    vi.stubEnv("SEEDPLAN_LOCAL", "1"); vi.stubEnv("SEEDPLAN_ALLOWED_HOSTS", "");
    restart();
    const post = async (h: Record<string, string>) => (await send("POST", "/api/curated/reset", { host: "127.0.0.1:8787", ...h })).statusCode;
    for (const [k, v] of [["origin", "https://evil.example"], ["origin", "null"], ["sec-fetch-site", "cross-site"]]) expect(await post({ [k]: v }), v).toBe(403);
    expect(await post({ origin: "http://localhost:5173", "sec-fetch-site": "same-origin" })).toBe(200); // as the web app's dev server passes it on
    expect(await post({})).toBe(200);
  });
  it("is off as soon as another host is allowed", async () => {
    vi.stubEnv("SEEDPLAN_LOCAL", "1"); restart();
    expect(await status({ host: "localhost" })).toBe(401);
  });
});

describe("signing in", () => {
  it("sets a cookie scripts and other sites can't use", async () => {
    await setPassword(db, PASS);
    const c = String((await login()).headers["set-cookie"]);
    expect(c).toMatch(/^__Host-seedplan=[\w-]{43}; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Strict; Secure$/);
    expect((await send("GET", "/api/seeds", via({ cookie: c.split(";")[0] }))).statusCode).toBe(200);
    expect((await send("GET", "/api/seeds", via({ cookie: "__Host-seedplan=nope" }))).statusCode).toBe(401);
    expect(JSON.stringify(db.prepare("SELECT * FROM auth_sessions").all())).not.toContain(c.slice(16, 59));
  });
  it("works over plain HTTP from the home network, and nowhere else", async () => {
    await setPassword(db, PASS);
    const http = (ip: string) => from({ "x-forwarded-proto": "http", "x-forwarded-for": ip, origin: `http://${SITE}` });
    const ok = await login(PASS, http("192.168.1.20"));
    expect(ok.statusCode).toBe(200);
    expect(String(ok.headers["set-cookie"])).toMatch(/^seedplan=[^;]+; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Strict$/);
    expect((await login(PASS, http("100.100.1.2"))).statusCode).toBe(200);
    for (const ip of ["203.0.113.9", "192.168.1.20, 203.0.113.9"]) {
      const r = await login(PASS, http(ip));
      expect(r.statusCode).toBe(403); expect(r.json().code).toBe("https");
    }
  });
  it("refuses a password when the proxy doesn't say where it came from", async () => {
    await setPassword(db, PASS);
    expect((await login(PASS, { host: SITE, origin: `http://${SITE}` })).statusCode).toBe(403);
    expect((await login(PASS, { host: SITE, origin: `http://${SITE}`, "x-real-ip": "192.168.1.2" })).statusCode).toBe(403);
  });
  it("refuses changes sent from another site", async () => {
    const cookie = await signedIn();
    for (const origin of ["https://evil.example", `http://${SITE}`, "null"]) expect((await send("POST", "/api/auth/logout-all", from({ cookie, origin }))).statusCode).toBe(403);
    expect((await send("POST", "/api/auth/logout-all", via({ cookie }))).statusCode).toBe(403);
    expect((await login(PASS, from({ origin: "https://evil.example" }))).statusCode).toBe(403);
    expect((await send("GET", "/api/seeds", via({ cookie }))).statusCode).toBe(200);
  });
  it("lasts 30 days from the last use", async () => {
    const cookie = await signedIn(), get = () => send("GET", "/api/seeds", via({ cookie }));
    wait(29 * DAY); const r = await get();
    expect(r.statusCode).toBe(200); expect(String(r.headers["set-cookie"])).toContain("Max-Age=2592000");
    wait(29 * DAY); expect((await get()).statusCode).toBe(200);
    wait(30 * DAY); expect((await get()).statusCode).toBe(401);
  });
  it("ends when signed out, everywhere if asked", async () => {
    const a = await signedIn(), b = cookieOf(await login()), ok = async (cookie: string) => (await send("GET", "/api/seeds", via({ cookie }))).statusCode === 200;
    await send("POST", "/api/auth/logout", from({ cookie: a }));
    expect([await ok(a), await ok(b)]).toEqual([false, true]);
    const c = cookieOf(await login());
    await send("POST", "/api/auth/logout-all", from({ cookie: b }));
    expect([await ok(b), await ok(c)]).toEqual([false, false]);
  });
});

describe("the password", () => {
  it("must be long enough", () => {
    expect(() => checkNewPassword("elevenchars")).toThrow("at least 12");
    expect(() => checkNewPassword("x".repeat(201))).toThrow("at most 200");
    expect(() => checkNewPassword(undefined)).toThrow();
  });
  it("is stored only as a salted hash", async () => {
    await setPassword(db, PASS);
    expect(JSON.stringify(db.prepare("SELECT * FROM settings").all())).not.toContain(PASS);
  });
  it("signs out every browser when reset on the server", async () => {
    const cookie = await signedIn();
    await setPassword(db, "another long password");
    expect((await send("GET", "/api/seeds", via({ cookie }))).statusCode).toBe(401);
    expect((await login()).statusCode).toBe(401);
    expect((await login("another long password")).statusCode).toBe(200);
  });
  it("signs out the other browsers when changed in Settings", async () => {
    const other = await signedIn(), cookie = cookieOf(await login());
    expect((await send("PUT", "/api/auth/password", from({ cookie }), { password: "short" })).statusCode).toBe(400);
    expect((await send("PUT", "/api/auth/password", from({ cookie }), { password: "another long password" })).statusCode).toBe(200);
    expect((await send("GET", "/api/seeds", via({ cookie }))).statusCode).toBe(200);
    expect((await send("GET", "/api/seeds", via({ cookie: other }))).statusCode).toBe(401);
  });
  it("can't be guessed quickly", async () => {
    await setPassword(db, PASS);
    for (let i = 0; i < 5; i++) expect((await login("wrong")).statusCode).toBe(401);
    const r = await login(); // even the right one waits
    expect(r.statusCode).toBe(429); expect(r.headers["retry-after"]).toBe("30");
    expect((await login(PASS, from({ "x-forwarded-for": "198.51.100.7" }))).statusCode).toBe(200);
    wait(31_000); expect((await login()).statusCode).toBe(200);
    expect((await login("wrong")).statusCode).toBe(401); // and the count starts again
  });
  it("can't be guessed by sending many at once", async () => {
    await setPassword(db, PASS);
    const codes = (await Promise.all(Array.from({ length: 12 }, () => login("wrong")))).map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401)).toHaveLength(5);
    expect(codes.filter((c) => c === 429)).toHaveLength(7);
  });
});

describe("slowing guesses", () => {
  it("waits longer each time, up to 15 minutes, and counts an IPv6 network as one address", () => {
    let t = 1e12; const th = createThrottle(() => t);
    for (let i = 0; i < 5; i++) th.begin(`2001:db8:1:2::${i + 1}`);
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) { try { th.begin("2001:db8:1:2:ffff::9"); } catch (e) { waits.push((e as { seconds: number }).seconds); t += waits.at(-1)! * 1000; th.begin("2001:db8:1:2::1"); } }
    expect(waits).toEqual([30, 60, 120, 240, 480, 900, 900, 900]);
    expect(() => th.begin("2001:db8:1:3::1")).not.toThrow();
  });
  it("knows home addresses from public ones", () => {
    for (const ip of ["192.168.1.2", "10.1.2.3", "172.31.0.1", "100.101.0.1", "::ffff:192.168.1.2", "fd00::1", "fe80::1%en0", "::1"]) expect(isPrivate(ip), ip).toBe(true);
    for (const ip of ["203.0.113.9", "172.32.0.1", "100.128.0.1", "2001:db8::1", "::ffff:8.8.8.8", "", "unknown"]) expect(isPrivate(ip), ip).toBe(false);
  });
});
