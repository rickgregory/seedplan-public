import { z } from "zod";
import { VarietyProfile, guessPlantType, matchSeed, seedKey, type CropProfile, type SeedInput } from "@seedplan/core";
import type { Db } from "./db";
import * as D from "./db";
import { enrich, extractJson } from "./enrich";
import type { Complete, Image, Vision } from "./llm";

/** What the model reads off a seed packet (front + back photos). Anything not printed is simply absent. */
export const PacketRead = z.object({
  sameProduct: z.boolean().default(true),
  plant: z.string().min(1),
  variety: z.string().default(""),
  supplier: z.string().default(""),
  latin: z.string().optional(),
  plantType: z.string().optional(), // ignored: the type is derived from the plant name
  seedCount: z.number().int().positive().optional(),
  netWeight: z.string().optional(),
  price: z.string().optional(),
  packedForYear: z.number().int().min(1990).max(2100).optional(),
  /** Only when an expiration/sell-by date is printed, as YYYY-MM. */
  expiration: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  lot: z.string().optional(),
  daysToMaturity: z.object({ min: z.number().positive(), max: z.number().positive(), from: z.enum(["sow", "transplant"]).optional() }).optional(),
  germSoilTempF: z.object({ min: z.number().optional(), ideal: z.number().optional() }).optional(),
  seedDepthIn: z.number().positive().optional(),
  seedSpacingIn: z.number().positive().optional(),
  rowSpacingIn: z.number().positive().optional(),
  frostTolerance: z.enum(["tender", "half-hardy", "hardy", "very-hardy"]).optional(),
  sowingNotes: z.string().default(""),
  description: z.string().default(""),
  traits: z.array(z.string()).default([]),
  unreadable: z.array(z.string()).default([]),
  confidence: z.enum(["high", "medium", "low"]).default("medium"),
});
export type PacketRead = z.infer<typeof PacketRead>;

/** Models often answer null for "not printed"; treat that as absent. */
const stripNulls = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stripNulls)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, stripNulls(x)]))
  : v;

export type Known = { plants: string[]; suppliers: string[] };
export const knownNames = (db: Db): Known => ({
  plants: [...new Set([...D.listSeedRows(db).map((s) => s.plant), ...D.listCrops(db).flatMap((c) => [c.name, ...c.aliases])])].sort(),
  suppliers: [...new Set(D.listSeedRows(db).map((s) => s.supplier).filter(Boolean))].sort(),
});

export function packetPrompt(known: Known, count: number): string {
  return `You are reading a photographed vegetable/herb/flower SEED PACKET. The ${count === 1 ? "image is the front" : `images are, in order, the FRONT then the BACK`} of ONE packet.
Return ONLY one JSON object (no prose, no code fences) with these keys. Omit any key whose value is not printed or not legible; never guess numbers.
{"sameProduct": boolean   // false if the two images are clearly different packets,
 "plant": string          // the crop, named like the inventory (see list). e.g. "Beans (Pole)", "Kale", "Squash (Summer)"
 "variety": string        // the variety name only, as printed, in title case ("" if none)
 "supplier": string       // the seed company
 "latin": string,
 "seedCount": integer (only if a COUNT of seeds is printed), "netWeight": string like "15 grams" or "1 ounce", "price": string like "$3.49",
 "packedForYear": integer (from "Packed for 2026" / "Packed for 2026 season"), "expiration": "YYYY-MM" (ONLY if an expiration/sell-by date is printed), "lot": string,
 "daysToMaturity": {"min": n, "max": n, "from": "sow"|"transplant"},
 "germSoilTempF": {"min": n, "ideal": n}, "seedDepthIn": n, "seedSpacingIn": n, "rowSpacingIn": n   // inches and °F; convert from cm/°C
 "frostTolerance": "tender"|"half-hardy"|"hardy"|"very-hardy"   // "frost sensitive" = tender
 "sowingNotes": string   // when/how to sow, succession, indoors or not, as printed (short)
 "description": string   // the variety description as printed (short)
 "traits": string[]      // e.g. "organic", "open-pollinated", "untreated", "non-GMO", "hybrid", "disease resistance: …"
 "unreadable": string[]  // things that are on the packet but you could not read
 "confidence": "high"|"medium"|"low"}
Naming rules: if the crop is the same as one of these existing inventory names, use that exact spelling: ${JSON.stringify(known.plants)}.
If the company is the same as one of these, use that exact spelling: ${JSON.stringify(known.suppliers)}.
Generic sowing text that applies to every crop in the company's range (not specific to this crop) belongs in "sowingNotes" only if it is clearly about this crop.`;
}

