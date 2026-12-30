import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./db";
import { isBlockedHost, isLoopbackHost, isPrivateHost } from "./hosts";

/**
 * Which model fills in missing plant profiles ("Enrich"). Set in config.json:
 *   "llm": { "provider": "anthropic", "model": "claude-sonnet-5-5" }
 *   "llm": { "provider": "openai-compatible", "baseUrl": "http://localhost:11434/v1", "model": "llama3.1", "apiKeyEnv": "HERMES_API_KEY" }
 * API keys are never stored in config.json; they are read from the environment variable named by `apiKeyEnv`.
 */
export type LlmConfig = {
  provider: "anthropic" | "openai-compatible";
  model: string;
  baseUrl?: string;
  /** Name of the environment variable holding the key. */
  apiKeyEnv: string;
};

export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

export function validateLlmBaseUrl(raw: string, source = "config.json"): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`${source}: llm.baseUrl must be a valid http(s) URL`); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`${source}: llm.baseUrl must use http:// or https://`);
  if (u.username || u.password) throw new Error(`${source}: llm.baseUrl must not include credentials`);
  if (u.search || u.hash) throw new Error(`${source}: llm.baseUrl must not include a query string or fragment`);
  if (isBlockedHost(u.hostname)) throw new Error(`${source}: llm.baseUrl points to a disallowed address`);
  if (u.protocol === "http:" && !isLoopbackHost(u.hostname) && !isPrivateHost(u.hostname)) throw new Error(`${source}: remote llm.baseUrl must use https://`);
  // Rebuilt rather than returned as typed: a bare trailing "?" or "#" parses as empty but would swallow the path added later.
  return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
}

export function parseLlmConfig(raw: unknown, source = "config.json"): LlmConfig {
  const c = (raw ?? {}) as Record<string, unknown>;
  const provider = (c.provider ?? "anthropic") as string;
  if (provider !== "anthropic" && provider !== "openai-compatible") throw new Error(`${source}: llm.provider must be "anthropic" or "openai-compatible"`);
  for (const k of ["model", "baseUrl", "apiKeyEnv"]) if (c[k] !== undefined && (typeof c[k] !== "string" || !(c[k] as string).trim())) throw new Error(`${source}: llm.${k} must be a non-empty string`);
  const known = ["provider", "model", "baseUrl", "apiKeyEnv"];
  const extra = Object.keys(c).find((k) => !known.includes(k));
  if (extra) throw new Error(`${source}: llm.${extra} is not recognised (allowed: ${known.join(", ")}). API keys go in .env, not config.json`);
  if (c.apiKeyEnv !== undefined && !ENV_NAME.test(c.apiKeyEnv as string)) throw new Error(`${source}: llm.apiKeyEnv must be an uppercase environment variable name`);
  if (provider === "openai-compatible") {
    if (!c.baseUrl) throw new Error(`${source}: llm.baseUrl is required for openai-compatible (e.g. "http://localhost:11434/v1")`);
    if (!c.model) throw new Error(`${source}: llm.model is required for openai-compatible`);
  }
  return {
    provider,
    model: (c.model as string | undefined) ?? DEFAULT_ANTHROPIC_MODEL,
    baseUrl: c.baseUrl ? validateLlmBaseUrl(String(c.baseUrl), source) : undefined,
    apiKeyEnv: (c.apiKeyEnv as string | undefined) ?? (provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY"),
  };
}

export function loadLlmConfig(file = path.resolve(DATA_DIR, "../../../config.json")): LlmConfig {
  const json = JSON.parse(fs.readFileSync(file, "utf8")) as { llm?: unknown };
  return parseLlmConfig(json.llm, file);
}

export type Complete = (prompt: string) => Promise<string>;
type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal; redirect?: "error" | "follow" | "manual" }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

