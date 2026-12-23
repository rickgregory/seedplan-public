/**
 * The "When to plant" fields of every plant profile as CSV, for editing in a spreadsheet and reading back in.
 * Columns are found by their heading, so they can be reordered or left out (a missing column changes nothing).
 */
import { parseCsv } from "./csv";
import { firstPlanting, type PlantBy } from "./plantby";
import type { CropProfile } from "./schemas";

const SEASONS = ["spring", "summer", "fall", "winter"] as const;
const FROST = ["tender", "half-hardy", "hardy", "very-hardy"] as const;
const MMDD = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const MATURITY_FROM_LABEL = { sow: "Direct sow", transplant: "Transplant" } as const;

/** The editable columns, in order. */
const COLUMNS = [
  "Plant ID", "Plant", "Spring", "Summer", "Fall", "Winter", "Direct sow", "Transplant", "Frost tolerance", "Grows through summer", "Hardy to °F",
  "Weeks indoors min", "Weeks indoors max", "Days to maturity min", "Days to maturity max", "Maturity counted from", "Harvest days min", "Harvest days max",
  "Succession days", "Fall delay days", "Plant from spring (MM-DD)", "Plant by spring (MM-DD)", "Plant from fall (MM-DD)", "Plant by fall (MM-DD)", "Direct sow by fall (MM-DD)",
] as const;
/** Written for reference; ignored when reading back. */
const CALCULATED = ["Calculated first planting spring", "Calculated plant-by spring", "Calculated first planting summer", "Calculated plant-by summer",
  "Calculated first planting fall", "Calculated plant-by fall"] as const;

