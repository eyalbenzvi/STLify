/**
 * Cross-section of a mesh by an axis-aligned plane (F-16): the closed loops
 * where the plane cuts the surface, nested into outlines and holes, and the
 * section's area. Internal cavities come out as holes in the filled face.
 */

import type { MeshData } from "@/lib/geometry/meshData";

export type Axis = "x" | "y" | "z";
const AXIS_INDEX: Record<Axis, number> = { x: 0, y: 1, z: 2 };

export interface SectionLoop {
  /** Points in the plane's own 2D frame (see `sectionFrame`), mm. */
  points: [number, number][];
  /** Signed area, mm² (positive = counter-clockwise). */
  area: number;
  /** Nesting depth: even = an outline of material, odd = a hole in it. */
  depth: number;
}

export interface Section {
  loops: SectionLoop[];
  /** Area of material in the section, mm². */
  areaMm2: number;
  /** Segments that could not be closed into a loop (an open mesh). */
  openSegments: number;
}

/** The two in-plane axes for a section across `axis`: (u, v) with u × v = axis. */
export function sectionFrame(axis: Axis): { u: number; v: number; w: number } {
  const w = AXIS_INDEX[axis];
  return { u: (w + 1) % 3, v: (w + 2) % 3, w };
}

function pointInLoop(pt: [number, number], loop: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i], b = loop[j];
    if (a[1] > pt[1] !== b[1] > pt[1] && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

export function sliceMesh(mesh: MeshData, axis: Axis, positionMm: number): Section {
  const p = mesh.positions;
  const idx = mesh.indices;
  const { u, v, w } = sectionFrame(axis);
  const vertexCount = p.length / 3;
  // A plane exactly through a vertex makes degenerate crossings; nudge it.
  const pos = positionMm + 1.37e-5;
  const points = new Map<number, [number, number]>();
  const next = new Map<number, number>();
  const crossing = (a: number, b: number): number => {
    const key = a < b ? a * vertexCount + b : b * vertexCount + a;
    if (!points.has(key)) {
      const t = (pos - p[a * 3 + w]) / (p[b * 3 + w] - p[a * 3 + w]);
      points.set(key, [p[a * 3 + u] + (p[b * 3 + u] - p[a * 3 + u]) * t, p[a * 3 + v] + (p[b * 3 + v] - p[a * 3 + v]) * t]);
    }
    return key;
  };
  for (let t = 0; t < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]];
    const above = tri.map((q) => p[q * 3 + w] > pos);
    if (above[0] === above[1] && above[1] === above[2]) continue;
    // The edge that goes from below to above is where the outline ENTERS the
    // triangle's far side; ordering by it keeps every loop consistently wound.
    let from = -1, to = -1;
    for (let e = 0; e < 3; e++) {
      const a = tri[e], b = tri[(e + 1) % 3];
      if (above[e] === above[(e + 1) % 3]) continue;
      if (!above[e]) from = crossing(a, b);
      else to = crossing(a, b);
    }
    if (from >= 0 && to >= 0) next.set(from, to);
  }
  const loops: SectionLoop[] = [];
  let openSegments = 0;
  const used = new Set<number>();
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const pts: [number, number][] = [];
    let cur: number | undefined = start;
    let closed = false;
    while (cur !== undefined && !used.has(cur)) {
      used.add(cur);
      pts.push(points.get(cur) as [number, number]);
      cur = next.get(cur);
      if (cur === start) closed = true;
    }
    if (!closed || pts.length < 3) {
      openSegments += pts.length;
      continue;
    }
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    loops.push({ points: pts, area: area / 2, depth: 0 });
  }
  for (const loop of loops) {
    for (const other of loops) if (other !== loop && Math.abs(other.area) > Math.abs(loop.area) && pointInLoop(loop.points[0], other.points)) loop.depth++;
  }
  let areaMm2 = 0;
  for (const loop of loops) areaMm2 += (loop.depth % 2 === 0 ? 1 : -1) * Math.abs(loop.area);
  return { loops, areaMm2, openSegments };
}
