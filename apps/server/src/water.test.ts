import { describe, expect, it } from "vitest";
import { blankWater } from "@seedplan/core";
import * as D from "./db";
import { enrich, lookupWater } from "./enrich";
import { buildApp } from "./index";

const reply = JSON.stringify({ establishing: { amount: "moderate", rhythm: "frequent" }, growing: { amount: "low", rhythm: "deep" }, finishing: { amount: "none", rhythm: "deep" }, source: "researched", refs: ["x"], notes: "" });
const fresh = () => { const db = D.openDb(":memory:"); D.loadCurated(db); return db; };
const kale = (db: D.Db) => D.listCrops(db).find((c) => c.id === "kale")!;

describe("bundled watering needs", () => {
  it("gives every built-in crop one", () => {
    expect(D.listCrops(fresh()).filter((c) => !c.water)).toEqual([]);
  });
  it("also fills crops made in the app that the bundled table knows", () => {
    const db = fresh();
    const { water: _w, ...base } = kale(db);
    D.saveCrop(db, { ...base, id: "tomato", name: "Tomato", source: "llm" }, false);
    D.loadCurated(db);
    expect(D.listCrops(db).find((c) => c.id === "tomato")!.water).toMatchObject({ source: "researched", growing: { amount: "high", rhythm: "deep" } });
    expect(D.listCrops(db).some((c) => c.id === "pepper")).toBe(false);
  });
  it("adds them to an edited crop without touching the edits, and leaves a changed or cleared need alone", () => {
    const db = fresh();
    const { water: _w, ...old } = kale(db);
    D.saveCrop(db, { ...old, spacingIn: 99 });
    D.loadCurated(db);
    expect(kale(db)).toMatchObject({ spacingIn: 99, water: { source: "researched" } });
    for (const water of [blankWater(), null]) {
      D.saveCrop(db, { ...kale(db), water });
      D.loadCurated(db);
      expect(kale(db).water).toEqual(water);
    }
  });
});

describe("AI watering needs", () => {
  it("labels the answer as AI whatever the model claims", async () => {
    expect(await lookupWater(async () => reply, "Thyme")).toMatchObject({ source: "llm", refs: [], growing: { amount: "low" } });
  });
  it("includes watering when enriching a new plant", async () => {
    const crop = { name: "Thyme", seasons: ["spring"], frostTolerance: "hardy", directSow: false, transplant: true, daysToMaturity: { min: 70, max: 90, from: "transplant" },
      germSoilTemp: { min: 55, opt: 70, max: 80 }, growTemp: { min: 50, opt: 70, max: 85 }, fertility: { level: "light", notes: "" }, light: { need: "full-sun" }, water: JSON.parse(reply) };
    const r = await enrich(async () => JSON.stringify({ crop }), "Thyme", "", "Herbs", "");
    expect(r.crop.water).toMatchObject({ source: "llm", refs: [] });
  });
  it("fills only profiles with no answer", async () => {
    const db = fresh();
    const { water: _w, ...unknown } = kale(db);
    D.saveCrop(db, unknown);
    const radish = D.listCrops(db).find((c) => c.id === "radish")!;
    D.saveCrop(db, { ...radish, water: null });
    const app = buildApp(db, undefined, async () => reply);
    const r = await app.inject({ method: "POST", url: "/api/water/fill" });
    expect(r.json().filled.map((f: { id: string }) => f.id)).toEqual(["kale"]);
    expect(kale(db).water?.source).toBe("llm");
    expect(D.listCrops(db).find((c) => c.id === "radish")!.water).toBeNull();
    await app.close();
  });
});
