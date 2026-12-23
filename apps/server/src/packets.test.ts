import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as D from "./db";
import { buildApp } from "./index";
import { applyPacket, mergeFill, packetPrompt, knownNames, readPacket, PacketRead } from "./packets";
import { makeVision, parseLlmConfig } from "./llm";
import { ingestFolder, listImages, pairUp } from "../../../scripts/ingest-packets";

const packet = (o: Record<string, unknown> = {}) => ({
  sameProduct: true, plant: "Beans (Bush Snap)", variety: "Royal Burgundy", supplier: "Botanical Interests", plantType: "vegetable",
  netWeight: "15 grams", price: "$3.49", packedForYear: 2026,
  daysToMaturity: { min: 55, max: 55, from: "sow" }, germSoilTempF: { min: 65, ideal: 77 }, seedDepthIn: 1, seedSpacingIn: 4, rowSpacingIn: 24,
  frostTolerance: "tender", sowingNotes: "Sow 1–2 weeks after last frost; not indoors.", description: "Violet-purple pods turn green when cooked.",
  traits: ["organic", "open-pollinated"], unreadable: [], confidence: "high", ...o,
});
const json = (o: unknown) => JSON.stringify(o);
const fresh = () => { const db = D.openDb(":memory:"); D.loadCurated(db); D.seedInventoryIfEmpty(db); return db; };
const noText = async () => { throw new Error("text model should not be called"); };

// enrich() reply for a brand-new crop
const enrichReply = json({
  crop: { name: "Pole bean", latin: "Phaseolus vulgaris", seasons: ["summer"], frostTolerance: "tender", directSow: true, transplant: false,
    daysToMaturity: { min: 60, max: 80, from: "sow" }, germSoilTemp: { min: 60, opt: 75, max: 90 }, growTemp: { min: 60, opt: 75, max: 90 },
    fertility: { level: "light", notes: "x" }, light: { need: "full-sun" }, harvestDays: { min: 35, max: 56 }, fallDaysAdjust: 0, notes: "" },
  variety: { daysToMaturity: { min: 99, max: 99, from: "sow" }, notes: "model guess" },
});

describe("reading a packet", () => {
  const imgs = [{ mediaType: "image/jpeg", data: "AAAA" }];
  it("tolerates fences and nulls, and retries a malformed answer once", async () => {
    let n = 0;
    const r = await readPacket(async () => (++n === 1 ? "I can't tell" : "```json\n" + json({ ...packet(), seedCount: null, lot: null }) + "\n```"), imgs, { plants: [], suppliers: [] });
    expect(n).toBe(2);
    expect(r).toMatchObject({ plant: "Beans (Bush Snap)", variety: "Royal Burgundy" });
    expect(r.seedCount).toBeUndefined();
  });
  it("does not retry provider failures", async () => {
    let n = 0;
    await expect(readPacket(async () => { n++; throw new Error("No API key"); }, imgs, { plants: [], suppliers: [] })).rejects.toThrow(/No API key/);
    expect(n).toBe(1);
  });
  it("tells the model the existing plant and supplier spellings", () => {
    const p = packetPrompt(knownNames(fresh()), 2);
    expect(p).toContain("Beans (Bush Snap)");
    expect(p).toContain("Example Seed Co.");
    expect(p).toMatch(/FRONT then the BACK/);
  });
  it("rejects an expiration that isn't YYYY-MM", () => {
    expect(PacketRead.safeParse({ ...packet(), expiration: "Dec 2026" }).success).toBe(false);
  });
});

