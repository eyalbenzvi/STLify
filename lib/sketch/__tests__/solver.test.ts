/**
 * Constraint sketch solver: degrees of freedom by rank, redundant and
 * conflicting constraints refused, branch stability under large changes.
 */

import { describe, expect, it } from "vitest";
import { addArc, addCircle, addLine, addPoint, addRectangle } from "../build";
import { makeConstraint } from "../constraints";
import { addConstraint, analyzeSketch, changeDimension, movePoint, removeConstraint, solveSketch } from "../solver";
import { ORIGIN_POINT_ID, emptySketch, type SkConstraintKind, type SketchData } from "../types";

/** Add a constraint that must be accepted. */
function must(sketch: SketchData, kind: SkConstraintKind, refs: string[], value?: number): SketchData {
  const made = makeConstraint(sketch, kind, refs, value);
  if (!made.ok) throw new Error(made.messageHe);
  const added = addConstraint(sketch, made.constraint);
  if (!added.ok) throw new Error(`${kind}: ${added.messageHe}`);
  return added.sketch;
}

function tryAdd(sketch: SketchData, kind: SkConstraintKind, refs: string[], value?: number) {
  const made = makeConstraint(sketch, kind, refs, value);
  if (!made.ok) throw new Error(made.messageHe);
  return addConstraint(sketch, made.constraint);
}

function point(sketch: SketchData, id: string) {
  const p = sketch.points.find((q) => q.id === id);
  if (!p) throw new Error("no point");
  return p;
}

/** A 40 × 20 rectangle pinned to the origin: fully defined. */
function dimensionedRectangle() {
  const rect = addRectangle(emptySketch(), [0.5, -0.3], [38, 22]);
  let s = rect.sketch;
  s = must(s, "coincident", [rect.pointIds[0], ORIGIN_POINT_ID]);
  s = must(s, "distance", [rect.lineIds[0]], 40);
  s = must(s, "distance", [rect.lineIds[1]], 20);
  return { ...rect, sketch: s };
}

describe("degrees of freedom", () => {
  it("an empty sketch has none and is not 'fully defined'", () => {
    const a = analyzeSketch(emptySketch());
    expect(a.dof).toBe(0);
    expect(a.fullyDefined).toBe(false);
  });

  it("a free line has 4, a free circle 3, a free arc 5", () => {
    expect(analyzeSketch(addLine(emptySketch(), [0, 0], [10, 0]).sketch).dof).toBe(4);
    expect(analyzeSketch(addCircle(emptySketch(), [0, 0], 5).sketch).dof).toBe(3);
    expect(analyzeSketch(addArc(emptySketch(), [0, 0], [5, 0], [0, 5]).sketch).dof).toBe(5);
  });

  it("a rectangle drawn with the tool has 4 (position and size)", () => {
    const { sketch } = addRectangle(emptySketch(), [0, 0], [30, 10]);
    expect(analyzeSketch(sketch).dof).toBe(4);
  });

  it("a dimensioned, located rectangle has 0 and is fully defined", () => {
    const { sketch, pointIds } = dimensionedRectangle();
    const a = analyzeSketch(sketch);
    expect(a.dof).toBe(0);
    expect(a.fullyDefined).toBe(true);
    expect(a.freeEntityIds.size).toBe(0);
    const far = point(sketch, pointIds[2]);
    expect(far.x).toBeCloseTo(40, 6);
    expect(far.y).toBeCloseTo(20, 6);
  });

  it("removing one dimension leaves exactly 1, and marks what can still move", () => {
    const { sketch, lineIds, pointIds } = dimensionedRectangle();
    const width = sketch.constraints.find((c) => c.kind === "distance" && c.refs[0] === lineIds[0])!;
    const a = analyzeSketch(removeConstraint(sketch, width.id));
    expect(a.dof).toBe(1);
    expect(a.fullyDefined).toBe(false);
    // The right-hand corners slide; the corner on the origin does not.
    expect(a.freePointIds.has(pointIds[1])).toBe(true);
    expect(a.freePointIds.has(pointIds[2])).toBe(true);
    expect(a.freePointIds.has(pointIds[0])).toBe(false);
    // The left edge is fully pinned.
    expect(a.freeEntityIds.has(lineIds[3])).toBe(false);
    expect(a.freeEntityIds.has(lineIds[1])).toBe(true);
  });

  it("counts by rank, not by number of equations", () => {
    // Two lines made parallel twice over would be n − m = wrong; here the
    // duplicate is refused, and the count stays right.
    const first = addLine(emptySketch(), [0, 0], [10, 1]);
    const second = addLine(first.sketch, [0, 5], [10, 7]);
    const s = must(second.sketch, "parallel", [first.entityId, second.entityId]);
    expect(analyzeSketch(s).dof).toBe(7);
  });
});

