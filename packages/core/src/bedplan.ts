/**
 * A bed's year in three slots (see docs/bed-succession-plan.md): which plantings fill each slot, when an empty slot
 * comes free and how long it stays free, and the seeds that fit that gap.
 */
import { addDays, diffDays } from "./dates";
import { occupancy, suggestEnd, type Planting } from "./plantings";
import { slotsLabel, takenSlots, type PlanWindow, type SlotBounds, type SlotPeriod } from "./planner";
import type { ResolvedProfile } from "./schemas";
import type { Box } from "./garden";

export type BedSlotId = "1" | "2" | "3";
export const BED_SLOT_NAME: Record<BedSlotId, string> = { "1": "Slot 1 · spring", "2": "Slot 2 · summer", "3": "Slot 3 · fall and winter" };

export type SlotPlanting = {
  id: number; name: string; status: Planting["status"]; from: string;
  /** null: no clear-out date, so it's counted as staying. */
  to: string | null;
  /** Share of the bed its patch covers, 0–1. */
  share: number;
  /** Every slot it takes, when that is more than one ("Slots 1–2"). */
  spans: string | null;
  /** In the bed since last season (an overwintered crop). */
  carried: boolean;
};
export type SlotFit = {
  seedId: number; name: string; method: "direct" | "indoors"; date: string;
  /** The clear-out date the planting form would suggest. */
  until: string;
  /** Other slots it would also take, when it would. */
  spans: string | null;
  /** Days it would stay into the next slot without taking it ("Slot 3"); 0 when it's out in time. */
  late: number; lateInto: string | null;
};
/** Part of the bed that nothing fills in a slot. */
export type FreePart = {
  /** Share of the bed, 0–1. */
  share: number;
  /** Its largest rectangle, in the bed's inches: where a new planting's patch starts out. */
  patch: Box;
  /** When this part comes free (it may be before the slot starts), and when the next planting needs it (null: nothing booked). */
  freeFrom: string; freeUntil: string | null;
  fits: SlotFit[];
};
export type BedSlot = {
  id: BedSlotId; name: string; from: string; to: string;
  plantings: SlotPlanting[];
  /** The parts of the bed free in this slot, largest first; none still free once the slot has passed. */
  free: FreePart[];
};
export type BedPlan = { year: number; slots: BedSlot[]; notes: string[] };

/** A seed the bed could take: its resolved profile and its planting windows. */
export type BedCandidate = { seedId: number; name: string; profile: ResolvedProfile; windows: PlanWindow[] };