describe("applying a reading", () => {
  it("adds the seed and a variety record built from the packet, leaving the crop alone", async () => {
    const db = fresh();
    const cropBefore = JSON.stringify(D.listCrops(db).find((c) => c.id === "bean-bush"));
    const r = await applyPacket(db, PacketRead.parse(packet()), { dryRun: false, complete: noText, files: ["a.jpg", "b.jpg"] });
    expect(r).toMatchObject({ status: "added", cropId: "bean-bush", createdVariety: true });
    expect(r.createdCrop).toBeUndefined();
    expect(r.filled.sort()).toEqual(["daysToMaturity", "depthIn", "germSoilTemp", "spacingIn"]);
    const seed = D.listSeedRows(db).find((s) => s.variety === "Royal Burgundy")!;
    expect(seed).toMatchObject({ supplier: "Botanical Interests", expirationDate: "2026-12", initialQuantity: null });
    expect(seed.notes).toMatch(/15 grams.*\$3\.49.*organic/);
    expect(seed.notes).toMatch(/Packed for 2026 \(expiration set to Dec 2026/);
    expect(seed.notes).toMatch(/a\.jpg, b\.jpg/);
    const v = D.listVarieties(db).find((x) => x.id === "bean-bush-royal-burgundy")!;
    expect(v).toMatchObject({ source: "llm", reviewed: false, overrides: { daysToMaturity: { min: 55, max: 55, from: "sow" }, germSoilTemp: { min: 65, opt: 77 }, depthIn: 1, spacingIn: 4 } });
    expect(v.notes).toMatch(/From the packet \(Botanical Interests\).*Rows 24" apart.*organic/);
    expect(JSON.stringify(D.listCrops(db).find((c) => c.id === "bean-bush"))).toBe(cropBefore);
  });
  it("uses a printed expiration over the packed-for year, and a printed seed count", async () => {
    const db = fresh();
    await applyPacket(db, PacketRead.parse(packet({ expiration: "2028-03", seedCount: 40 })), { dryRun: false, complete: noText });
    expect(D.listSeedRows(db).find((s) => s.variety === "Royal Burgundy")).toMatchObject({ expirationDate: "2028-03", initialQuantity: 40, remainingQuantity: 40 });
  });
  it("is idempotent: the same packet again changes nothing", async () => {
    const db = fresh();
    await applyPacket(db, PacketRead.parse(packet()), { dryRun: false, complete: noText });
    const before = [D.listSeedRows(db).length, D.listVarieties(db).length];
    const again = await applyPacket(db, PacketRead.parse(packet()), { dryRun: false, complete: noText });
    expect(again.status).toBe("exists");
    expect([D.listSeedRows(db).length, D.listVarieties(db).length]).toEqual(before);
  });
  it("only fills gaps in an existing variety (existing values win)", async () => {
    const db = fresh();
    const r = await applyPacket(db, PacketRead.parse(packet({ variety: "Royalty Purple Pod", supplier: "Another Seed Co", daysToMaturity: { min: 45, max: 45 }, germSoilTempF: { min: 50, ideal: 75 } })), { dryRun: false, complete: noText });
    expect(r.status).toBe("added");
    expect(r.createdVariety).toBeUndefined();
    const v = D.listVarieties(db).find((x) => x.id === "royalty-purple-pod")!;
    expect(v.overrides.daysToMaturity).toMatchObject({ min: 50, max: 60 });            // untouched
    expect(v.overrides.germSoilTemp).toMatchObject({ min: 65, opt: 75 });             // min kept, missing opt added
    expect(v.overrides.depthIn).toBe(1);
    expect(r.filled).toContain("germSoilTemp");
  });
  it("creates a plant profile for an unknown crop; packet values beat the model's guess", async () => {
    const db = fresh();
    const r = await applyPacket(db, PacketRead.parse(packet({ plant: "Beans (Pole)", variety: "Fortex", supplier: "Territorial Seed Co.", daysToMaturity: { min: 70, max: 70 } })), { dryRun: false, complete: async () => enrichReply });
    expect(r).toMatchObject({ status: "added", createdCrop: true, createdVariety: true });
    const crop = D.listCrops(db).find((c) => c.name === "Pole bean")!;
    expect(crop).toMatchObject({ source: "llm", reviewed: false });
    expect(crop.aliases).toContain("Beans (Pole)");
    const v = D.listVarieties(db).filter((x) => x.cropId === crop.id);
    expect(v).toHaveLength(1);                                                       // one variety record, not two
    expect(v[0].overrides.daysToMaturity).toMatchObject({ min: 70, max: 70 });       // packet beats the model's 99-day guess
  });
  it("still saves the seed when a profile can't be created", async () => {
    const db = fresh();
    const r = await applyPacket(db, PacketRead.parse(packet({ plant: "Beans (Pole)", variety: "Fortex" })), { dryRun: false, complete: async () => { throw new Error("No API key"); } });
    expect(r.status).toBe("added");
    expect(r.warnings.join(" ")).toMatch(/needs data/);
    expect(D.listSeedRows(db).some((s) => s.variety === "Fortex")).toBe(true);
  });
  it("skips a front/back mismatch without writing anything", async () => {
    const db = fresh(); const n = D.listSeedRows(db).length;
    const r = await applyPacket(db, PacketRead.parse(packet({ sameProduct: false })), { dryRun: false, complete: noText });
    expect(r.status).toBe("skipped");
    expect(D.listSeedRows(db)).toHaveLength(n);
  });
  it("dry run writes nothing and doesn't call the text model", async () => {
    const db = fresh(); const n = [D.listSeedRows(db).length, D.listVarieties(db).length, D.listCrops(db).length];
    const r = await applyPacket(db, PacketRead.parse(packet({ plant: "Beans (Pole)", variety: "Fortex" })), { dryRun: true, complete: noText });
    expect(r.status).toBe("dry-run");
    expect([D.listSeedRows(db).length, D.listVarieties(db).length, D.listCrops(db).length]).toEqual(n);
  });
  it("treats a '-' variety as none", async () => {
    const db = fresh();
    await applyPacket(db, PacketRead.parse(packet({ plant: "Kale", variety: "-", supplier: "Nobody Seeds", daysToMaturity: undefined })), { dryRun: false, complete: noText });
    expect(D.listSeedRows(db).find((s) => s.supplier === "Nobody Seeds")!.variety).toBe("");
  });
  it("mergeFill never overwrites", () => {
    expect(mergeFill({ a: 1, n: { x: 1 } }, { a: 2, b: 3, n: { x: 9, y: 2 } })).toEqual({ a: 1, b: 3, n: { x: 1, y: 2 } });
  });
});

describe("POST /api/packets/ingest", () => {
  const post = (app: ReturnType<typeof buildApp>, payload: unknown) => app.inject({ method: "POST", url: "/api/packets/ingest", payload: payload as object });
  const img = { name: "a.jpg", mediaType: "image/jpeg", data: "QUJDREVGR0hJSktMTU5PUA==" };
  it("reads, saves and returns the result", async () => {
    const db = fresh();
    const app = buildApp(db, undefined, noText, undefined, async () => json(packet()));
    const r = await post(app, { images: [img, { ...img, name: "b.jpg" }] });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: "added", seed: { variety: "Royal Burgundy" } });
    expect((await app.inject("/api/seeds")).json().find((s: { variety: string }) => s.variety === "Royal Burgundy").needsData).toBe(false);
  });
  it("validates the body, and surfaces provider errors as 502", async () => {
    const db = fresh();
    const app = buildApp(db, undefined, noText, undefined, async () => { throw new Error("No API key: set ANTHROPIC_API_KEY"); });
    expect((await post(app, { images: [] })).statusCode).toBe(400);
    expect((await post(app, { images: [{ mediaType: "application/pdf", data: "AAAAAAAAAAAAAAAAAA" }] })).statusCode).toBe(400);
    const r = await post(app, { images: [img] });
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toMatch(/No API key/);
  });
});

