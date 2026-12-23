import { describe, expect, it } from "vitest";
import { plantByAlert, plantByDates, type PlanWindow } from "./index";

const w = (kind: PlanWindow["kind"], season: PlanWindow["season"], start: string, end: string, state: PlanWindow["state"] = "upcoming"): PlanWindow =>
  ({ kind, season, year: +start.slice(0, 4), start, end, state, marginal: false, reasons: [] });

describe("plant-by dates", () => {
  const ws = [
    w("startIndoors", "spring", "2027-02-01", "2027-04-10"), w("transplant", "spring", "2027-04-01", "2027-05-20"), w("directSow", "spring", "2027-04-01", "2027-05-01"),
    w("directSow", "fall", "2027-07-01", "2027-08-10"), w("harvest", "fall", "2027-09-01", "2027-11-01"),
  ];
  it("gives one entry per season with the latest planting date", () => {
    const [spring, fall] = plantByDates(ws);
    expect(spring).toMatchObject({ season: "spring", date: "2027-05-20", sowBy: "2027-05-01", transplantBy: "2027-05-20", indoors: { from: "2027-02-01", by: "2027-04-10", passed: false } });
    expect(spring).toMatchObject({ sowFrom: "2027-04-01", transplantFrom: "2027-04-01" });
    expect(fall).toMatchObject({ season: "fall", date: "2027-08-10" });
    expect(fall.indoors).toBeUndefined();
  });
  it("gives the first sowing from the earliest window still open", () => {
    const [fall] = plantByDates([w("directSow", "fall", "2027-07-01", "2027-08-10"), w("directSow", "fall", "2027-08-11", "2027-09-15"), w("directSow", "fall", "2027-06-01", "2027-06-30", "closed")]);
    expect(fall).toMatchObject({ sowFrom: "2027-07-01", sowBy: "2027-09-15" });
    expect(fall.transplantFrom).toBeUndefined();
  });
  it("drops seasons that are over", () => {
    expect(plantByDates([w("directSow", "spring", "2026-04-01", "2026-05-01", "closed")])).toEqual([]);
  });
  it("alerts on the seed-start date first, then on the planting date", () => {
    const [spring] = plantByDates(ws);
    expect(plantByAlert(spring, "2027-03-01")).toBeNull();
    expect(plantByAlert(spring, "2027-03-20")).toEqual({ kind: "startSeeds", due: "2027-04-10" });
    expect(plantByAlert({ ...spring, indoors: { ...spring.indoors!, passed: true } }, "2027-04-15")).toEqual({ kind: "plant", due: "2027-05-01" });
  });
});
