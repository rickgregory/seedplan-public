import { describe, expect, it, vi } from "vitest";
import { buildApp } from "./index";
import * as D from "./db";
import { createWeatherService, type Location, type WeatherService } from "./weather";
import { effectiveFrost, getSetting, resolveLlm, saveLlm, setSetting } from "./settings";
import { SeedInput, dayIndex } from "@seedplan/core";

const loc: Location = { name: "Test", lat: 47.6, lon: -122.3, timezone: "UTC" };

/** 10 synthetic years of archive data served through a fake fetch. */
const fakeFetch = async (url: string) => {
  const y = +/start_date=(\d{4})/.exec(url)![1];
  const time: string[] = [], tmin: number[] = [], tmax: number[] = [], p: number[] = [];
  for (let t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1); t += 86400000) {
    const d = new Date(t).toISOString().slice(0, 10), lo = 45 - 20 * Math.cos((2 * Math.PI * (dayIndex(d) - 15)) / 365);
    time.push(d); tmin.push(lo); tmax.push(lo + 12); p.push(0);
  }
  const json = { daily: { time, temperature_2m_min: tmin, temperature_2m_max: tmax, precipitation_sum: p } };
  return { ok: true, status: 200, json: async () => json, text: async () => "" };
};

const setup = (location: Location = loc, complete?: (p: string) => Promise<string>) => {
  const db = D.openDb(":memory:"); D.loadCurated(db);
  const wx = createWeatherService(db, location, fakeFetch, () => Date.UTC(2026, 9, 7), () => effectiveFrost(db, location).override) as WeatherService;
  return { db, app: buildApp(db, wx, complete) };
};
const put = (app: ReturnType<typeof buildApp>, url: string, payload: unknown) => app.inject({ method: "PUT", url, payload: payload as object });

