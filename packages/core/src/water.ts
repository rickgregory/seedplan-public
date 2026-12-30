import { z } from "zod";

/** Only http:// and https:// URLs are safe to store and render in href attributes (blocks javascript:, data:, etc.). */
export const isHttpUrl = (s: string): boolean => /^https?:\/\/[^\s<>"`\\]+$/i.test(s.trim());
export const safeHref = (s: string | undefined): string | undefined => {
  if (!s) return undefined;
  const trimmed = s.trim();
  return isHttpUrl(trimmed) ? trimmed : undefined;
};
/**
 * A reference as stored. Any text is readable, because profiles saved before links were checked may hold a book title;
 * new values are checked when a profile is saved (`badLinks`), and only real links are made clickable (`safeHref`).
 */
export const StoredLink = z.string().trim();

/** How a plant wants to be watered: how much a week, and whether often and lightly or rarely and deeply, by growth stage. */
export const WaterAmount = z.enum(["low", "moderate", "high"]);
export const WaterRhythm = z.enum(["frequent", "deep"]);
export const WATER_STAGES = ["establishing", "growing", "finishing"] as const;
export type WaterStageName = (typeof WATER_STAGES)[number];

/** Inches a week in typical summer weather, unless a profile gives its own figure. */
export const WATER_INCHES = { none: 0, low: 0.5, moderate: 1, high: 1.5 } as const;
/** Weeks after sowing or planting out during which a plant counts as establishing. */
export const ESTABLISHING_DAYS = 21;
/** For crops that dry off: days before clear-out that watering stops. */
export const DRY_OFF_DAYS = 14;

const inches = z.number().positive().max(10).optional();
const Stage = z.object({ amount: WaterAmount, rhythm: WaterRhythm, inchesPerWeek: inches });
/** `none` means stop watering (drying off); the rhythm then doesn't apply. */
const FinishingStage = z.object({ amount: z.enum(["none", ...WaterAmount.options]), rhythm: WaterRhythm, inchesPerWeek: inches });

export const WaterNeed = z.object({
  establishing: Stage,
  growing: Stage,
  finishing: FinishingStage,
  establishingDays: z.number().int().positive().max(180).optional(),
  dryOffDays: z.number().int().positive().max(180).optional(),
  /** Where these came from: sourced figures, a judgement call, AI lookup, or the user. */
  source: z.enum(["researched", "estimate", "llm", "user"]),
  refs: z.array(StoredLink).default([]),
  notes: z.string().default(""),
});
export type WaterNeed = z.infer<typeof WaterNeed>;
export type WaterStageNeed = WaterNeed["finishing"];

export const AMOUNT_LABEL: Record<WaterStageNeed["amount"], string> = { none: "Stop watering", low: "Low", moderate: "Moderate", high: "High" };
export const RHYTHM_LABEL: Record<z.infer<typeof WaterRhythm>, string> = { frequent: "frequent and light", deep: "infrequent and deep" };

export const weeklyInches = (s: WaterStageNeed) => (s.amount === "none" ? 0 : s.inchesPerWeek ?? WATER_INCHES[s.amount]);

/** For example "High (about 1.5 in/week), infrequent and deep". */
export const describeWater = (s: WaterStageNeed) =>
  s.amount === "none" ? AMOUNT_LABEL.none : `${AMOUNT_LABEL[s.amount]} (about ${weeklyInches(s)} in/week), ${RHYTHM_LABEL[s.rhythm]}`;

/** Starting point when someone sets a need by hand. */
export const blankWater = (): WaterNeed => ({
  establishing: { amount: "moderate", rhythm: "frequent" },
  growing: { amount: "moderate", rhythm: "deep" },
  finishing: { amount: "moderate", rhythm: "deep" },
  source: "user", refs: [], notes: "",
});
