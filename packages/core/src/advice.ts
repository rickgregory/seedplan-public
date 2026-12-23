/**
 * What to think about before putting a plant in a spot: sun, watering, rotation and neighbours. Every piece of advice says why,
 * and where the facts behind it came from.
 */
import { z } from "zod";
import { addMonths } from "./dates";
import { familyFromLatin } from "./families";
import { bounds, formatFeet, type Box, type Shape } from "./garden";
import { occupancy, patchBox, timeOverlaps, type Planting, type PlantingInput } from "./plantings";
import { resolveProfile } from "./resolve";
import type { CropProfile, LightNeed, ResolvedProfile } from "./schemas";
import { WATER_FITS, waterAdvice, waterFit, type WaterFit } from "./watering";

type Light = z.infer<typeof LightNeed>;

export const SUN_LEVELS = ["full-sun", "part-sun", "part-shade", "shade-tolerant"] as const;
/** What a bed gets. */
export const SUN_LABEL: Record<Light, string> = { "full-sun": "Full sun", "part-sun": "Part sun", "part-shade": "Part shade", "shade-tolerant": "Shade" };
const NEEDS: Record<Light, string> = { "full-sun": "full sun", "part-sun": "part sun", "part-shade": "part shade", "shade-tolerant": "shade or more" };
const rank = (l: Light) => SUN_LEVELS.length - SUN_LEVELS.indexOf(l);

/** A family is kept off the same ground for this long. */
export const ROTATION_YEARS = 3;
/** Patches no farther apart than this count as neighbours. */
export const NEIGHBOUR_IN = 36;

export const CompanionInput = z.object({
  cropA: z.string().min(1).max(120),
  cropB: z.string().min(1).max(120),
  kind: z.enum(["good", "bad"]),
  reason: z.string().trim().min(1, "Say why.").max(300),
}).refine((c) => c.cropA !== c.cropB, "Choose two different plants.");
export type CompanionInput = z.infer<typeof CompanionInput>;
export type Companion = CompanionInput & { id: number; source: "llm" | "user"; reviewed: boolean };
export const pairKey = (a: string, b: string) => [a, b].sort().join("|");

export type Family = { name: string; from: string };
/** The family set on the profile, or else the one its Latin name puts it in. */
export function familyOf(crop: Pick<CropProfile, "family" | "latin"> | undefined): Family | null {
  if (!crop) return null;
  if (crop.family?.trim()) return { name: crop.family.trim(), from: "set on the plant profile" };
  const name = familyFromLatin(crop.latin);
  return name ? { name, from: `from the Latin name ${crop.latin}` } : null;
}

export type Advice = {
  tone: "alert" | "warn" | "good" | "note"; text: string; reasons: string[];
  /**
   * How to say it once for a whole bed (see bedAdvice): advice from different plantings with the same key merges. In the
   * text, {names} becomes every planting it concerns and {s} an "s" when that is one ("needs" / "need"). null: the bed's
   * list says this another way already, so it's left out there.
   */
  shared?: { key: string; text: string; reasons?: string[] } | null;
};

const TONE_ORDER = { alert: 0, warn: 1, good: 2, note: 3 } as const;
/** "Beets", "Beets and Kale", "Beets, Kale and Leeks". */
export const andList = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/**
 * Everything said about the plantings in one bed, each point once: one that applies to several plantings (the bed's sun,
 * a watering clash between two) names them all, and the rest are prefixed with the planting's name. Worst first.
 */
