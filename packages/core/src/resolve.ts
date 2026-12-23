import { CropProfile, ResolvedProfile, SeedInput, VarietyProfile, mergeProfile } from "./schemas";

const norm = (s: string) =>
  s.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s(hybrid|f1|organic)$/, "").trim();

/** Map a seed row to a crop (and variety) record, or nulls if no profile exists yet ("needs data"). */
export function matchSeed(
  seed: Pick<SeedInput, "plant" | "variety">,
  crops: CropProfile[],
  varieties: VarietyProfile[],
): { cropId: string | null; varietyId: string | null } {
  const plant = norm(seed.plant);
  const variety = norm(seed.variety);

  if (variety) {
    // Variety rows that explicitly claim this Plant name win (e.g. Plant "Mint" + "Green Perilla").
    const claimed = varieties.find(
      (v) => norm(v.name) === variety && v.matchPlants.some((p) => norm(p) === plant),
    );
    if (claimed) return { cropId: claimed.cropId, varietyId: claimed.id };
  }

  const crop = crops.find((c) => norm(c.name) === plant || c.id === plant.replace(/ /g, "-") || c.aliases.some((a) => norm(a) === plant));
  if (!crop) return { cropId: null, varietyId: null };
  const v = variety ? varieties.find((x) => x.cropId === crop.id && norm(x.name) === variety) : undefined;
  return { cropId: crop.id, varietyId: v?.id ?? null };
}

export function resolveProfile(crop: CropProfile, variety?: VarietyProfile | null): ResolvedProfile {
  const { id, name, latin, family, aliases, source, reviewed, refs, ...fields } = crop;
  void name; void latin; void family; void aliases; void refs;
  const merged = variety ? mergeProfile(fields, variety.overrides) : fields;
  return {
    ...merged,
    cropId: id,
    varietyId: variety?.id,
    source: variety ? variety.source : source,
    reviewed: variety ? variety.reviewed && reviewed : reviewed,
  };
}

/** Months past the entered date before we warn. Seed declines gradually, so only flag well-aged packets. */
export const VIABILITY_WARN_MONTHS = 36;

export function viabilityWarning(
  seed: Pick<SeedInput, "expirationDate">,
  _profile?: unknown,
  now: Date = new Date(),
): string | null {
  const m = seed.expirationDate.match(/^(\d{4})-(\d{2})/);
  if (!m) return null;
  const monthsPast = (now.getUTCFullYear() - Number(m[1])) * 12 + (now.getUTCMonth() + 1 - Number(m[2]));
  if (monthsPast < VIABILITY_WARN_MONTHS) return null;
  return `${Math.floor(monthsPast / 12)}+ years past the date entered — germination may be reduced; sow thickly or test first`;
}
