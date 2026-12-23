import { describe, expect, it } from "vitest";
import {
  GardenDoc, allShapes, bounds, clampMove, closeStroke, copyNode, findNode, formatFeet, groupNodes, parseFeet, pathTo, placeNode, polygonPath, removeNodes, reorder,
  setBounds, shapeArea, simplify, toPolygon, translate, ungroupNode, type GardenNode,
} from "./garden";

const rect = (id: string, x = 0, y = 0, w = 10, h = 10): GardenNode => ({ id, name: id, kind: "bed", type: "rect", x, y, w, h });
const tri: GardenNode = { id: "t", name: "", kind: "area", type: "polygon", smooth: false, points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 30 }] };
const ids = (ns: GardenNode[]) => ns.map((n) => n.id);

describe("grouping", () => {
  const nodes = [rect("a"), rect("b", 20, 5), tri, rect("c", 100, 100)];

  it("nests the chosen objects where the front-most one was, and ungrouping restores them untouched", () => {
    const g = groupNodes(nodes, new Set(["a", "t"]), null, "g1", "Pair")!;
    expect(ids(g)).toEqual(["b", "g1", "c"]);
    expect(ids((findNode(g, "g1") as { children: GardenNode[] }).children)).toEqual(["a", "t"]);
    const back = ungroupNode(g, "g1")!;
    expect(ids(back.nodes)).toEqual(["b", "a", "t", "c"]);
    expect(back.members).toEqual(["a", "t"]);
    for (const n of nodes) expect(findNode(back.nodes, n.id)).toEqual(n);
  });

  it("nests groups inside groups, and ungroups an inner one in place", () => {
    const inner = groupNodes(nodes, new Set(["a", "b"]), null, "g1", "")!;
    const outer = groupNodes(inner, new Set(["g1", "c"]), null, "g2", "")!;
    expect(pathTo(outer, "a")).toEqual(["g2", "g1", "a"]);
    expect(ids(allShapes(outer))).toEqual(["t", "a", "b", "c"]);
    expect(pathTo(ungroupNode(outer, "g1")!.nodes, "a")).toEqual(["g2", "a"]);
  });

  it("needs at least two objects from the same list", () => {
    expect(groupNodes(nodes, new Set(["a"]), null, "g", "")).toBeNull();
    const g = groupNodes(nodes, new Set(["a", "b"]), null, "g1", "")!;
    expect(groupNodes(g, new Set(["a", "c"]), null, "g2", "")).toBeNull();
    expect(ungroupNode(g, "c")).toBeNull();
  });

  it("moves and resizes members with the group", () => {
    const g = findNode(groupNodes([rect("a"), rect("b", 20, 0)], new Set(["a", "b"]), null, "g1", "")!, "g1")!;
    expect(bounds(g)).toEqual({ x: 0, y: 0, w: 30, h: 10 });
    expect(allShapes([translate(g, 5, 7)]).map(bounds)).toEqual([{ x: 5, y: 7, w: 10, h: 10 }, { x: 25, y: 7, w: 10, h: 10 }]);
    expect(allShapes([setBounds(g, { x: 0, y: 0, w: 60, h: 20 })]).map(bounds)).toEqual([{ x: 0, y: 0, w: 20, h: 20 }, { x: 40, y: 0, w: 20, h: 20 }]);
  });

  it("drops a group once its last member is deleted", () => {
    const g = groupNodes(nodes, new Set(["a", "b"]), null, "g1", "")!;
    expect(ids(removeNodes(g, new Set(["a", "b"])))).toEqual(["t", "c"]);
  });

  it("copies with new ids and without the bed link", () => {
    let n = 0;
    const g = findNode(groupNodes([{ ...rect("a"), bedId: "bed-1" } as GardenNode, rect("b")], new Set(["a", "b"]), null, "g1", "")!, "g1")!;
    const copy = copyNode(g, () => `new${++n}`);
    expect(ids(allShapes([copy]))).toEqual(["new2", "new3"]);
    expect(allShapes([copy]).some((s) => s.bedId)).toBe(false);
  });

  it("puts a new object in front, or behind the ones it surrounds", () => {
    expect(ids(placeNode(nodes, rect("yard", -5, -5, 60, 60)))).toEqual(["yard", "a", "b", "t", "c"]);
    expect(ids(placeNode(nodes, rect("d", 300, 300)))).toEqual(["a", "b", "t", "c", "d"]);
  });

  it("brings objects to the front or sends them back", () => {
    expect(ids(reorder(nodes, new Set(["a"]), null, "front"))).toEqual(["b", "t", "c", "a"]);
    expect(ids(reorder(nodes, new Set(["c"]), null, "back"))).toEqual(["c", "a", "b", "t"]);
  });
});

