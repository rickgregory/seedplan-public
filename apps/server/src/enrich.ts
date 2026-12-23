import { CropProfile, ProfileFields, VarietyProfile, WaterNeed } from "@seedplan/core";
import { z } from "zod";
import type { Complete } from "./llm";
import { errorText } from "./input";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A model's watering need: its source and references are set here, never taken from the reply. */
const WaterReply = WaterNeed.omit({ source: true, refs: true });
const aiWater = (w: z.infer<typeof WaterReply>): WaterNeed => ({ ...w, source: "llm", refs: [] });

const WATER_HELP = `{"establishing": STAGE, "growing": STAGE, "finishing": STAGE,
    "establishingDays": n (omit for about 21), "dryOffDays": n (only if finishing is "none"), "notes": string}
  where STAGE = {"amount": "low"|"moderate"|"high", "rhythm": "frequent"|"deep", "inchesPerWeek": n (optional)}
  low is about 0.5 inch a week, moderate 1, high 1.5. "frequent" = often and lightly; "deep" = less often, soaking deeply.
  establishing = germinating or just transplanted; finishing = harvest period. For crops that must dry off before harvest
  (garlic, onions, shallots) give finishing amount "none".`;

const Reply = z.object({
  // hardiness only ever comes from the sourced table or the user, so a model's figure is dropped
  crop: ProfileFields.omit({ hardyToF: true, hardyNote: true, hardySource: true, water: true }).extend({ name: z.string(), latin: z.string().optional(), water: WaterReply.optional() }),
  variety: z.object({ daysToMaturity: ProfileFields.shape.daysToMaturity.optional(), notes: z.string().default("") }).optional(),
});

const SCHEMA_HELP = `Return ONLY a JSON object (no prose, no code fences):
{"crop": {"name": string, "latin": string,
  "seasons": ("spring"|"summer"|"fall"|"winter")[]   // seasons in which it is normally PLANTED
  "frostTolerance": "tender"|"half-hardy"|"hardy"|"very-hardy",
  "directSow": boolean, "transplant": boolean, "weeksIndoors": {"min": n, "max": n} (only if transplant),
  "daysToMaturity": {"min": n, "max": n, "from": "sow"|"transplant"},
  "germSoilTemp": {"min": F, "opt": F, "max": F}, "growTemp": {"min": F, "opt": F, "max": F},
  "fertility": {"level": "light"|"moderate"|"heavy", "notes": string},
  "light": {"need": "full-sun"|"part-sun"|"part-shade"|"shade-tolerant", "hoursMin": n, "notes": string},
  "spacingIn": n, "depthIn": n, "successionDays": n (omit if not suited), "fallDaysAdjust": n, "viabilityYears": n,
  "harvestDays": {"min": n, "max": n}   // days ONE planting keeps producing, from first harvest until it ends (e.g. radish 3-7, bush beans 10-14, cucumber 28-56)
  "water": ${WATER_HELP},
  "notes": string},
 "variety": {"daysToMaturity": {...same shape...}, "notes": string}}  // variety only if a named variety was given and you know it
Temperatures in degrees Fahrenheit, lengths in inches. Use "transplant" for daysToMaturity.from when counted from transplanting.`;

/** Local reasoning models wrap thinking in <think>…</think>, which can contain braces. */
export const extractJson = (text: string) => {
  const t = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("reply contained no JSON object");
  return JSON.parse(t.slice(a, b + 1));
};

export async function enrich(complete: Complete, plant: string, variety: string, plantType: string, supplier: string) {
  const prompt = `You are a horticulture reference for a home vegetable gardener in a temperate climate.
Give growing data for plant "${plant}" (type: ${plantType || "unknown"}), variety "${variety || "(unspecified)"}", sold by ${supplier || "unknown supplier"}.
${SCHEMA_HELP}`;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await complete(attempt ? `${prompt}\n\nYour previous reply failed validation: ${String(lastErr)}. Fix and resend.` : prompt);
    try {
      const r = Reply.parse(extractJson(text));
      const { name, latin, water, ...fields } = r.crop;
      const cropId = slug(plant);
      const crop: CropProfile = CropProfile.parse({ ...fields, ...(fields.harvestDays ? { harvestSource: "llm" } : {}), ...(water ? { water: aiWater(water) } : {}), id: cropId, name: name || plant, latin, aliases: [plant], source: "llm", reviewed: false, refs: [] });
      const v: VarietyProfile | undefined = variety && r.variety
        ? VarietyProfile.parse({ id: `${cropId}-${slug(variety)}`, cropId, name: variety, source: "llm", reviewed: false, overrides: r.variety.daysToMaturity ? { daysToMaturity: r.variety.daysToMaturity } : {}, notes: r.variety.notes })
        : undefined;
      return { crop, variety: v };
    } catch (e) { lastErr = e; }
  }
  throw new Error(`Enrichment failed validation: ${errorText(lastErr)}`);
}

/** Ask the model only for how long one planting keeps producing (used to fill gaps in existing profiles). */
export async function lookupHarvestDays(complete: Complete, name: string, latin?: string): Promise<{ min: number; max: number }> {
  const prompt = `For a home vegetable gardener: how many days does ONE planting of "${name}"${latin ? ` (${latin})` : ""} keep producing, from the first harvest until production ends or quality drops (not counting days to maturity)?
Examples: radish 3-7, bush beans 10-14, summer squash 42-56, cucumber 28-56, cut-and-come-again kale 60-150.
Reply with ONLY JSON: {"min": n, "max": n}`;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    // Provider errors (no key, HTTP failure) propagate immediately; only a malformed answer is retried.
    const text = await complete(attempt ? `${prompt}\n\nYour previous reply was invalid (${String(lastErr)}). Reply with only the JSON.` : prompt);
    try {
      const h = z.object({ min: z.number().positive(), max: z.number().positive() }).refine((x) => x.max >= x.min && x.max <= 365).parse(extractJson(text));
      return { min: Math.round(h.min), max: Math.round(h.max) };
    } catch (e) { lastErr = e; }
  }
  throw new Error(`Harvest lookup failed validation: ${errorText(lastErr)}`);
}

/** Ask the model only for how a plant should be watered (used to fill gaps in existing profiles). */
export async function lookupWater(complete: Complete, name: string, latin?: string): Promise<WaterNeed> {
  const prompt = `For a home vegetable gardener: how should "${name}"${latin ? ` (${latin})` : ""} be watered in typical summer weather?
Reply with ONLY JSON: ${WATER_HELP}`;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    // Provider errors (no key, HTTP failure) propagate immediately; only a malformed answer is retried.
    const text = await complete(attempt ? `${prompt}\n\nYour previous reply was invalid (${String(lastErr)}). Reply with only the JSON.` : prompt);
    try { return aiWater(WaterReply.parse(extractJson(text))); } catch (e) { lastErr = e; }
  }
  throw new Error(`Watering lookup failed validation: ${errorText(lastErr)}`);
}