describe("redundant and conflicting constraints are refused", () => {
  it("a duplicate constraint is redundant and names the one it repeats", () => {
    const { sketch, lineIds } = dimensionedRectangle();
    const before = analyzeSketch(sketch).dof;
    const result = tryAdd(sketch, "horizontal", [lineIds[2]]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("redundant");
    expect(result.sketch).toBe(sketch);
    expect(result.messageHe).toContain("האילוץ לא נוסף");
    expect(analyzeSketch(result.sketch).dof).toBe(before);
  });

  it("an implied constraint (opposite sides of a rectangle parallel) is redundant", () => {
    const { sketch, lineIds } = addRectangle(emptySketch(), [0, 0], [30, 10]);
    const result = tryAdd(sketch, "parallel", [lineIds[0], lineIds[2]]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("redundant");
    const horizontals = sketch.constraints.filter((c) => c.kind === "horizontal").map((c) => c.id);
    expect(result.conflictsWith.sort()).toEqual(horizontals.sort());
  });

  it("a contradictory dimension is conflicting, rejected, and lists what it fights", () => {
    const { sketch, lineIds } = dimensionedRectangle();
    // The opposite side of a 40 mm rectangle cannot be 55 mm.
    const result = tryAdd(sketch, "distance", [lineIds[2]], 55);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("conflict");
    expect(result.sketch).toBe(sketch);
    const width = sketch.constraints.find((c) => c.kind === "distance" && c.refs[0] === lineIds[0])!;
    expect(result.conflictsWith).toContain(width.id);
    expect(result.messageHe).toContain("סותר");
    expect(result.messageHe).toContain("40");
  });

  it("horizontal on a vertical side conflicts with the rectangle's own constraints", () => {
    const { sketch, lineIds } = dimensionedRectangle();
    const result = tryAdd(sketch, "horizontal", [lineIds[1]]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("conflict");
    expect(result.conflictsWith.length).toBeGreaterThan(0);
  });

  it("a second, different length on the same line conflicts with the first", () => {
    const line = addLine(emptySketch(), [0, 0], [10, 0]);
    const s = must(line.sketch, "distance", [line.entityId], 10);
    const result = tryAdd(s, "distance", [line.entityId], 12);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("conflict");
    expect(result.conflictsWith).toEqual([s.constraints[0].id]);
  });
});

describe("constraint kinds", () => {
  it("perpendicular, equal and angle", () => {
    const a = addLine(emptySketch(), [0, 0], [10, 1]);
    const b = addLine(a.sketch, a.b, [11, 9]);
    let s = must(b.sketch, "perpendicular", [a.entityId, b.entityId]);
    s = must(s, "equal", [a.entityId, b.entityId]);
    const pa = point(s, a.a);
    const pb = point(s, a.b);
    const pc = point(s, b.b);
    const d1 = [pb.x - pa.x, pb.y - pa.y];
    const d2 = [pc.x - pb.x, pc.y - pb.y];
    expect(d1[0] * d2[0] + d1[1] * d2[1]).toBeCloseTo(0, 6);
    expect(Math.hypot(d1[0], d1[1])).toBeCloseTo(Math.hypot(d2[0], d2[1]), 6);

    const c = addLine(emptySketch(), [0, 0], [10, 0]);
    const d = addLine(c.sketch, c.a, [8, 6]);
    const angled = must(d.sketch, "angle", [c.entityId, d.entityId], 30);
    const o = point(angled, c.a);
    const p = point(angled, c.b);
    const q = point(angled, d.b);
    const angle = Math.atan2(q.y - o.y, q.x - o.x) - Math.atan2(p.y - o.y, p.x - o.x);
    expect((angle * 180) / Math.PI).toBeCloseTo(30, 5);
  });

  it("a line tangent to a circle touches it at exactly one point", () => {
    const circle = addCircle(emptySketch(), [0, 0], 10);
    const line = addLine(circle.sketch, [-20, 13], [20, 12]);
    const s = must(line.sketch, "tangent", [line.entityId, circle.entityId]);
    const c = point(s, circle.c);
    const a = point(s, line.a);
    const b = point(s, line.b);
    const r = (s.entities.find((e) => e.id === circle.entityId) as { r: number }).r;
    const distance = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y);
    expect(distance).toBeCloseTo(r, 6);
  });

  it("a tangent arc–line corner: the line leaves the arc along its tangent", () => {
    // A rounded corner: horizontal line into a quarter arc.
    const line = addLine(emptySketch(), [0, 0], [20, 0.4]);
    const arc = addArc(line.sketch, [20.5, 5.2], line.b, [25, 5]);
    let s = must(arc.sketch, "tangent", [line.entityId, arc.entityId]);
    s = must(s, "radius", [arc.entityId], 5);
    const c = point(s, arc.c);
    const a = point(s, line.a);
    const b = point(s, line.b);
    const end = point(s, arc.b);
    // Radius holds at both ends of the arc.
    expect(Math.hypot(b.x - c.x, b.y - c.y)).toBeCloseTo(5, 6);
    expect(Math.hypot(end.x - c.x, end.y - c.y)).toBeCloseTo(5, 6);
    // The radius to the shared point is perpendicular to the line.
    const dot = (b.x - a.x) * (b.x - c.x) + (b.y - a.y) * (b.y - c.y);
    expect(dot / Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(0, 6);
    expect(analyzeSketch(s).satisfied).toBe(true);
  });

  it("point-on, midpoint, concentric, collinear, symmetric, fix", () => {
    const line = addLine(emptySketch(), [0, 0], [10, 0]);
    const mid = addPoint(line.sketch, [4, 3]);
    let s = must(mid.sketch, "midpoint", [mid.pointId, line.entityId]);
    expect(point(s, mid.pointId).x).toBeCloseTo((point(s, line.a).x + point(s, line.b).x) / 2, 6);

    const c1 = addCircle(emptySketch(), [0, 0], 5);
    const c2 = addCircle(c1.sketch, [1, 2], 8);
    s = must(c2.sketch, "concentric", [c1.entityId, c2.entityId]);
    expect(point(s, c1.c).x).toBeCloseTo(point(s, c2.c).x, 6);
    const on = addPoint(s, [7, 7]);
    s = must(on.sketch, "pointOn", [on.pointId, c2.entityId]);
    const r2 = (s.entities.find((e) => e.id === c2.entityId) as { r: number }).r;
    expect(Math.hypot(point(s, on.pointId).x - point(s, c2.c).x, point(s, on.pointId).y - point(s, c2.c).y)).toBeCloseTo(r2, 6);

    const l1 = addLine(emptySketch(), [0, 0], [10, 0]);
    const l2 = addLine(l1.sketch, [12, 1], [20, 2]);
    s = must(l2.sketch, "collinear", [l1.entityId, l2.entityId]);
    const a = point(s, l1.a);
    const b = point(s, l1.b);
    for (const id of [l2.a, l2.b]) {
      const p = point(s, id);
      expect(((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(0, 6);
    }

    const axis = addLine(emptySketch(), [0, -10], [0, 10]);
    const left = addPoint(axis.sketch, [-4, 1]);
    const right = addPoint(left.sketch, [5, 2]);
    s = must(right.sketch, "fix", [axis.a]);
    s = must(s, "fix", [axis.b]);
    s = must(s, "symmetric", [left.pointId, right.pointId, axis.entityId]);
    expect(point(s, left.pointId).x).toBeCloseTo(-point(s, right.pointId).x, 6);
    expect(point(s, left.pointId).y).toBeCloseTo(point(s, right.pointId).y, 6);
    // Two fixed points pin the axis: only the mirrored pair is left (2 DOF).
    expect(analyzeSketch(s).dof).toBe(2);
  });

  it("a fully dimensioned rectangle with a located hole is fully defined", () => {
    const { sketch, lineIds } = dimensionedRectangle();
    const hole = addCircle(sketch, [9, 12], 3);
    let s = must(hole.sketch, "diameter", [hole.entityId], 8);
    expect(analyzeSketch(s).dof).toBe(2);
    s = must(s, "distance", [hole.entityId, lineIds[3]], 10);
    s = must(s, "distance", [hole.entityId, lineIds[0]], 10);
    const a = analyzeSketch(s);
    expect(a.dof).toBe(0);
    expect(a.fullyDefined).toBe(true);
    expect(point(s, hole.c).x).toBeCloseTo(10, 6);
    expect(point(s, hole.c).y).toBeCloseTo(10, 6);
  });
});

describe("changing dimensions", () => {
  it("a tenfold change keeps the rectangle on the same side (no branch flip)", () => {
    const { sketch, lineIds, pointIds } = dimensionedRectangle();
    const width = sketch.constraints.find((c) => c.kind === "distance" && c.refs[0] === lineIds[0])!;
    const result = changeDimension(sketch, width.id, 400);
    expect(result.ok).toBe(true);
    const far = point(result.sketch, pointIds[2]);
    expect(far.x).toBeCloseTo(400, 5);
    expect(far.y).toBeCloseTo(20, 5);
    // And back down to something small.
    const small = changeDimension(result.sketch, width.id, 2);
    expect(small.ok).toBe(true);
    expect(point(small.sketch, pointIds[2]).x).toBeCloseTo(2, 5);
    expect(point(small.sketch, pointIds[2]).y).toBeCloseTo(20, 5);
  });

  it("a hole located from two edges stays on its side of them through a large change", () => {
    const { sketch, lineIds } = dimensionedRectangle();
    const hole = addCircle(sketch, [9, 12], 3);
    let s = must(hole.sketch, "diameter", [hole.entityId], 8);
    s = must(s, "distance", [hole.entityId, lineIds[3]], 10);
    s = must(s, "distance", [hole.entityId, lineIds[0]], 10);
    const offset = s.constraints.find((c) => c.kind === "distance" && c.refs[1] === lineIds[3])!;
    const result = changeDimension(s, offset.id, 35);
    expect(result.ok).toBe(true);
    // Still to the RIGHT of the left edge, not mirrored to x = −35.
    expect(point(result.sketch, hole.c).x).toBeCloseTo(35, 5);
    expect(point(result.sketch, hole.c).y).toBeCloseTo(10, 5);
  });

  it("a triangle keeps its orientation when a side grows fourfold", () => {
    const a = addLine(emptySketch(), [0, 0], [30, 0]);
    const b = addLine(a.sketch, a.b, [10, 20]);
    const c = addLine(b.sketch, b.b, a.a);
    let s = must(c.sketch, "fix", [a.a]);
    s = must(s, "horizontal", [a.entityId]);
    s = must(s, "distance", [a.entityId], 30);
    s = must(s, "distance", [b.entityId], 25);
    s = must(s, "distance", [c.entityId], 25);
    expect(analyzeSketch(s).dof).toBe(0);
    expect(point(s, b.b).y).toBeGreaterThan(0);
    const base = s.constraints.find((k) => k.kind === "distance" && k.refs[0] === a.entityId)!;
    const grown = changeDimension(s, base.id, 45);
    expect(grown.ok).toBe(true);
    // The apex stays ABOVE the base.
    expect(point(grown.sketch, b.b).y).toBeGreaterThan(0);
    expect(point(grown.sketch, b.b).x).toBeCloseTo(22.5, 5);
  });

  it("an impossible value is refused and the last valid state kept", () => {
    const a = addLine(emptySketch(), [0, 0], [30, 0]);
    const b = addLine(a.sketch, a.b, [10, 20]);
    const c = addLine(b.sketch, b.b, a.a);
    let s = must(c.sketch, "fix", [a.a]);
    s = must(s, "horizontal", [a.entityId]);
    s = must(s, "distance", [a.entityId], 30);
    s = must(s, "distance", [b.entityId], 25);
    s = must(s, "distance", [c.entityId], 25);
    const base = s.constraints.find((k) => k.kind === "distance" && k.refs[0] === a.entityId)!;
    // 25 + 25 < 400: no triangle.
    const result = changeDimension(s, base.id, 400);
    expect(result.ok).toBe(false);
    expect(result.sketch).toBe(s);
    if (!result.ok) {
      expect(result.messageHe).toContain("400");
      expect(result.messageHe).toContain("30");
    }
    expect(changeDimension(s, base.id, -5).ok).toBe(false);
  });
});

describe("solving and dragging", () => {
  it("solveSketch pulls a perturbed sketch back onto its constraints", () => {
    const { sketch, pointIds } = dimensionedRectangle();
    const perturbed = {
      ...sketch,
      points: sketch.points.map((p) => (p.id === pointIds[2] ? { ...p, x: p.x + 3, y: p.y - 2 } : p)),
    };
    const solved = solveSketch(perturbed);
    expect(solved.converged).toBe(true);
    expect(point(solved.sketch, pointIds[2]).x).toBeCloseTo(40, 6);
  });

  it("dragging a free corner moves it; dragging a pinned one does nothing", () => {
    const { sketch, pointIds } = addRectangle(emptySketch(), [0, 0], [30, 10]);
    const dragged = movePoint(sketch, pointIds[2], 50, 25);
    expect(point(dragged, pointIds[2]).x).toBeCloseTo(50, 3);
    expect(analyzeSketch(dragged).satisfied).toBe(true);

    const full = dimensionedRectangle();
    const stuck = movePoint(full.sketch, full.pointIds[2], 90, 90);
    expect(point(stuck, full.pointIds[2]).x).toBeCloseTo(40, 5);
    expect(point(stuck, full.pointIds[2]).y).toBeCloseTo(20, 5);
  });
});
