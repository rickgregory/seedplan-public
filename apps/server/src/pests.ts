import { PEST_IDS, addMonths, matchSeed, pestMarkKey, pestOf, pestReminders, pestWindows, type PestReminder } from "@seedplan/core";
import { z } from "zod";
import * as D from "./db";
import { allPlantings, mapBeds } from "./plantings";
import { getSetting, setSetting } from "./settings";

const Mark = z.object({
  action: z.enum(["cover", "uncover"]), pest: z.enum(PEST_IDS), gen: z.string().regex(/^[a-z0-9]{1,10}$/), year: z.number().int().min(2000).max(2200),
  plantingIds: z.array(z.number().int()).min(1).max(500), done: z.boolean(),
});
const marks = (db: D.Db) => getSetting<string[]>(db, "pestMarks") ?? [];

/** Covers to put on in the coming month, and covers that can come off, for what's on the garden maps. */
export function pestPlan(db: D.Db, today: string, spring: { from: string; to: string } | null): PestReminder[] {
  const crops = new Map(D.listCrops(db).map((c) => [c.id, c])), varieties = D.listVarieties(db);
  const seedCrop = new Map(D.listSeedRows(db).map((s) => [s.id, matchSeed(s, [...crops.values()], varieties).cropId]));
  const cropOf = (p: { seedId: number | null; cropId: string | null }) => crops.get((p.seedId !== null && seedCrop.get(p.seedId)) || p.cropId || "");
  return pestReminders(allPlantings(db), (p) => pestOf(cropOf(p)?.latin), mapBeds(db), pestWindows(+today.slice(0, 4), spring), new Set(marks(db)), today, addMonths(today, 1));
}

/** Tick a reminder off, or take the tick back. */
export function markPest(db: D.Db, body: unknown): { ok: true } {
  const r = Mark.safeParse(body);
  if (!r.success) throw new Error("That isn't a pest reminder.");
  const { plantingIds, done, ...m } = r.data, keys = plantingIds.map((id) => pestMarkKey(id, m));
  // Ticks from past years have no use.
  const rest = marks(db).filter((k) => !keys.includes(k) && +k.split("|")[2] >= m.year - 1);
  setSetting(db, "pestMarks", done ? [...rest, ...keys] : rest);
  return { ok: true };
}
