import { describe, expect, it } from "vitest";
import { parseLlmConfig, makeComplete, llmStatus } from "./llm";
import { enrich } from "./enrich";
import { buildApp } from "./index";
import * as D from "./db";

const reply = {
  crop: {
    name: "Pepper", latin: "Capsicum annuum", seasons: ["summer"], frostTolerance: "tender", directSow: false, transplant: true, weeksIndoors: { min: 8, max: 10 },
    daysToMaturity: { min: 65, max: 80, from: "transplant" }, germSoilTemp: { min: 70, opt: 85, max: 95 }, growTemp: { min: 60, opt: 78, max: 90 },
    fertility: { level: "moderate", notes: "Avoid excess N." }, light: { need: "full-sun", hoursMin: 8 }, spacingIn: 18, depthIn: 0.25, fallDaysAdjust: 0, notes: "",
  },
  variety: { daysToMaturity: { min: 75, max: 80, from: "transplant" }, notes: "Italian frying pepper" },
};

describe("llm config", () => {
  it("defaults to Anthropic", () => {
    expect(parseLlmConfig(undefined)).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5", baseUrl: undefined, apiKeyEnv: "ANTHROPIC_API_KEY" });
  });
  it("accepts an OpenAI-compatible endpoint and trims the trailing slash", () => {
    const c = parseLlmConfig({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1/", model: "llama3.1" });
    expect(c).toMatchObject({ baseUrl: "http://localhost:11434/v1", apiKeyEnv: "OPENAI_API_KEY" });
  });
  it("allows plain http only on the home network or Tailscale", () => {
    const url = (baseUrl: string) => parseLlmConfig({ provider: "openai-compatible", baseUrl, model: "m" }).baseUrl;
    for (const ok of ["http://127.0.0.1:1234/v1", "http://192.168.1.5/v1", "http://100.100.1.2:11434/v1", "http://box.tail1234.ts.net/v1", "http://ollama.lan/v1", "http://ollama.local/v1", "http://ollama.home.arpa/v1", "http://ollama.internal/v1", "http://ollama.home/v1", "http://homeserver:11434/v1", "http://[fd7a:115c:a1e0::1]:11434/v1"]) expect(url(ok), ok).toBe(ok);
    for (const bad of ["http://api.example.com/v1", "http://100.63.0.1/v1", "http://100.128.0.1/v1", "http://172.32.0.1/v1", "http://ts.net.example.com/v1", "http://home.arpa.example.com/v1", "http://[2001:db8::1]/v1"]) expect(() => url(bad), bad).toThrow(/https/);
    for (const bad of ["http://169.254.169.254/v1", "http://2852039166/v1", "https://0.0.0.0/v1", "http://[fe80::1]/v1", "http://[::ffff:127.0.0.1]/v1", "http://[fd00:ec2::254]/v1", "http://metadata.google.internal/v1"]) expect(() => url(bad), bad).toThrow(/disallowed/);
  });
  it("drops a bare ? or # from the endpoint, which would swallow the path added to it", () => {
    for (const tail of ["#", "?", "/?", "/#"]) expect(parseLlmConfig({ provider: "openai-compatible", baseUrl: `https://api.example.com/v1${tail}`, model: "m" }).baseUrl).toBe("https://api.example.com/v1");
  });
  it("rejects bad config with actionable messages", () => {
    expect(() => parseLlmConfig({ provider: "bard" })).toThrow(/provider/);
    expect(() => parseLlmConfig({ provider: "openai-compatible", model: "x" })).toThrow(/baseUrl/);
    expect(() => parseLlmConfig({ provider: "openai-compatible", baseUrl: "http://x/v1" })).toThrow(/model/);
    expect(() => parseLlmConfig({ apiKey: "sk-secret" })).toThrow(/\.env/);
  });
  it("reports configured status without leaking the key", () => {
    const a = parseLlmConfig({});
    expect(llmStatus(a, {}).configured).toBe(false);
    const s = llmStatus(a, { ANTHROPIC_API_KEY: "sk-secret" });
    expect(s.configured).toBe(true);
    expect(JSON.stringify(s)).not.toContain("sk-secret");
    expect(llmStatus(parseLlmConfig({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", model: "m" }), {}).configured).toBe(true);
    expect(llmStatus(parseLlmConfig({ provider: "openai-compatible", baseUrl: "https://localhost.evil.example/v1", model: "m" }), {}).configured).toBe(false);
    expect(llmStatus(parseLlmConfig({ provider: "openai-compatible", baseUrl: "https://api.example.com/v1", model: "m" }), {}).configured).toBe(false);
  });
});

describe("openai-compatible completion", () => {
  type Call = { url: string; headers: Record<string, string>; body: { model: string; messages: { content: string }[] }; redirect?: string; signal?: AbortSignal };
  const fake = (calls: Call[], content = "hello", status = 200) => async (url: string, init: { headers: Record<string, string>; body: string; redirect?: string; signal?: AbortSignal }) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body), redirect: init.redirect, signal: init.signal });
    return { ok: status === 200, status, json: async () => ({ choices: [{ message: { content } }] }), text: async () => "boom" };
  };
  it("posts to /chat/completions with bearer auth from the named env var", async () => {
    const calls: Call[] = [];
    const cfg = parseLlmConfig({ provider: "openai-compatible", baseUrl: "https://hermes.example/v1", model: "hermes-3", apiKeyEnv: "HERMES_KEY" });
    expect(await makeComplete(cfg, { HERMES_KEY: "k123" }, fake(calls))("hi")).toBe("hello");
    expect(calls[0].url).toBe("https://hermes.example/v1/chat/completions");
    expect(calls[0].headers.authorization).toBe("Bearer k123");
    expect(calls[0].redirect).toBe("error");
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(calls[0].body).toMatchObject({ model: "hermes-3", messages: [{ content: "hi" }] });
  });
  it("sends no auth header for a local server without a key", async () => {
    const calls: Call[] = [];
    const cfg = parseLlmConfig({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", model: "llama3.1" });
    await makeComplete(cfg, {}, fake(calls))("hi");
    expect(calls[0].headers.authorization).toBeUndefined();
  });
  it("explains a timeout in plain words", async () => {
    const cfg = parseLlmConfig({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", model: "m" });
    await expect(makeComplete(cfg, {}, async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); })("x")).rejects.toThrow("http://localhost:11434/v1 didn't answer within 3 minutes");
  });
  it("points to Settings, not just .env, when a key is missing", async () => {
    const cfg = parseLlmConfig({ provider: "openai-compatible", baseUrl: "https://hermes.example/v1", model: "m" });
    await expect(makeComplete(cfg, {}, fake([]))("x")).rejects.toThrow(/^No API key: save one under Settings/);
  });
  it("explains a missing key and surfaces HTTP errors", async () => {
    const remote = parseLlmConfig({ provider: "openai-compatible", baseUrl: "https://hermes.example/v1", model: "m", apiKeyEnv: "HERMES_KEY" });
    await expect(makeComplete(remote, {}, fake([]))("x")).rejects.toThrow(/HERMES_KEY/);
    await expect(makeComplete(remote, { HERMES_KEY: "k" }, fake([], "", 500))("x")).rejects.toThrow(/500/);
    await expect(makeComplete(parseLlmConfig({}), {})("x")).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe("enrich", () => {
  it("parses JSON from messy model output (fences, <think> blocks)", async () => {
    const out = "<think>I should output {\"x\":1}</think>\n```json\n" + JSON.stringify(reply) + "\n```";
    const r = await enrich(async () => out, "Pepper", "Jimmy Nardello", "vegetable", "Baker Creek");
    expect(r.crop).toMatchObject({ id: "pepper", source: "llm", reviewed: false });
    expect(r.variety).toMatchObject({ id: "pepper-jimmy-nardello", cropId: "pepper", source: "llm" });
  });
  it("retries once with the validation error, then gives up", async () => {
    const prompts: string[] = [];
    const ok = await enrich(async (p) => { prompts.push(p); return prompts.length === 1 ? "not json" : JSON.stringify(reply); }, "Pepper", "", "", "");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toMatch(/failed validation/);
    expect(ok.variety).toBeUndefined();
    await expect(enrich(async () => "{}", "Pepper", "", "", "")).rejects.toThrow(/failed validation/);
  });
  it("API saves the result as unreviewed AI data and the seed stops needing data", async () => {
    const db = D.openDb(":memory:"); D.loadCurated(db); D.seedInventoryIfEmpty(db);
    const app = buildApp(db, undefined, async () => JSON.stringify(reply));
    const id = (await app.inject({ method: "POST", url: "/api/seeds", payload: { plant: "Pepper", variety: "Jimmy Nardello", supplier: "Baker Creek" } })).json().id;
    expect((await app.inject("/api/seeds")).json().find((s: { id: number }) => s.id === id).needsData).toBe(true);
    expect((await app.inject({ method: "POST", url: "/api/enrich", payload: { seedId: id } })).statusCode).toBe(200);
    const s = (await app.inject("/api/seeds")).json().find((x: { id: number }) => x.id === id);
    expect(s.needsData).toBe(false);
    expect(s.profile).toMatchObject({ source: "llm", reviewed: false });
    expect(s.profile.daysToMaturity).toMatchObject({ min: 75, max: 80 });
  });
  it("API returns a 502 with the reason when the provider fails", async () => {
    const db = D.openDb(":memory:"); D.loadCurated(db); D.seedInventoryIfEmpty(db);
    const app = buildApp(db, undefined, async () => { throw new Error("No API key"); });
    const id = (await app.inject({ method: "POST", url: "/api/seeds", payload: { plant: "Pepper" } })).json().id;
    const r = await app.inject({ method: "POST", url: "/api/enrich", payload: { seedId: id } });
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toMatch(/No API key/);
  });
});

import { lookupHarvestDays } from "./enrich";
describe("harvest length lookup", () => {
  const { harvestSource: _s, harvestDays: _h, ...noHarvest } = { ...reply.crop } as Record<string, unknown>; void _s; void _h;
  it("validates and rounds the model's answer, retrying once", async () => {
    let n = 0;
    const h = await lookupHarvestDays(async () => (++n === 1 ? "about two weeks" : '```json\n{"min": 10.4, "max": 14}\n```'), "Bush bean");
    expect(h).toEqual({ min: 10, max: 14 });
    await expect(lookupHarvestDays(async () => '{"min": 20, "max": 10}', "X")).rejects.toThrow(/failed validation/);
  });
  it("fills only crops that lack harvest data, marked as AI, without flipping their edited flag", async () => {
    const db = D.openDb(":memory:"); D.loadCurated(db); D.seedInventoryIfEmpty(db);
    const kale = D.listCrops(db).find((c) => c.id === "kale")!;
    const { harvestDays: _a, harvestSource: _b, ...rest } = kale; void _a; void _b;
    D.saveCrop(db, rest as typeof kale, false);
    const prompts: string[] = [];
    const app = buildApp(db, undefined, async (p) => { prompts.push(p); return '{"min": 60, "max": 120}'; });
    const r = (await app.inject({ method: "POST", url: "/api/harvest/fill" })).json();
    expect(r.filled).toEqual([{ id: "kale", harvestDays: { min: 60, max: 120 } }]);
    expect(prompts).toHaveLength(1);
    const after = D.listCrops(db).find((c) => c.id === "kale")!;
    expect(after).toMatchObject({ harvestDays: { min: 60, max: 120 }, harvestSource: "llm" });
    expect((db.prepare("SELECT user_edited AS e FROM crops WHERE id='kale'").get() as { e: number }).e).toBe(0);
    expect((await app.inject({ method: "POST", url: "/api/harvest/fill" })).json().message).toMatch(/already has/);
  });
  it("stops and reports when the provider has no key", async () => {
    const db = D.openDb(":memory:"); D.loadCurated(db);
    for (const c of D.listCrops(db).slice(0, 3)) { const { harvestDays: _a, ...rest } = c; void _a; D.saveCrop(db, rest as typeof c, false); }
    let calls = 0;
    const app = buildApp(db, undefined, async () => { calls++; throw new Error("No API key: set ANTHROPIC_API_KEY"); });
    const r = await app.inject({ method: "POST", url: "/api/harvest/fill" });
    expect(r.statusCode).toBe(502);
    expect(calls).toBe(1);
  });
  void noHarvest;
});
