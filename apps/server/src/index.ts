import Fastify from "fastify";
import cors from "@fastify/cors";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  CropProfile, VarietyProfile, badLinks, SeedInput, parseSeedCsv, seedsToCsv, matchSeed, resolveProfile, viabilityWarning, planProfile, plantByDates, ProfileFields, type PlantBy, nextActions, startNews, bedTime, slotBounds, type NewsEntry,
} from "@seedplan/core";
import "./env";
import * as D from "./db";
import { isDevPage, isSetUp, protect } from "./auth";
import { compressResponses } from "./compress";
import { bedsView, deleteBed, saveBed } from "./beds";
import { StaleGarden, UnknownGarden, allGardens, createGarden, deleteGarden, duplicateGarden, getGarden, listGardens, saveGarden } from "./gardens";
import { UnknownClass, UnknownLibraryItem, addClass, addToLibrary, deleteClass, deleteFromLibrary, listClasses, listLibrary, saveClass, saveLibraryItem } from "./library";
import { createFrostWatch, type FrostWatch } from "./frost";
import { markPest, pestPlan } from "./pests";
import { StalePlanting, UnknownPlanting, addHarvest, advancePlanting, allPlantings, createPlanting, deleteGardenPlantings, deletePlanting, gardenPlan, listPlantings, removeHarvest, savePlanting } from "./plantings";
import { yardView } from "./yard";
import { UnknownCompanion, addCompanion, deleteCompanion, listCompanions, reviewCompanion, saveCompanion, suggestCompanions } from "./companions";
import { enrich, lookupHarvestDays, lookupWater } from "./enrich";
import { makeComplete, makeVision, IMAGE_TYPES, type Complete, type Vision } from "./llm";
import { createIrrigationService, type IrrigationService } from "./irrigation/service";
import { applySuggestion, zoneSuggestions } from "./irrigation/suggest";
import { saveSoilPredictions, soilAccuracy } from "./soil-log";
import { createGatewayMonitor, type GatewayMonitor } from "./gateway-monitor";
import { createHomeKit, saveHomeKitConfig, type HomeKitService } from "./homekit";
import { InputError, errorText, readInput } from "./input";
import { applyPacket, knownNames, readPacket } from "./packets";
import { createTentService, getNotify, saveNotify, saveTentConfig, type TentService } from "./tent";
import { createStationService, latestFields, observedDays, measuredSoil, stationLight, stationHourlyAir, saveStationConfig, unpairStation, pairStation, type StationService, localDate } from "./station";
import { deleteSetting, getPlantOutRule, getSavedLocation, moveTo, saveLocation, savePlantOutRule, effectiveFrost, llmView, resetLlm, resolveLlm, saveFrost, saveLlm } from "./settings";
import { createWeatherService, loadLocation, type WeatherService } from "./weather";

declare module "fastify" { interface FastifyInstance { auth: ReturnType<typeof protect>; station: StationService; tent: TentService; irrigation: IrrigationService; gateway: GatewayMonitor; homekit: HomeKitService; frost: FrostWatch; saveSoilForecast: () => Promise<number> } }