const cell = (v: unknown) => {
  const s = v === undefined || v === null || (typeof v === "number" && !Number.isFinite(v)) ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const yes = (b: boolean | undefined) => (b ? "yes" : "no");

/** The next calculated plant-by date for each season, from `plantBy` (soonest first). */
export function nextPlantBy(dates: PlantBy[] | undefined): Partial<Record<"spring" | "summer" | "fall", string>> {
  const out: Partial<Record<"spring" | "summer" | "fall", string>> = {};
  for (const d of dates ?? []) if (!out[d.season]) out[d.season] = d.date;
  return out;
}
/** The next planting season's first and last calculated dates, for each season. */
export function nextPlanting(dates: PlantBy[] | undefined): Partial<Record<"spring" | "summer" | "fall", { from?: string; by: string }>> {
  const out: Partial<Record<"spring" | "summer" | "fall", { from?: string; by: string }>> = {};
  for (const d of dates ?? []) if (!out[d.season]) out[d.season] = { from: firstPlanting(d), by: d.date };
  return out;
}

export function profilesToCsv(crops: CropProfile[], plantBy: Record<string, PlantBy[] | undefined> = {}): string {
  const rows = crops.map((c) => {
    const next = nextPlanting(plantBy[c.id]);
    return [
      c.id, c.name, ...SEASONS.map((s) => yes(c.seasons.includes(s))), yes(c.directSow), yes(c.transplant), c.frostTolerance,
      c.frostTolerance === "tender" ? "" : yes(c.summerTolerant), c.frostTolerance === "tender" ? "" : c.hardyToF,
      c.weeksIndoors?.min, c.weeksIndoors?.max, c.daysToMaturity.min, c.daysToMaturity.max, MATURITY_FROM_LABEL[c.daysToMaturity.from],
      c.harvestDays?.min, c.harvestDays?.max, c.successionDays, c.fallDaysAdjust, c.plantFrom, c.plantBy, c.plantFromFall, c.plantByFall, c.sowByFall,
      next.spring?.from, next.spring?.by, next.summer?.from, next.summer?.by, next.fall?.from, next.fall?.by,
    ].map(cell).join(",");
  });
  return [[...COLUMNS, ...CALCULATED].map(cell).join(","), ...rows].join("\r\n") + "\r\n";
}

export type ProfileCsvResult = {
  /** Profiles the file changes, by id, with the file's values applied. */
  changed: Record<string, CropProfile>;
  /** Rows matched to a plant that change nothing. */
  same: number;
  /** Problems, one line each; a value that can't be read is skipped and the rest of its row still applies. */
  problems: string[];
};

/**
 * Reads a CSV written by profilesToCsv (or edited from one) against the current profiles. Rows are matched by
 * "Plant ID", or by "Plant" name when there's no ID. Nothing is saved: the caller shows the changes for review.
 */
export function profilesFromCsv(text: string, crops: CropProfile[]): ProfileCsvResult {
  const [head, ...body] = parseCsv(text);
  if (!head) return { changed: {}, same: 0, problems: ["The file is empty."] };
  const at = new Map(head.map((h, i) => [h.trim().toLowerCase(), i]));
  const col = (name: string) => at.get(name.toLowerCase());
  if (col("Plant ID") === undefined && col("Plant") === undefined) return { changed: {}, same: 0, problems: ["The file needs a \"Plant ID\" or \"Plant\" column."] };
  const known = COLUMNS.slice(2).filter((c) => col(c) !== undefined).length;
  if (!known) return { changed: {}, same: 0, problems: ["None of the When to plant columns were found. Start from an exported file."] };

  const byId = new Map(crops.map((c) => [c.id, c])), byName = new Map(crops.map((c) => [c.name.toLowerCase(), c]));
  const result: ProfileCsvResult = { changed: {}, same: 0, problems: [] };
  body.forEach((row, n) => {
    const get = (name: string) => { const i = col(name); return i === undefined ? undefined : (row[i] ?? "").trim(); };
    const id = get("Plant ID"), name = get("Plant");
    const crop = (id && byId.get(id)) || (!id && name ? byName.get(name.toLowerCase()) : undefined);
    const line = `Row ${n + 2}`;
    if (!crop) { result.problems.push(`${line}: no plant ${id ? `with ID "${id}"` : `called "${name ?? ""}"`}; skipped.`); return; }
    const p: CropProfile = structuredClone(crop);
    const bad = (what: string, v: string, want: string) => result.problems.push(`${line} (${crop.name}): ${what} "${v}" isn't ${want}; left as it was.`);
    const bool = (label: string, apply: (b: boolean) => void) => {
      const v = get(label);
      if (v === undefined || v === "") return;
      const s = v.toLowerCase();
      if (["yes", "y", "true", "1", "x"].includes(s)) apply(true); else if (["no", "n", "false", "0"].includes(s)) apply(false); else bad(label, v, "yes or no");
    };
    /** Blank clears an optional number; a required one stays as it was. */
    const num = (label: string, apply: (n: number | undefined) => void, required = false) => {
      const v = get(label);
      if (v === undefined) return;
      if (v === "") { if (!required) apply(undefined); return; }
      const x = Number(v);
      if (Number.isFinite(x)) apply(x); else bad(label, v, "a number");
    };
    for (const s of SEASONS) bool(s[0].toUpperCase() + s.slice(1), (b) => { p.seasons = b ? [...new Set([...p.seasons, s])] : p.seasons.filter((x) => x !== s); });
    if (!p.seasons.length) { result.problems.push(`${line} (${crop.name}): every season is "no"; seasons left as they were.`); p.seasons = crop.seasons; }
    bool("Direct sow", (b) => { p.directSow = b; });
    bool("Transplant", (b) => { p.transplant = b; });
    const frost = get("Frost tolerance");
    if (frost) { const f = frost.toLowerCase().replace(/\s+/g, "-"); if ((FROST as readonly string[]).includes(f)) p.frostTolerance = f as CropProfile["frostTolerance"]; else bad("Frost tolerance", frost, FROST.join(", ")); }
    const tender = p.frostTolerance === "tender";
    if (!tender) {
      // Absent means no, so only a change is written.
      bool("Grows through summer", (b) => { if (b !== !!p.summerTolerant) p.summerTolerant = b; });
      num("Hardy to °F", (x) => { if (x !== p.hardyToF && !(x === undefined && p.hardyToF == null)) { p.hardyToF = x ?? null; delete p.hardyNote; delete p.hardySource; } });
    }
    const pair = (lo: string, hi: string, now: { min: number; max: number } | undefined, apply: (r: { min: number; max: number } | undefined) => void) => {
      let min = now?.min, max = now?.max;
      num(lo, (x) => { min = x; }); num(hi, (x) => { max = x; });
      if (min === undefined && max === undefined) { apply(undefined); return; }
      apply({ min: min ?? max!, max: max ?? min! });
    };
    pair("Weeks indoors min", "Weeks indoors max", p.weeksIndoors, (r) => { p.weeksIndoors = r; });
    num("Days to maturity min", (x) => { p.daysToMaturity = { ...p.daysToMaturity, min: x! }; }, true);
    num("Days to maturity max", (x) => { p.daysToMaturity = { ...p.daysToMaturity, max: x! }; }, true);
    const from = get("Maturity counted from");
    if (from) {
      const f = from.toLowerCase();
      if (f === "direct sow" || f === "sow" || f === "sowing") p.daysToMaturity = { ...p.daysToMaturity, from: "sow" };
      else if (f === "transplant" || f === "transplanting") p.daysToMaturity = { ...p.daysToMaturity, from: "transplant" };
      else bad("Maturity counted from", from, "Direct sow or Transplant");
    }
    pair("Harvest days min", "Harvest days max", p.harvestDays, (r) => {
      if (JSON.stringify(r) !== JSON.stringify(p.harvestDays)) { p.harvestDays = r; p.harvestSource = r ? "user" : undefined; }
    });
    num("Succession days", (x) => { p.successionDays = x; });
    num("Fall delay days", (x) => { p.fallDaysAdjust = x ?? 0; });
    for (const [label, key] of [["Plant from spring (MM-DD)", "plantFrom"], ["Plant by spring (MM-DD)", "plantBy"], ["Plant from fall (MM-DD)", "plantFromFall"], ["Plant by fall (MM-DD)", "plantByFall"], ["Direct sow by fall (MM-DD)", "sowByFall"]] as const) {
      const v = get(label);
      if (v === undefined || tender) continue;
      if (v === "") delete p[key]; else if (MMDD.test(v)) p[key] = v; else bad(label, v, "a date as MM-DD");
    }
    if (p.harvestSource === undefined) delete p.harvestSource;
    if (p.summerTolerant === undefined) delete p.summerTolerant;
    if (JSON.stringify(normal(p)) === JSON.stringify(normal(crop))) result.same++; else result.changed[crop.id] = p;
  });
  return result;
}

/** Same fields, same order, absent and undefined alike: for telling whether a row changed anything. */
function normal(c: CropProfile) {
  return JSON.parse(JSON.stringify({ ...c, seasons: SEASONS.filter((s) => c.seasons.includes(s)) }));
}