const OVERWINTER_UNTIL = "-04-15";
/** Staying this long into the next slot is worth pointing out. */
export const LATE_DAYS = 14;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const md = (iso: string) => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}`;
const maxD = (a: string, b: string) => (a > b ? a : b);
const minD = (a: string, b: string) => (a < b ? a : b);
/** Free parts smaller than this share of the bed (gaps around patches drawn a little small) aren't offered. */
const MIN_FREE_SHARE = 0.1;

/**
 * The slots of year `y`. Slot 3 is counted to when fall growth stops, as for a crop's bed time; anything still in the
 * bed through the winter after that holds Slot 3 as well.
 */
export function bedSlotPeriods(bounds: SlotBounds[], y: number): { periods: SlotPeriod[]; winter: SlotPeriod } | null {
  const b = bounds.find((x) => x.year === y);
  if (!b) return null;
  const nb = bounds.find((x) => x.year === y + 1);
  const nextOpen = nb?.open ?? addDays(b.open, 365), nextHandoff = nb?.handoff12 ?? addDays(b.handoff12, 365);
  return {
    periods: [{ id: "1", from: b.open, to: b.handoff12 }, { id: "2", from: b.handoff12, to: b.handoff23 }, { id: "3", from: b.handoff23, to: b.growthEnd }, { id: "next1", from: nextOpen, to: nextHandoff }],
    winter: { id: "winter", from: b.growthEnd, to: nextOpen },
  };
}

/** The slots a stay takes: by the shared rule, plus Slot 3 for a stay through most of the winter. */
function bedSlotsTaken(from: string, to: string, periods: SlotPeriod[], winter: SlotPeriod, own?: string): string[] {
  const winters = diffDays(minD(to, winter.to), maxD(from, winter.from)) > diffDays(winter.to, winter.from) / 2;
  return takenSlots(from, to, periods, own ?? (winters ? "3" : undefined));
}

type Stay = { p: Planting; from: string; to: string | null; end: string };
type Area = { share: number; stays: Stay[]; patch: Box };

/**
 * The bed cut into areas where the same plantings are: patches are boxes inside the bed's box, so cutting along every
 * patch edge gives cells, and cells with the same plantings are one area.
 */
function areas(stays: Stay[], box: { w: number; h: number }): Area[] {
  const W = Math.max(box.w, 1e-6), H = Math.max(box.h, 1e-6);
  const cuts = (lo: (x: Stay) => number, len: (x: Stay) => number, max: number) =>
    [...new Set([0, max, ...stays.flatMap((x) => [lo(x), lo(x) + len(x)]).map((v) => Math.min(max, Math.max(0, v)))])].sort((a, b) => a - b);
  const xs = cuts((x) => x.p.patch.x, (x) => x.p.patch.w, W), ys = cuts((x) => x.p.patch.y, (x) => x.p.patch.h, H);
  const byKey = new Map<string, Area>();
  for (let i = 0; i + 1 < xs.length; i++) for (let j = 0; j + 1 < ys.length; j++) {
    const a = (xs[i + 1] - xs[i]) * (ys[j + 1] - ys[j]);
    if (a <= 0) continue;
    const cx = (xs[i] + xs[i + 1]) / 2, cy = (ys[j] + ys[j + 1]) / 2;
    const here = stays.filter((x) => x.p.patch.x <= cx && cx <= x.p.patch.x + x.p.patch.w && x.p.patch.y <= cy && cy <= x.p.patch.y + x.p.patch.h);
    const key = here.map((x) => x.p.id).join(",");
    const cell: Box = { x: xs[i], y: ys[j], w: xs[i + 1] - xs[i], h: ys[j + 1] - ys[j] };
    const got = byKey.get(key);
    if (!got) byKey.set(key, { share: a / (W * H), stays: here, patch: cell });
    else { got.share += a / (W * H); if (a > got.patch.w * got.patch.h) got.patch = cell; }
  }
  return [...byKey.values()];
}

/**
 * The plan for one bed in year `y`. `plantings` are the bed's own; `box` is the box around the bed, in inches, which
 * patches are measured in. Each part of the bed is followed on its own, so a patch that clears early, or ground no
 * patch covers, shows as free. Candidates are offered for each free part, when they can go in after it comes free and
 * be done before the next booked planting there needs it.
 */
export function bedPlan(plantings: Planting[], box: { w: number; h: number }, bounds: SlotBounds[], y: number, today: string, candidates: BedCandidate[] = []): BedPlan | null {
  const sp = bedSlotPeriods(bounds, y);
  if (!sp) return null;
  const { periods, winter } = sp;
  const seasonFrom = periods[0].from, seasonTo = periods[3].to;
  const take = (from: string, to: string, own?: string) => bedSlotsTaken(from, to, periods, winter, own);
  const notes: string[] = [];
  const stays: Stay[] = plantings.map((p) => {
    const o = occupancy(p, today);
    return { p, from: o.from, to: o.to, end: o.to ?? seasonTo };
  }).filter((x) => x.from < seasonTo && x.end > seasonFrom);
  for (const x of stays) if (x.to === null && x.p.status !== "removed") notes.push(`${x.p.name} has no clear-out date, so it's counted as staying in the bed.`);
  const bedArea = Math.max(box.w * box.h, 1e-6);
  const taken = new Map(stays.map((x) => [x, take(x.from, x.end)]));
  const parts = areas(stays, box);

  const slots = periods.slice(0, 3).map((q): BedSlot => {
    const id = q.id as BedSlotId;
    const shownTo = id === "3" ? winter.to : q.to;
    const here = stays.filter((x) => taken.get(x)!.includes(id)).sort((a, b) => a.from.localeCompare(b.from));
    const free = new Map<string, FreePart>();
    for (const a of parts) {
      if (a.stays.some((x) => taken.get(x)!.includes(id))) continue;
      // Free once the plantings that went in here before the slot have come out (which may be before it starts),
      // until the next planting here goes in.
      const before = a.stays.filter((x) => x.from <= q.from);
      const freeFrom = maxD(today, before.length ? before.reduce((m, x) => maxD(m, x.end), before[0].end) : q.from);
      if (freeFrom >= shownTo) continue;
      const freeUntil = a.stays.filter((x) => x.from >= freeFrom).map((x) => x.from).sort()[0] ?? null;
      const key = `${freeFrom}|${freeUntil}`;
      const got = free.get(key);
      if (!got) free.set(key, { share: a.share, patch: a.patch, freeFrom, freeUntil, fits: [] });
      else { got.share += a.share; if (a.patch.w * a.patch.h > got.patch.w * got.patch.h) got.patch = a.patch; }
    }
    const open = [...free.values()].filter((f) => f.share >= MIN_FREE_SHARE).sort((a, b) => b.share - a.share || a.freeFrom.localeCompare(b.freeFrom));
    for (const f of open) f.fits = fitsFor(id, f.freeFrom, f.freeUntil, y, (from, to) => take(from, to, id), periods, candidates);
    return {
      id, name: BED_SLOT_NAME[id], from: q.from, to: shownTo, free: open,
      plantings: here.map((x) => {
        const ids = taken.get(x)!;
        return { id: x.p.id, name: x.p.name, status: x.p.status, from: x.from, to: x.to, share: Math.min(1, (x.p.patch.w * x.p.patch.h) / bedArea),
          spans: ids.length > 1 ? slotsLabel(ids) : null, carried: x.from < seasonFrom };
      }),
    };
  });
  return { year: y, slots, notes };
}

