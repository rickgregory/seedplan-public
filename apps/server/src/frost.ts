import { allShapes, frostRisk, frostSummary, matchSeed, nightLow, plantingProfile, resolveProfile, type ForecastBundle, type FrostAlertSettings, type FrostPlant, type FrostTonight } from "@seedplan/core";
import { getBeds } from "./beds";
import * as D from "./db";
import { allGardens } from "./gardens";
import { allPlantings } from "./plantings";
import { getSetting, setSetting } from "./settings";
import { localHour } from "./station";
import { getNotify, notifyView, sendNotification } from "./tent";

/** Alerts go out while there's still time to cover things, and not in the middle of the night. */
const SEND_FROM = 8, SEND_TO = 22;
const EVERY_MS = 15 * 60_000;
type Saved = { alerts?: boolean; sent?: { night: string; level: "frost" | "close" } };

/** What tonight may do to the plants in the ground now. */
export function frostTonight(db: D.Db, fc: ForecastBundle | null, nowHour: string): FrostTonight {
  const names = new Map(getBeds(db).map((b) => [b.id, b.name])), crops = D.listCrops(db), varieties = D.listVarieties(db);
  const beds = new Map(allGardens(db).flatMap((g) => allShapes(g.nodes).map((s) => [`${g.id}:${s.id}`, (s.bedId && names.get(s.bedId)) || s.name || `Unnamed bed on ${g.name}`] as const)));
  const seeds = D.listSeedRows(db).map((s) => {
    const m = matchSeed(s, crops, varieties), crop = crops.find((c) => c.id === m.cropId);
    return { id: s.id, profile: crop ? resolveProfile(crop, varieties.find((v) => v.id === m.varietyId)) : null };
  });
  const low = fc && nightLow(fc, nowHour), plants: FrostPlant[] = [], unknown = new Set<string>();
  let inGround = 0;
  for (const p of allPlantings(db)) {
    const bed = beds.get(`${p.gardenId}:${p.shapeId}`);
    // A bed taken off the map keeps its records, but nothing is growing there.
    if (!bed || (p.status !== "growing" && p.status !== "harvesting")) continue;
    inGround++;
    const profile = plantingProfile(p, seeds, crops);
    if (!profile) { unknown.add(p.name); continue; }
    const risk = low && frostRisk(low.plantF, profile.frostTolerance);
    if (risk) plants.push({ plantingId: p.id, name: p.name, bed, gardenId: p.gardenId, shapeId: p.shapeId, tolerance: profile.frostTolerance, risk });
  }
  plants.sort((a, b) => (a.risk === b.risk ? a.name.localeCompare(b.name) : a.risk === "frost" ? -1 : 1));
  return { low, plants, unknown: [...unknown].sort(), inGround };
}

export type FrostDeps = { timezone: string; forecast: () => Promise<ForecastBundle>; fetchFn?: typeof fetch; now?: () => number };
export function createFrostWatch(db: D.Db, deps: FrostDeps) {
  const { forecast, fetchFn = fetch, now = Date.now } = deps; // the time zone can change, so it is read each time
  const saved = () => getSetting<Saved>(db, "frostWatch") ?? {};
  const settings = (): FrostAlertSettings => ({ alerts: saved().alerts !== false, notifyConfigured: notifyView(getNotify(db)).configured });
  const tonight = async () => frostTonight(db, await forecast().catch(() => null), localHour(now(), deps.timezone));
  let busy = false;
  /** One phone alert a night, and one more only if a near miss turns into frost. A failed send is tried again at the next check. */
  async function check(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const s = settings(), hour = +localHour(now(), deps.timezone).slice(11, 13);
      if (!s.alerts || !s.notifyConfigured || hour < SEND_FROM || hour >= SEND_TO) return;
      const { low, plants } = await tonight();
      if (!low || !plants.length) return;
      const level = plants[0].risk, sent = saved().sent;
      if (sent?.night === low.night && (sent.level === "frost" || level === "close")) return;
      const list = [...new Set(plants.filter((p) => p.risk === level).map((p) => `${p.name} (${p.bed})`))];
      const shown = list.slice(0, 8).join(", ") + (list.length > 8 ? ` and ${list.length - 8} more` : "");
      await sendNotification(getNotify(db), fetchFn, level === "frost" ? "Frost risk tonight" : "Close to frost tonight", `${frostSummary(low)} ${level === "frost" ? "Cover or bring in" : "Consider covering"}: ${shown}.`, level === "frost" ? "high" : "normal");
      setSetting(db, "frostWatch", { ...saved(), sent: { night: low.night, level } });
    } finally { busy = false; }
  }
  let timer: NodeJS.Timeout | null = null;
  const run = () => void check().catch((e) => console.warn("frost alert:", e instanceof Error ? e.message : e));
  return {
    tonight, settings, check,
    save(body: { alerts?: unknown }): FrostAlertSettings {
      if (typeof body.alerts !== "boolean") throw new Error('Send {"alerts": true or false}.');
      setSetting(db, "frostWatch", { ...saved(), alerts: body.alerts });
      return settings();
    },
    start() { if (!timer) { timer = setInterval(run, EVERY_MS); timer.unref(); run(); } },
  };
}
export type FrostWatch = ReturnType<typeof createFrostWatch>;
