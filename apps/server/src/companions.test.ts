import { describe, expect, it } from "vitest";
import { buildApp } from "./index";
import { openDb, loadCurated } from "./db";

const setup = (reply = "{}") => {
  const db = openDb(":memory:");
  loadCurated(db);
  const app = buildApp(db, undefined, async () => reply);
  const call = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
    const r = await app.inject({ method, url, payload, headers: { host: "localhost" } });
    return { status: r.statusCode, body: r.json() };
  };
  return { app, call };
};
const pair = { cropA: "kale", cropB: "radish", kind: "good", reason: "Because." };

describe("companion pairs", () => {
  it("keeps one entry per pair, either way round", async () => {
    const { call } = setup();
    const made = await call("POST", "/api/companions", pair);
    expect(made.body).toMatchObject({ source: "user", reviewed: true });
    expect((await call("POST", "/api/companions", { ...pair, cropA: "radish", cropB: "kale" })).status).toBe(400);
    expect((await call("POST", "/api/companions", { ...pair, cropB: "kale" })).status).toBe(400);
    expect((await call("POST", "/api/companions", { ...pair, cropB: "no-such" })).status).toBe(400);
    expect((await call("DELETE", `/api/companions/${made.body.id}`)).status).toBe(200);
    expect((await call("GET", "/api/companions")).body).toEqual([]);
    expect((await call("POST", "/api/companions", pair)).status).toBe(200);
  });

  it("suggests pairs among placed plants, unreviewed, and never brings a removed one back", async () => {
    const reply = JSON.stringify({ pairs: [{ a: "kale", b: "radish", kind: "bad", reason: "Same pests." }, { a: "kale", b: "spinach", kind: "good", reason: "Not placed." }, { a: "kale", b: "kale", kind: "good", reason: "Self." }, { nonsense: true }] });
    const { call } = setup(reply);
    expect((await call("POST", "/api/companions/suggest")).body.added).toBe(0);
    const g = (await call("POST", "/api/gardens", { name: "Yard", widthIn: 100, heightIn: 100 })).body;
    for (const cropId of ["kale", "radish"]) await call("POST", `/api/gardens/${g.id}/plantings`, { shapeId: "s", name: cropId, cropId, patch: { x: 0, y: 0, w: 10, h: 10 }, method: "direct", date: "2027-04-01" });
    expect((await call("POST", "/api/companions/suggest")).body.added).toBe(1);
    const [made] = (await call("GET", "/api/companions")).body;
    expect(made).toMatchObject({ kind: "bad", source: "llm", reviewed: false });
    expect((await call("POST", `/api/companions/${made.id}/review`)).body).toMatchObject({ source: "llm", reviewed: true });
    await call("DELETE", `/api/companions/${made.id}`);
    expect((await call("POST", "/api/companions/suggest")).body.added).toBe(0);
    expect((await call("GET", "/api/companions")).body).toEqual([]);
  });
});