describe("vision request shape", () => {
  it("sends images as data URLs to an OpenAI-compatible endpoint", async () => {
    let sent: { model: string; messages: { content: { type: string; image_url?: { url: string } }[] }[] } | undefined;
    const cfg = parseLlmConfig({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", model: "llava" });
    const vision = makeVision(cfg, {}, async (_u, init) => { sent = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "ok" } }] }), text: async () => "" }; });
    expect(await vision("describe", [{ mediaType: "image/png", data: "QUJD" }, { mediaType: "image/jpeg", data: "REVG" }])).toBe("ok");
    const content = sent!.messages[0].content;
    expect(content.map((c) => c.type)).toEqual(["text", "image_url", "image_url"]);
    expect(content[1].image_url!.url).toBe("data:image/png;base64,QUJD");
  });
  it("explains a missing key and a model that rejects images", async () => {
    const remote = parseLlmConfig({ provider: "openai-compatible", baseUrl: "https://x.example/v1", model: "text-only", apiKeyEnv: "K" });
    await expect(makeVision(remote, {})("x", [])).rejects.toThrow(/No API key/);
    await expect(makeVision(remote, { K: "k" }, async () => ({ ok: false, status: 400, json: async () => ({}), text: async () => "bad" }))("x", [])).rejects.toThrow(/accept images/);
  });
});