/** Human-readable status for the UI/logs; never includes the key itself. */
export function llmStatus(cfg: LlmConfig, env: NodeJS.ProcessEnv = process.env) {
  const hasKey = !!env[cfg.apiKeyEnv];
  // Local OpenAI-compatible servers (Ollama, llama.cpp) usually need no key.
  const local = cfg.provider === "openai-compatible" && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(cfg.baseUrl ?? "");
  return { provider: cfg.provider, model: cfg.model, baseUrl: cfg.baseUrl, keyEnv: cfg.apiKeyEnv, configured: hasKey || local };
}

/** How long one reply may take. Generous, because a local model may first have to load into memory. */
const REPLY_MS = 180_000;
const noKey = (cfg: LlmConfig) => {
  const usual = cfg.provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
  return `No API key: save one under Settings → AI provider, or set ${usual} in .env.${cfg.apiKeyEnv === usual ? "" : ` (${cfg.apiKeyEnv} is read only if config.json names it for this provider.)`}`;
};
// Without these the SDK waits up to 10 minutes, three times over.
const anthropic = (apiKey?: string) => new Anthropic({ apiKey, timeout: REPLY_MS, maxRetries: 1 });

async function chat(cfg: LlmConfig, key: string | undefined, fetchFn: FetchFn, max_tokens: number, content: unknown, hint = ""): Promise<string> {
  try {
    const res = await fetchFn(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: cfg.model, temperature: 0, max_tokens, messages: [{ role: "user", content }] }),
      redirect: "error",
      signal: AbortSignal.timeout(REPLY_MS),
    });
    if (!res.ok) throw new Error(`${cfg.baseUrl} responded ${res.status}: ${(await res.text()).slice(0, 200)}${hint}`);
    const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = j.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new Error(`Unexpected response from ${cfg.baseUrl} (no choices[0].message.content)`);
    return text;
  } catch (e) {
    if ((e as Error).name === "TimeoutError") throw new Error(`${cfg.baseUrl} didn't answer within ${REPLY_MS / 60_000} minutes`);
    throw e;
  }
}

export function makeComplete(cfg: LlmConfig, env: NodeJS.ProcessEnv = process.env, fetchFn: FetchFn = (u, i) => fetch(u, i)): Complete {
  const key = env[cfg.apiKeyEnv];
  const st = llmStatus(cfg, env);
  return async (prompt) => {
    if (!st.configured) throw new Error(noKey(cfg));
    if (cfg.provider === "anthropic") {
      const msg = await anthropic(key).messages.create({ model: cfg.model, max_tokens: 2000, messages: [{ role: "user", content: prompt }] });
      return msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    }
    return chat(cfg, key, fetchFn, 2000, prompt);
  };
}

// ---------- vision (images in, text out) ----------
export type Image = { mediaType: string; /** base64, no data: prefix */ data: string };
export type Vision = (prompt: string, images: Image[]) => Promise<string>;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;

/** Same providers as makeComplete, but the prompt is accompanied by images. The model must support vision. */
export function makeVision(cfg: LlmConfig, env: NodeJS.ProcessEnv = process.env, fetchFn: FetchFn = (u, i) => fetch(u, i)): Vision {
  const key = env[cfg.apiKeyEnv];
  const st = llmStatus(cfg, env);
  return async (prompt, images) => {
    if (!st.configured) throw new Error(noKey(cfg));
    if (cfg.provider === "anthropic") {
      const msg = await anthropic(key).messages.create({
        model: cfg.model, max_tokens: 3000,
        messages: [{
          role: "user",
          content: [
            ...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mediaType as (typeof IMAGE_TYPES)[number], data: i.data } })),
            { type: "text" as const, text: prompt },
          ],
        }],
      });
      return msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    }
    return chat(cfg, key, fetchFn, 3000, [
      { type: "text", text: prompt },
      ...images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mediaType};base64,${i.data}` } })),
    ], ` (does model "${cfg.model}" accept images?)`);
  };
}
