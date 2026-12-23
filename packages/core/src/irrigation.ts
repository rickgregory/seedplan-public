import { z } from "zod";

/**
 * Irrigation decision logic (pure; no I/O). The server feeds it sensor, forecast and run-history facts and acts on the answer.
 * Safety limits that must never be configurable away live here as constants.
 */

/** Hard ceiling for any single run, whatever a zone is configured to. Runs are always timed (never "stay on"). */
export const ABS_MAX_RUN_MINUTES = 120;
/** Never more than this many minutes of watering per zone per local day, even if configured higher. */
export const ABS_MAX_DAILY_MINUTES = 240;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM (24 hour)");

export const ZoneRules = z.object({
  /** Water when average soil moisture (%) is below this. */
  startBelowPct: z.number().min(1).max(99).default(30),
  /** Length of an automatic run. */
  minutes: z.number().int().min(1).max(ABS_MAX_RUN_MINUTES).default(20),
  /** Longest run allowed for this zone (also caps manual runs). */
  maxMinutes: z.number().int().min(1).max(ABS_MAX_RUN_MINUTES).default(45),
  maxDailyMinutes: z.number().int().min(1).max(ABS_MAX_DAILY_MINUTES).default(60),
  minHoursBetween: z.number().min(0).max(168).default(12),
  /** Automatic runs start only inside this local-time window (may cross midnight). */
  window: z.object({ start: hhmm.default("05:00"), end: hhmm.default("09:00") }).default({ start: "05:00", end: "09:00" }),
  /** Skip if the forecast for today or tomorrow has at least this much rain (inches), or the station already measured it today. */
  skipRainIn: z.number().min(0).max(5).default(0.1),
  /** Skip if the forecast low (or current temperature) is at or below this (°F), to protect drip lines from freezing. */
  freezeF: z.number().min(-20).max(60).default(34),
  /** Moisture readings older than this are not trusted. */
  maxDataAgeMin: z.number().int().min(1).max(240).default(30),
}).refine((r) => r.minutes <= r.maxMinutes, { message: "minutes must not exceed maxMinutes", path: ["minutes"] });
export type ZoneRules = z.infer<typeof ZoneRules>;

export const ZoneBed = z.object({ gardenId: z.number().int(), shapeId: z.string().min(1).max(40) });
export type ZoneBed = z.infer<typeof ZoneBed>;

export const ZoneConfig = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().min(1).max(60),
  enabled: z.boolean().default(true),
  /** Gateway sub-device (valve) id and model number (1 = WFC01 timer, 3 = WFC02 valve). */
  valve: z.object({ id: z.number().int().min(0), model: z.number().int().min(1).max(3) }),
  /** Ecowitt soil-moisture channels (WH51 channels 1–16) averaged for this zone. */
  moistureChannels: z.array(z.number().int().min(1).max(16)).min(1).max(16),
  rules: ZoneRules.prefault({}),
  /** Beds on the garden map this zone waters, used only to suggest rules. */
  beds: z.array(ZoneBed).max(24).optional(),
});
export type ZoneConfig = z.infer<typeof ZoneConfig>;

export type DecisionCode =
  | "water" | "moist-enough" | "no-data" | "stale-data" | "outside-window"
  | "cooldown" | "daily-cap" | "rain" | "freeze" | "running";

export type DecisionInput = {
  nowMs: number;
  timezone: string;
  /** Average of the zone's moisture channels, %, and how old the newest reading is. */
  moisturePct: number | null;
  dataAgeMin: number | null;
  /** Weather facts; any may be null when unavailable. */
  rain: { todayForecastIn: number | null; tomorrowForecastIn: number | null; stationTodayIn: number | null };
  temps: { forecastLowTodayF: number | null; forecastLowTomorrowF: number | null; nowF: number | null };
  /** Run history for this zone. */
  lastRunEndMs: number | null;
  minutesToday: number;
  running: boolean;
};

export type Decision = {
  /** True when soil is dry enough that this zone wants water (regardless of timing and weather). */
  needsWater: boolean;
  /** "water" only if it needs water and nothing blocks it right now. */
  action: "water" | "skip";
  code: DecisionCode;
  minutes: number;
  /** Plain-language reasons, most important first. */
  reasons: string[];
  /** Why it isn't watering now, if it needs water (empty otherwise). */
  blockers: DecisionCode[];
};

/** Local clock time pieces in an IANA timezone. */
export function localParts(ms: number, timezone: string): { date: string; minutes: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: +p.hour * 60 + +p.minute };
}

