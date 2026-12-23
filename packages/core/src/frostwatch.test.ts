import { describe, expect, it } from "vitest";
import { frostRisk, frostReasons, nightLow, skyChill } from "./frostwatch";

const cur = (time: string) => ({ time }) as never;
/** Hours from 6 pm on the 9th to 11 am on the 10th. */
const night = (temp: (h: number) => number, sky: { cloud?: number | null; windMph?: number | null }) =>
  Array.from({ length: 18 }, (_, i) => { const h = (18 + i) % 24; return { hour: `2027-05-${i < 6 ? "09" : "10"}T${String(h).padStart(2, "0")}`, temp: temp(h), ...sky }; });

describe("frost tonight", () => {
  it("takes more off for clear, still skies, and nothing when unknown", () => {
    expect([skyChill(10, 2), skyChill(50, 7), skyChill(90, 2), skyChill(10, 20), skyChill(null, 2), skyChill(10, undefined)]).toEqual([3.6, 1.8, 0.5, 0.5, null, null]);
  });
  it("finds the coldest hour at the plant, not counting the sunny end of the night", () => {
    const hourlyTemp = night((h) => (h === 5 ? 35 : h === 9 ? 33 : 40), { cloud: 0, windMph: 1 });
    expect(nightLow({ current: cur("2027-05-09T14:00"), hourlyTemp }, "2027-05-09T14")).toEqual({ night: "2027-05-10", airF: 33, plantF: 31.4, hour: "2027-05-10T05", chillUnknown: false });
    // Already 6 am: the 5 am low is past.
    expect(nightLow({ current: cur("2027-05-10T06:00"), hourlyTemp }, "2027-05-10T06")).toMatchObject({ night: "2027-05-10", plantF: 33 });
  });
  it("says so when the sky is unknown, and won't judge from a forecast that is old or doesn't reach", () => {
    const hourlyTemp = night(() => 34, {});
    const low = nightLow({ current: cur("2027-05-09T14:00"), hourlyTemp }, "2027-05-09T14")!;
    expect(low).toMatchObject({ plantF: 34, chillUnknown: true });
    expect(frostReasons(low)[0]).toMatch(/isn't forecast/);
    expect(nightLow({ current: cur("2027-05-08T20:00"), hourlyTemp }, "2027-05-09T14")).toBeNull();
    expect(nightLow({ current: cur("2027-05-09T14:00"), hourlyTemp: hourlyTemp.slice(0, 8) }, "2027-05-09T14")).toBeNull();
    expect(nightLow({ current: cur("2027-05-09T14:00") }, "2027-05-09T14")).toBeNull();
  });
  it("judges by what each plant stands", () => {
    expect([frostRisk(32, "tender"), frostRisk(34, "tender"), frostRisk(36, "tender"), frostRisk(30, "half-hardy"), frostRisk(30, "hardy")]).toEqual(["frost", "close", null, "close", null]);
  });
});
