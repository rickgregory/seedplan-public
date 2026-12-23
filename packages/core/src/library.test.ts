import { describe, expect, it } from "vitest";
import { BUILT_IN_SHAPES, DEFAULT_SHAPE_CLASSES, forLibrary, itemSize, stampItem, stampOffset, withClass, withKind, type LibraryItem } from "./library";
import { allShapes, bounds, type GardenNode, type Shape } from "./garden";

const canvas = { widthIn: 480, heightIn: 360 };
let n = 0;
const id = () => `n${++n}`;

describe("saving to the library", () => {
  it("moves objects to the origin, gives fresh ids and leaves off sensor links and sun", () => {
    const nodes: GardenNode[] = [
      { id: "a", name: "A", kind: "bed", type: "rect", x: 100, y: 50, w: 48, h: 96, bedId: "bed-1", sun: "full-sun" },
      { id: "g", name: "G", type: "group", children: [{ id: "b", name: "", kind: "path", type: "rect", x: 148, y: 50, w: 36, h: 96 }] },
    ];
    const out = forLibrary(nodes, id);
    expect(itemSize({ nodes: out })).toEqual({ x: 0, y: 0, w: 84, h: 96 });
    const shapes = allShapes(out);
    expect(shapes.map((s) => s.id)).not.toContain("a");
    expect(shapes[0]).not.toHaveProperty("bedId");
    expect(shapes[0]).not.toHaveProperty("sun");
    expect(shapes[0].name).toBe("A");
  });
});

describe("stamping", () => {
  const bed = BUILT_IN_SHAPES.find((i) => i.id === "builtin:bed-4x8")!;
  it("centres on the point, snapped", () => {
    const node = stampItem(bed, { x: 200, y: 200 }, 12, canvas, id);
    expect(bounds(node)).toEqual({ x: 180, y: 156, w: 48, h: 96 });
    expect(node.id).not.toBe(bed.nodes[0].id);
  });
  it("keeps the item on the canvas near an edge", () => {
    expect(stampOffset(bed, { x: 5, y: 350 }, 0, canvas)).toEqual({ x: 0, y: 264 });
  });
  it("groups an item with several objects under its name, with fresh ids each time", () => {
    const pair = BUILT_IN_SHAPES.find((i) => i.id === "builtin:beds-pair")!;
    const a = stampItem(pair, { x: 240, y: 180 }, 0, canvas, id), b = stampItem(pair, { x: 240, y: 180 }, 0, canvas, id);
    expect(a).toMatchObject({ type: "group", name: pair.name });
    expect(allShapes([a])).toHaveLength(3);
    expect(allShapes([a]).map((s) => s.id)).not.toEqual(allShapes([b]).map((s) => s.id));
  });
  it("places a saved group under the library's name for it", () => {
    const item: LibraryItem = { id: "1", name: "Mine", builtIn: false, nodes: forLibrary([{ id: "g", name: "Kept", type: "group", children: [{ id: "x", name: "", kind: "bed", type: "ellipse", x: 0, y: 0, w: 24, h: 24 }, { id: "y", name: "", kind: "bed", type: "rect", x: 24, y: 0, w: 24, h: 24 }] }], id) };
    expect(stampItem(item, { x: 100, y: 100 }, 0, canvas, id)).toMatchObject({ type: "group", name: "Mine" });
  });
  it("has unique built-in ids that all start at the origin", () => {
    expect(new Set(BUILT_IN_SHAPES.map((i) => i.id)).size).toBe(BUILT_IN_SHAPES.length);
    for (const i of BUILT_IN_SHAPES) expect(itemSize(i)).toMatchObject({ x: 0, y: 0 });
  });
});

describe("shape classes", () => {
  const raised = DEFAULT_SHAPE_CLASSES.find((c) => c.id === "raised-bed")!, lawn = DEFAULT_SHAPE_CLASSES.find((c) => c.id === "lawn")!;
  const bed: Shape = { id: "b", name: "B", kind: "bed", type: "rect", x: 0, y: 0, w: 48, h: 96, bedId: "bed-1", sun: "full-sun" };
  it("gives a class and its kind", () => {
    expect(withClass({ ...bed, kind: "other" }, raised)).toMatchObject({ kind: "bed", classId: "raised-bed" });
  });
  it("drops bed-only settings when a class makes it something else", () => {
    const s = withClass(bed, lawn);
    expect(s).toMatchObject({ kind: "area", classId: "lawn" });
    expect(s).not.toHaveProperty("bedId");
    expect(s).not.toHaveProperty("sun");
  });
  it("takes a class away", () => {
    expect(withClass({ ...bed, classId: "raised-bed" }, null)).not.toHaveProperty("classId");
  });
  it("leaves a class of another kind when the kind changes", () => {
    expect(withKind({ ...bed, classId: "raised-bed" }, "path", DEFAULT_SHAPE_CLASSES)).not.toHaveProperty("classId");
    expect(withKind({ ...bed, classId: "raised-bed" }, "bed", DEFAULT_SHAPE_CLASSES)).toMatchObject({ classId: "raised-bed" });
  });
  it("makes the ready-made raised beds members of Raised bed", () => {
    expect(allShapes(BUILT_IN_SHAPES.find((i) => i.id === "builtin:bed-4x8")!.nodes)[0].classId).toBe("raised-bed");
  });
});