const toMin = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
/** True if `minutes` (local, 0–1439) lies in [start, end); windows may cross midnight. */
export function inWindow(minutes: number, w: { start: string; end: string }): boolean {
  const a = toMin(w.start), b = toMin(w.end);
  if (a === b) return false;
  return a < b ? minutes >= a && minutes < b : minutes >= a || minutes < b;
}

export function decide(input: DecisionInput, rules: ZoneRules): Decision {
  const r = ZoneRules.parse(rules);
  const base = { minutes: Math.min(r.minutes, r.maxMinutes), reasons: [] as string[], blockers: [] as DecisionCode[] };
  const skip = (code: DecisionCode, needsWater: boolean, reason: string): Decision =>
    ({ ...base, needsWater, action: "skip", code, reasons: [reason], blockers: needsWater && code !== "moist-enough" ? [code] : [] });

  if (input.moisturePct === null) return skip("no-data", false, "No soil-moisture reading for this zone's sensors yet.");
  if (input.dataAgeMin === null || input.dataAgeMin > r.maxDataAgeMin)
    return skip("stale-data", false, `The newest moisture reading is ${input.dataAgeMin === null ? "missing" : `${Math.round(input.dataAgeMin)} minutes old`} (limit ${r.maxDataAgeMin}); not trusting it.`);

  const needs = input.moisturePct < r.startBelowPct;
  if (!needs) return skip("moist-enough", false, `Soil moisture ${input.moisturePct.toFixed(0)}% is at or above the ${r.startBelowPct}% trigger.`);

  const blockers: { code: DecisionCode; why: string }[] = [];
  if (input.running) blockers.push({ code: "running", why: "This zone is already running." });
  const { minutes: clock } = localParts(input.nowMs, input.timezone);
  if (!inWindow(clock, r.window)) blockers.push({ code: "outside-window", why: `Outside the watering window (${r.window.start}–${r.window.end}).` });
  if (input.lastRunEndMs !== null && input.nowMs - input.lastRunEndMs < r.minHoursBetween * 3600_000)
    blockers.push({ code: "cooldown", why: `Watered ${((input.nowMs - input.lastRunEndMs) / 3600_000).toFixed(1)} h ago; waiting ${r.minHoursBetween} h between runs.` });
  const dailyCap = Math.min(r.maxDailyMinutes, ABS_MAX_DAILY_MINUTES);
  if (input.minutesToday + base.minutes > dailyCap)
    blockers.push({ code: "daily-cap", why: `${input.minutesToday} min already today; another ${base.minutes} would pass the ${dailyCap} min daily limit.` });
  const rainF = Math.max(input.rain.todayForecastIn ?? 0, input.rain.tomorrowForecastIn ?? 0);
  if (r.skipRainIn > 0 && (rainF >= r.skipRainIn || (input.rain.stationTodayIn ?? 0) >= r.skipRainIn))
    blockers.push({ code: "rain", why: (input.rain.stationTodayIn ?? 0) >= r.skipRainIn ? `Already ${input.rain.stationTodayIn!.toFixed(2)}″ of rain today.` : `Rain forecast (${rainF.toFixed(2)}″ today/tomorrow).` });
  const lows = [input.temps.forecastLowTodayF, input.temps.forecastLowTomorrowF, input.temps.nowF].filter((x): x is number => x !== null);
  if (lows.length && Math.min(...lows) <= r.freezeF)
    blockers.push({ code: "freeze", why: `Freezing risk (low ${Math.min(...lows).toFixed(0)}°F ≤ ${r.freezeF}°F).` });

  if (blockers.length) return { ...base, needsWater: true, action: "skip", code: blockers[0].code, reasons: [`Soil moisture ${input.moisturePct.toFixed(0)}% is below the ${r.startBelowPct}% trigger, but:`, ...blockers.map((b) => b.why)], blockers: blockers.map((b) => b.code) };
  return { ...base, needsWater: true, action: "water", code: "water", reasons: [`Soil moisture ${input.moisturePct.toFixed(0)}% is below the ${r.startBelowPct}% trigger; no rain or freeze expected.`] };
}

/** Clamp a requested run length to what this zone allows; throws on nonsense so it can't silently become something else. */
export function checkRunMinutes(requested: number, rules: Pick<ZoneRules, "maxMinutes">): number {
  if (!Number.isFinite(requested) || !Number.isInteger(requested) || requested < 1) throw new Error("Run length must be a whole number of minutes, at least 1.");
  const cap = Math.min(rules.maxMinutes, ABS_MAX_RUN_MINUTES);
  if (requested > cap) throw new Error(`Run length ${requested} min exceeds this zone's limit of ${cap} min.`);
  return requested;
}
