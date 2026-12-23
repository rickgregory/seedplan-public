import { addDays, allShapes, daylightHours, moisturePct, soilTempF, SOIL_SENSOR_KINDS, GATEWAY_STALE_MS, sensorLabel, type BedIrrigation, type Evaporation, type ForecastBundle, type GatewaySnapshot, type Measured, type YardView } from "@seedplan/core";
import { getBeds } from "./beds";
import { allGardens } from "./gardens";
import type { Db } from "./db";
import { localDate, stationDays, type StationService } from "./station";

/**
 * The yard overview: general conditions (your station where it measures them, the forecast otherwise) and each bed's soil
 * sensors as the gateway monitor last read them. The beds don't depend on the weather service being reachable.
 */
export function yardView(db: Db, { timezone: tz, lat }: { timezone: string; lat: number }, deps: { station: ReturnType<StationService["liveView"]>; forecast: ForecastBundle | null; irrigation?: BedIrrigation[]; evaporation?: Evaporation | null; gateway: GatewaySnapshot; now: number }): YardView {
  const { station: st, forecast: fc, gateway, now } = deps;
  const own = st.configured && !st.stale ? st.current : null;
  const pick = (mine: number | null | undefined, model: number | null | undefined): Measured =>
    typeof mine === "number" ? { value: mine, source: "station" } : typeof model === "number" ? { value: model, source: "forecast" } : null;

  const today = localDate(now, tz), before = [1, 2, 3, 4, 5, 6].map((n) => addDays(today, -n));
  // Never mix the two sources within one total: your gauge only counts if it covers all seven days.
  const gauge = new Map(stationDays(db, 10).map((d) => [d.date, d.rainIn]));
  const gaugeDays = typeof own?.rainTodayIn === "number" ? before.map((d) => gauge.get(d)) : [];
  const model = new Map((fc?.past ?? []).map((d) => [d.date, d.precip]));
  const sum = (xs: (number | null | undefined)[]) => (xs.length && xs.every((x) => typeof x === "number") ? (xs as number[]).reduce((a, b) => a + b, 0) : null);
  const fresh = fc && fc.today === today ? fc : null;
  const rain7dIn = pick(
    gaugeDays.length ? sum([own!.rainTodayIn, ...gaugeDays]) : null,
    sum([fresh?.rainSoFarIn, ...before.map((d) => model.get(d))]),
  );

  const stale = !gateway.reachable || gateway.checkedAt === null || now - gateway.checkedAt > GATEWAY_STALE_MS;
  const byKey = new Map(gateway.sensors.map((s) => [s.key, s]));
  const beds = getBeds(db);
  const assigned = new Set(beds.flatMap((b) => b.sensorKeys));
  // Which canvas draws each bed; a save refuses two shapes for one bed, so the first found is the only one.
  const drawnOn = new Map<string, { id: number; name: string }>();
  for (const g of allGardens(db)) for (const s of allShapes(g.nodes)) if (s.bedId && !drawnOn.has(s.bedId)) drawnOn.set(s.bedId, { id: g.id, name: g.name });
  return {
    now,
    general: {
      airTempF: pick(own?.tempF, fresh?.current.temp),
      windMph: pick(own?.windMph, fresh?.current.windMph),
      gustMph: own?.gustMph ?? null,
      rainTodayIn: pick(own?.rainTodayIn, fresh?.rainSoFarIn),
      rain7dIn,
      evaporation: deps.evaporation ?? null,
      daylightHours: daylightHours(lat, today),
      sunshineHours: fresh?.sunshineHours ?? null,
    },
    irrigation: deps.irrigation ?? [],
    beds: beds.map((b) => ({
      id: b.id, name: b.name, lowMoisture: b.lowMoisture, map: drawnOn.get(b.id) ?? null,
      readings: b.sensorKeys.flatMap((key) => {
        const s = byKey.get(key), kind = s && SOIL_SENSOR_KINDS[s.model];
        if (!s || !kind) return [];
        return [{ key, label: sensorLabel(s), kind, value: kind === "moisture" ? moisturePct(s.readings) : soilTempF(s.readings), stale: stale || s.status === "silent", lastSeen: s.lastSeen }];
      }),
    })),
    unassignedSoilSensors: gateway.sensors.filter((s) => SOIL_SENSOR_KINDS[s.model] && !assigned.has(s.key)).length,
  };
}
