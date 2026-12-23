import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { CropProfile, addDays, resolveProfile, startNews, type NewsEntry, type PlanContext, type PlanWindow } from "./index";

const crops = (JSON.parse(fs.readFileSync(new URL("../../../apps/server/data/crops.json", import.meta.url), "utf8")) as unknown[]).map((c) => CropProfile.parse(c));
const radish = resolveProfile(crops.find((c) => c.id === "radish")!);

const today = "2026-03-01";
const ctx = (soil: number): PlanContext => ({
  today, lat: 47.6,
  series: Array.from({ length: 60 }, (_, i) => ({ date: addDays(today, i), tmin: 35, tmax: 50, soil })),
  frost: undefined as never,
});
const w = (kind: PlanWindow["kind"], start: string, end: string, extra: Partial<PlanWindow> = {}): PlanWindow =>
  ({ kind, start, end, season: "spring", year: 2026, state: start > today ? "upcoming" : "open", marginal: false, reasons: [], ...extra });
const entry = (windows: PlanWindow[]): NewsEntry => ({ seedId: 1, plant: "Radish", variety: "D'Avignon", profile: radish, windows });

describe("startNews", () => {
  it("lists indoor starts and direct sowings within a month, clipped to that month", () => {
    const n = startNews([entry([
      w("startIndoors", "2026-02-15", "2026-05-01"),
      w("transplant", "2026-04-01", "2026-06-01"),
      w("directSow", "2026-03-20", "2026-05-15"),
      w("harvest", "2026-03-05", "2026-04-01"),
    ])], ctx(60));
    expect(n.until).toBe("2026-04-01");
    expect(n.items.map((i) => [i.method, i.from, i.to])).toEqual([["indoors", "2026-03-01", "2026-04-01"], ["direct", "2026-03-20", "2026-04-01"]]);
    expect(n.items[0].plantOut).toEqual({ start: "2026-04-01", end: "2026-06-01" });
    expect(n.items[0].weather).toBeUndefined(); // indoors: ideal warmth and light assumed
  });
  it("flags direct sowing when forecast soil is too cold", () => {
    const sow = [entry([w("directSow", "2026-03-01", "2026-05-15")])];
    expect(startNews(sow, ctx(60)).items[0].weather!.caution).toBe(false);
    const cold = startNews(sow, ctx(radish.germSoilTemp.min - 5)).items[0].weather!;
    expect(cold.caution).toBe(true);
    expect(cold.note).toMatch(/needed to germinate/);
  });
  it("says when the forecast doesn't reach the sowing date", () => {
    const n = startNews([entry([w("directSow", "2026-03-25", "2026-05-15")])], ctx(60));
    expect(n.items[0].weather!.note).toMatch(/Beyond the forecast/);
  });
  it("points to the next start when the month is empty, ignoring closed windows", () => {
    const n = startNews([entry([
      w("directSow", "2026-02-01", "2026-02-20", { state: "closed" }),
      w("startIndoors", "2026-07-01", "2026-08-01"),
      w("directSow", "2026-05-01", "2026-06-01"),
    ])], ctx(60));
    expect(n.items).toEqual([]);
    expect(n.next).toMatchObject({ method: "direct", date: "2026-05-01" });
  });
  it("lists seedlings to plant out, even when the packet is empty, with any forecast hold", () => {
    const n = startNews([{ ...entry([
      w("startIndoors", "2026-03-01", "2026-04-01"),
      w("transplant", "2026-03-20", "2026-05-15", { wait: "Wait: cold" }),
      w("transplant", "2026-07-01", "2026-08-01"),
    ]), empty: true }], ctx(60));
    expect(n.items).toEqual([]);
    expect(n.transplants).toHaveLength(1);
    expect(n.transplants[0]).toMatchObject({ from: "2026-03-20", to: "2026-04-01", weather: { caution: true, note: "Wait: cold" } });
  });
  it("flags plant-out when forecast soil is too cold", () => {
    const out = [entry([w("transplant", "2026-03-01", "2026-05-15")])];
    expect(startNews(out, ctx(60)).transplants[0].weather.caution).toBe(false);
    expect(startNews(out, ctx(35)).transplants[0].weather.note).toMatch(/needed to plant out/);
  });
});