const SLOT_WINDOWS: Record<BedSlotId, PlanWindow["slot"][]> = { "1": ["1"], "2": ["2"], "3": ["3a", "3b"] };

const cost = (f: SlotFit) => (f.spans ? 2 : f.late > LATE_DAYS ? 1 : 0);

function fitsFor(id: BedSlotId, freeFrom: string, freeUntil: string | null, y: number, take: (from: string, to: string) => string[], periods: SlotPeriod[], candidates: BedCandidate[]): SlotFit[] {
  const out: SlotFit[] = [];
  const slotFrom = periods.find((q) => q.id === id)!.from;
  for (const c of candidates) {
    let best: SlotFit | null = null;
    for (const w of c.windows) {
      if (w.year !== y || (w.kind !== "directSow" && w.kind !== "transplant") || !SLOT_WINDOWS[id].includes(w.slot)) continue;
      const first = maxD(w.start, freeFrom);
      if (first > w.end) continue;
      const method = w.kind === "directSow" ? "direct" : "indoors";
      // The earliest date, the slot's own start, and the window's last day: a later sowing can keep a fall crop out
      // of the summer slot.
      for (const date of new Set([first, minD(w.end, maxD(first, slotFrom)), w.end])) {
        let until = suggestEnd(c.profile, c.windows, method, date)!.date;
        if (w.slot === "3b") until = maxD(until, `${y + 1}${OVERWINTER_UNTIL}`);
        if (freeUntil && until > freeUntil) continue;
        const ids = take(date, until);
        // Into the slot after its last one, short of taking it (a summer crop picked into September).
        const after = periods[periods.findIndex((q) => q.id === ids[ids.length - 1]) + 1];
        const late = after && id !== "3" ? Math.max(0, diffDays(until, after.from)) : 0;
        const fit: SlotFit = { seedId: c.seedId, name: c.name, method, date, until, spans: ids.length > 1 ? slotsLabel(ids) : null, late, lateInto: late ? slotsLabel([after.id]) : null };
        // Prefer the planting that stays in its own slot, then the earliest.
        if (!best || cost(fit) < cost(best) || (cost(fit) === cost(best) && fit.date < best.date)) best = fit;
      }
    }
    if (best) out.push(best);
  }
  return out.sort((a, b) => cost(a) - cost(b) || a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

/**
 * "Free from Jul 6 until Aug 2 (27 days)", or "Free: empty from Jun 16" when it clears before the slot starts. A
 * part smaller than the whole bed starts with its share: "About 40% of the bed is free from …".
 */
export function freeText(s: BedSlot, f: FreePart): string {
  const until = f.freeUntil ? ` until ${md(f.freeUntil)} (${diffDays(f.freeUntil, f.freeFrom)} days)` : "";
  const when = f.freeFrom < s.from ? `empty from ${md(f.freeFrom)}${until}` : `free from ${md(f.freeFrom)}${until}`;
  if (f.share >= 0.9) return f.freeFrom < s.from ? `Free: the bed is ${when}` : `Free from ${md(f.freeFrom)}${until}`;
  return `${shareText(f.share)} of the bed is ${when}`;
}
/** "About 40%", "Under a quarter". */
export const shareText = (x: number) => (x >= 0.9 ? "All" : x >= 0.2 ? `About ${Math.round(x * 20) * 5}%` : "A small part");
