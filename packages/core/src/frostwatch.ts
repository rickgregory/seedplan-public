/**
 * Frost tonight, for what is in the ground now. Forecast air temperatures are for 2 m up; on a clear, still night leaves
 * lose heat to the sky and end up colder than that, so the night's lows are lowered by an estimate before being compared
 * with what each plant stands. (The size of the allowance follows the Hortulus project's.)
 */
import { addDays } from "./dates";
import { NIGHT_FROM, NIGHT_TO } from "./planner";
import type { ForecastBundle } from "./openmeteo";
import type { ResolvedProfile } from "./schemas";

/** Rule-of-thumb °F at the plant where damage starts, for plants settled in the ground. */
export const FROST_DAMAGE_F: Record<ResolvedProfile["frostTolerance"], number> = { tender: 32, "half-hardy": 28, hardy: 24, "very-hardy": 15 };
/** Forecast lows are often a few degrees out, so a near miss is worth saying. */
export const FROST_MARGIN_F = 3;
/** After this the sun is taken to be warming the leaves again. */
const SUN_UP = 8;
/** A forecast older than this isn't tonight's. */
const STALE_HOURS = 12;

/** How much colder than the air a plant may get, °F; null when cloud or wind isn't forecast. */
export function skyChill(cloudPct: number | null | undefined, windMph: number | null | undefined): number | null {
  if (cloudPct == null || windMph == null) return null;
  if (cloudPct < 30 && windMph < 5) return 3.6;
  return cloudPct < 60 && windMph < 9 ? 1.8 : 0.5;
}

export type NightLow = {
  /** The morning it ends. */
  night: string;
  /** Lowest forecast air temperature, °F. */
  airF: number;
  /** Lowest estimate at the plant, °F, and the hour it comes. */
  plantF: number; hour: string;
  /** Some hours had no cloud or wind forecast, so no allowance was made for them. */
  chillUnknown: boolean;
};
/** The night now under way or coming next, from `nowHour` ("YYYY-MM-DDTHH", local) on; null when the forecast doesn't cover it. */
export function nightLow(fc: Pick<ForecastBundle, "hourlyTemp" | "current">, nowHour: string): NightLow | null {
  const today = nowHour.slice(0, 10), night = +nowHour.slice(11, 13) < NIGHT_TO ? today : addDays(today, 1);
  const at = (h: string) => Date.parse(`${h.slice(0, 13)}:00Z`) / 3_600_000;
  if (at(nowHour) - at(fc.current.time) > STALE_HOURS) return null;
  const from = `${addDays(night, -1)}T${NIGHT_FROM}`, to = `${night}T${String(NIGHT_TO).padStart(2, "0")}`;
  const hours = (fc.hourlyTemp ?? []).filter((h) => h.hour >= from && h.hour >= nowHour && h.hour < to);
  const start = from > nowHour ? from : nowHour;
  if (!hours.length || hours.length < at(to) - at(start)) return null;
  let low: { plantF: number; hour: string } | null = null, chillUnknown = false;
  for (const h of hours) {
    const sun = h.hour.slice(0, 10) === night && +h.hour.slice(11, 13) >= SUN_UP, chill = sun ? 0 : skyChill(h.cloud, h.windMph);
    if (chill === null) chillUnknown = true;
    const plantF = h.temp - (chill ?? 0);
    if (!low || plantF < low.plantF) low = { plantF, hour: h.hour };
  }
  return { night, airF: Math.min(...hours.map((h) => h.temp)), ...low!, chillUnknown };
}

export type FrostRisk = "frost" | "close";
export function frostRisk(plantF: number, tolerance: ResolvedProfile["frostTolerance"]): FrostRisk | null {
  const f = FROST_DAMAGE_F[tolerance];
  return plantF <= f ? "frost" : plantF <= f + FROST_MARGIN_F ? "close" : null;
}

export type FrostPlant = { plantingId: number; name: string; bed: string; gardenId: number; shapeId: string; tolerance: ResolvedProfile["frostTolerance"]; risk: FrostRisk };
export type FrostTonight = {
  /** null: no usable forecast for tonight, so nothing is known. */
  low: NightLow | null;
  /** Plants in the ground that tonight may hurt, worst first. */
  plants: FrostPlant[];
  /** Plants in the ground with no profile, so how much cold they stand isn't known. */
  unknown: string[];
  /** Plantings in the ground, at risk or not. */
  inGround: number;
};
export type FrostAlertSettings = { alerts: boolean; notifyConfigured: boolean };

const deg = (f: number) => `${Math.round(f)}°F`;
const clock = (hour: string) => { const h = +hour.slice(11, 13); return `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`; };
export function frostSummary(low: NightLow): string {
  return `Forecast low ${deg(low.airF)}; plants may get down to about ${deg(low.plantF)}, coldest around ${clock(low.hour)}.`;
}
export function frostReasons(low: NightLow): string[] {
  const colder = low.airF - low.plantF;
  return [
    low.chillUnknown ? "Cloud or wind isn't forecast for part of the night. On a clear, still night plants can get about 4°F colder than the forecast; that isn't allowed for in those hours."
      : colder >= 1 ? "Plants lose heat to a clear, still sky and can end up colder than the air. The estimate allows for the cloud and wind forecast."
        : "Cloud or wind should keep plants close to the air temperature.",
    `Damage is taken to start at about ${FROST_DAMAGE_F.tender}°F for tender plants, ${FROST_DAMAGE_F["half-hardy"]}°F for half-hardy, ${FROST_DAMAGE_F.hardy}°F for hardy and ${FROST_DAMAGE_F["very-hardy"]}°F for very hardy. Within ${FROST_MARGIN_F}°F of that is called close. Seedlings and new transplants stand less.`,
    "These are estimates. Low spots get colder than the forecast; ground beside a wall or under cover stays warmer.",
  ];
}
