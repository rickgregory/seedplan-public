import { SENSOR_NAME_MAX, sensorLabel } from "@seedplan/core";
import type { Db } from "./db";
import { getSetting, setSetting } from "./settings";

/** Your own names for gateway sensors, keyed by model + hardware id, and which report fields each sensor feeds. */
export const getSensorNames = (db: Db): Record<string, string> => getSetting<Record<string, string>>(db, "sensorNames") ?? {};

/** Blank removes the name. */
export function setSensorName(db: Db, key: string, name: string) {
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (clean.length > SENSOR_NAME_MAX) throw new Error(`Keep the name to ${SENSOR_NAME_MAX} characters.`);
  const names = getSensorNames(db);
  if (clean) names[key] = clean;
  else delete names[key];
  setSetting(db, "sensorNames", names);
}

/** Ecowitt report fields a channel sensor sends. Only models listed here can be matched to a reading. */
const FIELDS: Record<string, (ch: number) => string[]> = {
  wh31: (ch) => [`temp${ch}f`, `humidity${ch}`],
  wh51: (ch) => [`soilmoisture${ch}`],
  wh34: (ch) => [`tf_ch${ch}`],
};

/**
 * Report field → the name to show for the sensor behind it: yours, else the gateway's. Empty until the gateway monitor has
 * seen the sensors. Where two sensors have used a channel, the one the gateway still lists wins.
 */
export function fieldNames(db: Db): Record<string, string> {
  const names = getSensorNames(db), out: Record<string, string> = {};
  const rows = (db.prepare("SELECT key, json FROM gateway_sensors ORDER BY first_seen, key").all() as { key: string; json: string }[])
    .map((r) => ({ key: r.key, ...(JSON.parse(r.json) as { model: string; name: string; channel: number | null; listed: boolean }) }))
    .sort((a, b) => Number(a.listed) - Number(b.listed));
  for (const s of rows) {
    if (s.channel === null) continue;
    for (const f of FIELDS[s.model]?.(s.channel) ?? []) out[f] = sensorLabel({ name: s.name, friendlyName: names[s.key] });
  }
  return out;
}
