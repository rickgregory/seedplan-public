import { BED_NAME_MAX, DEFAULT_LOW_MOISTURE, SOIL_SENSOR_KINDS, sensorLabel, type Bed, type BedsView } from "@seedplan/core";
import type { Db } from "./db";
import { getSensorNames } from "./sensor-names";
import { getSetting, setSetting } from "./settings";

/** Beds are kept in settings; their soil sensors are referenced by the gateway monitor's keys (model + hardware id). */
export const getBeds = (db: Db): Bed[] => getSetting<Bed[]>(db, "beds") ?? [];
export const bedOfSensor = (db: Db, key: string) => getBeds(db).find((b) => b.sensorKeys.includes(key)) ?? null;

const soilSensors = (db: Db) => {
  const names = getSensorNames(db);
  return (db.prepare("SELECT key, json FROM gateway_sensors ORDER BY first_seen, key").all() as { key: string; json: string }[]).flatMap((r) => {
    const s = JSON.parse(r.json) as { model: string; name: string };
    const kind = SOIL_SENSOR_KINDS[s.model];
    return kind ? [{ key: r.key, label: sensorLabel({ name: s.name, friendlyName: names[r.key] }), model: s.model, kind }] : [];
  });
};

export function bedsView(db: Db): BedsView {
  const beds = getBeds(db);
  return { beds, sensors: soilSensors(db).map((s) => ({ ...s, bedId: beds.find((b) => b.sensorKeys.includes(s.key))?.id ?? null })) };
}

/** Soil alert state belongs to one bed; it's cleared when what that bed watches changes. */
const clearAlerts = (db: Db, bedId: string) => db.prepare("DELETE FROM gateway_alerts WHERE key LIKE ?").run(`soil:${bedId}:%`);

/** Create (no id) or change a bed. Fields left out are kept. A sensor belongs to one bed, so assigning it here moves it. */
export function saveBed(db: Db, id: string | null, body: Record<string, unknown>): Bed {
  const beds = getBeds(db), cur = id ? beds.find((b) => b.id === id) : undefined;
  if (id && !cur) throw new Error("Unknown bed.");
  const next: Bed = cur ? { ...cur } : { id: `bed-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: "", sensorKeys: [], lowMoisture: DEFAULT_LOW_MOISTURE };
  if (!cur || body.name !== undefined) {
    next.name = String(body.name ?? "").replace(/\s+/g, " ").trim();
    if (!next.name) throw new Error("Give the bed a name.");
    if (next.name.length > BED_NAME_MAX) throw new Error(`Keep the name to ${BED_NAME_MAX} characters.`);
    if (beds.some((b) => b.id !== next.id && b.name.toLowerCase() === next.name.toLowerCase())) throw new Error(`There's already a bed called ${next.name}.`);
  }
  if (body.lowMoisture !== undefined) {
    const v = body.lowMoisture === null || body.lowMoisture === "" ? null : Number(body.lowMoisture);
    if (v !== null && !(v >= 1 && v <= 99)) throw new Error("The low-moisture alert must be from 1 to 99%, or blank for none.");
    next.lowMoisture = v;
  }
  if (body.sensorKeys !== undefined) {
    if (!Array.isArray(body.sensorKeys)) throw new Error("sensorKeys must be a list.");
    const known = new Set(soilSensors(db).map((s) => s.key));
    const keys = [...new Set(body.sensorKeys.map(String))];
    // A sensor already in this bed may stay even if the monitor has since lost track of it.
    if (keys.some((k) => !known.has(k) && !cur?.sensorKeys.includes(k))) throw new Error("Only soil sensors seen by the gateway monitor can be assigned.");
    next.sensorKeys = keys;
  }
  const others = beds.filter((b) => b.id !== next.id).map((b) => ({ ...b, sensorKeys: b.sensorKeys.filter((k) => !next.sensorKeys.includes(k)) }));
  setSetting(db, "beds", [...others, next].sort((a, b) => a.name.localeCompare(b.name)));
  for (const b of others) if (b.sensorKeys.length !== beds.find((x) => x.id === b.id)!.sensorKeys.length) clearAlerts(db, b.id);
  if (cur && (cur.lowMoisture !== next.lowMoisture || cur.sensorKeys.join() !== next.sensorKeys.join())) clearAlerts(db, next.id);
  return next;
}

export function deleteBed(db: Db, id: string) {
  setSetting(db, "beds", getBeds(db).filter((b) => b.id !== id));
  clearAlerts(db, id);
}

export function removeSensorFromBeds(db: Db, key: string) {
  const bed = bedOfSensor(db, key);
  if (bed) saveBed(db, bed.id, { sensorKeys: bed.sensorKeys.filter((k) => k !== key) });
}