export function bedAdvice(items: { name: string; advice: Advice[] }[]): Advice[] {
  const found = new Map<string, { a: Advice; names: string[] }>();
  for (const { name, advice } of items) for (const a of advice) {
    if (a.shared === null) continue;
    const key = a.shared?.key ?? `${name}\n${a.text}`;
    const had = found.get(key);
    if (!had) found.set(key, { a, names: [name] });
    else if (!had.names.includes(name)) had.names.push(name);
  }
  return [...found.values()].map(({ a, names }): Advice => ({
    tone: a.tone,
    text: a.shared
      ? a.shared.text.replace("{names}", andList(names)).replace("{s}", names.length === 1 ? "s" : "")
      : `${names[0]}: ${/^[A-Z][a-z]/.test(a.text) ? a.text[0].toLowerCase() + a.text.slice(1) : a.text}`,
    reasons: a.shared?.reasons ?? a.reasons,
  })).sort((x, y) => TONE_ORDER[x.tone] - TONE_ORDER[y.tone]);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const month = (iso: string) => `${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;
/** The shortest distance between two boxes; 0 when they touch or overlap. */
export const gap = (a: Box, b: Box) => Math.hypot(Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w), Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h));

export function sunAdvice(bed: Shape, profile: ResolvedProfile | null): Advice[] {
  if (!bed.sun || !profile || rank(profile.light.need) <= rank(bed.sun)) return [];
  const from = profile.source === "llm" ? "an AI-written profile" : profile.source === "user" ? "your plant profile" : "the bundled plant profile";
  return [{
    tone: "warn", text: `Needs ${NEEDS[profile.light.need]}; this bed is set to ${SUN_LABEL[bed.sun].toLowerCase()}.`,
    shared: { key: `sun:${profile.light.need}`, text: `{names} need{s} ${NEEDS[profile.light.need]}; this bed is set to ${SUN_LABEL[bed.sun].toLowerCase()}.` },
    reasons: [`The plant's need comes from ${from}${profile.reviewed ? "" : " that hasn't been reviewed"}.`, "The bed's sun is what you set for it.", ...(profile.light.notes ? [profile.light.notes] : [])],
  }];
}

type Placed = PlantingInput & { id?: number };

/** Earlier plantings of the same family on any of the same ground, within the last few years before this one goes in. */
export function rotationAdvice(p: Placed, all: Planting[], crops: CropProfile[], today: string): Advice[] {
  const crop = (id: string | null) => crops.find((c) => c.id === id);
  const from = occupancy(p, today).from, since = addMonths(from, -12 * ROTATION_YEARS);
  const before = all.filter((o) => {
    if (o.id === p.id || o.shapeId !== p.shapeId || !overlaps(p.patch, o.patch)) return false;
    const to = occupancy(o, today).to;
    return to !== null && to <= from && to > since;
  });
  if (!before.length) return [];
  const mine = familyOf(crop(p.cropId));
  if (!mine) return [{ tone: "note", text: "Rotation can't be checked: this plant's family is unknown.", reasons: ["Set a family on its plant profile, or give the profile a Latin name."] }];
  const same = before.filter((o) => familyOf(crop(o.cropId))?.name.toLowerCase() === mine.name.toLowerCase());
  const unknown = before.filter((o) => !familyOf(crop(o.cropId)));
  const when = (o: Planting) => { const t = occupancy(o, today); return `${o.name} (${month(t.from)} to ${month(t.to!)}${o.status === "planned" || o.status === "started" ? ", as planned" : ""})`; };
  return [
    ...(same.length ? [{
      tone: "warn" as const, text: `Same family (${mine.name}) on this ground within ${ROTATION_YEARS} years: ${same.map(when).join(", ")}.`,
      reasons: ["Plants of one family tend to share soil pests and diseases, and draw on the soil alike.", `${mine.name} is ${mine.from}.`, "Only plantings recorded on this map are known."],
    }] : []),
    ...(unknown.length ? [{ tone: "note" as const, text: `Family unknown for earlier planting${unknown.length > 1 ? "s" : ""} here: ${unknown.map((o) => o.name).join(", ")}.`, reasons: ["They aren't counted for rotation."] }] : []),
  ];
}

