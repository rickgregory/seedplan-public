import { describe, expect, it } from "vitest";
import * as D from "./db";

const get = (db: D.Db, id: string) => D.listCrops(db).find((c) => c.id === id)!;

describe("cold hardiness figures", () => {
  it("fills sourced figures, including on crops made in the app, and leaves the rest blank", () => {
    const db = D.openDb(":memory:");
    D.loadCurated(db);
    expect(get(db, "kale")).toMatchObject({ hardyToF: 10, hardySource: expect.stringContaining("pnw548") });
    expect(get(db, "tatsoi").hardyToF).toBeUndefined();
    D.saveCrop(db, { ...get(db, "radish"), id: "beet", name: "Beet", hardyToF: undefined }, true);
    D.loadCurated(db);
    expect(get(db, "beet").hardyToF).toBe(20);
  });
  it("keeps a figure the user changed or cleared", () => {
    const db = D.openDb(":memory:");
    D.loadCurated(db);
    D.saveCrop(db, { ...get(db, "kale"), hardyToF: 5, hardySource: undefined });
    D.saveCrop(db, { ...get(db, "spinach"), hardyToF: null });
    D.loadCurated(db);
    expect(get(db, "kale").hardyToF).toBe(5);
    expect(get(db, "spinach").hardyToF).toBeNull();
  });
});