describe("ingest script", () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const folder = (names: string[]) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "packets-")); for (const n of names) fs.writeFileSync(path.join(d, n), PNG); return d; };

  it("lists only real images in natural filename order and pairs them", () => {
    const d = folder(["IMG_10.png", "IMG_2.png", "IMG_1.PNG", ".DS_Store", "._IMG_1.png", "notes.txt", "IMG_3.jpg"]);
    const files = listImages(d).map((f) => path.basename(f));
    expect(files).toEqual(["IMG_1.PNG", "IMG_2.png", "IMG_3.jpg", "IMG_10.png"]);
    const { pairs, leftover } = pairUp([...files, "IMG_11.png"]);
    expect(pairs.map((p) => p.map((x) => path.basename(x)))).toEqual([["IMG_1.PNG", "IMG_2.png"], ["IMG_3.jpg", "IMG_10.png"]]);
    expect(path.basename(leftover!)).toBe("IMG_11.png");
  });

  async function withServer(vision: (p: string, i: unknown[]) => Promise<string>, fn: (api: string, db: D.Db) => Promise<void>) {
    const db = fresh();
    const app = buildApp(db, undefined, async () => enrichReply, undefined, vision as never);
    await app.listen({ port: 0, host: "127.0.0.1" });
    try { await fn(`http://127.0.0.1:${(app.server.address() as { port: number }).port}`, db); } finally { await app.close(); }
  }

  it("adds each pair, reports already-present ones, and is safe to re-run", async () => {
    const replies = [packet(), packet({ plant: "Beans (Pole)", variety: "Fortex", supplier: "Territorial Seed Co.", daysToMaturity: { min: 70, max: 70 } })];
    let call = 0;
    await withServer(async () => json(replies[call++ % 2]), async (api, db) => {
      const d = folder(["a1.png", "a2.png", "b1.png", "b2.png"]);
      const lines: string[] = [];
      const first = await ingestFolder({ folder: d, api, log: (s) => lines.push(s) });
      expect(first).toMatchObject({ added: 2, exists: 0, errors: 0 });
      expect(D.listSeedRows(db).map((s) => s.variety)).toEqual(expect.arrayContaining(["Royal Burgundy", "Fortex"]));
      expect(lines.join("\n")).toMatch(/✓ added: Beans \(Bush Snap\) — Royal Burgundy \(Botanical Interests\)/);
      expect(lines.join("\n")).toMatch(/new plant profile/);
      const again = await ingestFolder({ folder: d, api, log: () => undefined });
      expect(again).toMatchObject({ added: 0, exists: 2 });
      expect(D.listSeedRows(db)).toHaveLength(22);
    });
  });
  it("dry run previews without saving", async () => {
    await withServer(async () => json(packet()), async (api, db) => {
      const n = D.listSeedRows(db).length;
      const s = await ingestFolder({ folder: folder(["a.png", "b.png"]), api, dryRun: true, log: () => undefined });
      expect(s).toMatchObject({ dryRun: 1, added: 0 });
      expect(D.listSeedRows(db)).toHaveLength(n);
    });
  });
  it("skips an odd leftover image and a front/back mismatch", async () => {
    await withServer(async () => json(packet({ sameProduct: false })), async (api) => {
      const lines: string[] = [];
      const s = await ingestFolder({ folder: folder(["a.png", "b.png", "c.png"]), api, log: (x) => lines.push(x) });
      expect(s).toMatchObject({ skipped: 1, added: 0, unpaired: "c.png" });
      expect(lines.join("\n")).toMatch(/c\.png has no back/);
    });
  });
  it("stops early on a missing API key instead of failing every packet", async () => {
    let calls = 0;
    await withServer(async () => { calls++; throw new Error("No API key: set ANTHROPIC_API_KEY"); }, async (api) => {
      const s = await ingestFolder({ folder: folder(["a.png", "b.png", "c.png", "d.png", "e.png", "f.png"]), api, log: () => undefined });
      expect(s.errors).toBe(1);
      expect(calls).toBe(1);
    });
  });
  it("sends its access token, and stops at once without one that works", async () => {
    let sent: (string | undefined)[] = [];
    const fetchFn = (async (_url: string, init: { headers: Record<string, string> }) => { sent.push(init.headers.authorization); return new Response("{}", { status: 401 }); }) as unknown as typeof fetch;
    const run = async (token?: string) => { sent = []; const lines: string[] = []; const s = await ingestFolder({ folder: folder(["a.png", "b.png", "c.png", "d.png"]), api: "http://x", token, fetchFn, log: (l) => lines.push(l) }); return { s, text: lines.join("\n") }; };
    const none = await run(), bad = await run("abc");
    expect(none.s.errors).toBe(1); expect(none.text).toMatch(/needs an access token/);
    expect(bad.s.errors).toBe(1); expect(sent).toEqual(["Bearer abc"]); expect(bad.text).toMatch(/didn't accept SEEDPLAN_TOKEN/);
  });
  it("errors clearly on an empty folder", async () => {
    await expect(ingestFolder({ folder: folder(["notes.txt"]), api: "http://x", log: () => undefined })).rejects.toThrow(/No images/);
  });
});
