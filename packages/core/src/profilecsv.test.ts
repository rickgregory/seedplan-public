import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { CropProfile, profilesFromCsv, profilesToCsv, parseCsv } from "./index";

const crops = (JSON.parse(fs.readFileSync(new URL("../../../apps/server/data/crops.json", import.meta.url), "utf8")) as unknown[]).map((c) => CropProfile.parse(c));
const kale = crops.find((c) => c.id === "kale")!;

/** The exported CSV with one cell changed. */
function edited(id: string, column: string, value: string) {
  const rows = parseCsv(profilesToCsv(crops));
  const col = rows[0].indexOf(column), row = rows.findIndex((r) => r[0] === id);
  rows[row][col] = value;
  return rows.map((r) => r.map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n");
}

describe("plant profiles as CSV", () => {
  it("reads its own export back without changing anything", () => {
    const r = profilesFromCsv(profilesToCsv(crops), crops);
    expect(r.problems).toEqual([]);
    expect(r.changed).toEqual({});
    expect(r.same).toBe(crops.length);
  });

  it("writes headings, calculated dates and Direct sow for maturity counted from sowing", () => {
    const csv = profilesToCsv([kale], { kale: [{ season: "spring", year: 2027, date: "2027-06-30", sowFrom: "2027-03-20", transplantFrom: "2027-03-11" }, { season: "fall", year: 2027, date: "2027-08-01" }, { season: "spring", year: 2028, date: "2028-06-30" }] });
    const [head, row] = parseCsv(csv);
    expect(head).toContain("Maturity counted from");
    expect(row[head.indexOf("Maturity counted from")]).toBe(kale.daysToMaturity.from === "sow" ? "Direct sow" : "Transplant");
    expect(row[head.indexOf("Calculated plant-by spring")]).toBe("2027-06-30");
    expect(row[head.indexOf("Calculated plant-by fall")]).toBe("2027-08-01");
    expect(row[head.indexOf("Calculated first planting spring")]).toBe("2027-03-11");
    expect(row[head.indexOf("Calculated first planting fall")]).toBe("");
  });

  it("applies edits, and only to the rows that change", () => {
    let r = profilesFromCsv(edited("kale", "Succession days", "17"), crops);
    expect(Object.keys(r.changed)).toEqual(["kale"]);
    expect(r.changed.kale.successionDays).toBe(17);
    r = profilesFromCsv(edited("kale", "Maturity counted from", "Transplant"), crops);
    expect(r.changed.kale.daysToMaturity.from).toBe("transplant");
    r = profilesFromCsv(edited("kale", "Winter", kale.seasons.includes("winter") ? "no" : "yes"), crops);
    expect(r.changed.kale.seasons.includes("winter")).toBe(!kale.seasons.includes("winter"));
    r = profilesFromCsv(edited("kale", "Plant from spring (MM-DD)", "04-15"), crops);
    expect(r.changed.kale.plantFrom).toBe("04-15");
    r = profilesFromCsv(edited("kale", "Harvest days max", "60"), crops);
    expect(r.changed.kale).toMatchObject({ harvestDays: { max: 60 }, harvestSource: "user" });
  });

  it("skips values it can't read and says why", () => {
    let r = profilesFromCsv(edited("kale", "Plant by spring (MM-DD)", "6/30"), crops);
    expect(r.changed).toEqual({});
    expect(r.problems[0]).toMatch(/Kale\): Plant by spring \(MM-DD\) "6\/30" isn't a date as MM-DD/);
    r = profilesFromCsv(edited("kale", "Days to maturity min", ""), crops);
    expect(r.changed).toEqual({});
    r = profilesFromCsv(edited("kale", "Frost tolerance", "frosty"), crops);
    expect(r.problems[0]).toMatch(/Frost tolerance/);
  });

  it("matches by name when there's no ID, and reports rows it can't match", () => {
    const r = profilesFromCsv("Plant,Succession days\nKale,9\nMoonflower,3\n", crops);
    expect(r.changed.kale.successionDays).toBe(9);
    expect(r.problems).toEqual([expect.stringMatching(/Row 3: no plant called "Moonflower"/)]);
  });

  it("refuses a file without the columns", () => {
    expect(profilesFromCsv("a,b\n1,2\n", crops).problems[0]).toMatch(/Plant ID/);
    expect(profilesFromCsv("Plant ID,Plant,Notes\nkale,Kale,x\n", crops).problems[0]).toMatch(/None of the When to plant columns/);
  });
});
