/**
 * Vapor pressure deficit (VPD): how strongly the air pulls water out of leaves. Low VPD (humid, cool) invites mold and
 * slows growth; high VPD (dry, warm) makes plants close their stomata and stress. Units are kPa; temperatures °F.
 */

/** Saturation vapor pressure (kPa) at a temperature in °C — Tetens equation (accurate to ~0.1% from 0 to 50°C). */
export const svpKpa = (tempC: number) => 0.61078 * Math.exp((17.27 * tempC) / (tempC + 237.3));

/**
 * VPD = saturation pressure at the LEAF temperature − the air's actual vapor pressure.
 * `leafOffsetF` is leaf minus air temperature (0 = "air VPD", what most meters show; a transpiring canopy often runs a few °F cooler).
 */
export function vpdKpa(airTempF: number, humidityPct: number, leafOffsetF = 0): number {
  const airC = ((airTempF - 32) * 5) / 9, leafC = airC + (leafOffsetF * 5) / 9;
  return Math.max(0, svpKpa(leafC) - (svpKpa(airC) * humidityPct) / 100);
}

export type VpdStage = "seedling" | "veg" | "citrus" | "fruit" | "custom";
export const VPD_STAGES: Record<Exclude<VpdStage, "custom">, { label: string; min: number; max: number; note: string }> = {
  seedling: { label: "Seedlings & cuttings", min: 0.4, max: 0.8, note: "Small roots can't keep up with high transpiration. Widely quoted range (Trimleaf, Toledo Indoor Garden)." },
  veg: { label: "Vegetative growth", min: 0.8, max: 1.2, note: "Widely quoted range for leafy growth (Trimleaf, Toledo Indoor Garden)." },
  citrus: { label: "Citrus, overwintering indoors", min: 0.7, max: 1.4, note: "Derived, not a published citrus VPD: Maryland Extension suggests about 50–60% humidity at 65–75°F, which works out to roughly 0.7–1.4 kPa." },
  fruit: { label: "Flowering & fruiting", min: 1.2, max: 1.6, note: "Widely quoted range for mid to late flowering (Trimleaf, Toledo Indoor Garden)." },
};
export const isVpdStage = (s: string): s is VpdStage => s === "custom" || s in VPD_STAGES;
