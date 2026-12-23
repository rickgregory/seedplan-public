import { describe, expect, it } from "vitest";
import { addDays } from "./dates";
import { PESTS, maggotDegreeDays, maggotSpring, pestMarkKey, pestOf, pestReminders, pestWindows, typicalDegreeDays, type PestId } from "./pests";
import { PlantingInput, type Planting } from "./plantings";

const planting = (id: number, name: string, over: Partial<Planting> = {}): Planting => ({
  harvests: [], ...PlantingInput.parse({ shapeId: "s", name, patch: { x: 0, y: 0, w: 24, h: 24 }, method: "direct", date: "2027-04-01", status: "growing", plantedOn: "2027-04-01" }), id, gardenId: 1, ...over,
});
const HOST: Record<string, PestId> = { Kale: "cabbage-maggot", Broccoli: "cabbage-maggot", Carrot: "carrot-rust-fly", Beet: "leafminer" };
const windows = pestWindows(2027, { from: "2027-04-08", to: "2027-06-24" });
const remind = (list: Planting[], today: string, until: string, done: string[] = []) =>
  pestReminders(list, (p) => HOST[p.name] ?? null, new Map([["1:s", "Greens"]]), windows, new Set(done), today, until);
const brief = (r: ReturnType<typeof remind>) => r.map((x) => [x.action, x.plants.map((p) => p.name).join("+"), x.due, x.until]);

describe("pests", () => {
  it("goes by genus, so beans, and beet's cousin amaranth, are left out", () => {
    expect(["Brassica oleracea", "Raphanus sativus", "Daucus carota", "Beta vulgaris", "Spinacia oleracea", "Amaranthus tricolor", "Phaseolus vulgaris", undefined].map(pestOf))
      .toEqual(["cabbage-maggot", "cabbage-maggot", "carrot-rust-fly", "leafminer", "leafminer", null, null, null]);
    for (const p of Object.values(PESTS)) expect(p.source.url).toMatch(/^https:/);
  });
  it("counts warmth between the maggot's limits", () => {
    expect(maggotDegreeDays({ tmin: 30, tmax: 39 })).toBe(0);
    expect(maggotDegreeDays({ tmin: 50, tmax: 50 })).toBeCloseTo(5.7);
    expect(maggotDegreeDays({ tmin: 100, tmax: 100 })).toBeCloseTo(25.7);
    expect(maggotDegreeDays({ tmin: 32, tmax: 50 })).toBeGreaterThan(1); // a warm afternoon counts though the average is close to the limit
  });
  it("moves the spring flight with this year's warmth", () => {
    const day = (date: string, t: number) => ({ date, tmin: t, tmax: t, precip: 0, soil: null });
    const typical = typicalDegreeDays(Array.from({ length: 365 }, (_, i) => day(addDays("2025-01-01", i), 45)));
    const usual = maggotSpring(2027, typical, [])!;
    const warm = maggotSpring(2027, typical, Array.from({ length: 60 }, (_, i) => day(addDays("2027-01-01", i), 50)))!;
    expect(usual.from < usual.to).toBe(true);
    expect(warm.from < usual.from && warm.to < usual.to).toBe(true);
    expect(maggotSpring(2027, new Map(), [])).toBeNull();
  });
});

describe("pest reminders", () => {
  it("asks for one cover per bed and pest, once it's within the month", () => {
    const list = [planting(1, "Kale"), planting(2, "Broccoli"), planting(3, "Bean"), planting(4, "Beet")];
    expect(remind(list, "2027-03-01", "2027-04-01")).toEqual([]);
    expect(brief(remind(list, "2027-04-05", "2027-05-05"))).toEqual([["cover", "Kale+Broccoli", "2027-04-08", "2027-06-24"], ["cover", "Beet", "2027-05-01", null]]);
    expect(remind(list, "2027-06-20", "2027-07-20")).toMatchObject([{ pest: "leafminer" }]); // spring flight nearly over
  });
  it("waits for a planting to go in, and skips beds off the map and plants cleared", () => {
    const later = planting(1, "Kale", { status: "planned", plantedOn: null, date: "2027-05-10" });
    expect(remind([later], "2027-04-20", "2027-05-20")).toMatchObject([{ due: "2027-05-10", waiting: true }]);
    expect(remind([planting(1, "Kale", { shapeId: "gone" }), planting(2, "Kale", { status: "removed", removedOn: "2027-04-10" })], "2027-04-20", "2027-05-20")).toEqual([]);
  });
  it("leaves carrots alone when they come out before the maggots could matter", () => {
    expect(remind([planting(1, "Carrot", { endDate: "2027-08-05" })], "2027-07-20", "2027-08-20")).toEqual([]);
    expect(remind([planting(1, "Carrot", { endDate: "2027-09-15" })], "2027-07-20", "2027-08-20")).toMatchObject([{ gen: "2" }]);
  });
  it("says when a cover can come off, only if it was marked on", () => {
    const list = [planting(1, "Carrot")], cover = pestMarkKey(1, { pest: "carrot-rust-fly", year: 2027, gen: "1", action: "cover" });
    expect(brief(remind(list, "2027-06-08", "2027-07-08"))).toEqual([]);
    expect(brief(remind(list, "2027-05-20", "2027-06-20", [cover]))).toEqual([]);
    expect(brief(remind(list, "2027-06-08", "2027-07-08", [cover]))).toEqual([["uncover", "Carrot", "2027-06-07", null]]);
    expect(brief(remind(list, "2027-06-08", "2027-07-08", [cover, cover.replace(/cover$/, "uncover")]))).toEqual([]);
    // The second flight is a week off: leave it on.
    expect(brief(remind(list, "2027-07-12", "2027-08-12", [cover]))).toEqual([["cover", "Carrot", "2027-07-18", "2027-08-17"]]);
  });
  it("never says a leafminer cover can come off", () => {
    const cover = pestMarkKey(1, { pest: "leafminer", year: 2027, gen: "all", action: "cover" });
    for (const d of ["2027-06-01", "2027-08-30", "2027-10-30"]) expect(remind([planting(1, "Beet")], d, addDays(d, 30), [cover])).toEqual([]);
  });
  it("warns when the same pest's plants were in the bed within the year", () => {
    const old = (removedOn: string) => planting(2, "Broccoli", { status: "removed", removedOn, date: "2026-03-01", plantedOn: "2026-03-01" });
    expect(remind([planting(1, "Kale"), old("2026-10-01")], "2027-04-05", "2027-05-05")[0].before).toEqual(["Broccoli"]);
    expect(remind([planting(1, "Kale"), old("2026-03-02")], "2027-04-05", "2027-05-05")[0].before).toEqual([]);
  });
});
