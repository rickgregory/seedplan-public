import { SHAPE_KIND_LABEL, agoText, soilBand } from "@seedplan/core";
import type { GardenNode, Shape, ShapeClass, YardView } from "@seedplan/core";

/** Random enough for ids within one canvas (crypto.randomUUID isn't available over plain http). */
export const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** What to call an object: a linked bed's name, its own name, or what it is. */
export function title(n: GardenNode, bedName: (id: string) => string | undefined): string {
  if (n.type === "group") return n.name || `Group of ${n.children.length}`;
  return (n.bedId && bedName(n.bedId)) || n.name || SHAPE_KIND_LABEL[n.kind];
}

/** The classes by id. */
export type Classes = ReadonlyMap<string, ShapeClass>;
/** The class a shape belongs to, if it still exists. */
export const classOf = (s: Shape, classes: Classes) => (s.classId ? classes.get(s.classId) : undefined);
/** Its class's colours, to draw over the kind's own. */
export function classColours(s: Shape, classes: Classes): { fill: string; stroke: string } | undefined {
  const c = classOf(s, classes);
  return c && { fill: c.fill, stroke: c.stroke };
}

export type BedNote = { text: string; low: boolean };
/** A few words of live soil readings per bed, for the map. */
export function readingsText(yard: YardView | null): Map<string, BedNote> {
  const out = new Map<string, BedNote>();
  for (const b of yard?.beds ?? []) {
    const parts: string[] = [];
    let low = false;
    for (const r of b.readings) {
      if (r.value === null) continue;
      const dry = r.kind === "moisture" && !r.stale && b.lowMoisture !== null && r.value < b.lowMoisture;
      low ||= dry;
      parts.push(r.stale ? `silent ${agoText(r.lastSeen, yard!.now)}` : r.kind === "moisture" ? `${Math.round(r.value)}% ${dry ? "low" : soilBand(r.value).label.toLowerCase()}` : `${Math.round(r.value)}°F`);
    }
    if (parts.length) out.set(b.id, { text: parts.join(" · "), low });
  }
  return out;
}
