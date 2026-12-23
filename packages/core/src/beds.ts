/**
 * Garden beds: named places that soil sensors are assigned to. Shared by the server and the web app.
 */
export const BED_NAME_MAX = 40;
/** Starting point for a new bed's low-moisture alert: the top of the "Dry" band. */
export const DEFAULT_LOW_MOISTURE = 20;

export type SoilKind = "moisture" | "temp";
/** What each sensor model can tell about a bed. Only these can be assigned. (WN34 untested on real hardware.) */
export const SOIL_SENSOR_KINDS: Record<string, SoilKind> = { wh51: "moisture", wh34: "temp" };

export type Bed = { id: string; name: string; sensorKeys: string[]; /** Alert when soil moisture drops below this %, or null for no alert. */ lowMoisture: number | null };
export type SoilSensorOption = { key: string; label: string; model: string; kind: SoilKind; bedId: string | null };
export type BedsView = { beds: Bed[]; sensors: SoilSensorOption[] };

export type BedReading = {
  key: string; label: string; kind: SoilKind;
  /** % for moisture, °F for temperature; null when there's nothing to show. */
  value: number | null;
  /** The sensor isn't reporting, or the server can't reach the gateway: `value` is the last one received. */
  stale: boolean;
  lastSeen: number | null;
};
/** `map` is the garden-map canvas whose shape draws this bed, if one does. */
export type YardBed = { id: string; name: string; lowMoisture: number | null; readings: BedReading[]; map: { id: number; name: string } | null };

export type YardSource = "station" | "forecast";
export type Measured = { value: number; source: YardSource } | null;
/** Inches of reference evapotranspiration: over the last seven days, and in an average July or August week here. */
export type Evaporation = { recentIn: number; typicalIn: number };
/** Valve minutes a mapped bed got from Seedplan's own runs, today so far plus the six days before (the days its rain is counted over). */
export type BedIrrigation = { gardenId: number; shapeId: string; minutes: number; /** Minutes of runs whose finish couldn't be confirmed: not in `minutes`. */ unconfirmed: number };
export type YardView = {
  now: number;
  general: {
    airTempF: Measured;
    windMph: Measured;
    gustMph: number | null;
    rainTodayIn: Measured;
    /** Today so far plus the six days before. */
    rain7dIn: Measured;
    evaporation: Evaporation | null;
    /** Sunrise to sunset today, and how much of it the forecast expects to be sunny. */
    daylightHours: number;
    sunshineHours: number | null;
  };
  /** One entry for each bed an irrigation zone waters. */
  irrigation: BedIrrigation[];
  beds: YardBed[];
  unassignedSoilSensors: number;
};

/** Which part of the yard a bed is in, taken from its name. Anything that says neither "front" nor "back" is "other". */
export const BED_AREAS = [["front", "Front yard"], ["back", "Backyard"], ["other", "Other beds"]] as const;
export type BedArea = (typeof BED_AREAS)[number][0];
export const bedArea = (name: string): BedArea => (/\bfront/i.test(name) ? "front" : /\bback/i.test(name) ? "back" : "other");

export type BedGroup<B> = { key: string; title: string; beds: B[] };
/**
 * Beds grouped by the garden map they are drawn on, in the maps' own order, so renaming a bed never moves it. A bed on no
 * map falls back to its name: it joins the one map whose name says the same part of the yard ("Front Yard" for a
 * "Front bed"), or else a group of its own (Front yard, Backyard, Other beds) after the maps.
 */
export function bedGroups<B extends { name: string; map: { id: number; name: string } | null }>(beds: B[]): BedGroup<B>[] {
  const maps = new Map<number, BedGroup<B>>();
  for (const b of [...beds].filter((b) => b.map).sort((x, y) => x.map!.id - y.map!.id)) {
    const g = maps.get(b.map!.id) ?? { key: `map-${b.map!.id}`, title: b.map!.name, beds: [] };
    g.beds.push(b);
    maps.set(b.map!.id, g);
  }
  const mapped = [...maps.values()], rest = new Map<BedArea, BedGroup<B>>();
  for (const b of beds.filter((b) => !b.map)) {
    const area = bedArea(b.name), same = area === "other" ? [] : mapped.filter((g) => bedArea(g.title) === area);
    if (same.length === 1) { same[0].beds.push(b); continue; }
    const g = rest.get(area) ?? { key: area, title: BED_AREAS.find(([a]) => a === area)![1], beds: [] };
    g.beds.push(b);
    rest.set(area, g);
  }
  const fallback = BED_AREAS.flatMap(([a]) => (rest.has(a) ? [rest.get(a)!] : []));
  const groups = [...mapped, ...fallback];
  // With nothing to tell apart, a lone "Other beds" is just the beds.
  if (groups.length === 1 && groups[0].key === "other") groups[0].title = "Beds";
  return groups;
}

/** A "Temperature" reading such as "61.3°F" or "16.3°C", in °F. */
export function soilTempF(readings: { label: string; value: string }[]): number | null {
  const text = readings.find((r) => r.label === "Temperature")?.value ?? "";
  const v = parseFloat(text);
  return !Number.isFinite(v) ? null : /C\s*$/.test(text) ? v * 1.8 + 32 : v;
}
