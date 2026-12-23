import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, type Db } from "./db";
import { parseLlmConfig, llmStatus, type LlmConfig } from "./llm";
import { parseFrostOverride, parseLocation, type FrostOverrides, type Location } from "./weather";
import { DEFAULT_PLANT_OUT, type PlantOutRule } from "@seedplan/core";

/**
 * Settings saved from the Settings screen live in SQLite and take precedence over config.json
 * (which stays the committed default). Secrets are stored only here / in .env, never in config.json.
 */
export const getSetting = <T>(db: Db, key: string): T | undefined => {
  const r = db.prepare("SELECT json FROM settings WHERE key = ?").get(key) as { json: string } | undefined;
  return r ? (JSON.parse(r.json) as T) : undefined;
};
export const setSetting = (db: Db, key: string, value: unknown) => { db.prepare("INSERT OR REPLACE INTO settings (key, json) VALUES (?, ?)").run(key, JSON.stringify(value)); };
export const deleteSetting = (db: Db, key: string) => { db.prepare("DELETE FROM settings WHERE key = ?").run(key); };

// ---- tender plant-out ----
export const getPlantOutRule = (db: Db): PlantOutRule => ({ ...DEFAULT_PLANT_OUT, ...(getSetting<Partial<PlantOutRule>>(db, "plantOut") ?? {}) });
const PLANT_OUT_LIMITS: Record<keyof PlantOutRule, [number, number, string]> = {
  nightF: [32, 65, "Cold-night threshold must be 32–65°F"],
  coldHours: [1, 16, "Cold hours must be 1–16"],
  nightsAllowed: [0, 6, "Cold nights allowed must be 0–6"],
  floorF: [20, 50, "Hard-stop temperature must be 20–50°F"],
};
export function savePlantOutRule(db: Db, body: Record<string, unknown>): PlantOutRule {
  const next = getPlantOutRule(db);
  for (const k of Object.keys(PLANT_OUT_LIMITS) as (keyof PlantOutRule)[]) {
    if (body[k] === undefined) continue;
    const n = Number(body[k]), [lo, hi, msg] = PLANT_OUT_LIMITS[k];
    if (!Number.isFinite(n) || n < lo || n > hi || ((k === "coldHours" || k === "nightsAllowed") && !Number.isInteger(n))) throw new Error(msg);
    next[k] = n;
  }
  if (next.floorF >= next.nightF) throw new Error("The hard-stop temperature must be below the cold-night threshold");
  setSetting(db, "plantOut", next);
  return next;
}

// ---- location ----
export type SavedLocation = Omit<Location, "frostOverride">;
export const getSavedLocation = (db: Db) => getSetting<SavedLocation>(db, "location");
export function saveLocation(db: Db, raw: unknown): SavedLocation {
  const clean = parseLocation(raw);
  setSetting(db, "location", clean);
  return clean;
}
/** Changes a location in place, because the services all hold the same object. Frost dates have their own setting. */
export function moveTo(loc: Location, { name, zip, lat, lon, timezone }: SavedLocation) { Object.assign(loc, { name, zip, lat, lon, timezone }); }

// ---- frost ----
export function effectiveFrost(db: Db, loc: Location): { override: FrostOverrides; source: "settings" | "config" | "none" } {
  const saved = getSetting<FrostOverrides>(db, "frostOverride");
  if (saved !== undefined) return { override: saved, source: "settings" };
  if (loc.frostOverride) return { override: loc.frostOverride, source: "config" };
  return { override: {}, source: "none" };
}
export function saveFrost(db: Db, raw: unknown): FrostOverrides {
  const clean = parseFrostOverride(raw, "frost override");
  setSetting(db, "frostOverride", clean);
  return clean;
}

// ---- llm ----
const CONFIG = () => path.resolve(DATA_DIR, "../../../config.json");
const configLlm = (file = CONFIG()): unknown => (JSON.parse(fs.readFileSync(file, "utf8")) as { llm?: unknown }).llm;

export type ResolvedLlm = {
  cfg: LlmConfig;
  /** Environment used for key lookup: process.env plus the key saved in Settings (if any). */
  env: NodeJS.ProcessEnv;
  source: "settings" | "config" | "default";
  keySource: "settings" | "env" | null;
};

export function resolveLlm(db: Db, configFile?: string): ResolvedLlm {
  const saved = getSetting<unknown>(db, "llm");
  const fromConfig = saved === undefined ? configLlm(configFile) : undefined;
  const cfg = parseLlmConfig(saved ?? fromConfig, saved !== undefined ? "saved settings" : "config.json");
  const key = getSetting<string>(db, "llmKey");
  const env = key ? { ...process.env, [cfg.apiKeyEnv]: key } : process.env;
  return {
    cfg, env,
    source: saved !== undefined ? "settings" : fromConfig !== undefined ? "config" : "default",
    keySource: key ? "settings" : process.env[cfg.apiKeyEnv] ? "env" : null,
  };
}

export const publicLlm = (r: ResolvedLlm) => ({ ...llmStatus(r.cfg, r.env), source: r.source, keySource: r.keySource });

/**
 * Save provider settings. A saved key is dropped if the provider or endpoint changes without a new key,
 * so a key can never silently be sent somewhere the user didn't enter it for.
 */
export function saveLlm(db: Db, body: { provider?: unknown; model?: unknown; baseUrl?: unknown; apiKeyEnv?: unknown; apiKey?: unknown; clearKey?: unknown }) {
  const before = resolveLlm(db);
  const pick = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const provider = pick(body.provider) ?? before.cfg.provider;
  const cfg = parseLlmConfig({
    provider, model: pick(body.model), apiKeyEnv: pick(body.apiKeyEnv),
    ...(provider === "openai-compatible" ? { baseUrl: pick(body.baseUrl) } : {}),
  }, "settings");
  setSetting(db, "llm", { provider: cfg.provider, model: cfg.model, apiKeyEnv: cfg.apiKeyEnv, ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}) });
  const newKey = pick(body.apiKey);
  const moved = before.cfg.provider !== cfg.provider || (before.cfg.baseUrl ?? "") !== (cfg.baseUrl ?? "");
  if (newKey) setSetting(db, "llmKey", newKey);
  else if (body.clearKey === true || moved) deleteSetting(db, "llmKey");
  return { keyDropped: !newKey && moved && before.keySource === "settings" };
}
export function resetLlm(db: Db) { deleteSetting(db, "llm"); deleteSetting(db, "llmKey"); }
