/**
 * Exact spacing check on the real meshes.
 *
 * The voxel search is fast but approximate: its guarantee holds along the
 * axes and can fall short by a fraction of a voxel on diagonals. This pass
 * measures true surface-to-surface distance between neighbouring parts, so
 * a build is never exported on the strength of the approximation alone.
 *
 * Distance is sampled: points spread over A's surface are projected onto B
 * (and vice versa). That finds vertex-face and edge-face proximity; a pure
 * edge-edge near miss between two coarse meshes can read slightly long,
 * which is why samples are no further apart than half the spacing.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { MeshBvh } from "@/lib/geometry/bvh";
import type { Placement, SpacingViolation } from "./types";

export interface VerifyShape {
  /** Oriented mesh in its own frame (before the placement translation). */
  mesh: MeshData;
  bvh: MeshBvh;
  samples: Float32Array;
}

const MAX_SAMPLES = 30_000;

export function surfaceSamples(mesh: MeshData, stepMm: number): Float32Array {
  const p = mesh.positions;
  const idx = mesh.indices;
  const vertexCount = p.length / 3;
  // A dense mesh has more vertices than the budget on its own: thin them.
  // Its triangles are then far smaller than the spacing, so nothing is lost.
  if (vertexCount >= MAX_SAMPLES) {
    const stride = Math.ceil(vertexCount / MAX_SAMPLES);
    const out = new Float32Array(Math.ceil(vertexCount / stride) * 3);
    for (let v = 0, o = 0; v < vertexCount; v += stride, o += 3) {
      out[o] = p[v * 3];
      out[o + 1] = p[v * 3 + 1];
      out[o + 2] = p[v * 3 + 2];
    }
    return out;
  }
  let step = Math.max(0.25, stepMm);
  // Coarsen the in-triangle sampling until the total fits the budget. The
  // vertices alone always fit (checked above), so this terminates.
  for (let attempt = 0; attempt < 40; attempt++) {
    const out: number[] = Array.from(p);
    let over = false;
    for (let t = 0; t < idx.length && !over; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      const longest = Math.max(
        Math.hypot(ux, uy, uz),
        Math.hypot(vx, vy, vz),
        Math.hypot(ux - vx, uy - vy, uz - vz)
      );
      const n = Math.ceil(longest / step);
      if (n <= 1) continue;
      for (let s = 0; s <= n; s++) {
        for (let q = 0; q <= n - s; q++) {
          if ((s === 0 && q === 0) || (s === n && q === 0) || (s === 0 && q === n)) continue;
          const fu = s / n, fv = q / n;
          out.push(p[a] + ux * fu + vx * fv, p[a + 1] + uy * fu + vy * fv, p[a + 2] + uz * fu + vz * fv);
        }
      }
      over = out.length / 3 > MAX_SAMPLES;
    }
    if (!over) return Float32Array.from(out);
    step *= 1.6;
  }
  return Float32Array.from(p);
}

export function makeVerifyShape(mesh: MeshData, sampleStepMm: number): VerifyShape {
  return { mesh, bvh: new MeshBvh(mesh), samples: surfaceSamples(mesh, sampleStepMm) };
}

/** Smallest sampled distance from A's surface to B's, stopping below `stopBelow`. */
function directedDistance(
  a: VerifyShape,
  ta: [number, number, number],
  b: VerifyShape,
  tb: [number, number, number],
  bBounds: Placement["boundsMm"],
  reach: number,
  stopBelow: number
): number {
  let best = Infinity;
  const s = a.samples;
  const dx = ta[0] - tb[0], dy = ta[1] - tb[1], dz = ta[2] - tb[2];
  for (let i = 0; i < s.length; i += 3) {
    const wx = s[i] + ta[0], wy = s[i + 1] + ta[1], wz = s[i + 2] + ta[2];
    if (
      wx < bBounds.min[0] - reach || wx > bBounds.max[0] + reach ||
      wy < bBounds.min[1] - reach || wy > bBounds.max[1] + reach ||
      wz < bBounds.min[2] - reach || wz > bBounds.max[2] + reach
    ) {
      continue;
    }
    const hit = b.bvh.closestPoint({ x: s[i] + dx, y: s[i + 1] + dy, z: s[i + 2] + dz });
    if (!hit) continue;
    const d = Math.sqrt(hit.distanceSq);
    if (d < best) {
      best = d;
      if (best < stopBelow) return best;
    }
  }
  return best;
}

export interface VerifyItem {
  placement: Placement;
  shape: VerifyShape;
  /** Spacing this part requires, mm. */
  spacingMm: number;
}

/**
 * Find every pair closer than its required spacing. `toleranceMm` absorbs
 * float noise so a part sitting exactly at the limit is not flagged.
 */
export function findSpacingViolations(items: VerifyItem[], toleranceMm = 0.05): SpacingViolation[] {
  const out: SpacingViolation[] = [];
  const order = items.map((_, i) => i).sort(
    (i, j) => items[i].placement.boundsMm.min[0] - items[j].placement.boundsMm.min[0]
  );
  // The sweep may stop only when NO later part can be in range. Later parts
  // start further along X, but one of them may need a wider spacing than the
  // pair at hand — so the exit uses the largest spacing of all, and the
  // pair's own spacing only skips that pair.
  let widest = 0;
  for (const item of items) widest = Math.max(widest, item.spacingMm);
  for (let oi = 0; oi < order.length; oi++) {
    const A = items[order[oi]];
    const ab = A.placement.boundsMm;
    for (let oj = oi + 1; oj < order.length; oj++) {
      const B = items[order[oj]];
      const bb = B.placement.boundsMm;
      if (bb.min[0] > ab.max[0] + widest) break;
      const need = Math.max(A.spacingMm, B.spacingMm);
      if (
        bb.min[0] > ab.max[0] + need ||
        bb.min[1] > ab.max[1] + need || ab.min[1] > bb.max[1] + need ||
        bb.min[2] > ab.max[2] + need || ab.min[2] > bb.max[2] + need
      ) {
        continue;
      }
      const limit = need - toleranceMm;
      let d = directedDistance(A.shape, A.placement.translationMm, B.shape, B.placement.translationMm, bb, need, limit);
      if (d >= limit) {
        d = Math.min(d, directedDistance(B.shape, B.placement.translationMm, A.shape, A.placement.translationMm, ab, need, limit));
      }
      if (d < limit) {
        out.push({
          a: { partId: A.placement.partId, instance: A.placement.instance },
          b: { partId: B.placement.partId, instance: B.placement.instance },
          distanceMm: d,
        });
      }
    }
  }
  return out;
}
