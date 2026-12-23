import { describe, expect, it } from "vitest";
import type { ForecastBundle, FrostTonight, Garden } from "@seedplan/core";
import * as D from "./db";
import { createFrostWatch } from "./frost";
import { buildApp } from "./index";
import { setSetting } from "./settings";

const TZ = "America/Los_Angeles";
const at = (local: string) => Date.parse(`${local}-07:00`);
/** Two days of hours at one temperature under a clear, still sky. */
const bundle = (temp: number): ForecastBundle => ({
  current: { time: "2027-05-09T08:00" },
  hourlyTemp: Array.from({ length: 48 }, (_, i) => ({ hour: `2027-05-${i < 24 ? "09" : "10"}T${String(i % 24).padStart(2, "0")}`, temp, cloud: 0, windMph: 1 })),
}) as unknown as ForecastBundle;

async function setup() {
  const db = D.openDb(":memory:"), app = buildApp(db);
  D.loadCurated(db);
  const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: object) => (await app.inject({ method, url, payload, headers: { host: "localhost" } })).json();
  const crops = D.listCrops(db), tender = crops.find((c) => c.frostTolerance === "tender")!, hardy = crops.find((c) => c.frostTolerance === "hardy")!;
  const g = (await call("POST", "/api/gardens", { name: "Yard", widthIn: 600, heightIn: 480 })) as Garden;
  await call("PUT", `/api/gardens/${g.id}`, { ...g, nodes: [{ id: "bed", name: "Greens", kind: "bed", type: "rect", x: 0, y: 0, w: 96, h: 48 }] });
  const add = (name: string, cropId: string | null, over: object = {}) => call("POST", `/api/gardens/${g.id}/plantings`, { shapeId: "bed", name, cropId, patch: { x: 0, y: 0, w: 48, h: 48 }, method: "transplant", date: "2027-05-01", plantedOn: "2027-05-01", status: "growing", ...over });
  await add("Tomato", tender.id); await add("Kale", hardy.id); await add("Mystery", null);
  await add("Later", tender.id, { status: "planned", plantedOn: null }); await add("Off the map", tender.id, { shapeId: "gone" });
  const state = { temp: 35, now: at("2027-05-09T14:00:00"), fail: false, sent: [] as { title: string; body: string }[], down: false };
  const watch = createFrostWatch(db, {
    timezone: TZ, now: () => state.now, forecast: async () => { if (state.down) throw new Error("offline"); return bundle(state.temp); },
    fetchFn: (async (_url: string, init: { body: string; headers: Record<string, string> }) => { if (state.fail) return new Response("no", { status: 500 }); state.sent.push({ title: init.headers.Title, body: init.body }); return new Response("ok"); }) as never,
  });
  return { db, call, state, watch };
}

describe("frost tonight", () => {
  it("names only plants in the ground that the night may hurt", async () => {
    const { watch, state } = await setup();
    const r: FrostTonight = await watch.tonight();
    expect(r.plants.map((p) => [p.name, p.bed, p.risk])).toEqual([["Tomato", "Greens", "frost"]]);
    expect(r).toMatchObject({ inGround: 3, unknown: ["Mystery"], low: { airF: 35 } });
    state.temp = 45;
    expect((await watch.tonight()).plants).toEqual([]);
    state.down = true;
    expect(await watch.tonight()).toMatchObject({ low: null, plants: [], inGround: 3 });
  });
  it("sends one alert a night, retries a failed one, and sends again only when it gets worse", async () => {
    const { db, watch, state } = await setup();
    await watch.check();
    expect(state.sent).toHaveLength(0); // no service set up
    setSetting(db, "tentNotify", { provider: "ntfy", ntfyTopic: "garden-test" });
    state.now = at("2027-05-09T07:00:00"); await watch.check();
    expect(state.sent).toHaveLength(0); // too early
    state.now = at("2027-05-09T14:00:00"); state.temp = 37; state.fail = true;
    await expect(watch.check()).rejects.toThrow("500");
    state.fail = false; await watch.check(); await watch.check();
    expect(state.sent).toMatchObject([{ title: "Close to frost tonight" }]);
    state.temp = 35; await watch.check(); await watch.check();
    expect(state.sent).toHaveLength(2);
    expect(state.sent[1]).toMatchObject({ title: "Frost risk tonight", body: expect.stringMatching(/Forecast low 35°F; .*Cover or bring in: Tomato \(Greens\)\.$/) });
  });
  it("can be switched off", async () => {
    const { db, call, watch, state } = await setup();
    setSetting(db, "tentNotify", { provider: "ntfy", ntfyTopic: "garden-test" });
    expect(await call("GET", "/api/frost/alerts")).toEqual({ alerts: true, notifyConfigured: true });
    expect(await call("PUT", "/api/frost/alerts", { alerts: false })).toMatchObject({ alerts: false });
    await watch.check();
    expect(state.sent).toHaveLength(0);
  });
});