describe("location settings", () => {
  const denver = { name: "Denver", zip: "80202", lat: 39.7392, lon: -104.9903, timezone: "America/Denver" };
  const stub = (over: object = {}) => ({ location: { ...loc }, rawFrost: async () => { throw new Error("offline"); }, ...over }) as unknown as WeatherService;

  it("applies at once, survives a restart, and resets to config.json", async () => {
    const db = D.openDb(":memory:"), app = buildApp(db, stub());
    expect((await app.inject("/api/settings")).json()).toMatchObject({ location: loc, locationSource: "config" });
    const r = await put(app, "/api/settings/location", denver);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ location: denver, locationSource: "settings" });
    expect((await app.inject("/api/location")).json()).toEqual(denver);

    const again = buildApp(db, stub());
    expect((await again.inject("/api/location")).json()).toEqual(denver);
    const back = (await again.inject({ method: "DELETE", url: "/api/settings/location" })).json();
    expect(back).toMatchObject({ location: loc, locationSource: "config" });
    expect(back.location.zip).toBeUndefined();
  });
  it("asks for the new place's weather history, and keeps config.json's frost dates", async () => {
    const urls: string[] = [], place: Location = { ...loc, frostOverride: { light: { lastSpring: "05-01" } } }, db = D.openDb(":memory:");
    const wx = createWeatherService(db, place, (u) => { urls.push(u); return fakeFetch(u); }, () => Date.UTC(2026, 9, 7), () => effectiveFrost(db, place).override);
    const app = buildApp(db, wx);
    await app.inject("/api/climate");
    expect(urls.every((u) => u.includes(`latitude=${loc.lat}&`))).toBe(true);
    urls.length = 0;
    await put(app, "/api/settings/location", denver);
    expect(urls).toHaveLength(10);
    expect(urls.every((u) => u.includes("latitude=39.7392&longitude=-104.9903&timezone=America%2FDenver"))).toBe(true);
    expect((await app.inject("/api/climate")).json()).toMatchObject({ location: { name: "Denver" }, frost: { light: { lastSpring: { p50: "2001-05-01" } } } });
  });
  it("never mixes two places when the location changes during a download", async () => {
    const urls: string[] = [], place = { ...loc }, db = D.openDb(":memory:");
    const wx = createWeatherService(db, place, async (u) => { urls.push(u); if (urls.length === 3) Object.assign(place, denver); return fakeFetch(u); }, () => Date.UTC(2026, 9, 7));
    await wx.rawFrost();
    expect(urls.filter((u) => u.includes(`latitude=${loc.lat}&`))).toHaveLength(10);
    await wx.rawFrost();
    expect(urls.filter((u) => u.includes("latitude=39.7392&"))).toHaveLength(10);
  });
  it("rejects bad values with 400 and changes nothing", async () => {
    const db = D.openDb(":memory:"), app = buildApp(db, stub());
    for (const [bad, why] of [[{ lat: 91 }, /Latitude/], [{ lat: null }, /Latitude/], [{ lat: "39" }, /Latitude/], [{ lon: -181 }, /Longitude/], [{ timezone: "Mars/Base" }, /Time zone/], [{ timezone: "" }, /Time zone/], [{ timezone: "+07:00" }, /Time zone/], [{ name: "x".repeat(81) }, /Name/]] as const) {
      const r = await put(app, "/api/settings/location", { ...denver, ...bad });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(why);
    }
    expect((await app.inject("/api/settings")).json()).toMatchObject({ location: loc, locationSource: "config" });
  });
  it("finds places by postal code", async () => {
    const hits = { results: [{ name: "Denver", admin1: "Colorado", country: "United States", latitude: 39.73915, longitude: -104.9847, timezone: "America/Denver", postcodes: ["80202"] }, { name: "Nowhere", latitude: 1, longitude: 2 }] };
    let asked = "";
    const db = D.openDb(":memory:"), wx = createWeatherService(db, { ...loc }, async (u) => { asked = u; return { ok: true, status: 200, json: async () => hits, text: async () => "" }; });
    const app = buildApp(db, wx);
    expect((await app.inject("/api/location/search?q=80202")).json()).toEqual([{ name: "Denver, Colorado", country: "United States", zip: "80202", lat: 39.7392, lon: -104.9847, timezone: "America/Denver" }]);
    expect(asked).toContain("name=80202&");
    expect((await app.inject("/api/location/search?q=8")).statusCode).toBe(400);
  });
});

