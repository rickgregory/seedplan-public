import { describe, expect, it } from "vitest";
import type { Garden, Planting } from "@seedplan/core";
import * as D from "./db";
import { buildApp } from "./index";
import { gardenPlan } from "./plantings";

async function setup() {
  const db = D.openDb(":memory:"), app = buildApp(db);
  const call = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
    const r = await app.inject({ method, url, payload, headers: { host: "localhost" } });
    return { status: r.statusCode, body: r.json() };
  };
  const seedId = D.insertSeed(db, { plant: "Carrot", plantType: "Roots", variety: "Nantes", packetType: "Seed", supplier: "x", remainingQuantity: 100, initialQuantity: 100, expirationDate: "", purchaseDate: "", notes: "" });
  const g = (await call("POST", "/api/gardens", { name: "Yard", widthIn: 600, heightIn: 480 })).body as Garden;
  await call("PUT", `/api/gardens/${g.id}`, { ...g, nodes: [{ id: "bed", name: "Greens", kind: "bed", type: "rect", x: 0, y: 0, w: 96, h: 48 }] });
  const input = { shapeId: "bed", seedId, name: "Carrot · Nantes", patch: { x: 0, y: 0, w: 48, h: 48 }, spacingIn: 3, method: "direct", date: "2027-04-01", endDate: "2027-07-01" };
  const add = async (over: object = {}) => (await call("POST", `/api/gardens/${g.id}/plantings`, { ...input, ...over })).body as Planting;
  return { db, call, g, seedId, input, add };
}

describe("plantings", () => {
  it("stores, changes and removes them, with the canvas", async () => {
    const { db, call, g, add, input } = await setup();
    const p = await add();
    expect(p).toMatchObject({ gardenId: g.id, status: "planned", plantedOn: null });
    expect((await call("PUT", `/api/plantings/${p.id}`, { ...input, notes: "thin early" })).body.notes).toBe("thin early");
    expect((await call("GET", "/api/export.json")).body.plantings).toHaveLength(1);
    const bad = await call("PUT", `/api/plantings/${p.id}`, { ...input, endDate: "2027-01-01" });
    expect([bad.status, bad.body.error]).toEqual([400, "The clear-out date is before the planting date."]);
    await call("DELETE", `/api/gardens/${g.id}`);
    expect((db.prepare("SELECT COUNT(*) AS n FROM plantings").get() as { n: number }).n).toBe(0);
  });

  it("changes the packet only when a seed count is given, and only once", async () => {
    const { db, call, seedId, add } = await setup();
    const quiet = await add();
    expect((await call("POST", `/api/plantings/${quiet.id}/advance`, { action: "sow", date: "2027-04-02" })).body).toMatchObject({ status: "growing", plantedOn: "2027-04-02" });
    expect(D.getSeedRow(db, seedId)!.remainingQuantity).toBe(100);
    const counted = await add();
    expect((await call("POST", `/api/plantings/${counted.id}/advance`, { action: "sow", date: "2027-04-02", seeds: 30 })).status).toBe(200);
    expect(D.getSeedRow(db, seedId)!.remainingQuantity).toBe(70);
    expect((await call("POST", `/api/plantings/${counted.id}/advance`, { action: "sow", date: "2027-04-02", seeds: 30 })).status).toBe(409);
    expect((await call("POST", `/api/plantings/${counted.id}/advance`, { action: "clear", date: "2027-07-02", seeds: 5 })).status).toBe(400);
    expect(D.getSeedRow(db, seedId)!.remainingQuantity).toBe(70);
  });

  it("logs harvests, keeps them through an edit, and takes one back", async () => {
    const { db, call, add, input } = await setup();
    const p = await add();
    const log = (h: object, path = "harvests") => call("POST", `/api/plantings/${p.id}/${path}`, h);
    expect((await log({ date: "2027-06-10" })).status).toBe(400);
    await call("POST", `/api/plantings/${p.id}/advance`, { action: "sow", date: "2027-04-02" });
    expect((await log({ date: "2027-04-01" })).body.error).toBe("That's before it went into the ground.");
    expect((await log({ date: "2027-06-10", amount: 0 })).status).toBe(400);
    expect((await log({ date: "2027-06-31" })).status).toBe(400);
    expect((await log({ date: "2027-06-20", amount: 2, unit: "lb" })).body.status).toBe("harvesting");
    expect((await log({ date: "2027-06-10" })).body.harvests).toEqual([{ date: "2027-06-10", amount: null, unit: "lb" }, { date: "2027-06-20", amount: 2, unit: "lb" }]);
    // A form opened before the picks were logged doesn't know about them.
    expect((await call("PUT", `/api/plantings/${p.id}`, { ...input, status: "harvesting", plantedOn: "2027-04-02" })).body.harvests).toHaveLength(2);
    expect((await log({ date: "2027-06-20", amount: 2, unit: "lb" }, "harvests/remove")).body.harvests).toHaveLength(1);
    expect((await log({ date: "2027-06-20", amount: 2, unit: "lb" }, "harvests/remove")).status).toBe(409);
    expect((await call("POST", `/api/plantings/${p.id}/advance`, { action: "clear", date: "2027-07-02" })).body.harvests).toHaveLength(1);
    // Saved before the log existed.
    db.prepare("UPDATE plantings SET json = json_remove(json, '$.harvests') WHERE id = ?").run(p.id);
    expect((await call("GET", `/api/gardens/${p.gardenId}/plantings`)).body[0].harvests).toEqual([]);
  });

  it("puts due plantings on the plan, by bed, while the bed is on a map", async () => {
    const { db, call, g, add, seedId } = await setup();
    await add();
    await add({ shapeId: "not-there" });
    await add({ date: "2027-09-01", endDate: null });
    const plan = gardenPlan(db, "2027-03-15");
    expect(plan.tasks).toMatchObject([{ bed: "Greens", action: "sow", due: "2027-04-01", count: 256, seedsLeft: 100, seedId }]);
    expect(plan.marks.map((m) => m.date)).toEqual(["2027-04-01", "2027-09-01"]);
    const now = (await call("GET", `/api/gardens/${g.id}`)).body as Garden;
    await call("PUT", `/api/gardens/${g.id}`, { ...now, nodes: [] });
    expect(gardenPlan(db, "2027-03-15").tasks).toEqual([]);
  });
});
