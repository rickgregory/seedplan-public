import { describe, expect, it } from "vitest";
import { buildApp } from "./index";
import * as D from "./db";
import { lookupHarvestDays } from "./enrich";

const app = () => { const db = D.openDb(":memory:"); D.loadCurated(db); D.seedInventoryIfEmpty(db); return buildApp(db); };
type Method = "POST" | "PUT";

describe("invalid input gets a 400 and a plain sentence", () => {
  const water = { establishing: 1 };
  it.each<[Method, string, object, string | RegExp]>([
    ["POST", "/api/seeds", {}, "Plant: Required"],
    ["PUT", "/api/seeds/1", { plant: 5 }, /^Plant: .*string/],
    ["POST", "/api/seeds/import", {}, "Csv: Required"],
    ["PUT", "/api/crops/radish", { name: "Radish" }, "Seasons: Required"],
    ["PUT", "/api/varieties/x", { cropId: "radish" }, "Name: Required"],
    ["PUT", "/api/varieties/x", { cropId: "radish", name: "X", overrides: { water } }, /^Overrides water establishing: .*object/],
    ["POST", "/api/enrich", {}, "Seed id: Required"],
    ["PUT", "/api/irrigation/zones/beds", { name: "Beds", valve: { id: 1, model: 1 }, moistureChannels: [1, 99] }, /^Moisture channels 2: .*16/],
  ])("%s %s %j", async (method, url, payload, error) => {
    const r = await app().inject({ method, url, payload });
    expect(r.statusCode).toBe(400);
    expect(Object.keys(r.json())).toEqual(["error"]);
    expect(r.json().error).toEqual(typeof error === "string" ? error : expect.stringMatching(error));
    expect(r.json().error).not.toMatch(/[{[\n]/);
  });
  it("covers planting steps, where a schema's own sentence is kept as it is", async () => {
    const a = app();
    const post = (url: string, payload: object) => a.inject({ method: "POST", url, payload });
    const g = (await post("/api/gardens", { name: "Yard", widthIn: 480, heightIn: 240 })).json();
    const made = await post(`/api/gardens/${g.id}/plantings`, { shapeId: "bed1", cropId: "radish", name: "Radish", method: "direct", date: "2027-04-01", endDate: null, patch: { x: 0, y: 0, w: 48, h: 48 }, spacingIn: 2 });
    expect(made.statusCode, made.body).toBe(201);
    const step = async (body: object) => { const r = await post(`/api/plantings/${made.json().id}/advance`, body); return [r.statusCode, r.json().error]; };
    expect(await step({ action: "sow" })).toEqual([400, "Date: Required"]);
    expect(await step({ action: "sow", date: "soon" })).toEqual([400, "Enter a date."]);
    expect((await post(`/api/plantings/${made.json().id}/harvests/remove`, {})).json().error).toBe("Date: Required");
  });
  it("covers an AI answer that doesn't fit", async () => {
    await expect(lookupHarvestDays(async () => '{"min": 3}', "Radish")).rejects.toThrow(/^Harvest lookup failed validation: Max: Required$/);
  });
  it("leaves other errors to the server", async () => {
    const r = await app().inject({ method: "POST", url: "/api/seeds", headers: { "content-type": "application/json" }, payload: "{oops" });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("Bad Request");
  });
});
