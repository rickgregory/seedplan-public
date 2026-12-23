import { SUGGESTED_KEYS, allShapes, matchSeed, plantingProfile, resolveProfile, suggestZone, type IrrigationSuggestions, type ZoneConfig } from "@seedplan/core";
import { getBeds } from "../beds";
import * as D from "../db";
import { allGardens } from "../gardens";
import { allPlantings } from "../plantings";

/** Suggested rules for each zone, from the plantings in the beds it's linked to. Reads only. */
export function zoneSuggestions(db: D.Db, zones: ZoneConfig[], today: string): IrrigationSuggestions {
  const names = new Map(getBeds(db).map((b) => [b.id, b.name]));
  const gardens = allGardens(db), plantings = allPlantings(db), crops = D.listCrops(db), varieties = D.listVarieties(db);
  const seeds = D.listSeedRows(db).map((s) => {
    const m = matchSeed(s, crops, varieties), crop = crops.find((c) => c.id === m.cropId);
    return { id: s.id, profile: crop ? resolveProfile(crop, varieties.find((v) => v.id === m.varietyId)) : null };
  });
  const beds = gardens.flatMap((g) => allShapes(g.nodes).filter((s) => s.kind === "bed").map((shape, i) => ({
    gardenId: g.id, shapeId: shape.id, shape, label: `${(shape.bedId && names.get(shape.bedId)) || shape.name || `Unnamed bed ${i + 1}`} (${g.name})`,
  })));
  const out: IrrigationSuggestions = { beds: beds.map(({ gardenId, shapeId, label }) => ({ gardenId, shapeId, label })), zones: {} };
  for (const zone of zones) {
    if (!zone.beds?.length) continue;
    const linked = zone.beds.flatMap((l) => beds.find((b) => b.gardenId === l.gardenId && b.shapeId === l.shapeId) ?? []);
    const s = suggestZone(linked.map((b) => ({ label: b.label, drip: b.shape.drip, plantings: plantings.filter((p) => p.gardenId === b.gardenId && p.shapeId === b.shapeId) })),
      (p) => plantingProfile(p, seeds, crops), zone.rules, today);
    const gone = zone.beds.length - linked.length;
    if (gone) s.notes.unshift(`${gone} linked bed${gone > 1 ? "s are" : " is"} no longer on a map.`);
    out.zones[zone.id] = s;
  }
  return out;
}

/** The zone with a suggestion applied: only the three suggested rules change, and only if they're still what was shown. */
export function applySuggestion(db: D.Db, zones: ZoneConfig[], id: string, seen: Record<string, unknown>, today: string): ZoneConfig {
  const zone = zones.find((z) => z.id === id);
  if (!zone) throw new Error(`Unknown zone "${id}"`);
  const rules = zoneSuggestions(db, [zone], today).zones[id]?.rules;
  if (!rules) throw new Error("There's no suggestion for this zone right now.");
  if (SUGGESTED_KEYS.some((k) => seen[k] !== rules[k])) throw new Error("The suggestion has changed since you saw it. Check it again.");
  return { ...zone, rules: { ...zone.rules, ...rules } };
}
