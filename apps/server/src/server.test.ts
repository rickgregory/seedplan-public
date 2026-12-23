import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { buildApp } from "./index";
import * as D from "./db";
import { loadLocation } from "./weather";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const csv = fs.readFileSync(D.DATA_DIR + "/seed-inventory.csv", "utf8");
const fresh = () => { const db = D.openDb(":memory:"); D.loadCurated(db); D.seedInventoryIfEmpty(db); return buildApp(db); };

describe("api", () => {
  it("compresses large responses only for clients that ask", async () => {
    const app = fresh();
    const plain = await app.inject("/api/seeds");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    const small = await app.inject({ url: "/api/location", headers: { "accept-encoding": "gzip" } });
    expect(small.headers["content-encoding"]).toBeUndefined();
    const refused = await app.inject({ url: "/api/seeds", headers: { "accept-encoding": "gzip;q=0, br" } });
    expect(refused.headers["content-encoding"]).toBeUndefined();
    const packed = await app.inject({ url: "/api/seeds", headers: { "accept-encoding": "br, gzip" } });
    expect(packed.headers["content-encoding"]).toBe("gzip");
    expect(packed.headers.vary).toContain("Accept-Encoding");
    expect(Number(packed.headers["content-length"])).toBe(packed.rawPayload.length);
    expect(packed.rawPayload.length).toBeLessThan(plain.rawPayload.length / 3);
    expect(JSON.parse(gunzipSync(packed.rawPayload).toString())).toEqual(plain.json());
  });
  it("loads 20 seeds, all with profiles", async () => {
    const app = fresh();
    const seeds = (await app.inject("/api/seeds")).json();
    expect(seeds).toHaveLength(20);
    expect(seeds.filter((s: { needsData: boolean }) => s.needsData)).toHaveLength(0);
    expect(seeds.filter((s: { varietyNeedsData: boolean }) => s.varietyNeedsData)).toHaveLength(0);
  });
  it("import is idempotent and additive", async () => {
    const app = fresh();
    const post = (body: object) => app.inject({ method: "POST", url: "/api/seeds/import", payload: body });
    expect((await post({ csv })).json().summary).toEqual({ added: 0, changed: 0, unchanged: 20 });
    const extra = csv.trimEnd() + '\n"Pepper","vegetable","Jimmy Nardello","Seed","Baker Creek",20,20,"Jan 2027",""\n'.replace("Beans", "Beans");
    const changed = extra.replace('"Royalty Purple Pod","Seed","Example Seed Co.",40,50', '"Royalty Purple Pod","Seed","Example Seed Co.",35,50');
    const preview = (await post({ csv: changed })).json();
    expect(preview.summary).toEqual({ added: 1, changed: 1, unchanged: 19 });
    expect((await app.inject("/api/seeds")).json()).toHaveLength(20); // preview did not write
    await post({ csv: changed, apply: true });
    const after = (await app.inject("/api/seeds")).json();
    expect(after).toHaveLength(21);
    expect(after.find((s: { variety: string }) => s.variety === "Jimmy Nardello").needsData).toBe(true);
    expect((await post({ csv: changed })).json().summary).toEqual({ added: 0, changed: 0, unchanged: 21 });
  });
  it("edits persist and survive curated reload", async () => {
    const app = fresh();
    const crops = (await app.inject("/api/crops")).json();
    const kale = crops.find((c: { id: string }) => c.id === "kale");
    await app.inject({ method: "PUT", url: "/api/crops/kale", payload: { ...kale, notes: "my note" } });
    await app.inject({ method: "POST", url: "/api/curated/reset" });
    expect((await app.inject("/api/crops")).json().find((c: { id: string }) => c.id === "kale").notes).toBe(kale.notes);
  });
});

describe("plant-by dates", () => {
  const frost = { p10: "2026-03-20", p50: "2026-04-01", p90: "2026-04-15" };
  const series = Array.from({ length: 730 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), tmin: 50, tmax: 65, soil: 60 }));
  const weather = { location: loadLocation(), planContext: async () => ({ today: "2026-01-05", lat: 47.6, series, frost: { light: { lastSpring: frost, firstFall: { p10: "2026-10-15", p50: "2026-11-01", p90: "2026-11-15" } }, hard: { lastSpring: frost, firstFall: { p10: "2026-11-01", p50: "2026-11-20", p90: "2026-12-05" } } } }) };
  it("computes them for a posted profile, honouring a fall override", async () => {
    const app = buildApp(D.openDb(":memory:"), weather as never);
    const spinach = JSON.parse(fs.readFileSync(D.DATA_DIR + "/crops.json", "utf8")).find((c: { id: string }) => c.id === "spinach");
    const res = await app.inject({ method: "POST", url: "/api/plantby", payload: { ...spinach, plantByFall: "09-10" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().find((d: { season: string; year: number }) => d.season === "fall" && d.year === 2026).date).toBe("2026-09-10");
    expect((await app.inject({ method: "POST", url: "/api/plantby", payload: {} })).statusCode).toBe(400);
  });
  it("computes them for many profiles at once, with an error for one that isn't valid", async () => {
    const app = buildApp(D.openDb(":memory:"), weather as never);
    const spinach = JSON.parse(fs.readFileSync(D.DATA_DIR + "/crops.json", "utf8")).find((c: { id: string }) => c.id === "spinach");
    const res = await app.inject({ method: "POST", url: "/api/plantby/batch", payload: { spinach: { ...spinach, plantByFall: "09-10" }, broken: {} } });
    expect(res.statusCode).toBe(200);
    expect(res.json().spinach.find((d: { season: string; year: number }) => d.season === "fall" && d.year === 2026).date).toBe("2026-09-10");
    expect(res.json().broken.error).toBeTruthy();
    expect((await app.inject({ method: "POST", url: "/api/plantby/batch", payload: [] })).statusCode).toBe(400);
  });
});

describe("config frostOverride", () => {
  const write = (o: unknown) => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sp-")), "config.json"); fs.writeFileSync(f, JSON.stringify({ lat: 1, lon: 2, timezone: "UTC", ...(o as object) })); return f; };
  it("accepts MM-DD overrides", () => {
    expect(loadLocation(write({ frostOverride: { light: { lastSpring: "04-05", firstFall: "11-01" } } })).frostOverride?.light?.lastSpring).toBe("04-05");
    expect(loadLocation(write({})).frostOverride).toBeUndefined();
  });
  it("rejects bad dates and unknown keys with a clear message", () => {
    expect(() => loadLocation(write({ frostOverride: { light: { lastSpring: "April 5" } } }))).toThrow(/MM-DD/);
    expect(() => loadLocation(write({ frostOverride: { light: { lastSpring: "02-31" } } }))).toThrow(/MM-DD/);
    expect(() => loadLocation(write({ frostOverride: { light: { lastFrost: "04-05" } } }))).toThrow(/not recognised/);
    expect(() => loadLocation(write({ frostOverride: { medium: {} } }))).toThrow(/light" or "hard/);
  });
});
