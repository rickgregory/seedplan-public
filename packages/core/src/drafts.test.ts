import { describe, expect, it } from "vitest";
import { blankFields, mergeDraft, sameValue } from "./drafts";
import type { ProfileFields } from "./schemas";

describe("mergeDraft", () => {
  const before = { name: "Tent", min: 50, nested: { a: 1, b: 2 } as { a?: number; b: number }, list: [1] };
  it("follows the stored value where nothing was edited", () => {
    const after = { ...before, min: 55 };
    expect(mergeDraft(before, before, after)).toEqual(after);
  });
  it("keeps edits while taking other changes", () => {
    const draft = { ...before, name: "Citrus", nested: { a: 9, b: 2 } };
    const after = { ...before, min: 55, nested: { a: 1, b: 3 }, list: [1, 2] };
    expect(mergeDraft(draft, before, after)).toEqual({ name: "Citrus", min: 55, nested: { a: 9, b: 3 }, list: [1, 2] });
  });
  it("keeps a value the user cleared", () => {
    expect(mergeDraft({ ...before, nested: { b: 2 } }, before, { ...before, min: 1 }).nested).toEqual({ b: 2 });
  });
  it("treats a missing key and undefined alike", () => {
    expect(sameValue({ a: undefined }, {})).toBe(true);
    expect(sameValue([1, 2], [1])).toBe(false);
  });
});

describe("blankFields", () => {
  const p = {
    daysToMaturity: { min: 50, max: 60, from: "sow" }, fallDaysAdjust: 0,
    germSoilTemp: { min: 40, opt: 60, max: 75 }, growTemp: { min: 40, opt: 65, max: 80 },
  } as ProfileFields;
  it("is empty for a complete profile", () => expect(blankFields(p)).toEqual([]));
  it("names each blank field, and accepts zero", () => {
    expect(blankFields({ ...p, daysToMaturity: { ...p.daysToMaturity, min: NaN }, growTemp: { min: 0, opt: NaN, max: 80 } }))
      .toEqual(["Days to maturity min", "Growing air opt"]);
  });
});
