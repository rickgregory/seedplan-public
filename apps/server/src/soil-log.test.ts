import { describe, expect, it } from "vitest";
import * as D from "./db";
import { ingest, saveStationConfig } from "./station";
import { saveSoilPredictions, soilAccuracy } from "./soil-log";

const days = (...soil: number[]) => soil.map((s, lead) => ({ date: `2026-10-0${8 + lead}`, lead, soil: s }));

describe("soil predictions", () => {
  it("keeps the first prediction of a day and none without a probe", () => {
    const db = D.openDb(":memory:");
    expect(saveSoilPredictions(db, { today: "2026-10-08", probe: false, model: days(50, 51), shown: days(50, 51) })).toBe(0);
    expect(saveSoilPredictions(db, { today: "2026-10-08", probe: true, model: days(50, 51), shown: days(48, 49) })).toBe(1);
    expect(saveSoilPredictions(db, { today: "2026-10-08", probe: true, model: days(60, 61), shown: days(58, 59) })).toBe(0);
    expect(soilAccuracy(db, "2026-10-12").predictionsSaved).toBe(1);
  });

  it("compares only with days the probe covered", () => {
    const db = D.openDb(":memory:"), cfg = saveStationConfig(db, { enabled: true, soilTempChannel: 1 });
    saveSoilPredictions(db, { today: "2026-10-08", probe: true, model: days(50, 51, 52), shown: days(48, 49, 50) });
    const at = (day: number, hour: number) => Date.UTC(2026, 9, day, hour);
    for (const h of [0, 7, 14, 21]) ingest(db, cfg, "UTC", { tf_ch1: 47 }, at(9, h)); // full day
    ingest(db, cfg, "UTC", { tf_ch1: 47 }, at(10, 12));                                // one reading
    const a = soilAccuracy(db, "2026-10-12");
    expect(a.rows).toEqual([{ made: "2026-10-08", target: "2026-10-09", lead: 1, measured: 47, model: 51, shown: 49 }]);
    expect(a.leads).toEqual([{ lead: 1, days: 1, shownError: 2, shownBias: 2, modelError: 4 }]);
    expect(soilAccuracy(db, "2026-10-09").rows).toEqual([]); // that day isn't over yet
  });
});