describe("freehand strokes", () => {
  /** A hand-drawn circle: wobbly, many points, not quite closed. */
  const stroke = Array.from({ length: 300 }, (_, i) => {
    const a = (i / 305) * Math.PI * 2, r = 60 + Math.sin(i) * 0.4;
    return { x: 100 + r * Math.cos(a), y: 100 + r * Math.sin(a) };
  });

  it("closes into a few editable points that stay close to the stroke", () => {
    const out = closeStroke(stroke, 2)!;
    expect(out.length).toBeGreaterThanOrEqual(6);
    expect(out.length).toBeLessThanOrEqual(60);
    for (const p of out) expect(Math.abs(Math.hypot(p.x - 100, p.y - 100) - 60)).toBeLessThan(1);
    const area = shapeArea({ id: "f", name: "", kind: "area", type: "polygon", smooth: true, points: out });
    expect(area / (Math.PI * 3600)).toBeCloseTo(1, 1);
  });

  it("ignores a click or a straight line", () => {
    expect(closeStroke([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], 4)).toBeNull();
    expect(closeStroke(Array.from({ length: 50 }, (_, i) => ({ x: i, y: i })), 1)).toBeNull();
  });

  it("keeps the ends and corners when simplifying", () => {
    const line = [{ x: 0, y: 0 }, { x: 5, y: 0.1 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
    expect(simplify(line, 1)).toEqual([line[0], line[2], line[3]]);
  });
});

describe("shapes", () => {
  it("measures area", () => {
    expect(shapeArea(tri as never)).toBe(600);
    expect(shapeArea(rect("a") as never)).toBe(100);
  });
  it("turns rectangles and ellipses into editable polygons with the same box", () => {
    for (const type of ["rect", "ellipse"] as const) {
      const p = toPolygon({ id: "e", name: "", kind: "bed", type, x: 10, y: 20, w: 40, h: 30 });
      expect(p.smooth).toBe(type === "ellipse");
      expect(bounds(p)).toEqual({ x: 10, y: 20, w: 40, h: 30 });
    }
    expect(polygonPath((tri as { points: { x: number; y: number }[] }).points, false)).toBe("M 0 0 L 40 0 L 0 30 Z");
  });
  it("keeps moves on the canvas", () => {
    const canvas = { widthIn: 100, heightIn: 100 }, box = { x: 10, y: 10, w: 20, h: 20 };
    expect(clampMove(box, -50, 500, canvas)).toEqual({ x: -10, y: 70 });
    expect(clampMove({ ...box, x: 120 }, 5, 0, canvas)).toEqual({ x: 0, y: 0 });
  });
  it("accepts a nested document and rejects a bad one", () => {
    const nodes = groupNodes([rect("a"), tri], new Set(["a", "t"]), null, "g", "")!;
    expect(GardenDoc.parse({ name: "Yard", widthIn: 600, heightIn: 400, nodes }).nodes).toEqual(nodes);
    expect(GardenDoc.safeParse({ name: " ", widthIn: 600, heightIn: 400, nodes: [] }).success).toBe(false);
    expect(GardenDoc.safeParse({ name: "Yard", widthIn: 600, heightIn: 400, nodes: [{ ...tri, points: [] }] }).success).toBe(false);
  });
});

describe("feet and inches", () => {
  it("reads the ways a length gets typed", () => {
    expect(["12", "12.5", "12'", "6\"", "12' 6\"", "12 ft 6 in", "12 6", "12′ 6″", "-2'"].map(parseFeet)).toEqual([144, 150, 144, 6, 150, 150, 150, 150, -24]);
    expect(["", "abc", "12 x 4", "'"].map(parseFeet)).toEqual([null, null, null, null]);
  });
  it("writes them back", () => {
    expect([150, 144, 6, 0, -30].map(formatFeet)).toEqual(["12′ 6″", "12′", "6″", "0″", "−2′ 6″"]);
    expect(parseFeet(formatFeet(150.5))).toBe(150.5);
  });
});
