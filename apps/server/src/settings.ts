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
  let fromConfig: unknown;
  let configCfg: LlmConfig | undefined;
  try {
    fromConfig = configLlm(configFile);
    if (fromConfig !== undefined) configCfg = parseLlmConfig(fromConfig, "config.json");
  } catch (e) {
    if (saved === undefined) throw e;
  }
  const cfg = parseLlmConfig(saved ?? fromConfig, saved !== undefined ? "saved settings" : "config.json");
  const key = getSetting<string>(db, "llmKey");
  // Settings may use the provider's own documented variable. Any other name has to come from config.json, so nobody can have
  // Seedplan send some unrelated secret in its environment to an address of their choosing.
  const envAllowed = saved === undefined
    || cfg.apiKeyEnv === (cfg.provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY")
    || (cfg.provider === "anthropic" && configCfg?.provider === "anthropic" && cfg.apiKeyEnv === configCfg.apiKeyEnv)
    || (configCfg !== undefined && cfg.provider === configCfg.provider && (cfg.baseUrl ?? "") === (configCfg.baseUrl ?? "") && cfg.apiKeyEnv === configCfg.apiKeyEnv);
  const envKey = envAllowed ? process.env[cfg.apiKeyEnv] : undefined;
  const env: NodeJS.ProcessEnv = key ? { [cfg.apiKeyEnv]: key } : envKey ? { [cfg.apiKeyEnv]: envKey } : {};
  return {
    cfg, env,
    source: saved !== undefined ? "settings" : fromConfig !== undefined ? "config" : "default",
    keySource: key ? "settings" : envKey ? "env" : null,
  };
}

/** What was saved or configured, before validation, for showing and replacing a provider that no longer passes it. */
function rawLlm(db: Db) {
  const saved = getSetting<unknown>(db, "llm");
  let raw = saved;
  if (saved === undefined) try { raw = configLlm(); } catch { /* an unreadable config.json has nothing to show */ }
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof c[k] === "string" ? (c[k] as string) : undefined);
  const provider: LlmConfig["provider"] = c.provider === "openai-compatible" ? "openai-compatible" : "anthropic";
  return { provider, model: str("model"), baseUrl: str("baseUrl"), apiKeyEnv: str("apiKeyEnv"), saved: saved !== undefined };
}
/** An address without any user name, password or query, which could hold a secret. */
const displayUrl = (raw?: string) => { try { const u = new URL(raw ?? ""); return `${u.protocol}//${u.host}${u.pathname}`; } catch { return undefined; } };

/**
 * The provider as Settings shows it; the key itself is never included. A provider that isn't valid (saved before an address
 * rule existed, say) is reported in `error` rather than thrown, so the Settings screen still opens and it can be replaced.
 */
export function llmView(db: Db) {
  try {
    const r = resolveLlm(db);
    return { ...llmStatus(r.cfg, r.env), source: r.source, keySource: r.keySource, error: null };
  } catch (e) {
    const c = rawLlm(db);
    return {
      provider: c.provider, model: c.model ?? "", baseUrl: displayUrl(c.baseUrl), keyEnv: c.apiKeyEnv ?? (c.provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY"),
      configured: false, source: c.saved ? ("settings" as const) : ("config" as const),
      keySource: getSetting<string>(db, "llmKey") ? ("settings" as const) : null,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Save provider settings. A saved key is dropped if the provider or endpoint changes without a new key,
 * so a key can never silently be sent somewhere the user didn't enter it for.
 */
export function saveLlm(db: Db, body: { provider?: unknown; model?: unknown; baseUrl?: unknown; apiKeyEnv?: unknown; apiKey?: unknown; clearKey?: unknown }) {
  // The provider being replaced may itself be invalid; its raw address then has to match exactly for the key to be kept.
  let before: Pick<LlmConfig, "provider" | "baseUrl">;
  try { before = resolveLlm(db).cfg; } catch { before = rawLlm(db); }
  const hadKey = !!getSetting<string>(db, "llmKey");
  const pick = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const provider = pick(body.provider) ?? before.provider;
  const cfg = parseLlmConfig({
    provider, model: pick(body.model), apiKeyEnv: pick(body.apiKeyEnv),
    ...(provider === "openai-compatible" ? { baseUrl: pick(body.baseUrl) } : {}),
  }, "settings");
  setSetting(db, "llm", { provider: cfg.provider, model: cfg.model, apiKeyEnv: cfg.apiKeyEnv, ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}) });
  const newKey = pick(body.apiKey);
  const moved = before.provider !== cfg.provider || (before.baseUrl ?? "") !== (cfg.baseUrl ?? "");
  if (newKey) setSetting(db, "llmKey", newKey);
  else if (body.clearKey === true || moved) deleteSetting(db, "llmKey");
  return { keyDropped: !newKey && moved && hadKey };
}
export function resetLlm(db: Db) { deleteSetting(db, "llm"); deleteSetting(db, "llmKey"); }
