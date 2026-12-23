import { describe, expect, it } from "vitest";
import * as D from "./db";
import { createGarden, saveGarden } from "./gardens";
import { buildApp } from "./index";
import { createPlanting } from "./plantings";
import type { WeatherService } from "./weather";

/** A mild, dry week, so the test doesn't wait for a real forecast. */
const weather = {
  location: { name: "Test", lat: 47.6, lon: -122.3, timezone: "UTC" },
  forecast: async () => ({ forecast: Array.from({ length: 7 }, (_, i) => ({ date: new Date(Date.now() + i * 86400000).toISOString().slice(0, 10), tmin: 50, tmax: 70, precip: 0 })) }),
} as unknown as WeatherService;

describe("zone suggestions API", () => {
  const setup = () => {
    const db = D.openDb(":memory:"); D.loadCurated(db);
    const g = createGarden(db, { name: "Yard", widthIn: 240, heightIn: 240 });
    saveGarden(db, g.id, { name: "Yard", widthIn: 240, heightIn: 240, revision: g.revision, nodes: [{ id: "a", name: "Bed A", kind: "bed", type: "rect", x: 0, y: 0, w: 96, h: 48, drip: { emitterIn: 12, lineIn: 12, gph: 0.9 } }] });
    createPlanting(db, g.id, { shapeId: "a", name: "Spinach", cropId: "spinach", patch: { x: 0, y: 0, w: 24, h: 24 }, method: "direct", date: "2026-01-01", status: "growing", plantedOn: "2026-01-01" });
    const app = buildApp(db, weather);
    const zone = { name: "Zone", valve: { id: 1, model: 1 }, moistureChannels: [1], beds: [{ gardenId: g.id, shapeId: "a" }] };
    return { app, zone };
  };
  const put = (app: ReturnType<typeof buildApp>, id: string, payload: object) => app.inject({ method: "PUT", url: `/api/irrigation/zones/${id}`, payload });

  it("changes nothing until applied, then only the three suggested rules", async () => {
    const { app, zone } = setup();
    await put(app, "z", zone);
    const rules = (await app.inject({ url: "/api/irrigation/suggestions" })).json().zones.z.rules;
    expect(rules).toEqual({ startBelowPct: 35, minutes: 21, minHoursBetween: 48 });
    const before = app.irrigation.config();
    expect(before.zones[0].rules.startBelowPct).toBe(30);
    const stale = await app.inject({ method: "POST", url: "/api/irrigation/zones/z/apply-suggestion", payload: { ...rules, minutes: 5 } });
    expect(stale.statusCode).toBeGreaterThanOrEqual(400);
    expect(app.irrigation.config().zones[0].rules).toEqual(before.zones[0].rules);
    await app.inject({ method: "POST", url: "/api/irrigation/zones/z/apply-suggestion", payload: rules });
    const after = app.irrigation.config();
    expect(after.zones[0].rules).toEqual({ ...before.zones[0].rules, ...rules });
    expect([after.mode, after.verified]).toEqual([before.mode, before.verified]);
    await app.close();
  });

  it("keeps bed links when a save leaves them out, and won't give a bed to two zones", async () => {
    const { app, zone } = setup();
    await put(app, "z", zone);
    const { beds, ...without } = zone;
    await put(app, "z", without);
    expect(app.irrigation.config().zones[0].beds).toEqual(beds);
    const second = await put(app, "y", { ...zone, name: "Other", valve: { id: 2, model: 1 } });
    expect(second.statusCode).toBeGreaterThanOrEqual(400);
    await app.close();
  });
});
