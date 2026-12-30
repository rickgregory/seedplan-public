import { z } from "zod";
import { StoredLink, WaterNeed, isHttpUrl } from "./water";

/** All temperatures are °F, lengths in inches. */
export const Season = z.enum(["spring", "summer", "fall", "winter"]);
export const FrostTolerance = z.enum(["tender", "half-hardy", "hardy", "very-hardy"]);
export const Source = z.enum(["curated", "llm", "user"]);
export const FeederLevel = z.enum(["light", "moderate", "heavy"]);
export const LightNeed = z.enum(["full-sun", "part-sun", "part-shade", "shade-tolerant"]);

export const TempRange = z.object({
  min: z.number(),
  opt: z.number(),
  max: z.number(),
});

/** Species/crop-level growing profile. Varieties override a subset of fields. */
export const ProfileFields = z.object({
  seasons: z.array(Season).min(1),
  frostTolerance: FrostTolerance,
  directSow: z.boolean(),
  transplant: z.boolean(),
  /** Weeks to grow indoors before transplanting (only if transplant). */
  weeksIndoors: z.object({ min: z.number(), max: z.number() }).optional(),
  daysToMaturity: z.object({
    min: z.number(),
    max: z.number(),
    /** Whether the count starts from sowing or from transplanting. */
    from: z.enum(["sow", "transplant"]),
  }),
  germSoilTemp: TempRange,
  growTemp: TempRange,
  fertility: z.object({ level: FeederLevel, notes: z.string() }),
  light: z.object({ need: LightNeed, hoursMin: z.number().optional(), notes: z.string().optional() }),
  spacingIn: z.number().optional(),
  depthIn: z.number().optional(),
  /** Days between successive sowings, if the crop suits succession planting. */
  successionDays: z.number().optional(),
  /** Extra days added to maturity when crop matures in shortening fall days. */
  fallDaysAdjust: z.number().default(0),
  viabilityYears: z.number().optional(),
  /** Latest spring planting date ("MM-DD") for long-season crops that never hit a heat limit (e.g. celeriac, leeks): they mature in fall. */
  plantBy: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "use MM-DD").optional(),
  /** Earliest spring planting date ("MM-DD"), for crops the frost and soil rules would put out too soon (e.g. ones that bolt after a cold spell). */
  plantFrom: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "use MM-DD").optional(),
  /** Grows through a maritime summer without bolting (beet, carrot, chard, kale…), so spring sowing can run on into summer. */
  summerTolerant: z.boolean().optional(),
  /** Latest planting date ("MM-DD") for a fall crop, replacing the computed one. */
  plantByFall: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "use MM-DD").optional(),
  /** Earliest planting date ("MM-DD") for a fall crop, replacing the computed one (e.g. garlic in late October). */
  /** Latest fall direct-sowing date ("MM-DD"), when it differs from the transplant one (e.g. cabbage: sow by Jul 1, transplant by Aug 1). */
  sowByFall: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "use MM-DD").optional(),
  plantFromFall: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "use MM-DD").optional(),
  /** Days a single planting keeps producing, from first harvest until production ends or quality drops. */
  harvestDays: z.object({ min: z.number().positive(), max: z.number().positive() }).refine((h) => h.max >= h.min, "max must be ≥ min").optional(),
  /** Where harvestDays came from: sourced figure, a judgement call, AI lookup, or the user. */
  harvestSource: z.enum(["researched", "estimate", "llm", "user"]).optional(),
  /** Lowest °F an established plant is rated to survive; null = cleared by the user. Never AI-filled. Tender crops ignore it. */
  hardyToF: z.number().nullable().optional(),
  /** Caveat about the hardyToF figure, and the page it came from. */
  hardyNote: z.string().optional(),
  hardySource: StoredLink.optional(),
  /** Watering need by growth stage; null = cleared by the user. Absent = unknown. */
  water: WaterNeed.nullable().optional(),
  notes: z.string().default(""),
});
export type ProfileFields = z.infer<typeof ProfileFields>;

export const Meta = z.object({
  source: Source.default("curated"),
  reviewed: z.boolean().default(false),
  refs: z.array(StoredLink).default([]),
});

