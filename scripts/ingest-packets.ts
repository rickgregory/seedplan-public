#!/usr/bin/env tsx
/**
 * Add seeds from photos of seed packets.
 *
 *   npm run packets -- <folder> [--api URL] [--dry-run] [--sort name|time]
 *
 * The folder holds images in pairs: packet FRONT, then packet BACK (then the next packet's front, back, …),
 * in filename order (or --sort time for file modification time). Each pair is sent to the Seedplan API, which
 * reads it with the vision model configured in Settings and adds the seed (and what the packet says about the
 * variety) to the database. Safe to re-run: seeds already in the inventory are left alone.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".heic": "heic", ".heif": "heic" };
const SEND_AS_IS_BYTES = 1.5 * 1024 * 1024; // smaller than this goes untouched; bigger is shrunk when a converter exists
const HARD_LIMIT_BYTES = 5 * 1024 * 1024;   // providers reject images over ~5 MB

export function listImages(folder: string, sort: "name" | "time" = "name"): string[] {
  const files = fs.readdirSync(folder)
    .filter((f) => !f.startsWith(".") && TYPES[path.extname(f).toLowerCase()]) // skips .DS_Store and macOS "._" resource forks
    .map((f) => path.join(folder, f));
  return sort === "time"
    ? files.sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs || a.localeCompare(b))
    : files.sort((a, b) => path.basename(a).localeCompare(path.basename(b), undefined, { numeric: true, sensitivity: "base" }));
}

export function pairUp(files: string[]): { pairs: [string, string][]; leftover?: string } {
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < files.length; i += 2) pairs.push([files[i], files[i + 1]]);
  return { pairs, leftover: files.length % 2 ? files[files.length - 1] : undefined };
}

async function hasSips() { try { await run("sips", ["--version"]); return true; } catch { return false; } }

/** Reads an image as base64, converting HEIC and shrinking big photos (macOS `sips`) so uploads stay small. */
export async function prepare(file: string): Promise<{ name: string; mediaType: string; data: string }> {
  const ext = path.extname(file).toLowerCase(), type = TYPES[ext], size = fs.statSync(file).size;
  const needsConvert = type === "heic" || size > SEND_AS_IS_BYTES;
  if (needsConvert && (await hasSips())) {
    const out = path.join(os.tmpdir(), `packet-${process.pid}-${Math.random().toString(36).slice(2)}.jpg`);
    await run("sips", ["-Z", "1800", "-s", "format", "jpeg", "-s", "formatOptions", "80", file, "--out", out]);
    try { return { name: path.basename(file), mediaType: "image/jpeg", data: fs.readFileSync(out).toString("base64") }; } finally { fs.rmSync(out, { force: true }); }
  }
  if (type === "heic") throw new Error(`${path.basename(file)} is HEIC and can't be converted here (sips not found). Export it as JPEG first.`);
  if (size > HARD_LIMIT_BYTES) throw new Error(`${path.basename(file)} is ${(size / 1048576).toFixed(1)} MB; shrink it below 5 MB (or run this on a Mac, which resizes automatically).`);
  return { name: path.basename(file), mediaType: type, data: fs.readFileSync(file).toString("base64") };
}

export type Result = {
  status: "added" | "exists" | "skipped" | "dry-run";
  seed?: { id?: number; plant: string; variety: string; supplier: string; expirationDate: string };
  createdCrop?: boolean; createdVariety?: boolean; filled: string[]; warnings: string[]; confidence: string;
};
export type Summary = { added: number; exists: number; skipped: number; dryRun: number; errors: number; unpaired?: string };

