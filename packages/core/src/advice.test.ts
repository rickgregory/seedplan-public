import { describe, expect, it } from "vitest";
import { bedAdvice, companionAdvice, familyOf, gap, placementAdvice, rotationAdvice, sunAdvice, type Companion } from "./advice";
import { familyFromLatin } from "./families";
import { GardenDoc, type Shape } from "./garden";
import { PlantingInput, type Planting } from "./plantings";
import type { CropProfile, ResolvedProfile } from "./schemas";

const today = "2027-01-10";
const bed = (id: string, x: number, sun?: Shape["sun"]): Shape => ({ id, name: id, kind: "bed", type: "rect", x, y: 0, w: 48, h: 48, sun });
const crop = (id: string, latin?: string, family?: string) => ({ id, name: id, latin, family }) as CropProfile;
const crops = [crop("kale", "Brassica oleracea (Acephala)"), crop("radish", "Raphanus sativus"), crop("onion", "Allium cepa"), crop("mystery")];
let n = 0;
const planting = (over: Partial<Planting>): Planting => ({
  harvests: [],
  ...PlantingInput.parse({ shapeId: "a", name: over.cropId ?? "x", cropId: "kale", patch: { x: 0, y: 0, w: 24, h: 24 }, method: "direct", date: "2027-04-01", endDate: "2027-07-01" }),
  id: ++n, gardenId: 1, ...over,
});

describe("sun", () => {
  const needs = (need: string) => ({ light: { need }, source: "llm", reviewed: false }) as ResolvedProfile;
  it("warns only when the plant wants more than the bed is set to get", () => {
    expect(sunAdvice(bed("a", 0, "part-shade"), needs("full-sun"))[0].reasons[0]).toContain("AI-written profile that hasn't been reviewed");
    expect(sunAdvice(bed("a", 0, "full-sun"), needs("part-shade"))).toEqual([]);
    expect(sunAdvice(bed("a", 0, "part-sun"), needs("part-sun"))).toEqual([]);
    expect(sunAdvice(bed("a", 0), needs("full-sun"))).toEqual([]);
  });
  it("is kept on the shape when a canvas is saved", () => {
    expect(GardenDoc.parse({ name: "Yard", widthIn: 100, heightIn: 100, nodes: [bed("a", 0, "part-sun")] }).nodes[0]).toMatchObject({ sun: "part-sun" });
  });
});

describe("families", () => {
  it("come from the genus, unless the profile says", () => {
    expect(familyFromLatin("Brassica rapa (Japonica)")).toBe("Brassicaceae");
    expect(familyFromLatin("× Fragaria ananassa")).toBe("Rosaceae");
    expect(["Centaurea cyanus", "Carthamus tinctorius", "Clarkia amoena", "Silene coeli-rosa"].map(familyFromLatin)).toEqual(["Asteraceae", "Asteraceae", "Onagraceae", "Caryophyllaceae"]);
    expect(familyFromLatin(undefined)).toBeNull();
    expect(familyOf(crop("x", "Allium cepa", "Mine"))?.name).toBe("Mine");
    expect(familyOf(crop("x"))).toBeNull();
  });
});

describe("rotation", () => {
  const next = planting({ cropId: "radish", date: "2028-04-01", endDate: "2028-05-15" });
  it("warns about the same family on the same ground within three years", () => {
    const [w] = rotationAdvice(next, [planting({ cropId: "kale" }), next], crops, today);
    expect(w.tone).toBe("warn");
    expect(w.text).toContain("Brassicaceae");
    expect(w.text).toContain("as planned");
  });
  it("ignores other families, other ground, other beds and long ago", () => {
    const others = [planting({ cropId: "onion" }), planting({ patch: { x: 30, y: 0, w: 10, h: 10 } }), planting({ shapeId: "b" }),
      planting({ date: "2024-01-01", endDate: "2024-03-01" }), planting({ date: "2029-04-01", endDate: "2029-05-01" })];
    expect(rotationAdvice(next, others, crops, today)).toEqual([]);
  });
  it("says when it can't tell", () => {
    expect(rotationAdvice({ ...next, cropId: "mystery" }, [planting({})], crops, today)[0].tone).toBe("note");
    expect(rotationAdvice(next, [planting({ cropId: "mystery" })], crops, today)[0].text).toContain("Family unknown");
    expect(rotationAdvice({ ...next, cropId: null }, [], crops, today)).toEqual([]);
  });
});

describe("companions", () => {
  const pairs: Companion[] = [{ id: 1, cropA: "kale", cropB: "onion", kind: "bad", reason: "Because.", source: "llm", reviewed: false }];
  const shapes = [bed("a", 0), bed("b", 60), bed("c", 200)];
  const p = planting({ patch: { x: 24, y: 0, w: 24, h: 24 } });
  it("finds listed pairs close by at the same time, across beds", () => {
    const [w] = companionAdvice(p, [p, planting({ cropId: "onion", shapeId: "b" })], shapes, pairs, today);
    expect(w).toMatchObject({ tone: "warn", text: "Poor neighbour: onion." });
    expect(w.reasons).toEqual(["Because.", "1′ apart, in the ground at the same time.", "Suggested by AI; not reviewed."]);
  });
  it("ignores plants too far off, at another time, removed or unlisted", () => {
    const others = [planting({ cropId: "onion", shapeId: "c" }), planting({ cropId: "onion", shapeId: "b", date: "2027-08-01", endDate: "2027-09-01" }),
      planting({ cropId: "onion", status: "removed" }), planting({ cropId: "radish" })];
    expect(companionAdvice(p, others, shapes, pairs, today)).toEqual([]);
  });
  it("measures the gap between patches", () => {
    expect(gap({ x: 0, y: 0, w: 10, h: 10 }, { x: 13, y: 14, w: 5, h: 5 })).toBe(5);
    expect(gap({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 })).toBe(0);
  });
  it("has nothing to say about a planting that's gone", () => {
    expect(placementAdvice({ ...p, status: "removed" }, { bed: shapes[0], shapes, plantings: [], crops, companions: pairs, profile: null, profileOf: () => null, today })).toEqual([]);
  });
});

describe("a bed's advice, said once", () => {
  const sun = sunAdvice(bed("a", 0, "part-shade"), { light: { need: "full-sun" }, source: "user", reviewed: true } as ResolvedProfile);
  it("names every planting a shared point concerns, and prefixes the rest", () => {
    const out = bedAdvice([
      { name: "Beets", advice: [...sun, { tone: "note", text: "Rotation can't be checked.", reasons: [] }] },
      { name: "Kale", advice: sun },
    ]);
    expect(out.map((a) => a.text)).toEqual(["Beets and Kale need full sun; this bed is set to part shade.", "Beets: rotation can't be checked."]);
    expect(bedAdvice([{ name: "Kale", advice: sun }])[0].text).toBe("Kale needs full sun; this bed is set to part shade.");
  });
  it("says a pair's clash once, worst first, and leaves out what the other side says", () => {
    const pair = (tone: "alert" | "warn") => ({ tone, text: "x", reasons: [], shared: { key: `k:${tone}`, text: `${tone} between Beets and Kale.` } });
    const out = bedAdvice([
      { name: "Beets", advice: [pair("warn"), { tone: "note", text: "Watering need unknown for Kale.", reasons: [], shared: null }] },
      { name: "Kale", advice: [pair("alert"), pair("warn")] },
    ]);
    expect(out.map((a) => a.text)).toEqual(["alert between Beets and Kale.", "warn between Beets and Kale."]);
  });
});
