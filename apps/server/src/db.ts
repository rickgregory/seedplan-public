import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CropProfile, VarietyProfile, WaterNeed, SeedInput, Seed, seedKey, parseSeedCsv, guessPlantType, PLANT_TYPES, DEFAULT_SHAPE_CLASSES } from "@seedplan/core";

// createRequire: vitest/vite mangles the `node:sqlite` specifier in static imports.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.resolve(here, "../data");

export function openDb(file = process.env.SEEDPLAN_DB || path.join(DATA_DIR, "seedplan.db")) {
  // Holds API keys and sessions, so other accounts on this computer mustn't read it. SQLite gives its -wal and -shm files the same mode.
  if (file !== ":memory:") try { fs.closeSync(fs.openSync(file, "a", 0o600)); } catch { /* SQLite reports what's wrong */ }
  const db = new DatabaseSync(file);
  // Shape classes start with a few defaults, once: ones deleted later stay deleted.
  const newClasses = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'shape_classes'").get();
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS crops (id TEXT PRIMARY KEY, json TEXT NOT NULL, user_edited INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS varieties (id TEXT PRIMARY KEY, json TEXT NOT NULL, user_edited INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, last_seen INTEGER NOT NULL, confirmed INTEGER NOT NULL, agent TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_passkeys (id TEXT PRIMARY KEY, name TEXT NOT NULL, rp_id TEXT NOT NULL, public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL, created INTEGER NOT NULL, last_used INTEGER);
    CREATE TABLE IF NOT EXISTS auth_tokens (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT UNIQUE NOT NULL, name TEXT NOT NULL, scope TEXT NOT NULL, created INTEGER NOT NULL, last_used INTEGER);
    CREATE TABLE IF NOT EXISTS station_readings (ts INTEGER PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS station_daily (
      date TEXT PRIMARY KEY, tmin REAL, tmax REAL, soil_sum REAL DEFAULT 0, soil_n INTEGER DEFAULT 0, soil_min REAL, soil_max REAL,
      moist_sum REAL DEFAULT 0, moist_n INTEGER DEFAULT 0, rain_in REAL, first_ts INTEGER, last_ts INTEGER, n INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS station_hourly (hour TEXT PRIMARY KEY, air_sum REAL DEFAULT 0, air_n INTEGER DEFAULT 0, soil_sum REAL DEFAULT 0, soil_n INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS station_light (date TEXT PRIMARY KEY, mj REAL NOT NULL, seconds REAL NOT NULL, last_ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS soil_predictions (made TEXT NOT NULL, target TEXT NOT NULL, lead INTEGER NOT NULL, model REAL NOT NULL, shown REAL NOT NULL, PRIMARY KEY (made, target));
    CREATE TABLE IF NOT EXISTS tent_readings (ts INTEGER PRIMARY KEY, temp REAL, hum REAL, light REAL, light_on INTEGER);
    CREATE TABLE IF NOT EXISTS tent_alerts (key TEXT PRIMARY KEY, active INTEGER NOT NULL DEFAULT 0, since INTEGER, last_notified INTEGER, detail TEXT, retry_after INTEGER);
    CREATE TABLE IF NOT EXISTS gateway_sensors (key TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, last_seen INTEGER, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS gateway_alerts (key TEXT PRIMARY KEY, bad_since INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 0, notified_at INTEGER, retry_after INTEGER);
    CREATE TABLE IF NOT EXISTS gardens (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, width_in REAL NOT NULL, height_in REAL NOT NULL,
      revision INTEGER NOT NULL, nodes TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shape_classes (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, fill TEXT NOT NULL, stroke TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS shape_library (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, nodes TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS plantings (id INTEGER PRIMARY KEY AUTOINCREMENT, garden_id INTEGER NOT NULL, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS companions (id INTEGER PRIMARY KEY AUTOINCREMENT, pair TEXT UNIQUE NOT NULL, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS seeds (
      id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL,
      plant TEXT NOT NULL, plant_type TEXT, variety TEXT, packet_type TEXT, supplier TEXT,
      remaining INTEGER, initial INTEGER, expiration TEXT, purchase TEXT, notes TEXT
    );
  `);
  migratePlantTypes(db);
  if (newClasses) {
    const add = db.prepare("INSERT OR IGNORE INTO shape_classes (id, name, kind, fill, stroke) VALUES (?, ?, ?, ?, ?)");
    for (const c of DEFAULT_SHAPE_CLASSES) add.run(c.id, c.name, c.kind, c.fill, c.stroke);
  }
  if (file !== ":memory:") {
    for (const p of [file, `${file}-wal`, `${file}-shm`]) {
      try { if (fs.existsSync(p)) fs.chmodSync(p, 0o600); } catch { /* ignore on filesystems without POSIX modes */ }
    }
  }
  return db;
}

/** Older rows hold a coarse type (vegetable/herb/…) or none; give them one of the garden groupings, guessed from the plant name. */
function migratePlantTypes(db: DatabaseSyncType) {
  const known = new Set<string>(PLANT_TYPES);
  const rows = db.prepare("SELECT id, plant, plant_type FROM seeds").all() as { id: number; plant: string; plant_type: string | null }[];
  const put = db.prepare("UPDATE seeds SET plant_type = ? WHERE id = ?");
  for (const r of rows) if (!known.has(r.plant_type ?? "")) put.run(guessPlantType(r.plant), r.id);
}
export type Db = DatabaseSyncType;

const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), "utf8")) as unknown[];

/**
 * Sourced cold-hardiness figures, added to whichever of these crops exist (including ones made in the app).
 * Only fills a profile that has no value at all, so a figure the user changed or cleared stays that way.
 */
function fillHardiness(db: Db) {
  const { source, crops } = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "hardiness.json"), "utf8")) as { source: string; crops: { id: string; hardyToF: number; hardyNote?: string }[] };
  const get = db.prepare("SELECT json FROM crops WHERE id = ?"), put = db.prepare("UPDATE crops SET json = ? WHERE id = ?");
  for (const { id, ...h } of crops) {
    const row = get.get(id) as { json: string } | undefined;
    if (!row) continue;
    const crop = JSON.parse(row.json) as Record<string, unknown>;
    if (crop.hardyToF === undefined) put.run(JSON.stringify({ ...crop, ...h, hardySource: source }), id);
  }
}

/**
 * Bundled watering needs (built-in crops, plus water.json for crops made in the app), added even when the user has
 * edited the profile. Only fills a profile that has no value at all, so a need the user changed or cleared stays that way.
 */
function fillWater(db: Db, curated: CropProfile[]) {
  const { crops: others } = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "water.json"), "utf8")) as { crops: { id: string; water: unknown }[] };
  const get = db.prepare("SELECT json FROM crops WHERE id = ?"), put = db.prepare("UPDATE crops SET json = ? WHERE id = ?");
  for (const { id, water } of [...curated, ...others.map((o) => ({ id: o.id, water: WaterNeed.parse(o.water) }))]) {
    const row = get.get(id) as { json: string } | undefined;
    if (!row || !water) continue;
    const crop = JSON.parse(row.json) as Record<string, unknown>;
    if (crop.water === undefined) put.run(JSON.stringify({ ...crop, water }), id);
  }
}

/** Load curated crops/varieties; never overwrites records the user has edited. */
export function loadCurated(db: Db) {
  const upCrop = db.prepare(`INSERT INTO crops (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json WHERE user_edited = 0`);
  const upVar = db.prepare(`INSERT INTO varieties (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json WHERE user_edited = 0`);
  const curated = readJson("crops.json").map((c) => CropProfile.parse(c));
  for (const p of curated) upCrop.run(p.id, JSON.stringify(p));
  for (const v of readJson("varieties.json")) { const p = VarietyProfile.parse(v); upVar.run(p.id, JSON.stringify(p)); }
  fillHardiness(db);
  fillWater(db, curated);
}

/** First run only: import the bundled inventory CSV if the seeds table is empty. */
export function seedInventoryIfEmpty(db: Db) {
  const n = (db.prepare("SELECT COUNT(*) AS n FROM seeds").get() as { n: number }).n;
  const f = path.join(DATA_DIR, "seed-inventory.csv");
  if (n === 0 && fs.existsSync(f)) applyImport(db, parseSeedCsv(fs.readFileSync(f, "utf8")));
}

export const listCrops = (db: Db): CropProfile[] =>
  (db.prepare("SELECT json FROM crops ORDER BY id").all() as { json: string }[]).map((r) => CropProfile.parse(JSON.parse(r.json)));
export const listVarieties = (db: Db): VarietyProfile[] =>
  (db.prepare("SELECT json FROM varieties ORDER BY id").all() as { json: string }[]).map((r) => VarietyProfile.parse(JSON.parse(r.json)));

export function saveCrop(db: Db, c: CropProfile, edited = true) {
  db.prepare(`INSERT INTO crops (id, json, user_edited) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, user_edited = excluded.user_edited`)
    .run(c.id, JSON.stringify(c), edited ? 1 : 0);
}
export function saveVariety(db: Db, v: VarietyProfile, edited = true) {
  db.prepare(`INSERT INTO varieties (id, json, user_edited) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, user_edited = excluded.user_edited`)
    .run(v.id, JSON.stringify(v), edited ? 1 : 0);
}

type SeedRow = { id: number; plant: string; plant_type: string; variety: string; packet_type: string; supplier: string; remaining: number | null; initial: number | null; expiration: string; purchase: string; notes: string };
const toSeedInput = (r: SeedRow): SeedInput => ({
  plant: r.plant, plantType: r.plant_type ?? "", variety: r.variety ?? "", packetType: r.packet_type ?? "Seed", supplier: r.supplier ?? "",
  remainingQuantity: r.remaining, initialQuantity: r.initial, expirationDate: r.expiration ?? "", purchaseDate: r.purchase ?? "", notes: r.notes ?? "",
});
export const listSeedRows = (db: Db): (SeedInput & { id: number })[] =>
  (db.prepare("SELECT * FROM seeds ORDER BY plant, variety, supplier").all() as SeedRow[]).map((r) => ({ id: r.id, ...toSeedInput(r) }));
export const getSeedRow = (db: Db, id: number) => {
  const r = db.prepare("SELECT * FROM seeds WHERE id = ?").get(id) as SeedRow | undefined;
  return r ? { id: r.id, ...toSeedInput(r) } : undefined;
};

export function insertSeed(db: Db, s: SeedInput): number {
  const r = db.prepare(`INSERT INTO seeds (key, plant, plant_type, variety, packet_type, supplier, remaining, initial, expiration, purchase, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(seedKey(s), s.plant, s.plantType, s.variety, s.packetType, s.supplier, s.remainingQuantity, s.initialQuantity, s.expirationDate, s.purchaseDate, s.notes);
  return Number(r.lastInsertRowid);
}
export function updateSeed(db: Db, id: number, s: SeedInput) {
  db.prepare(`UPDATE seeds SET key=?, plant=?, plant_type=?, variety=?, packet_type=?, supplier=?, remaining=?, initial=?, expiration=?, purchase=?, notes=? WHERE id=?`)
    .run(seedKey(s), s.plant, s.plantType, s.variety, s.packetType, s.supplier, s.remainingQuantity, s.initialQuantity, s.expirationDate, s.purchaseDate, s.notes, id);
}
export const deleteSeed = (db: Db, id: number) => db.prepare("DELETE FROM seeds WHERE id = ?").run(id);

export type ImportPlan = {
  added: SeedInput[];
  changed: { id: number; before: SeedInput; after: SeedInput; fields: string[] }[];
  unchanged: number;
};

/** Additive & idempotent: match on Plant+Variety+Supplier; never deletes. Blank CSV cells don't overwrite existing values. */
export function planImport(db: Db, incoming: SeedInput[]): ImportPlan {
  const existing = new Map(listSeedRows(db).map((s) => [seedKey(s), s]));
  const plan: ImportPlan = { added: [], changed: [], unchanged: 0 };
  const seen = new Set<string>();
  for (const s of incoming) {
    const k = seedKey(s);
    if (seen.has(k)) continue; // duplicate row within the file
    seen.add(k);
    const cur = existing.get(k);
    if (!cur) { plan.added.push(s); continue; }
    const fields: string[] = [];
    const after: SeedInput = { ...cur };
    for (const f of ["plantType", "packetType", "remainingQuantity", "initialQuantity", "expirationDate", "purchaseDate"] as const) {
      const nv = s[f];
      if (nv === "" || nv === null || nv === undefined) continue;
      if (nv !== cur[f]) { (after as Record<string, unknown>)[f] = nv; fields.push(f); }
    }
    if (fields.length) plan.changed.push({ id: cur.id, before: toPlain(cur), after: toPlain(after), fields });
    else plan.unchanged++;
  }
  return plan;
}
const toPlain = (s: SeedInput & { id?: number }): SeedInput => { const { id: _id, ...rest } = s as SeedInput & { id?: number }; void _id; return rest; };

export function applyImport(db: Db, incoming: SeedInput[]): ImportPlan {
  const plan = planImport(db, incoming);
  db.exec("BEGIN");
  try {
    for (const s of plan.added) insertSeed(db, s);
    for (const c of plan.changed) updateSeed(db, c.id, c.after);
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return plan;
}

export type { Seed };