/** Listed companion pairs among the plantings close by at the same time. `shapes` are the beds on the same canvas. */
export function companionAdvice(p: Placed, all: Planting[], shapes: Shape[], companions: Companion[], today: string): Advice[] {
  const bed = shapes.find((s) => s.id === p.shapeId);
  if (!bed || !p.cropId || p.status === "removed") return [];
  const here = patchBox(bed, p.patch);
  const found = new Map<number, { pair: Companion; names: Set<string>; near: number }>();
  for (const o of all) {
    if (o.id === p.id || !o.cropId || o.status === "removed" || !timeOverlaps(p, o, today)) continue;
    const other = shapes.find((s) => s.id === o.shapeId);
    if (!other) continue;
    const pair = companions.find((c) => pairKey(c.cropA, c.cropB) === pairKey(p.cropId!, o.cropId!));
    const away = gap(here, patchBox(other, o.patch));
    if (!pair || away > NEIGHBOUR_IN) continue;
    const f = found.get(pair.id) ?? { pair, names: new Set<string>(), near: away };
    f.names.add(o.name); f.near = Math.min(f.near, away);
    found.set(pair.id, f);
  }
  return [...found.values()].sort((a, b) => a.pair.kind.localeCompare(b.pair.kind)).map(({ pair, names, near }) => ({
    tone: pair.kind === "bad" ? "warn" : "good",
    text: `${pair.kind === "bad" ? "Poor" : "Good"} neighbour: ${[...names].join(", ")}.`,
    shared: { key: `neighbour:${pair.id}:${[p.name, ...names].sort().join("|")}`, text: `${pair.kind === "bad" ? "Poor" : "Good"} neighbours: ${andList([p.name, ...names].sort())}.` },
    reasons: [pair.reason, `${near < 1 ? "The patches touch" : `${formatFeet(Math.round(near))} apart`}, in the ground at the same time.`,
      pair.source === "llm" ? `Suggested by AI${pair.reviewed ? " and reviewed by you" : "; not reviewed"}.` : "Entered by you."],
  }));
}

/** The profile behind a planting: its packet's (variety and all), or the crop it borrows. */
export function plantingProfile(p: Pick<PlantingInput, "seedId" | "cropId">, seeds: { id: number; profile: ResolvedProfile | null }[], crops: CropProfile[]): ResolvedProfile | null {
  const seed = seeds.find((s) => s.id === p.seedId);
  if (seed?.profile) return seed.profile;
  const crop = crops.find((c) => c.id === p.cropId);
  return crop ? resolveProfile(crop) : null;
}

export type SpotContext = {
  bed: Shape; shapes: Shape[]; plantings: Planting[]; crops: CropProfile[]; companions: Companion[]; profile: ResolvedProfile | null;
  /** The profile of another planting. */
  profileOf: (p: Planting) => ResolvedProfile | null;
  today: string;
};

export function placementAdvice(p: Placed, ctx: SpotContext): Advice[] {
  if (p.status === "removed") return [];
  const growing = p.status === "growing" || p.status === "harvesting";
  return [
    ...sunAdvice(ctx.bed, ctx.profile),
    ...waterAdvice(p, ctx.plantings, ctx.profile, ctx.profileOf, ctx.today),
    // Once it's in, rotation is history rather than a choice.
    ...(growing ? [] : rotationAdvice(p, ctx.plantings, ctx.crops, ctx.today)),
    ...companionAdvice(p, ctx.plantings, ctx.shapes, ctx.companions, ctx.today),
  ];
}

export type BedChoice = { bed: Shape; fit: WaterFit; /** Sun, rotation and companion warnings there. */ warnings: string[] };
/**
 * The beds on a canvas, best watering fit first, then fewest other warnings. A bed other than the planting's own is
 * judged as if the planting filled it. Empty when the plant's watering need is unknown.
 */
export function rankBeds(p: Placed, ctx: Omit<SpotContext, "bed">): BedChoice[] {
  return ctx.shapes.filter((s) => s.kind === "bed").flatMap((bed): BedChoice[] => {
    const b = bounds(bed);
    const q = bed.id === p.shapeId ? p : { ...p, shapeId: bed.id, patch: { x: 0, y: 0, w: b.w, h: b.h } };
    const fit = waterFit(q, ctx.plantings, ctx.profile, ctx.profileOf, ctx.today);
    if (!fit) return [];
    const warnings = [...sunAdvice(bed, ctx.profile), ...rotationAdvice(q, ctx.plantings, ctx.crops, ctx.today), ...companionAdvice(q, ctx.plantings, ctx.shapes, ctx.companions, ctx.today)]
      .filter((a) => a.tone === "warn").map((a) => a.text);
    return [{ bed, fit, warnings }];
  }).sort((a, b) => WATER_FITS.indexOf(a.fit) - WATER_FITS.indexOf(b.fit) || a.warnings.length - b.warnings.length);
}