export function buildApp(db = D.openDb(), weather?: WeatherService, complete?: Complete, stationSvc?: StationService, vision?: Vision, tentSvc?: TentService, irrigationSvc?: IrrigationService, gatewaySvc?: GatewayMonitor, homekitSvc?: HomeKitService) {
  // Only a proxy on this computer can say who the real visitor is and whether they came by HTTPS.
  const app = Fastify({ logger: false, trustProxy: "loopback" });
  // The API can change settings (including where API keys are sent), so only the local web app may call it from a browser:
  // CORS allowlist + Host check (blocks DNS-rebinding). protect() refuses changes sent by other sites. Extra hosts/origins can be added via SEEDPLAN_ALLOWED_HOSTS ("host[:port],…").
  const extra = (process.env.SEEDPLAN_ALLOWED_HOSTS ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const hostOk = (h: string) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(h) || extra.includes(h.toLowerCase());
  const originOk = (o: string) => { try { const u = new URL(o); return isDevPage(o) || (/^https?:$/.test(u.protocol) && extra.includes(u.host)); } catch { return false; } };
  app.addHook("onRequest", async (req, reply) => { if (!hostOk(req.headers.host ?? "")) return reply.code(403).send({ error: "Forbidden host" }); });
  app.decorate("auth", protect(app, db));
  app.register(cors, { origin: (o, cb) => cb(null, !o || originOk(o)), methods: ["GET", "POST", "PUT", "DELETE"] });

  compressResponses(app);
  app.setErrorHandler((e, _req, reply) => (e instanceof InputError ? reply.code(400).send({ error: e.message }) : reply.send(e)));

  const bad = (reply: { code(n: number): unknown }, e: unknown) => { reply.code(400); return { error: String(e instanceof Error ? e.message : e) }; };
  const webLinks = (p: Parameters<typeof badLinks>[0], saved: Parameters<typeof badLinks>[1]) => { if (badLinks(p, saved).length) throw new InputError("References must be web links starting with http:// or https://"); };
  const view = () => {
    const crops = D.listCrops(db), varieties = D.listVarieties(db);
    return { crops, varieties };
  };

  app.get("/api/seeds", async () => {
    const { crops, varieties } = view();
    return D.listSeedRows(db).map((s) => {
      const m = matchSeed(s, crops, varieties);
      const crop = crops.find((c) => c.id === m.cropId);
      const variety = varieties.find((v) => v.id === m.varietyId);
      const profile = crop ? resolveProfile(crop, variety) : null;
      return {
        ...s, cropId: m.cropId, varietyId: m.varietyId, profile,
        needsData: !crop, varietyNeedsData: !!crop && !!s.variety && !variety,
        warning: viabilityWarning(s, profile),
      };
    });
  });

  app.post("/api/seeds", async (req, reply) => {
    const s = readInput(SeedInput, req.body);
    try { reply.code(201); return { id: D.insertSeed(db, s) }; }
    catch { reply.code(409); return { error: "A seed with the same Plant + Variety + Supplier already exists." }; }
  });
  app.put<{ Params: { id: string } }>("/api/seeds/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!D.getSeedRow(db, id)) { reply.code(404); return { error: "not found" }; }
    D.updateSeed(db, id, readInput(SeedInput, req.body));
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>("/api/seeds/:id", async (req) => { D.deleteSeed(db, Number(req.params.id)); return { ok: true }; });

  // Additive import. apply=false returns a preview only.
  app.post("/api/seeds/import", async (req, reply) => {
    const body = readInput(z.object({ csv: z.string(), apply: z.boolean().default(false) }), req.body);
    let rows;
    try { rows = parseSeedCsv(body.csv); } catch (e) { reply.code(400); return { error: errorText(e) }; }
    const plan = body.apply ? D.applyImport(db, rows) : D.planImport(db, rows);
    return { applied: body.apply, ...plan, summary: { added: plan.added.length, changed: plan.changed.length, unchanged: plan.unchanged } };
  });
  app.get("/api/seeds/export.csv", async (_req, reply) => {
    reply.header("content-type", "text/csv").header("content-disposition", 'attachment; filename="seed-inventory.csv"');
    return seedsToCsv(D.listSeedRows(db));
  });
  app.get("/api/export.json", async () => ({ seeds: D.listSeedRows(db), ...view(), gardens: allGardens(db), shapeLibrary: listLibrary(db), shapeClasses: listClasses(db), plantings: allPlantings(db), companions: listCompanions(db) }));

  // ---- Companion pairs ----
  const pair = <T>(reply: { code(n: number): unknown }, fn: () => T) => {
    try { return fn(); } catch (e) { reply.code(e instanceof UnknownCompanion ? 404 : 400); return { error: e instanceof Error ? e.message : String(e) }; }
  };
  app.get("/api/companions", async () => listCompanions(db));
  app.post("/api/companions", async (req, reply) => pair(reply, () => addCompanion(db, req.body)));
  app.put<{ Params: { id: string } }>("/api/companions/:id", async (req, reply) => pair(reply, () => saveCompanion(db, Number(req.params.id), req.body)));
  app.post<{ Params: { id: string } }>("/api/companions/:id/review", async (req, reply) => pair(reply, () => reviewCompanion(db, Number(req.params.id))));
  app.delete<{ Params: { id: string } }>("/api/companions/:id", async (req) => { deleteCompanion(db, Number(req.params.id)); return { ok: true }; });
  app.post("/api/companions/suggest", async (_req, reply) => {
    try { return await suggestCompanions(db, complete ?? (() => { const r = resolveLlm(db); return makeComplete(r.cfg, r.env); })()); }
    catch (e) { reply.code(502); return { error: String(e instanceof Error ? e.message : e) }; }
  });

  app.get("/api/crops", async () => view().crops);
  app.get("/api/varieties", async () => view().varieties);
  app.put<{ Params: { id: string } }>("/api/crops/:id", async (req) => {
    const c = readInput(CropProfile, { ...(req.body as object), id: req.params.id, source: "user" });
    webLinks(c, D.listCrops(db).find((x) => x.id === c.id));
    D.saveCrop(db, c); return c;
  });
  app.put<{ Params: { id: string } }>("/api/varieties/:id", async (req) => {
    const v = readInput(VarietyProfile, { ...(req.body as object), id: req.params.id, source: "user" });
    webLinks(v, D.listVarieties(db).find((x) => x.id === v.id));
    D.saveVariety(db, v); return v;
  });
  app.post<{ Params: { id: string } }>("/api/crops/:id/review", async (req, reply) => {
    const c = D.listCrops(db).find((x) => x.id === req.params.id);
    if (!c) { reply.code(404); return { error: "not found" }; }
    D.saveCrop(db, { ...c, reviewed: true }); return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/varieties/:id/review", async (req, reply) => {
    const v = D.listVarieties(db).find((x) => x.id === req.params.id);
    if (!v) { reply.code(404); return { error: "not found" }; }
    D.saveVariety(db, { ...v, reviewed: true }); return { ok: true };
  });
  // Restore curated defaults (clears edit flags, reloads bundled JSON).
  app.post("/api/curated/reset", async () => {
    db.exec("UPDATE crops SET user_edited = 0; UPDATE varieties SET user_edited = 0;");
    D.loadCurated(db); return { ok: true };
  });

  // Read photos of a seed packet (front, back) with a vision model and add the seed + what the packet says about the variety.
  const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
  app.post("/api/packets/ingest", { bodyLimit: 40 * 1024 * 1024 }, async (req, reply) => {
    const body = z.object({
      images: z.array(z.object({ name: z.string().max(200).optional(), mediaType: z.enum(IMAGE_TYPES), data: z.string().min(16) })).min(1).max(3),
      dryRun: z.boolean().default(false),
    }).safeParse(req.body);
    if (!body.success) { reply.code(400); return { error: `Send 1–3 images as {mediaType, data(base64)}: ${body.error.issues[0]?.message ?? "invalid body"}` }; }
    if (body.data.images.some((i) => i.data.length * 0.75 > MAX_IMAGE_BYTES)) { reply.code(413); return { error: "An image is larger than 8 MB; resize it first." }; }
    try {
      const resolved = () => resolveLlm(db);
      const v = vision ?? (() => { const r = resolved(); return makeVision(r.cfg, r.env); })();
      const c = complete ?? (() => { const r = resolved(); return makeComplete(r.cfg, r.env); })();
      const read = await readPacket(v, body.data.images.map((i) => ({ mediaType: i.mediaType, data: i.data })), knownNames(db));
      return await applyPacket(db, read, { dryRun: body.data.dryRun, complete: c, files: body.data.images.map((i) => i.name).filter((n): n is string => !!n) });
    } catch (e) { reply.code(502); return { error: errorText(e) }; }
  });

  /**
   * Fills one gap in every crop profile that has it, by asking the model. `missing` is checked again when the answer
   * arrives, so something the user filled in meanwhile is left alone.
   */
  async function fillCrops<T>(reply: { code(n: number): unknown }, none: string, missing: (c: CropProfile) => boolean,
    ask: (complete: Complete, c: CropProfile) => Promise<T>, patch: (v: T) => Partial<CropProfile>) {
    const todo = D.listCrops(db).filter(missing);
    if (!todo.length) return { filled: [] as { id: string; value: T }[], failed: [], message: none };
    const filled: { id: string; value: T }[] = [], failed: { id: string; error: string }[] = [];
    let complete_: Complete;
    try { complete_ = complete ?? (() => { const r = resolveLlm(db); return makeComplete(r.cfg, r.env); })(); } catch (e) { reply.code(502); return { error: String(e instanceof Error ? e.message : e) }; }
    for (const c of todo) {
      try {
        const value = await ask(complete_, c);
        const now = D.listCrops(db).find((x) => x.id === c.id);
        if (!now || !missing(now)) continue;
        const edited = (db.prepare("SELECT user_edited AS e FROM crops WHERE id = ?").get(c.id) as { e: number }).e === 1;
        D.saveCrop(db, { ...now, ...patch(value) }, edited);
        filled.push({ id: c.id, value });
      } catch (e) {
        failed.push({ id: c.id, error: String(e instanceof Error ? e.message : e) });
        if (/API key|ANTHROPIC|didn't answer within/i.test(String(e))) break; // no point trying the rest
      }
    }
    if (!filled.length && failed.length) reply.code(502);
    return { filled, failed };
  }

  // Fill harvest length for any crop profile that has none (e.g. ones you created or that were enriched earlier).
  app.post("/api/harvest/fill", async (_req, reply) => {
    const r = await fillCrops(reply, "Every plant already has a harvest length.", (c) => !c.harvestDays,
      (m, c) => lookupHarvestDays(m, c.name, c.latin), (harvestDays) => ({ harvestDays, harvestSource: "llm" as const }));
    return "error" in r ? r : { ...r, filled: r.filled.map((f) => ({ id: f.id, harvestDays: f.value })) };
  });

  // The same for watering needs. A need the user cleared (null) counts as their answer and isn't refilled.
  app.post("/api/water/fill", async (_req, reply) => fillCrops(reply, "Every plant already has a watering need, or you cleared it.",
    (c) => c.water === undefined, (m, c) => lookupWater(m, c.name, c.latin), (water) => ({ water })));

  // LLM fill-in for a seed with no crop/variety profile. Saved unreviewed.
  app.post("/api/enrich", async (req, reply) => {
    const { seedId } = readInput(z.object({ seedId: z.number() }), req.body);
    const s = D.getSeedRow(db, seedId);
    if (!s) { reply.code(404); return { error: "seed not found" }; }
    try {
      const { crop, variety } = await enrich(complete ?? (() => { const r = resolveLlm(db); return makeComplete(r.cfg, r.env); })(), s.plant, s.variety, s.plantType, s.supplier);
      const existing = D.listCrops(db).find((c) => c.id === crop.id);
      if (!existing) D.saveCrop(db, crop, false);
      if (variety) D.saveVariety(db, variety, false);
      return { crop: existing ?? crop, variety, createdCrop: !existing };
    } catch (e) { reply.code(502); return { error: String(e instanceof Error ? e.message : e) }; }
  });

  const loc = weather?.location ?? loadLocation();
  const configured = { ...loc }, savedLoc = getSavedLocation(db);
  if (savedLoc) moveTo(loc, savedLoc);
  const tent = tentSvc ?? createTentService(db);
  const station = stationSvc ?? createStationService(db, loc, { onReport: (v) => tent.ingestEcowitt(v) });
  app.decorate("station", station);
  app.decorate("tent", tent);
  const wx = weather ?? createWeatherService(db, loc, undefined, undefined, () => effectiveFrost(db, loc).override, () => observedDays(db), () => measuredSoil(db, Date.now()), () => stationLight(db),
    (since) => stationHourlyAir(db, since), () => getPlantOutRule(db));
  const irrigation = irrigationSvc ?? createIrrigationService(db, { get timezone() { return loc.timezone; }, forecast: () => wx.forecast() });
  app.decorate("irrigation", irrigation);
  const gateway = gatewaySvc ?? createGatewayMonitor(db);
  app.decorate("gateway", gateway);
  const homekit = homekitSvc ?? createHomeKit(db, { tent, gateway: () => gateway.snapshot() });
  app.decorate("homekit", homekit);
  const guard = <T>(fn: () => Promise<T>) => async (_req: unknown, reply: { code(n: number): unknown }) => {
    try { return await fn(); } catch (e) { reply.code(502); return { error: String(e instanceof Error ? e.message : e) }; }
  };
  // Planting windows for every seed, from the refined weather outlook + frost statistics.
  app.get("/api/plan", guard(async () => {
    const ctx = await wx.planContext();
    const { crops, varieties } = view();
    const cache = new Map<string, ReturnType<typeof planProfile>>();
    const startable: NewsEntry[] = [];
    const seeds = D.listSeedRows(db).map((s) => {
      const m = matchSeed(s, crops, varieties);
      const crop = crops.find((c) => c.id === m.cropId);
      if (!crop) return { seedId: s.id, plant: s.plant, variety: s.variety, cropId: null, windows: [], next: [], needsData: true, reviewed: false };
      const profile = resolveProfile(crop, varieties.find((v) => v.id === m.varietyId));
      const key = `${m.cropId}|${m.varietyId}`;
      if (!cache.has(key)) cache.set(key, planProfile(profile, ctx));
      const windows = cache.get(key)!;
      startable.push({ seedId: s.id, plant: s.plant, variety: s.variety, profile, windows, empty: s.remainingQuantity === 0 });
      return { seedId: s.id, plant: s.plant, variety: s.variety, cropId: m.cropId, windows, next: nextActions(windows), needsData: false, reviewed: profile.reviewed, bedTime: bedTime(profile, windows, ctx) };
    });
    const { current, soilMeasured } = await wx.weatherView();
    const news = startNews(startable, ctx, { ...current, soilMeasured });
    const year = +ctx.today.slice(0, 4);
    const slots = [year, year + 1].map((y) => slotBounds(ctx, y)).filter((b) => !!b);
    return { today: ctx.today, location: wx.location, frost: ctx.frost, slots, seeds, news, garden: gardenPlan(db, ctx.today), pests: pestPlan(db, ctx.today, await wx.maggotSpring(ctx.today)) };
  }));
  // Plant-by dates for one profile, so the profile page can show them (including unsaved edits).
  app.post("/api/plantby", async (req, reply) => {
    const p = ProfileFields.safeParse(req.body);
    if (!p.success) { reply.code(400); return { error: p.error.issues[0]?.message ?? "invalid profile" }; }
    try { return plantByDates(planProfile({ ...p.data, cropId: "", source: "user", reviewed: false }, await wx.planContext())); }
    catch (e) { reply.code(502); return { error: String(e instanceof Error ? e.message : e) }; }
  });
  // Plant-by dates for many profiles at once (the bulk table), keyed as sent; one bad profile doesn't stop the rest.
  app.post("/api/plantby/batch", async (req, reply) => {
    const body = z.record(z.string(), z.unknown()).safeParse(req.body);
    if (!body.success || Object.keys(body.data).length > 1000) { reply.code(400); return { error: "Send an object of profiles, keyed by id." }; }
    let ctx: Awaited<ReturnType<typeof wx.planContext>>;
    try { ctx = await wx.planContext(); } catch (e) { reply.code(502); return { error: String(e instanceof Error ? e.message : e) }; }
    const out: Record<string, PlantBy[] | { error: string }> = {};
    for (const [id, raw] of Object.entries(body.data)) {
      const p = ProfileFields.safeParse(raw);
      if (!p.success) { out[id] = { error: p.error.issues[0]?.message ?? "invalid profile" }; continue; }
      try { out[id] = plantByDates(planProfile({ ...p.data, cropId: "", source: "user", reviewed: false }, ctx)); }
      catch (e) { out[id] = { error: String(e instanceof Error ? e.message : e) }; }
    }
    return out;
  });
  // All the windows for one profile, for dating a planting on the garden map.
  app.post("/api/windows", async (req, reply) => {
    const p = ProfileFields.safeParse(req.body);
    if (!p.success) { reply.code(400); return { error: p.error.issues[0]?.message ?? "invalid profile" }; }
    try { const ctx = await wx.planContext(); return { today: ctx.today, windows: planProfile({ ...p.data, cropId: "", source: "user", reviewed: false }, ctx) }; }
    catch (e) { reply.code(502); return { error: String(e instanceof Error ? e.message : e) }; }
  });
  // ---- Settings (saved in SQLite; take precedence over config.json) ----
  const settingsView = async () => {
    const f = effectiveFrost(db, loc);
    const raw = await wx.rawFrost().catch(() => null);
    return {
      location: { name: loc.name, zip: loc.zip, lat: loc.lat, lon: loc.lon, timezone: loc.timezone }, locationSource: getSavedLocation(db) ? "settings" : "config",
      frost: {
        override: f.override, source: f.source,
        history: raw && { light: { lastSpring: raw.light.lastSpring.p50, firstFall: raw.light.firstFall.p50 }, hard: { lastSpring: raw.hard.lastSpring.p50, firstFall: raw.hard.firstFall.p50 } },
      },
      plantOut: getPlantOutRule(db),
      llm: llmView(db),
      station: station.settingsView(),
      tent: tent.settingsView(latestFields(db)),
      homekit: homekit.settingsView(),
    };
  };
  app.get("/api/settings", async (_req, reply) => { try { return await settingsView(); } catch (e) { reply.code(500); return { error: String(e instanceof Error ? e.message : e) }; } });
  app.put("/api/settings/location", async (req, reply) => { try { moveTo(loc, saveLocation(db, req.body)); return await settingsView(); } catch (e) { return bad(reply, e); } });
  app.delete("/api/settings/location", async () => { deleteSetting(db, "location"); moveTo(loc, configured); return settingsView(); });
  app.get<{ Querystring: { q?: string } }>("/api/location/search", async (req, reply) => {
    const q = String(req.query.q ?? "").trim();
    if (q.length < 2 || q.length > 80) return bad(reply, "Type a town or postal code (2 to 80 characters)");
    try { return await wx.places(q); } catch (e) { reply.code(502); return { error: String(e instanceof Error ? e.message : e) }; }
  });
  app.put("/api/settings/frost", async (req, reply) => { try { saveFrost(db, req.body); return await settingsView(); } catch (e) { return bad(reply, e); } });
  app.put("/api/settings/plant-out", async (req, reply) => { try { savePlantOutRule(db, (req.body ?? {}) as Record<string, unknown>); return await settingsView(); } catch (e) { return bad(reply, e); } });
  app.delete("/api/settings/frost", async () => { deleteSetting(db, "frostOverride"); return settingsView(); });
  app.put("/api/settings/llm", async (req, reply) => {
    try { const r = saveLlm(db, (req.body ?? {}) as Record<string, unknown>); return { ...(await settingsView()), keyDropped: r.keyDropped }; } catch (e) { return bad(reply, e); }
  });
  app.delete("/api/settings/llm", async () => { resetLlm(db); return settingsView(); });
  app.post("/api/settings/llm/test", async (_req, reply) => {
    try {
      const r = resolveLlm(db);
      const text = await (complete ?? makeComplete(r.cfg, r.env))("Reply with exactly the single word: ok");
      return { ok: true, reply: text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim().slice(0, 80) };
    } catch (e) { reply.code(200); return { ok: false, error: String(e instanceof Error ? e.message : e) }; }
  });
  app.put("/api/settings/station", async (req, reply) => {
    try { saveStationConfig(db, (req.body ?? {}) as Record<string, unknown>); await station.apply(); return await settingsView(); } catch (e) { return bad(reply, e); }
  });
  app.post("/api/settings/station/pair", async (req, reply) => {
    try {
      const k = ((req.body ?? {}) as { passkey?: unknown }).passkey;
      if (typeof k === "string" && k.trim()) pairStation(db, k.trim()); else station.pairDetected();
      return await settingsView();
    } catch (e) { return bad(reply, e); }
  });
  app.delete("/api/settings/station/pair", async () => { unpairStation(db); return settingsView(); });

  // ---- Grow tent ----
  app.get("/api/tent", async () => tent.status());
  app.get<{ Querystring: { range?: string } }>("/api/tent/vpd", async (req) => tent.vpdHistory(req.query.range));
  const PushBody = z.object({ tempF: z.number().optional(), humidity: z.number().optional(), light: z.number().optional(), lightOn: z.boolean().optional() });
  app.post("/api/tent/readings", async (req, reply) => {
    const b = PushBody.safeParse(req.body);
    if (!b.success) { reply.code(400); return { error: "Send JSON like {\"tempF\": 68, \"humidity\": 55, \"lightOn\": true}" }; }
    try { const r = await tent.ingestPush(b.data); return { ok: true, alerts: r.events.length, notifyErrors: r.errors }; } catch (e) { return bad(reply, e); }
  });
  app.put("/api/settings/tent", async (req, reply) => {
    try {
      const { notify, ...cfg } = (req.body ?? {}) as Record<string, unknown>;
      saveTentConfig(db, cfg);
      let ntfyTopicDropped = false;
      if (notify && typeof notify === "object") {
        const had = !!getNotify(db).ntfyTopic, saved = saveNotify(db, notify as Record<string, unknown>);
        ntfyTopicDropped = had && !saved.ntfyTopic && (notify as { clear?: unknown }).clear !== true;
      }
      return { ...(await settingsView()), ntfyTopicDropped };
    } catch (e) { return bad(reply, e); }
  });
  app.post("/api/settings/tent/test", async (_req, reply) => { try { await tent.sendTest(); return { ok: true }; } catch (e) { reply.code(200); return { ok: false, error: String(e instanceof Error ? e.message : e) }; } });

  // ---- HomeKit bridge (read-only sensors for Apple's Home app) ----
  app.put("/api/settings/homekit", async (req, reply) => {
    try { saveHomeKitConfig(db, (req.body ?? {}) as Record<string, unknown>); await homekit.apply(); return await settingsView(); } catch (e) { return bad(reply, e); }
  });
  app.post("/api/settings/homekit/reset", async (_req, reply) => { try { await homekit.reset(); return await settingsView(); } catch (e) { return bad(reply, e); } });

  // ---- Gateway monitor (view-only) ----
  app.get("/api/gateway", async () => gateway.snapshot());
  app.put("/api/settings/gateway", async (req, reply) => { try { return await gateway.save((req.body ?? {}) as Record<string, unknown>); } catch (e) { return bad(reply, e); } });
  app.put<{ Params: { key: string } }>("/api/gateway/sensors/:key", async (req, reply) => {
    try {
      const name = (req.body as { name?: unknown } | null)?.name;
      if (typeof name !== "string") throw new Error('Send {"name": "…"} (blank to remove it).');
      return gateway.rename(req.params.key, name);
    } catch (e) { return bad(reply, e); }
  });
  app.delete<{ Params: { key: string } }>("/api/gateway/sensors/:key", async (req, reply) => { try { return gateway.forget(req.params.key); } catch (e) { return bad(reply, e); } });

  // ---- Frost tonight, for what's in the ground ----
  const frost = createFrostWatch(db, { get timezone() { return loc.timezone; }, forecast: () => wx.forecast() });
  app.decorate("frost", frost);
  app.post("/api/pests/marks", async (req, reply) => { try { return markPest(db, req.body); } catch (e) { return bad(reply, e); } });
  app.get("/api/frost", async () => frost.tonight());
  app.get("/api/frost/alerts", async () => frost.settings());
  app.put("/api/frost/alerts", async (req, reply) => { try { return frost.save((req.body ?? {}) as { alerts?: unknown }); } catch (e) { return bad(reply, e); } });

  // ---- Yard overview and beds ----
  app.get("/api/yard", async () => {
    // The beds must not wait on, or fail with, the weather service.
    const soon = <T>(work: () => Promise<T>) => Promise.race([Promise.resolve().then(work), new Promise<null>((done) => { setTimeout(() => done(null), 12_000).unref(); })]).catch(() => null);
    const [forecast, evaporation] = await Promise.all([soon(() => wx.forecast()), soon(async () => wx.evaporation((await wx.forecast()).today))]);
    return yardView(db, loc, { station: station.liveView(), forecast, evaporation, irrigation: irrigation.bedMinutes(), gateway: gateway.snapshot(), now: Date.now() });
  });
  app.get("/api/beds", async () => bedsView(db));
  app.post("/api/beds", async (req, reply) => { try { saveBed(db, null, (req.body ?? {}) as Record<string, unknown>); return bedsView(db); } catch (e) { return bad(reply, e); } });
  app.put<{ Params: { id: string } }>("/api/beds/:id", async (req, reply) => { try { saveBed(db, req.params.id, (req.body ?? {}) as Record<string, unknown>); return bedsView(db); } catch (e) { return bad(reply, e); } });
  app.delete<{ Params: { id: string } }>("/api/beds/:id", async (req) => { deleteBed(db, req.params.id); return bedsView(db); });

  // ---- Garden canvases ----
  const garden = <T>(reply: { code(n: number): unknown }, fn: () => T) => {
    try { return fn(); }
    catch (e) { reply.code(e instanceof StaleGarden || e instanceof StalePlanting ? 409 : e instanceof UnknownGarden || e instanceof UnknownPlanting || e instanceof UnknownLibraryItem || e instanceof UnknownClass ? 404 : 400); return { error: e instanceof Error ? e.message : String(e) }; }
  };
  app.get("/api/gardens", async () => listGardens(db));
  app.post("/api/gardens", async (req, reply) => garden(reply, () => { const g = createGarden(db, req.body); reply.code(201); return g; }));
  app.post<{ Params: { id: string } }>("/api/gardens/:id/duplicate", async (req, reply) => garden(reply, () => { const g = duplicateGarden(db, Number(req.params.id), req.body); reply.code(201); return g; }));
  app.get<{ Params: { id: string } }>("/api/gardens/:id", async (req, reply) => garden(reply, () => getGarden(db, Number(req.params.id))));
  app.put<{ Params: { id: string } }>("/api/gardens/:id", async (req, reply) => garden(reply, () => saveGarden(db, Number(req.params.id), req.body)));
  app.delete<{ Params: { id: string } }>("/api/gardens/:id", async (req) => { deleteGarden(db, Number(req.params.id)); deleteGardenPlantings(db, Number(req.params.id)); return listGardens(db); });
  app.get("/api/library", async () => listLibrary(db));
  app.post("/api/library", async (req, reply) => garden(reply, () => { const l = addToLibrary(db, req.body); reply.code(201); return l; }));
  app.delete<{ Params: { id: string } }>("/api/library/:id", async (req) => deleteFromLibrary(db, Number(req.params.id)));
  app.put<{ Params: { id: string } }>("/api/library/:id", async (req, reply) => garden(reply, () => saveLibraryItem(db, Number(req.params.id), req.body)));
  app.get("/api/shape-classes", async () => listClasses(db));
  app.post("/api/shape-classes", async (req, reply) => garden(reply, () => { const l = addClass(db, req.body); reply.code(201); return l; }));
  app.put<{ Params: { id: string } }>("/api/shape-classes/:id", async (req, reply) => garden(reply, () => saveClass(db, req.params.id, req.body)));
  app.delete<{ Params: { id: string } }>("/api/shape-classes/:id", async (req) => deleteClass(db, req.params.id));
  app.get<{ Params: { id: string } }>("/api/gardens/:id/plantings", async (req) => listPlantings(db, Number(req.params.id)));
  app.post<{ Params: { id: string } }>("/api/gardens/:id/plantings", async (req, reply) => garden(reply, () => { const p = createPlanting(db, Number(req.params.id), req.body); reply.code(201); return p; }));
  app.put<{ Params: { id: string } }>("/api/plantings/:id", async (req, reply) => garden(reply, () => savePlanting(db, Number(req.params.id), req.body)));
  app.delete<{ Params: { id: string } }>("/api/plantings/:id", async (req) => { deletePlanting(db, Number(req.params.id)); return { ok: true }; });
  app.post<{ Params: { id: string } }>("/api/plantings/:id/harvests", async (req, reply) => garden(reply, () => addHarvest(db, Number(req.params.id), req.body)));
  app.post<{ Params: { id: string } }>("/api/plantings/:id/harvests/remove", async (req, reply) => garden(reply, () => removeHarvest(db, Number(req.params.id), req.body)));
  app.post<{ Params: { id: string } }>("/api/plantings/:id/advance", async (req, reply) => garden(reply, () => advancePlanting(db, Number(req.params.id), req.body)));

  // Live station readings + how the yard compares with the forecast model over the days both exist.
  app.decorate("saveSoilForecast", async () => saveSoilPredictions(db, await wx.soilPrediction()));
  app.get("/api/soil-accuracy", async () => soilAccuracy(db, localDate(Date.now(), loc.timezone)));
  app.get("/api/station", async () => {
    const live = station.liveView();
    let comparison: unknown = null;
    if (live.configured) {
      try {
        const model = new Map((await wx.forecast()).past.map((d) => [d.date, d]));
        const rows = live.days.filter((d) => d.complete && model.has(d.date)).map((d) => ({ date: d.date, station: { tmin: d.tmin!, tmax: d.tmax!, soil: d.soil }, model: { tmin: model.get(d.date)!.tmin, tmax: model.get(d.date)!.tmax, soil: model.get(d.date)!.soil } }));
        const avg = (f: (r: (typeof rows)[number]) => number | null) => { const v = rows.map(f).filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
        comparison = { days: rows.length, tmin: avg((r) => r.station.tmin - r.model.tmin), tmax: avg((r) => r.station.tmax - r.model.tmax), soil: avg((r) => (r.station.soil !== null && r.model.soil !== null ? r.station.soil - r.model.soil : null)), rows };
      } catch { /* weather offline: skip the comparison */ }
    }
    return { ...live, comparison };
  });
  // ---- Irrigation (soil-moisture advice and timed valve runs via the Ecowitt gateway) ----
  const ir = (fn: (req: { body: unknown; params: Record<string, string> }) => Promise<unknown> | unknown) =>
    async (req: { body: unknown; params: unknown }, reply: { code(n: number): unknown }) => {
      try { return await fn({ body: req.body, params: req.params as Record<string, string> }); } catch (e) { reply.code(400); return { error: String(e instanceof Error ? e.message : e) }; }
    };
  const bodyOf = (b: unknown) => (b ?? {}) as Record<string, unknown>;
  app.get("/api/irrigation", ir(() => irrigation.status()));
  app.put("/api/irrigation/gateway", ir(({ body }) => { const b = bodyOf(body); irrigation.saveGateway({ host: String(b.host ?? ""), user: typeof b.user === "string" ? b.user : undefined, password: typeof b.password === "string" ? b.password : undefined, clearPassword: b.clearPassword === true }); return irrigation.status(); }));
  const day = () => localDate(Date.now(), loc.timezone);
  app.get("/api/irrigation/suggestions", ir(() => zoneSuggestions(db, irrigation.config().zones, day())));
  app.post("/api/irrigation/zones/:id/apply-suggestion", ir(({ body, params }) => { irrigation.saveZone(applySuggestion(db, irrigation.config().zones, params.id, bodyOf(body), day())); return irrigation.status(); }));
  app.get("/api/irrigation/discover", ir(() => irrigation.discover()));
  app.put("/api/irrigation/zones/:id", ir(({ body, params }) => { irrigation.saveZone({ ...bodyOf(body), id: params.id }); return irrigation.status(); }));
  app.delete("/api/irrigation/zones/:id", ir(({ params }) => { irrigation.deleteZone(params.id); return irrigation.status(); }));
  app.put("/api/irrigation/mode", ir(({ body }) => { irrigation.setMode(bodyOf(body).mode as never); return irrigation.status(); }));
  app.put("/api/irrigation/paused", ir(({ body }) => { irrigation.setPaused(bodyOf(body).paused === true); return irrigation.status(); }));
  app.post("/api/irrigation/verify", ir(({ body }) => { const b = bodyOf(body); if (b.revoke === true) irrigation.revokeVerified(); else irrigation.confirmVerified(b.confirm === true); return irrigation.status(); }));
  app.post("/api/irrigation/zones/:id/water", ir(async ({ body, params }) => { const b = bodyOf(body); if (b.confirm !== true) throw new Error("Confirmation required to open the valve."); const r = await irrigation.water(params.id, Number(b.minutes)); return { ...r, status: await irrigation.status() }; }));
  app.post("/api/irrigation/zones/:id/stop", ir(async ({ params }) => { await irrigation.stop(params.id); return irrigation.status(); }));
  app.get("/api/location", async () => wx.location);
  app.get("/api/weather", guard(() => wx.weatherView()));
  app.get("/api/climate", guard(() => wx.climateView()));
  app.get("/api/weekly", guard(() => wx.weeklyView()));
  app.get("/api/chill", guard(() => wx.chillView()));
  app.get<{ Querystring: { days?: string } }>("/api/refined", async (req, reply) => {
    try { return await wx.refinedView(Number(req.query.days ?? 365)); } catch (e) { reply.code(502); return { error: String(e instanceof Error ? e.message : e) }; }
  });

  return app;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  if (process.argv.includes("--local")) process.env.SEEDPLAN_LOCAL = "1"; // npm run dev:server: no login on this computer
  const db = D.openDb();
  D.loadCurated(db);
  D.seedInventoryIfEmpty(db);
  const port = Number(process.env.PORT ?? 8787);
  const app = buildApp(db);
  app.listen({ port, host: "127.0.0.1" }).then(async () => {
    console.log(`seedplan server on http://127.0.0.1:${port}`);
    if (!isSetUp(db) && process.env.SEEDPLAN_LOCAL !== "1") console.warn("no password set: nobody can sign in until you run `npm run password`");
    await app.station.apply(); // opens the weather-station receiver only if enabled in Settings
    // Irrigation evaluation every 5 minutes (a no-op unless a gateway and zones are configured; automatic runs are opt-in and locked until verified)
    const timer = setInterval(() => void app.irrigation.tick().catch((e) => console.warn("irrigation tick:", e instanceof Error ? e.message : e)), 5 * 60_000);
    timer.unref();
    void app.irrigation.tick().catch(() => undefined); // also settles any run left open by a restart
    app.tent.start();          // checks the grow-tent alert rules every minute
    app.frost.start();         // looks at tonight's forecast every 15 minutes for plants in the ground
    app.gateway.start();       // reads the gateway every minute (a no-op until its address is set in Settings)
    // Save the day's soil forecast (checked hourly; only the first of each day is kept)
    const logSoil = () => void app.saveSoilForecast().catch((e) => console.warn("soil prediction log:", e instanceof Error ? e.message : e));
    setInterval(logSoil, 60 * 60_000).unref();
    logSoil();
    await app.homekit.apply(); // publishes the HomeKit bridge only if enabled in Settings
    const hk = app.homekit.settingsView();
    if (hk.running) console.log(`homekit bridge on port ${hk.port}`);
    else if (hk.error) console.warn(`homekit bridge: ${hk.error}`);
    const st = app.station.settingsView();
    if (st.listening) console.log(`weather station receiver on 0.0.0.0:${st.port}${st.endpoint.path}`);
    else if (st.error) console.warn(`weather station receiver: ${st.error}`);
  });
}
