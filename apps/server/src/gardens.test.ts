import { describe, expect, it } from "vitest";
import { groupNodes, type Garden, type GardenNode } from "@seedplan/core";
import * as D from "./db";
import { buildApp } from "./index";

const rect = (id: string, extra: object = {}): GardenNode => ({ id, name: id, kind: "bed", type: "rect", x: 0, y: 0, w: 48, h: 96, ...extra }) as GardenNode;

function setup() {
  const db = D.openDb(":memory:"), app = buildApp(db);
  const call = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
    const r = await app.inject({ method, url, payload, headers: { host: "localhost" } });
    return { status: r.statusCode, body: r.json() };
  };
  return { db, call };
}

describe("garden canvases", () => {
  it("creates, saves nested objects, lists and deletes", async () => {
    const { call } = setup();
    const made = await call("POST", "/api/gardens", { name: " Backyard ", widthIn: 600, heightIn: 480 });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ name: "Backyard", revision: 1, nodes: [] });
    const nodes = groupNodes([rect("a"), rect("b")], new Set(["a", "b"]), null, "g", "Pair")!;
    const saved = await call("PUT", `/api/gardens/${made.body.id}`, { ...made.body, nodes });
    expect(saved.status).toBe(200);
    expect((await call("GET", `/api/gardens/${made.body.id}`)).body).toMatchObject({ revision: 2, nodes });
    expect((await call("GET", "/api/gardens")).body).toEqual([{ id: made.body.id, name: "Backyard", widthIn: 600, heightIn: 480, revision: 2 }]);
    expect((await call("GET", "/api/export.json")).body.gardens).toHaveLength(1);
    expect((await call("DELETE", `/api/gardens/${made.body.id}`)).body).toEqual([]);
    expect((await call("GET", `/api/gardens/${made.body.id}`)).status).toBe(404);
  });

  it("refuses a save made from an old copy", async () => {
    const { call } = setup();
    const g = (await call("POST", "/api/gardens", { name: "Yard", widthIn: 600, heightIn: 480 })).body as Garden;
    expect((await call("PUT", `/api/gardens/${g.id}`, { ...g, nodes: [rect("mine")] })).status).toBe(200);
    const late = await call("PUT", `/api/gardens/${g.id}`, { ...g, nodes: [rect("theirs")] });
    expect(late.status).toBe(409);
    expect((await call("GET", `/api/gardens/${g.id}`)).body.nodes[0].id).toBe("mine");
  });

  it("rejects bad input with a reason", async () => {
    const { call } = setup();
    const g = (await call("POST", "/api/gardens", { name: "Yard", widthIn: 600, heightIn: 480 })).body as Garden;
    for (const [body, why] of [
      [{ name: "yard", widthIn: 600, heightIn: 480 }, /already a canvas/],
      [{ name: "", widthIn: 600, heightIn: 480 }, /name/],
      [{ name: "Tiny", widthIn: 2, heightIn: 480 }, /at least 1 ft/],
    ] as const) {
      const r = await call("POST", "/api/gardens", body);
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(why);
    }
    expect((await call("PUT", `/api/gardens/${g.id}`, { ...g, nodes: [rect("a"), rect("a")] })).body.error).toMatch(/share an id/);
    expect((await call("PUT", `/api/gardens/${g.id}`, { ...g, nodes: [rect("a", { bedId: "bed-1" }), rect("b", { bedId: "bed-1" })] })).body.error).toMatch(/same bed/);
  });
});

describe("duplicating a canvas", () => {
  it("copies the size and drawing, beds included, but not plantings or sensor-bed links", async () => {
    const { call } = setup();
    const g = (await call("POST", "/api/gardens", { name: "Front Yard", widthIn: 420, heightIn: 300 })).body as Garden;
    const nodes = groupNodes([rect("a", { bedId: "bed-1" }), rect("b")], new Set(["a", "b"]), null, "g", "Pair")!;
    await call("PUT", `/api/gardens/${g.id}`, { ...g, nodes: [...nodes, rect("c", { kind: "path" })] });
    const planting = { shapeId: "b", name: "Peas", patch: { x: 0, y: 0, w: 48, h: 96 }, method: "direct", date: "2027-03-15" };
    expect((await call("POST", `/api/gardens/${g.id}/plantings`, planting)).status).toBe(201);

    const copy = await call("POST", `/api/gardens/${g.id}/duplicate`, { name: "Front Yard copy" });
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ name: "Front Yard copy", widthIn: 420, heightIn: 300, revision: 1 });
    const group = copy.body.nodes[0];
    expect(group.children.map((n: { id: string }) => n.id)).toEqual(["a", "b"]);
    expect(group.children[0].kind).toBe("bed");
    expect("bedId" in group.children[0]).toBe(false);
    expect(copy.body.nodes[1]).toMatchObject({ id: "c", kind: "path" });
    expect((await call("GET", `/api/gardens/${copy.body.id}/plantings`)).body).toEqual([]);
    // The original keeps its link and its planting.
    expect((await call("GET", `/api/gardens/${g.id}`)).body.nodes[0].children[0].bedId).toBe("bed-1");
    expect((await call("GET", `/api/gardens/${g.id}/plantings`)).body).toHaveLength(1);
  });

  it("needs a name no other canvas has", async () => {
    const { call } = setup();
    const g = (await call("POST", "/api/gardens", { name: "Yard", widthIn: 600, heightIn: 480 })).body as Garden;
    expect((await call("POST", `/api/gardens/${g.id}/duplicate`, { name: "yard" })).status).toBe(400);
    expect((await call("POST", `/api/gardens/${g.id}/duplicate`, { name: " " })).status).toBe(400);
    expect((await call("POST", "/api/gardens/999/duplicate", { name: "Other" })).status).toBe(404);
  });
});

