/**
 * Types and display rules for the gateway monitor (what the Ecowitt gateway says about itself and its sensors).
 * Shared by the server, the web monitor and, later, the phone app.
 */
export type SensorStatus = "ok" | "warning" | "silent";
export type BatteryState = "ok" | "low" | "unknown";

export type GatewaySensor = {
  /** Stable key (model + hardware id). */
  key: string;
  id: string;
  model: string;
  /** The gateway's own name, e.g. "Soil moisture CH1". Kept as the sensor's identifier. */
  name: string;
  /** Your own name for it, if you've given it one. */
  friendlyName?: string;
  /** The bed it's assigned to, and that bed's low-moisture alert level. */
  bed?: string;
  bedLowMoisture?: number;
  channel: number | null;
  /** `raw` is the gateway's own value; `state` is "unknown" for sensor types whose encoding hasn't been confirmed. `volts` where the sensor reports it. */
  battery: { raw: string; state: BatteryState; volts?: number };
  /** 0–4 bars. */
  signal: number | null;
  rssi: number | null;
  /** Latest values; for a silent sensor, the last ones received. */
  readings: { label: string; value: string }[];
  /** False once the gateway no longer has this sensor registered. */
  listed: boolean;
  firstSeen: number;
  lastSeen: number | null;
  status: SensorStatus;
};

export type GatewayInfo = {
  model: string;
  firmware: string;
  updateAvailable: boolean;
  updateNotes: string | null;
  uptimeSec: number | null;
  /** The gateway's own built-in sensor. */
  indoor: { label: string; value: string }[];
};

export type GatewayValveState = { id: number; name: string; online: boolean; battery: number | null; signal: number | null; running: boolean | null };

export type GatewaySnapshot = {
  configured: boolean;
  host: string | null;
  alertsEnabled: boolean;
  /** A phone notification service is set up (shared with the grow tent). */
  notifyConfigured: boolean;
  /** Server time the snapshot was built; compare other times against this, not the viewer's clock. */
  now: number;
  checkedAt: number | null;
  reachable: boolean;
  lastReachableAt: number | null;
  error: string | null;
  gateway: GatewayInfo | null;
  sensors: GatewaySensor[];
  valves: GatewayValveState[];
};

export const WEAK_SIGNAL_BARS = 1;
export const SENSOR_NAME_MAX = 40;
export const sensorLabel = (s: { name: string; friendlyName?: string }) => s.friendlyName || s.name;
/** "Soil moisture CH1 in Front Yard Tomato" when it's in a bed. */
export const sensorPlace = (s: { name: string; friendlyName?: string; bed?: string }) => (s.bed ? `${sensorLabel(s)} in ${s.bed}` : sensorLabel(s));

/**
 * A rule-of-thumb reading of the soil sensor's 0–100 index. It is not a standard: the same number means different things in
 * different soil mixes. `below` is the first value that is no longer in the band.
 */
export const SOIL_BANDS = [
  { key: "dry", label: "Dry", range: "under 20%", below: 20 },
  { key: "drying", label: "Getting dry", range: "20–29%", below: 30 },
  { key: "moist", label: "Moist", range: "30–50%", below: 51 },
  { key: "very-moist", label: "Very moist", range: "51–60%", below: 61 },
  { key: "wet", label: "Wet", range: "over 60%", below: Infinity },
] as const;
export const soilBand = (pct: number) => SOIL_BANDS.find((b) => pct < b.below)!;
/** The moisture percentage among a sensor's readings, if it has one. */
export function moisturePct(readings: { label: string; value: string }[]): number | null {
  const v = parseFloat(readings.find((r) => r.label === "Moisture")?.value ?? "");
  return Number.isFinite(v) ? v : null;
}
/** The server checks every minute; older than this means the numbers on screen shouldn't be trusted. */
export const GATEWAY_STALE_MS = 3 * 60_000;

export const sensorStatus = (s: { heard: boolean; battery: BatteryState; signal: number | null }): SensorStatus =>
  !s.heard ? "silent" : s.battery === "low" || (s.signal !== null && s.signal <= WEAK_SIGNAL_BARS) ? "warning" : "ok";

export function agoText(then: number | null, now: number): string {
  if (then === null) return "never";
  const min = Math.floor(Math.max(0, now - then) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h ago`;
  return `${Math.floor(min / 1440)} days ago`;
}

export function durationText(seconds: number): string {
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

/** Everything worth showing at the top of a monitor screen, worst first. */
export function gatewayProblems(s: GatewaySnapshot): { level: "bad" | "warn"; text: string }[] {
  if (!s.configured) return [];
  const out: { level: "bad" | "warn"; text: string }[] = [];
  if (s.checkedAt !== null && !s.reachable) out.push({ level: "bad", text: `The gateway isn't answering. Last contact: ${agoText(s.lastReachableAt, s.now)}.` });
  else if (s.checkedAt !== null && s.now - s.checkedAt > GATEWAY_STALE_MS) out.push({ level: "bad", text: `The server last checked the gateway ${agoText(s.checkedAt, s.now)}.` });
  for (const x of s.sensors) if (x.status === "silent") out.push({ level: "bad", text: x.listed ? `${sensorPlace(x)} is silent. Last heard: ${agoText(x.lastSeen, s.now)}.` : `${sensorPlace(x)} is no longer registered on the gateway.` });
  for (const x of s.sensors) {
    if (x.status !== "warning") continue;
    if (x.battery.state === "low") out.push({ level: "warn", text: `${sensorPlace(x)}: low battery.` });
    if (x.signal !== null && x.signal <= WEAK_SIGNAL_BARS) out.push({ level: "warn", text: `${sensorPlace(x)}: weak signal (${x.signal} of 4).` });
  }
  for (const x of s.sensors) {
    const pct = moisturePct(x.readings);
    if (x.status !== "silent" && x.bed && x.bedLowMoisture !== undefined && pct !== null && pct < x.bedLowMoisture) out.push({ level: "warn", text: `Soil moisture in ${x.bed} is low (${pct}%).` });
  }
  return out;
}