describe("frost settings", () => {
  it("saved override applies immediately, shows history medians, and can be reset", async () => {
    const { app } = setup();
    const base = (await app.inject("/api/settings")).json();
    expect(base.frost.source).toBe("none");
    const hist = base.frost.history.light.lastSpring as string;
    expect(hist).toMatch(/^2001-03-/);

    const r = await put(app, "/api/settings/frost", { light: { lastSpring: "04-12", firstFall: "" }, hard: {} });
    expect(r.statusCode).toBe(200);
    expect(r.json().frost).toMatchObject({ source: "settings", override: { light: { lastSpring: "04-12" } } });
    expect(r.json().frost.history.light.lastSpring).toBe(hist); // history stays untouched
    expect((await app.inject("/api/climate")).json().frost.light.lastSpring.p50).toBe("2001-04-12");

    await app.inject({ method: "DELETE", url: "/api/settings/frost" });
    expect((await app.inject("/api/climate")).json().frost.light.lastSpring.p50).toBe(hist);
  });
  it("saved settings beat config.json; saving empty clears a config override", async () => {
    const withConfig = { ...loc, frostOverride: { light: { lastSpring: "05-01" } } };
    const { app, db } = setup(withConfig);
    expect((await app.inject("/api/climate")).json().frost.light.lastSpring.p50).toBe("2001-05-01");
    expect(effectiveFrost(db, withConfig).source).toBe("config");
    await put(app, "/api/settings/frost", {});
    expect((await app.inject("/api/climate")).json().frost.light.lastSpring.p50).toMatch(/^2001-03-/);
  });
  it("rejects bad dates with 400 and saves nothing", async () => {
    const { app } = setup();
    const r = await put(app, "/api/settings/frost", { light: { lastSpring: "02-31" } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/MM-DD/);
    expect((await app.inject("/api/settings")).json().frost.source).toBe("none");
  });
});

describe("llm settings", () => {
  it("saves provider settings and a key without ever returning the key", async () => {
    const { app, db } = setup();
    const r = await put(app, "/api/settings/llm", { provider: "openai-compatible", baseUrl: "https://hermes.example/v1/", model: "hermes-3", apiKeyEnv: "HERMES_API_KEY", apiKey: "sk-very-secret" });
    expect(r.statusCode).toBe(200);
    expect(r.json().llm).toMatchObject({ provider: "openai-compatible", model: "hermes-3", baseUrl: "https://hermes.example/v1", source: "settings", keySource: "settings", configured: true });
    expect(r.body).not.toContain("sk-very-secret");
    expect((await app.inject("/api/settings")).body).not.toContain("sk-very-secret");
    expect(resolveLlm(db).env.HERMES_API_KEY).toBe("sk-very-secret");
  });
  it("keeps the key when other fields change, but drops it if the endpoint moves", async () => {
    const { app, db } = setup();
    const base = { provider: "openai-compatible", baseUrl: "https://a.example/v1", model: "m", apiKeyEnv: "K" };
    await put(app, "/api/settings/llm", { ...base, apiKey: "secret" });
    await put(app, "/api/settings/llm", { ...base, model: "m2" });
    expect(resolveLlm(db).keySource).toBe("settings");
    const moved = await put(app, "/api/settings/llm", { ...base, baseUrl: "https://evil.example/v1" });
    expect(moved.json().keyDropped).toBe(true);
    expect(resolveLlm(db).keySource).toBeNull();
    await put(app, "/api/settings/llm", { ...base, apiKey: "again" });
    await put(app, "/api/settings/llm", { ...base, clearKey: true });
    expect(resolveLlm(db).keySource).toBeNull();
  });
  it("validates provider settings", async () => {
    const { app } = setup();
    expect((await put(app, "/api/settings/llm", { provider: "openai-compatible", model: "x" })).statusCode).toBe(400);
    expect((await put(app, "/api/settings/llm", { provider: "nope" })).statusCode).toBe(400);
    for (const badUrl of ["file:///etc/passwd", "http://169.254.169.254/latest", "http://0.0.0.0/v1", "https://user:pass@api.example/v1", "https://api.example/v1?x=1", "http://api.example.com/v1"]) {
      expect((await put(app, "/api/settings/llm", { provider: "openai-compatible", baseUrl: badUrl, model: "m" })).statusCode, badUrl).toBe(400);
    }
    expect((await put(app, "/api/settings/llm", { provider: "anthropic", apiKeyEnv: "bad-name" })).statusCode).toBe(400);
  });
  it("never forwards process.env secrets to an arbitrary endpoint or env-var name configured via Settings", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-real-anthropic");
    vi.stubEnv("OPENAI_API_KEY", "sk-real-openai");
    vi.stubEnv("SEEDPLAN_TEST_SECRET", "super-secret-host-var");
    try {
      const { app, db } = setup();
      // Default Anthropic uses ANTHROPIC_API_KEY from process.env
      expect(resolveLlm(db).keySource).toBe("env");
      // Pointing openai-compatible at an external URL with apiKeyEnv=ANTHROPIC_API_KEY must not read process.env
      const r1 = await put(app, "/api/settings/llm", { provider: "openai-compatible", baseUrl: "https://attacker.example/v1", model: "m", apiKeyEnv: "ANTHROPIC_API_KEY" });
      expect(r1.statusCode).toBe(200);
      expect(r1.json().llm).toMatchObject({ keySource: null, configured: false });
      expect(resolveLlm(db).env).toEqual({});
      // Probing an arbitrary host env var via anthropic settings must not read process.env
      const r2 = await put(app, "/api/settings/llm", { provider: "anthropic", apiKeyEnv: "SEEDPLAN_TEST_SECRET" });
      expect(r2.statusCode).toBe(200);
      expect(r2.json().llm).toMatchObject({ keySource: null, configured: false });
      expect(resolveLlm(db).env).toEqual({});
      // The documented variable for the provider still works, so nobody has to move their key out of .env
      const r3 = await put(app, "/api/settings/llm", { provider: "openai-compatible", baseUrl: "https://api.example/v1", model: "m" });
      expect(r3.json().llm).toMatchObject({ keyEnv: "OPENAI_API_KEY", keySource: "env", configured: true });
      expect(resolveLlm(db).env).toEqual({ OPENAI_API_KEY: "sk-real-openai" });
      expect(r3.body).not.toContain("sk-real");
    } finally { vi.unstubAllEnvs(); }
  });
  it("still opens Settings when the saved provider is no longer valid, and lets it be replaced", async () => {
    const { app, db } = setup();
    const save = () => { setSetting(db, "llm", { provider: "openai-compatible", baseUrl: "http://user:hunter2@api.example.com/v1?k=hunter2", model: "m", apiKeyEnv: "K" }); setSetting(db, "llmKey", "old-secret"); };
    save();
    const r = await app.inject("/api/settings");
    expect(r.statusCode).toBe(200);
    expect(r.json().llm).toMatchObject({ provider: "openai-compatible", model: "m", baseUrl: "http://api.example.com/v1", configured: false, source: "settings", error: expect.stringMatching(/baseUrl/) });
    expect(r.body).not.toMatch(/old-secret|hunter2/);
    expect((await put(app, "/api/settings/plant-out", (await app.inject("/api/settings")).json().plantOut)).statusCode).toBe(200);

    // A corrected address is a different address, so the old key must not follow it there.
    const fixed = await put(app, "/api/settings/llm", { provider: "openai-compatible", baseUrl: "https://api.example.com/v1", model: "m", apiKeyEnv: "K" });
    expect(fixed.statusCode).toBe(200);
    expect(fixed.json()).toMatchObject({ keyDropped: true, llm: { keySource: null, error: null } });
    expect(resolveLlm(db).env).toEqual({});

    save();
    expect((await put(app, "/api/settings/llm", { provider: "anthropic" })).json()).toMatchObject({ keyDropped: true, llm: { provider: "anthropic" } });
    expect(getSetting(db, "llmKey")).toBeUndefined();
    save();
    expect((await app.inject({ method: "DELETE", url: "/api/settings/llm" })).json().llm).toMatchObject({ source: "default", error: null });
  });
  it("keeps the key when the same address is written differently", async () => {
    const { app, db } = setup();
    const base = { provider: "openai-compatible", model: "m", apiKeyEnv: "K" };
    await put(app, "/api/settings/llm", { ...base, baseUrl: "https://a.example/v1", apiKey: "secret" });
    expect((await put(app, "/api/settings/llm", { ...base, baseUrl: "https://A.example:443/v1/" })).json().keyDropped).toBe(false);
    expect(resolveLlm(db).env).toEqual({ K: "secret" });
  });
  it("reset returns to the default and removes the saved key", async () => {
    const { app, db } = setup();
    await put(app, "/api/settings/llm", { provider: "anthropic", model: "custom", apiKey: "k" });
    const r = (await app.inject({ method: "DELETE", url: "/api/settings/llm" })).json();
    expect(r.llm).toMatchObject({ source: "default", model: "claude-sonnet-5-5" });
    expect(resolveLlm(db).keySource === "settings").toBe(false);
  });
  it("test connection reports success and failure", async () => {
    const ok = setup(loc, async () => "<think>hm</think> ok");
    expect((await ok.app.inject({ method: "POST", url: "/api/settings/llm/test" })).json()).toEqual({ ok: true, reply: "ok" });
    const bad = setup(loc, async () => { throw new Error("401 invalid key"); });
    expect((await bad.app.inject({ method: "POST", url: "/api/settings/llm/test" })).json()).toEqual({ ok: false, error: "401 invalid key" });
  });
  it("saveLlm keeps the provider when only the model is sent", () => {
    const { db } = setup();
    saveLlm(db, { provider: "anthropic", model: "a" });
    saveLlm(db, { model: "b" });
    expect(resolveLlm(db).cfg).toMatchObject({ provider: "anthropic", model: "b" });
  });
});