describe("the shape library", () => {
  it("saves, lists and deletes shapes, without sensor-bed links", async () => {
    const { call } = setup();
    expect((await call("GET", "/api/library")).body).toEqual([]);
    const made = await call("POST", "/api/library", { name: " Bed pair ", nodes: [rect("a", { x: 120, y: 60, bedId: "bed-1" }), rect("b", { x: 200, y: 60 })] });
    expect(made.status).toBe(201);
    expect(made.body).toHaveLength(1);
    const item = made.body[0];
    expect(item).toMatchObject({ name: "Bed pair", builtIn: false });
    expect(item.nodes[0]).toMatchObject({ x: 0, y: 0 });
    expect(item.nodes[1]).toMatchObject({ x: 80, y: 0 });
    expect(item.nodes[0]).not.toHaveProperty("bedId");
    expect((await call("POST", "/api/library", { name: "bed PAIR", nodes: [rect("c")] })).body.error).toMatch(/already a shape/);
    expect((await call("POST", "/api/library", { name: "Empty", nodes: [] })).status).toBe(400);
    expect((await call("GET", "/api/export.json")).body.shapeLibrary).toHaveLength(1);
    expect((await call("DELETE", `/api/library/${item.id}`)).body).toEqual([]);
  });
});

describe("shape classes and editing saved shapes", () => {
  it("starts with the default classes, and edits, adds and deletes them", async () => {
    const { call } = setup();
    const start = (await call("GET", "/api/shape-classes")).body;
    expect(start.map((c: { id: string }) => c.id)).toContain("raised-bed");
    const added = await call("POST", "/api/shape-classes", { name: "Herb spiral", kind: "bed", fill: "#AABBCC", stroke: "#112233" });
    expect(added.status).toBe(201);
    const herb = added.body.find((c: { name: string }) => c.name === "Herb spiral");
    expect(herb.fill).toBe("#aabbcc");
    expect((await call("POST", "/api/shape-classes", { name: "herb SPIRAL", kind: "bed", fill: "#aabbcc", stroke: "#112233" })).body.error).toMatch(/already a class/);
    expect((await call("POST", "/api/shape-classes", { name: "Bad", kind: "bed", fill: "red", stroke: "#112233" })).status).toBe(400);
    expect((await call("PUT", `/api/shape-classes/${herb.id}`, { name: "Spiral", kind: "bed", fill: "#000000", stroke: "#ffffff" })).body.find((c: { id: string }) => c.id === herb.id)).toMatchObject({ name: "Spiral", fill: "#000000" });
    expect((await call("DELETE", `/api/shape-classes/${herb.id}`)).body).toHaveLength(start.length);
    expect((await call("PUT", "/api/shape-classes/nope", { name: "X", kind: "bed", fill: "#000000", stroke: "#000000" })).status).toBe(404);
  });

  it("saves a shape with a class, then renames it and changes or clears the class", async () => {
    const { call } = setup();
    const saved = (await call("POST", "/api/library", { name: "Big bed", nodes: [rect("a", { kind: "other" })], classId: "raised-bed" })).body[0];
    expect(saved.nodes[0]).toMatchObject({ kind: "bed", classId: "raised-bed" });
    const lawn = (await call("PUT", `/api/library/${saved.id}`, { name: "Grass", classId: "lawn" })).body[0];
    expect(lawn).toMatchObject({ name: "Grass" });
    expect(lawn.nodes[0]).toMatchObject({ kind: "area", classId: "lawn" });
    const plain = (await call("PUT", `/api/library/${saved.id}`, { name: "Grass", classId: null })).body[0];
    expect(plain.nodes[0]).not.toHaveProperty("classId");
    expect((await call("PUT", `/api/library/${saved.id}`, { name: "Grass", classId: "gone" })).body.error).toMatch(/no longer exists/);
    expect((await call("PUT", "/api/library/999", { name: "X" })).status).toBe(404);
  });

  it("won't give a class to a saved group, and keeps names unique on rename", async () => {
    const { call } = setup();
    await call("POST", "/api/library", { name: "One", nodes: [rect("a")] });
    const list = (await call("POST", "/api/library", { name: "Pair", nodes: [rect("a"), rect("b", { x: 60 })] })).body;
    const pair = list.find((i: { name: string }) => i.name === "Pair");
    expect((await call("PUT", `/api/library/${pair.id}`, { name: "Pair", classId: "raised-bed" })).body.error).toMatch(/single shape/);
    expect((await call("PUT", `/api/library/${pair.id}`, { name: "one" })).body.error).toMatch(/already a shape/);
    expect((await call("PUT", `/api/library/${pair.id}`, { name: "Two beds" })).body.map((i: { name: string }) => i.name)).toEqual(["One", "Two beds"]);
  });

  it("moves saved shapes of a class to its new kind", async () => {
    const { call } = setup();
    const item = (await call("POST", "/api/library", { name: "Box", nodes: [rect("a")], classId: "container" })).body[0];
    await call("PUT", "/api/shape-classes/container", { name: "Planter", kind: "other", fill: "#e6b994", stroke: "#9a5a33" });
    expect((await call("GET", "/api/library")).body.find((i: { id: string }) => i.id === item.id).nodes[0]).toMatchObject({ kind: "other", classId: "container" });
  });
});