export async function readPacket(vision: Vision, images: Image[], known: Known): Promise<PacketRead> {
  const prompt = packetPrompt(known, images.length);
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    // Provider errors (no key, HTTP failure, model without vision) propagate; only malformed answers are retried.
    const text = await vision(attempt ? `${prompt}\n\nYour previous reply was invalid (${String(lastErr)}). Reply with only the JSON object.` : prompt, images);
    try { return PacketRead.parse(stripNulls(extractJson(text))); } catch (e) { lastErr = e; }
  }
  throw new Error(`Couldn't read the packet: ${String(lastErr instanceof Error ? lastErr.message : lastErr).slice(0, 300)}`);
}

// ---------- applying a reading to the database ----------
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Fill only what's missing: existing values always win. */
export function mergeFill<T extends Record<string, unknown>>(existing: T, incoming: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...existing };
  for (const [k, v] of Object.entries(incoming)) {
    if (out[k] === undefined) out[k] = v;
    else if (out[k] && typeof out[k] === "object" && !Array.isArray(out[k]) && v && typeof v === "object" && !Array.isArray(v)) out[k] = mergeFill(out[k] as Record<string, unknown>, v as Record<string, unknown>);
  }
  return out as T;
}

export const packetOverrides = (r: PacketRead, crop?: CropProfile): Record<string, unknown> => {
  const o: Record<string, unknown> = {};
  if (r.daysToMaturity) o.daysToMaturity = { min: Math.min(r.daysToMaturity.min, r.daysToMaturity.max), max: Math.max(r.daysToMaturity.min, r.daysToMaturity.max), from: r.daysToMaturity.from ?? "sow" };
  const g: Record<string, number> = {};
  if (r.germSoilTempF?.min !== undefined) g.min = r.germSoilTempF.min;
  if (r.germSoilTempF?.ideal !== undefined) g.opt = r.germSoilTempF.ideal;
  if (Object.keys(g).length) o.germSoilTemp = g;
  if (r.seedDepthIn) o.depthIn = r.seedDepthIn;
  if (r.seedSpacingIn) o.spacingIn = r.seedSpacingIn;
  if (r.frostTolerance && r.frostTolerance !== crop?.frostTolerance) o.frostTolerance = r.frostTolerance;
  return o;
};

const packetNotes = (r: PacketRead) =>
  [
    r.description,
    r.sowingNotes && `Sowing: ${r.sowingNotes}`,
    r.rowSpacingIn && `Rows ${r.rowSpacingIn}" apart.`,
    r.traits.length && `Traits: ${r.traits.join(", ")}.`,
  ].filter(Boolean).join(" ");

export type PacketResult = {
  status: "added" | "exists" | "skipped" | "dry-run";
  seed?: { id?: number; plant: string; variety: string; supplier: string; expirationDate: string; initialQuantity: number | null };
  cropId?: string | null;
  createdCrop?: boolean;
  createdVariety?: boolean;
  filled: string[];
  warnings: string[];
  confidence: PacketRead["confidence"];
  unreadable: string[];
};

