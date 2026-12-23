import { describe, expect, it } from "vitest";
import type { Garden, Planting } from "@seedplan/core";
import * as D from "./db";
import { buildApp } from "./index";
import { pestPlan } from "./pests";

const spring = { from: "2027-04-08", to: "2027-06-24" };
async function setup() {
  const db = D.openDb(":memory:"), app = buildApp(db);
  D.loadCurated(db);
  const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: object) => {
    const r = await app.inject({ method, url, payload, headers: { host: "localhost" } });
    return { status: r.statusCode, body: r.json() };
  };
  const g = (await call("POST", "/api/gardens", { name: "Yard", widthIn: 600, heightIn: 480 })).body as Garden;
  await call("PUT", `/api/gardens/${g.id}`, { ...g, nodes: [{ id: "bed", name: "Greens", kind: "bed", type: "rect", x: 0, y: 0, w: 96, h: 48 }] });
  const add = async (over: object) => (await call("POST", `/api/gardens/${g.id}/plantings`, { shapeId: "bed", name: "x", patch: { x: 0, y: 0, w: 48, h: 48 }, method: "direct", date: "2027-04-01", plantedOn: "2027-04-01", status: "growing", ...over })).body as Planting;
  return { db, call, add };
}

describe("pest covers", () => {
  it("finds the pest from the planting's crop or its packet", async () => {
    const { db, add } = await setup();
    const crop = D.listCrops(db).find((c) => c.latin?.startsWith("Brassica"))!;
    const seedId = D.insertSeed(db, { plant: "Spinach", plantType: "Greens", variety: "Bloomsdale", packetType: "Seed", supplier: "x", remainingQuantity: 1, initialQuantity: 1, expirationDate: "", purchaseDate: "", notes: "" });
    await add({ name: "Brassica", cropId: crop.id }); await add({ name: "Spinach", seedId }); await add({ name: "Mystery" });
    expect(pestPlan(db, "2027-04-10", spring).map((r) => [r.pest, r.bed, r.plants[0].name])).toEqual([["cabbage-maggot", "Greens", "Brassica"], ["leafminer", "Greens", "Spinach"]]);
    expect(pestPlan(db, "2027-04-10", null).map((r) => r.pest)).toEqual(["leafminer"]);
  });
  it("ticks a reminder off, and takes it back", async () => {
    const { db, call, add } = await setup();
    const p = await add({ cropId: D.listCrops(db).find((c) => c.latin?.startsWith("Brassica"))!.id });
    const body = { action: "cover", pest: "cabbage-maggot", gen: "spring", year: 2027, plantingIds: [p.id], done: true };
    expect((await call("POST", "/api/pests/marks", body)).status).toBe(200);
    expect(pestPlan(db, "2027-04-10", spring)).toEqual([]);
    expect(pestPlan(db, "2027-06-25", spring)).toMatchObject([{ action: "uncover" }]);
    await call("POST", "/api/pests/marks", { ...body, done: false });
    expect(pestPlan(db, "2027-04-10", spring)).toMatchObject([{ action: "cover" }]);
    expect((await call("POST", "/api/pests/marks", { ...body, pest: "slug" })).status).toBe(400);
  });
});