export const CropProfile = ProfileFields.extend(Meta.shape).extend({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  latin: z.string().optional(),
  /** Botanical family, when the user has set one; otherwise it follows from the Latin name. */
  family: z.string().max(60).optional(),
  /** CSV "Plant" values that resolve to this crop (case-insensitive). */
  aliases: z.array(z.string()).default([]),
});
export type CropProfile = z.infer<typeof CropProfile>;

const fields = ProfileFields.shape;
const StageOverrides = WaterNeed.shape.growing.partial().optional();
/** Any part of a profile. Fields with a default are redeclared without it, so one a variety doesn't set stays absent rather than hiding the crop's value. */
const ProfileOverrides = ProfileFields.partial().extend({
  weeksIndoors: fields.weeksIndoors.unwrap().partial().optional(),
  daysToMaturity: fields.daysToMaturity.partial().optional(),
  germSoilTemp: TempRange.partial().optional(),
  growTemp: TempRange.partial().optional(),
  fertility: fields.fertility.partial().optional(),
  light: fields.light.partial().optional(),
  fallDaysAdjust: z.number().optional(),
  water: WaterNeed.partial().extend({
    establishing: StageOverrides,
    growing: StageOverrides,
    finishing: WaterNeed.shape.finishing.partial().optional(),
    refs: z.array(StoredLink).optional(),
    notes: z.string().optional(),
  }).nullable().optional(),
  notes: z.string().optional(),
});

export const VarietyProfile = Meta.extend({
  id: z.string(),
  cropId: z.string(),
  name: z.string(),
  /** Extra match: CSV rows with these Plant values + this variety name map here (e.g. Plant "Mint"). */
  matchPlants: z.array(z.string()).default([]),
  overrides: ProfileOverrides.default({}),
  notes: z.string().default(""),
});
export type VarietyProfile = z.infer<typeof VarietyProfile>;

type Linked = { refs: string[]; hardySource?: string; water?: { refs?: string[] } | null; overrides?: { hardySource?: string; water?: { refs?: string[] } | null } };
const linksIn = (p: Linked) => [...p.refs, ...(p.water?.refs ?? []), ...(p.overrides?.water?.refs ?? []), p.hardySource, p.overrides?.hardySource].filter((x): x is string => !!x);
/** References being added to a profile that aren't http(s) links. Ones it already had are let through, so an older profile can still be edited. */
export function badLinks(next: Linked, saved?: Linked): string[] {
  const had = new Set(saved ? linksIn(saved) : []);
  return linksIn(next).filter((l) => !had.has(l) && (l.length > 2048 || !isHttpUrl(l)));
}

/** Fully resolved profile for a seed (crop + variety overrides). */
export type ResolvedProfile = ProfileFields & {
  cropId: string;
  varietyId?: string;
  source: z.infer<typeof Source>;
  reviewed: boolean;
};

export const SeedInput = z.object({
  plant: z.string().min(1),
  plantType: z.string().default(""),
  variety: z.string().default(""),
  packetType: z.string().default("Seed"),
  supplier: z.string().default(""),
  remainingQuantity: z.number().nullable().default(null),
  initialQuantity: z.number().nullable().default(null),
  /** ISO "YYYY-MM" or "YYYY-MM-DD"; empty if unknown. */
  expirationDate: z.string().default(""),
  purchaseDate: z.string().default(""),
  notes: z.string().default(""),
});
export type SeedInput = z.infer<typeof SeedInput>;

export type Seed = SeedInput & { id: number; cropId: string | null; varietyId: string | null };

export function seedKey(s: Pick<SeedInput, "plant" | "variety" | "supplier">): string {
  return [s.plant, s.variety, s.supplier].map((x) => x.trim().toLowerCase()).join("|");
}

/** Deep-merge variety overrides onto crop profile fields. */
export function mergeProfile(crop: ProfileFields, overrides: unknown): ProfileFields {
  return mergeInto(crop, (overrides ?? {}) as Record<string, unknown>) as ProfileFields;
}
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function mergeInto(base: object, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    const b = out[k];
    out[k] = isObject(v) && isObject(b) ? mergeInto(b, v) : v;
  }
  return out;
}