export async function applyPacket(db: Db, read: PacketRead, opts: { dryRun: boolean; complete: Complete; files?: string[] }): Promise<PacketResult> {
  const result: PacketResult = { status: "added", filled: [], warnings: [], confidence: read.confidence, unreadable: read.unreadable };
  if (!read.sameProduct) {
    return { ...result, status: "skipped", warnings: ["The two images look like different packets — check the file order (front, back, front, back…)."] };
  }
  const variety = read.variety.trim() === "-" ? "" : read.variety.trim();
  const base = { plant: read.plant.trim(), variety, supplier: read.supplier.trim() };

  const exp = read.expiration ?? (read.packedForYear ? `${read.packedForYear}-12` : "");
  const seed: SeedInput = {
    ...base, plantType: guessPlantType(read.plant), packetType: "Seed",
    remainingQuantity: read.seedCount ?? null, initialQuantity: read.seedCount ?? null,
    expirationDate: exp, purchaseDate: "",
    notes: [
      `Packet${read.netWeight ? `: ${read.netWeight}` : ""}${read.price ? `, ${read.price}` : ""}${read.traits.length ? `; ${read.traits.join(", ")}` : ""}.`,
      read.lot && `Lot ${read.lot}.`,
      !read.expiration && read.packedForYear && `Packed for ${read.packedForYear} (expiration set to Dec ${read.packedForYear} from that).`,
      !read.seedCount && "Seed count not on packet.",
      opts.files?.length && `Added from packet photos: ${opts.files.join(", ")}.`,
    ].filter(Boolean).join(" "),
  };
  result.seed = { plant: seed.plant, variety: seed.variety, supplier: seed.supplier, expirationDate: seed.expirationDate, initialQuantity: seed.initialQuantity };

  const dup = D.listSeedRows(db).find((s) => seedKey(s) === seedKey(seed));
  if (dup) return { ...result, status: "exists", seed: { ...result.seed, id: dup.id }, warnings: [`Already in the inventory (id ${dup.id}); nothing changed.`] };
  if (read.confidence === "low") result.warnings.push("Low confidence reading — please check this seed.");
  if (read.unreadable.length) result.warnings.push(`Couldn't read: ${read.unreadable.join(", ")}`);
  if (!seed.supplier) result.warnings.push("No supplier found on the packet.");

  let crops = D.listCrops(db), varieties = D.listVarieties(db);
  let m = matchSeed(seed, crops, varieties);
  let guessed: Record<string, unknown> = {}; // the model's own idea of this variety (only used to fill gaps the packet doesn't cover)
  let crop = crops.find((c) => c.id === m.cropId);

  if (!crop) {
    if (opts.dryRun) result.warnings.push(`No plant profile for "${seed.plant}" yet — a real run creates one (AI-filled, unreviewed).`);
    else {
      try {
        const e = await enrich(opts.complete, seed.plant, variety, seed.plantType, seed.supplier);
        const existing = D.listCrops(db).find((c) => c.id === e.crop.id);
        if (existing) { // slug collision: reuse that crop and just teach it this name
          crop = { ...existing, aliases: [...new Set([...existing.aliases, seed.plant])] };
          const edited = (db.prepare("SELECT user_edited AS e FROM crops WHERE id = ?").get(existing.id) as { e: number }).e === 1;
          D.saveCrop(db, crop, edited);
        } else { crop = e.crop; D.saveCrop(db, crop, false); result.createdCrop = true; }
        guessed = (e.variety?.overrides ?? {}) as Record<string, unknown>;
      } catch (err) {
        result.warnings.push(`Couldn't create a plant profile (${String(err instanceof Error ? err.message : err).slice(0, 160)}). The seed is saved and will show "needs data".`);
      }
    }
    crops = D.listCrops(db); varieties = D.listVarieties(db);
    m = matchSeed(seed, crops, varieties);
    crop = crops.find((c) => c.id === m.cropId) ?? crop;
  }
  result.cropId = crop?.id ?? null;

  // Variety record from the packet: new, or only the gaps in an existing one.
  const incoming = packetOverrides(read, crop);
  if (crop && variety && (Object.keys(incoming).length || packetNotes(read))) {
    const current = varieties.find((v) => v.id === m.varietyId);
    if (current) {
      const merged = mergeFill(current.overrides as Record<string, unknown>, incoming);
      result.filled = Object.keys(merged).filter((k) => JSON.stringify((current.overrides as Record<string, unknown>)[k]) !== JSON.stringify(merged[k]));
      if (result.filled.length && !opts.dryRun) D.saveVariety(db, VarietyProfile.parse({ ...current, overrides: merged }), true);
    } else {
      result.createdVariety = true; result.filled = Object.keys(incoming);
      if (!opts.dryRun) {
        D.saveVariety(db, VarietyProfile.parse({
          id: `${crop.id}-${slug(variety)}`, cropId: crop.id, name: variety, matchPlants: [], overrides: mergeFill(incoming, guessed),
          notes: `From the packet (${seed.supplier || "supplier unknown"}): ${packetNotes(read)}`.trim(), source: "llm", reviewed: false, refs: [],
        }), false);
      }
    }
  }

  if (opts.dryRun) return { ...result, status: "dry-run" };
  result.seed = { ...result.seed!, id: D.insertSeed(db, seed) };
  return result;
}