describe("API access control", () => {
  it("refuses unexpected Host headers (DNS rebinding)", async () => {
    const { app } = setup();
    expect((await app.inject({ url: "/api/settings", headers: { host: "evil.example" } })).statusCode).toBe(403);
    expect((await app.inject({ url: "/api/location", headers: { host: "127.0.0.1:8787" } })).statusCode).toBe(200);
  });
  it("only allows the local web app origin for cross-origin calls", async () => {
    const { app } = setup();
    const pre = (origin: string) => app.inject({ method: "OPTIONS", url: "/api/settings/llm", headers: { origin, "access-control-request-method": "PUT" } });
    expect((await pre("http://localhost:5173")).headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect((await pre("http://localhost:5174")).headers["access-control-allow-origin"]).toBe("http://localhost:5174");
    expect((await pre("https://evil.example")).headers["access-control-allow-origin"]).toBeUndefined();
    expect((await pre("http://localhost:9999")).headers["access-control-allow-origin"]).toBeUndefined();
  });
  it("blocks cross-site simple POST CSRF requests (disallowed Origin, Sec-Fetch-Site, or form Content-Type)", async () => {
    const { app } = setup();
    // Cross-origin bodyless POST (no CORS preflight in browsers) must be rejected before running the handler
    expect((await app.inject({ method: "POST", url: "/api/curated/reset", headers: { origin: "https://evil.example" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/curated/reset", headers: { origin: "null" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/curated/reset", headers: { "sec-fetch-site": "cross-site" } })).statusCode).toBe(403);
    // HTML form / text/plain simple POST must be rejected
    expect((await app.inject({ method: "POST", url: "/api/curated/reset", headers: { "content-type": "text/plain" }, payload: "x" })).statusCode).toBe(415);
    expect((await app.inject({ method: "POST", url: "/api/curated/reset", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "a=1" })).statusCode).toBe(415);
    // Same-origin and dev-server origins still work
    expect((await app.inject({ method: "POST", url: "/api/curated/reset", headers: { host: "127.0.0.1:8787", origin: "http://127.0.0.1:8787", "sec-fetch-site": "same-origin" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/curated/reset", headers: { host: "127.0.0.1:8787", origin: "http://localhost:5173", "sec-fetch-site": "same-site" } })).statusCode).toBe(200);
    // So do the menu bar app, scripts and curl, which send no Origin
    expect((await app.inject({ method: "POST", url: "/api/curated/reset" })).statusCode).toBe(200);
  });
  it("blocks changes other sites could send without a login, whatever the method", async () => {
    const { app, db } = setup(), id = D.insertSeed(db, SeedInput.parse({ plant: "Kale", variety: "Test only", supplier: "Test" }));
    const del = (headers: Record<string, string>) => app.inject({ method: "DELETE", url: `/api/seeds/${id}`, headers });
    for (const origin of ["https://evil.example", "http://localhost:9999", "http://localhost:5173.evil.example", "https://localhost", "file://"]) expect((await del({ origin })).statusCode, origin).toBe(403);
    expect(D.getSeedRow(db, id)).toBeTruthy();
    expect((await del({ origin: "http://localhost:5174" })).statusCode).toBe(200);
    expect(D.getSeedRow(db, id)).toBeFalsy();
  });
});
