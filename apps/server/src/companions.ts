import { CompanionInput, pairKey, type Companion, type CropProfile } from "@seedplan/core";
import { z } from "zod";
import * as D from "./db";
import { extractJson } from "./enrich";
import type { Complete } from "./llm";
import { allPlantings } from "./plantings";
import { errorText } from "./input";

type Db = D.Db;
export class UnknownCompanion extends Error { constructor() { super("That pair no longer exists."); } }

/** A removed pair stays on file, so that asking the AI again doesn't bring it back. */
type Stored = Omit<Companion, "id"> & { dismissed?: boolean };
type Row = { id: number; pair: string; json: string };
const read = (r: Row) => JSON.parse(r.json) as Stored;
const full = (r: Row): Companion => { const { dismissed: _d, ...c } = read(r); void _d; return { ...c, id: r.id }; };
const rows = (db: Db) => db.prepare("SELECT * FROM companions ORDER BY id").all() as Row[];

export const listCompanions = (db: Db): Companion[] => rows(db).filter((r) => !read(r).dismissed).map(full);
function row(db: Db, id: number): Row {
  const r = db.prepare("SELECT * FROM companions WHERE id = ?").get(id) as Row | undefined;
  if (!r || read(r).dismissed) throw new UnknownCompanion();
  return r;
}
const byPair = (db: Db, key: string) => db.prepare("SELECT * FROM companions WHERE pair = ?").get(key) as Row | undefined;

function parse(db: Db, body: unknown): CompanionInput {
  const r = CompanionInput.safeParse(body);
  if (!r.success) throw new Error(r.error.issues[0]?.message ?? "Invalid pair.");
  const known = new Set(D.listCrops(db).map((c) => c.id));
  if (!known.has(r.data.cropA) || !known.has(r.data.cropB)) throw new Error("Both plants need a plant profile.");
  return r.data;
}
const taken = () => new Error("There's already an entry for that pair.");

function put(db: Db, id: number | null, c: Stored): Companion {
  const key = pairKey(c.cropA, c.cropB);
  if (id === null) id = Number(db.prepare("INSERT INTO companions (pair, json) VALUES (?, ?)").run(key, JSON.stringify(c)).lastInsertRowid);
  else db.prepare("UPDATE companions SET pair = ?, json = ? WHERE id = ?").run(key, JSON.stringify(c), id);
  return full(row(db, id));
}
export function addCompanion(db: Db, body: unknown): Companion {
  const c = parse(db, body), there = byPair(db, pairKey(c.cropA, c.cropB));
  if (there && !read(there).dismissed) throw taken();
  return put(db, there?.id ?? null, { ...c, source: "user", reviewed: true });
}
export function saveCompanion(db: Db, id: number, body: unknown): Companion {
  row(db, id);
  const c = parse(db, body), there = byPair(db, pairKey(c.cropA, c.cropB));
  if (there && there.id !== id) throw taken();
  return put(db, id, { ...c, source: "user", reviewed: true });
}
export function reviewCompanion(db: Db, id: number): Companion {
  return put(db, id, { ...read(row(db, id)), reviewed: true });
}
export function deleteCompanion(db: Db, id: number) {
  const r = rows(db).find((x) => x.id === id);
  if (r) db.prepare("UPDATE companions SET json = ? WHERE id = ?").run(JSON.stringify({ ...read(r), dismissed: true }), id);
}

const Reply = z.object({ pairs: z.array(z.unknown()) });
const Pair = z.object({ a: z.string(), b: z.string(), kind: z.enum(["good", "bad"]), reason: z.string().trim().min(1) });

const prompt = (crops: CropProfile[]) => `You are a horticulture reference for a home vegetable gardener.
Here are the plants in this garden, as id: name (Latin name):
${crops.map((c) => `${c.id}: ${c.name}${c.latin ? ` (${c.latin})` : ""}`).join("\n")}
List companion-planting pairs among these plants only: pairs that do well as close neighbours ("good") or badly ("bad").
Include only pairs with a plausible, specific reason. Much companion lore is weakly supported: leave it out, or say in the reason that it is traditional rather than shown.
At most 15 pairs, each reason under 30 words. An empty list is a fine answer.
Reply with ONLY JSON: {"pairs": [{"a": id, "b": id, "kind": "good"|"bad", "reason": string}]}`;

/** The profiles of plants that are, were or will be on the map. */
export function placedCrops(db: Db): CropProfile[] {
  const used = new Set(allPlantings(db).map((p) => p.cropId));
  return D.listCrops(db).filter((c) => used.has(c.id));
}

/** Ask the model about the placed plants. Only adds pairs not on file; nothing you've entered or removed changes. */
export async function suggestCompanions(db: Db, complete: Complete): Promise<{ added: number; message: string }> {
  const crops = placedCrops(db);
  if (crops.length < 2) return { added: 0, message: "Place at least two different plants with plant profiles on the map first." };
  const ids = new Set(crops.map((c) => c.id));
  const ask = prompt(crops);
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    // Provider errors propagate at once; only a malformed answer is retried.
    const text = await complete(attempt ? `${ask}\n\nYour previous reply was invalid (${String(lastErr)}). Reply with only the JSON.` : ask);
    let list: unknown[];
    try { list = Reply.parse(extractJson(text)).pairs; } catch (e) { lastErr = e; continue; }
    let added = 0;
    for (const item of list) {
      const r = Pair.safeParse(item);
      if (!r.success || r.data.a === r.data.b || !ids.has(r.data.a) || !ids.has(r.data.b) || byPair(db, pairKey(r.data.a, r.data.b))) continue;
      put(db, null, { cropA: r.data.a, cropB: r.data.b, kind: r.data.kind, reason: r.data.reason.slice(0, 300), source: "llm", reviewed: false });
      added++;
    }
    return { added, message: added ? `Added ${added} pair${added > 1 ? "s" : ""}, marked unreviewed. Check them on each plant's profile.` : "No new pairs were suggested." };
  }
  throw new Error(`Suggestion failed validation: ${errorText(lastErr)}`);
}