export async function ingestFolder(opts: {
  folder: string; api: string; dryRun?: boolean; sort?: "name" | "time"; token?: string; log?: (s: string) => void; fetchFn?: typeof fetch;
}): Promise<Summary> {
  const log = opts.log ?? console.log, fetchFn = opts.fetchFn ?? fetch;
  const files = listImages(opts.folder, opts.sort ?? "name");
  if (!files.length) throw new Error(`No images (.jpg .png .webp .gif .heic) found in ${opts.folder}`);
  const { pairs, leftover } = pairUp(files);
  const sum: Summary = { added: 0, exists: 0, skipped: 0, dryRun: 0, errors: 0, unpaired: leftover && path.basename(leftover) };
  log(`${files.length} images → ${pairs.length} packet(s)${opts.dryRun ? " (dry run: nothing will be saved)" : ""}, reading with ${opts.api}`);
  if (leftover) log(`! ${path.basename(leftover)} has no back image (odd number of images) and will be skipped.`);

  for (const [i, [front, back]] of pairs.entries()) {
    const label = `[${i + 1}/${pairs.length}] ${path.basename(front)} + ${path.basename(back)}`;
    try {
      const images = [await prepare(front), await prepare(back)];
      const res = await fetchFn(`${opts.api.replace(/\/+$/, "")}/api/packets/ingest`, {
        method: "POST", headers: { "content-type": "application/json", ...(opts.token && { authorization: `Bearer ${opts.token}` }) }, body: JSON.stringify({ images, dryRun: !!opts.dryRun }),
        signal: AbortSignal.timeout(240_000),
      });
      const body = (await res.json().catch(() => ({}))) as Result & { error?: string; message?: string };
      if (res.status === 401) throw new Error(opts.token ? "Seedplan didn't accept SEEDPLAN_TOKEN" : "This Seedplan needs an access token. Create one in Settings → Login that can add seed packets, and set SEEDPLAN_TOKEN to it");
      if (!res.ok) throw new Error(body.error ?? body.message ?? `HTTP ${res.status}`);
      const s = body.seed, name = s ? `${s.plant}${s.variety ? ` — ${s.variety}` : ""}${s.supplier ? ` (${s.supplier})` : ""}` : "?";
      const icon = { added: "✓ added", exists: "= already there", skipped: "✗ skipped", "dry-run": "• would add" }[body.status];
      log(`${label}\n   ${icon}: ${name}${s?.expirationDate ? ` · exp ${s.expirationDate}` : ""}${body.createdCrop ? " · new plant profile (AI, unreviewed)" : ""}${body.createdVariety ? " · new variety record" : ""}${body.status === "exists" && body.filled.length ? "" : body.filled.length ? ` · ${body.filled.join(", ")}` : ""}`);
      for (const w of body.warnings) log(`   ! ${w}`);
      if (body.status === "added") sum.added++; else if (body.status === "exists") sum.exists++; else if (body.status === "skipped") sum.skipped++; else sum.dryRun++;
    } catch (e) {
      sum.errors++;
      const msg = e instanceof Error ? e.message : String(e);
      log(`${label}\n   ✗ error: ${msg}`);
      if (/No API key|SEEDPLAN_TOKEN|access token|ECONNREFUSED|fetch failed/i.test(msg)) { log("   (stopping: fix this and re-run — already-added packets are skipped on re-run)"); break; }
    }
  }
  log(`\nDone: ${sum.added} added, ${sum.exists} already present, ${sum.skipped} skipped, ${sum.dryRun} previewed, ${sum.errors} error(s).${sum.added ? " New profile data is marked unreviewed." : ""}`);
  return sum;
}

function usage() {
  console.log(`Usage: npm run packets -- <folder> [options]

  <folder>          images in pairs: packet front, packet back, next front, next back, …
  --api URL         Seedplan API (default: $SEEDPLAN_API or http://localhost:8787)
  --dry-run         read the packets and show what would be added, without saving
  --sort name|time  pair by filename (default) or by file modification time

If Seedplan has a login, create an access token in Settings → Login and set SEEDPLAN_TOKEN to it.

If Seedplan runs on a server behind nginx, tunnel to its API (nginx's upload limit is too small for photos):
  ssh -N -L 8788:127.0.0.1:8787 you@your-server.local      # in another terminal
  npm run packets -- ~/Pictures/packets --api http://localhost:8788`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const args = process.argv.slice(2);
  const flag = (n: string) => { const i = args.indexOf(n); return i >= 0 ? (args.splice(i, 1), true) : false; };
  const value = (n: string) => { const i = args.indexOf(n); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
  if (flag("-h") || flag("--help") || !args.length) { usage(); process.exit(args.length ? 0 : 1); }
  const dryRun = flag("--dry-run"), api = value("--api") ?? process.env.SEEDPLAN_API ?? "http://localhost:8787";
  const sort = (value("--sort") ?? "name") as "name" | "time";
  const folder = args[0];
  if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) { console.error(`Not a folder: ${folder}`); process.exit(2); }
  if (sort !== "name" && sort !== "time") { console.error("--sort must be name or time"); process.exit(2); }
  ingestFolder({ folder, api, dryRun, sort, token: process.env.SEEDPLAN_TOKEN?.trim() || undefined }).then((s) => process.exit(s.errors ? 1 : 0), (e) => { console.error(String(e instanceof Error ? e.message : e)); process.exit(2); });
}
