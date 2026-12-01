/**
 * Sketch profiles: closed loops only, never repaired; tessellation accuracy.
 */

import { describe, expect, it } from "vitest";
import { addArc, addCircle, addLine, addRectangle } from "../build";
import { DEFAULT_PROFILE_SETTINGS, circleSegments, extractProfile, profileArea, tessellateArc } from "../profile";
import { sanitizeSketchData } from "../sketchLayer";
import { emptySketch } from "../types";

describe("profile extraction", () => {
  it("a rectangle with a circular hole: outer loop minus hole", () => {
    const rect = addRectangle(emptySketch(), [0, 0], [40, 20]);
    const withHole = addCircle(rect.sketch, [10, 10], 4);
    const profile = extractProfile(withHole.sketch);
    expect(profile.ok).toBe(true);
    if (!profile.ok) return;
    expect(profile.contours).toHaveLength(2);
    const exact = 40 * 20 - Math.PI * 16;
    expect(Math.abs(profileArea(profile.contours) - exact) / exact).toBeLessThan(0.005);
  });

  it("an open profile is refused with the open point, never closed", () => {
    const a = addLine(emptySketch(), [0, 0], [12, 0]);
    const b = addLine(a.sketch, a.b, [12, 4.5]);
    const profile = extractProfile(b.sketch);
    expect(profile.ok).toBe(false);
    if (profile.ok) return;
    expect(profile.reason).toBe("open");
    expect(profile.messageHe).toContain("הפרופיל פתוח בנקודה");
    expect(profile.messageHe).toMatch(/\((0, 0|12, 4\.5)\)/);
  });

  it("a nearly closed profile (0.01 mm gap) is still open", () => {
    const a = addLine(emptySketch(), [0, 0], [10, 0]);
    const b = addLine(a.sketch, a.b, [10, 10]);
    const c = addLine(b.sketch, b.b, [0.01, 0]);
    expect(extractProfile(c.sketch)).toMatchObject({ ok: false, reason: "open" });
  });

  it("a self-crossing profile (bow-tie) is refused", () => {
    const a = addLine(emptySketch(), [0, 0], [10, 10]);
    const b = addLine(a.sketch, a.b, [10, 0]);
    const c = addLine(b.sketch, b.b, [0, 10]);
    const d = addLine(c.sketch, c.b, a.a);
    const profile = extractProfile(d.sketch);
    expect(profile).toMatchObject({ ok: false, reason: "selfIntersect" });
    if (!profile.ok) expect(profile.at?.[0]).toBeCloseTo(5, 6);
  });

  it("two loops that cross each other are refused; a branch is refused", () => {
    const first = addRectangle(emptySketch(), [0, 0], [10, 10]);
    const second = addRectangle(first.sketch, [5, 5], [15, 15]);
    expect(extractProfile(second.sketch)).toMatchObject({ ok: false, reason: "selfIntersect" });

    // A diagonal across a rectangle: three lines meet at two of its corners.
    const rect = addRectangle(emptySketch(), [0, 0], [10, 10]);
    const diagonal = addLine(rect.sketch, rect.pointIds[0], rect.pointIds[2]);
    expect(extractProfile(diagonal.sketch)).toMatchObject({ ok: false, reason: "branch" });
  });

  it("construction geometry takes no part", () => {
    const rect = addRectangle(emptySketch(), [0, 0], [10, 10]);
    const spur = addLine(rect.sketch, rect.pointIds[0], [-5, -5]);
    const sketch = {
      ...spur.sketch,
      entities: spur.sketch.entities.map((e) => (e.id === spur.entityId ? { ...e, construction: true } : e)),
    };
    expect(extractProfile(sketch).ok).toBe(true);
  });

  it("lines and an arc chain into one loop (a D shape)", () => {
    const line = addLine(emptySketch(), [0, -5], [0, 5]);
    // Counter-clockwise from the top end round the left to the bottom end.
    const arc = addArc(line.sketch, [0, 0], line.b, line.a);
    const profile = extractProfile(arc.sketch);
    expect(profile.ok).toBe(true);
    if (!profile.ok) return;
    const exact = (Math.PI * 25) / 2;
    expect(Math.abs(profileArea(profile.contours) - exact) / exact).toBeLessThan(0.005);
  });

  it("an empty sketch has no profile", () => {
    expect(extractProfile(emptySketch())).toMatchObject({ ok: false, reason: "empty" });
  });
});

describe("tessellation", () => {
  it("keeps the chord within 0.01 mm of the curve at any radius", () => {
    for (const radius of [0.5, 3, 25, 180, 900]) {
      const n = circleSegments(radius);
      const sagitta = radius * (1 - Math.cos(Math.PI / n));
      expect(sagitta).toBeLessThanOrEqual(DEFAULT_PROFILE_SETTINGS.sagittaMm * 1.0001);
    }
  });

  it("an arc's chords obey the same bound and end exactly on its end points", () => {
    const points = tessellateArc([0, 0], [50, 0], [0, 50]);
    expect(points[0]).toEqual([50, 0]);
    expect(points[points.length - 1]).toEqual([0, 50]);
    for (let i = 0; i + 1 < points.length; i++) {
      const mid = [(points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2];
      expect(50 - Math.hypot(mid[0], mid[1])).toBeLessThanOrEqual(0.01 * 1.0001);
    }
  });
});

describe("sketch data from a file", () => {
  it("drops what is malformed and keeps the rest", () => {
    const rect = addRectangle(emptySketch(), [0, 0], [10, 10]);
    const raw = JSON.parse(JSON.stringify(rect.sketch));
    raw.points.push({ id: "bad", x: "1", y: 2 });
    raw.entities.push({ id: "e-bad", kind: "line", a: "nope", b: rect.pointIds[0] });
    raw.constraints.push({ id: "c-bad", kind: "evil", refs: [rect.lineIds[0]] });
    raw.constraints.push({ id: "c-dangling", kind: "horizontal", refs: ["gone"] });
    const { sketch, dropped } = sanitizeSketchData(raw);
    expect(dropped).toBe(4);
    expect(sketch).toEqual(rect.sketch);
    expect(sanitizeSketchData("nonsense").sketch).toEqual(emptySketch());
  });
});
