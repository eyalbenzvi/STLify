/**
 * Print-orientation advice for MJF.
 *
 * The editor's orientation helper scores overhangs, which powder-bed parts
 * do not have. What matters here is different and is scored transparently
 * from three measurable quantities:
 *
 *  - HEIGHT: a build is paid for by the height it occupies.
 *  - STAIR-STEPPING: faces a few degrees off horizontal show the 0.08 mm
 *    layers as visible terraces.
 *  - LARGE FLAT TOPS: big level surfaces facing up are where sink marks and
 *    surface defects show; the same face pointing down or sideways is clean.
 *
 * The weights are a starting point to tune against real builds, which is
 * why the result carries the raw numbers and the reasons, not just a pick.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { ORIENTATIONS, rotatedExtent } from "@/lib/nesting/orientations";

export interface OrientationOption {
  /** Index into the 24 axis-aligned orientations. */
  orientationIndex: number;
  /** Hebrew name of what points up. */
  labelHe: string;
  heightMm: number;
  /** Area of faces 3°–20° off horizontal, mm². */
  stairStepAreaMm2: number;
  /** Area of level faces pointing up, mm². */
  flatTopAreaMm2: number;
  /** Lower is better. */
  score: number;
  reasonsHe: string[];
}

const UP_LABEL_HE = ["+X למעלה", "−X למעלה", "+Y למעלה", "−Y למעלה", "כפי שנטען (+Z למעלה)", "הפוך (−Z למעלה)"];
const UP_VECTORS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/** First orientation index whose rotation sends `up` (part frame) to +Z. */
function orientationSending(up: number[]): number {
  return ORIENTATIONS.findIndex((m) => m[6] === up[0] && m[7] === up[1] && m[8] === up[2]);
}

export function adviseOrientation(mesh: MeshData): OrientationOption[] {
  const p = mesh.positions;
  const idx = mesh.indices;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      if (p[i + a] < lo[a]) lo[a] = p[i + a];
      if (p[i + a] > hi[a]) hi[a] = p[i + a];
    }
  }
  const size = { x: hi[0] - lo[0], y: hi[1] - lo[1], z: hi[2] - lo[2] };
  const stair = new Float64Array(6);
  const flatTop = new Float64Array(6);
  let total = 0;
  const cos3 = Math.cos((3 * Math.PI) / 180);
  const cos20 = Math.cos((20 * Math.PI) / 180);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const len = Math.hypot(n[0], n[1], n[2]);
    if (len < 1e-12) continue;
    const area = len / 2;
    total += area;
    for (let d = 0; d < 6; d++) {
      const up = UP_VECTORS[d];
      const dot = (n[0] * up[0] + n[1] * up[1] + n[2] * up[2]) / len;
      if (dot >= cos3) flatTop[d] += area;
      // Level faces pointing down are clean; only the near-level ones terrace.
      else if (Math.abs(dot) >= cos20 && Math.abs(dot) < cos3) stair[d] += area;
    }
  }
  const tallest = Math.max(size.x, size.y, size.z, 1e-9);
  const options: OrientationOption[] = UP_VECTORS.map((up, d) => {
    const orientationIndex = orientationSending(up);
    const heightMm = rotatedExtent(size, ORIENTATIONS[orientationIndex]).z;
    const score = 1.0 * (heightMm / tallest) + 1.5 * (stair[d] / Math.max(total, 1e-9)) + 0.8 * (flatTop[d] / Math.max(total, 1e-9));
    return { orientationIndex, labelHe: UP_LABEL_HE[d], heightMm, stairStepAreaMm2: stair[d], flatTopAreaMm2: flatTop[d], score, reasonsHe: [] };
  });
  options.sort((a, b) => a.score - b.score);
  const best = options[0];
  const lowest = Math.min(...options.map((o) => o.heightMm));
  for (const o of options) {
    if (o.heightMm <= lowest * 1.02) o.reasonsHe.push(`גובה בנייה נמוך (${o.heightMm.toFixed(0)} מ״מ)`);
    else o.reasonsHe.push(`גובה בנייה ${o.heightMm.toFixed(0)} מ״מ`);
    if (o.stairStepAreaMm2 > total * 0.05) o.reasonsHe.push("שיפועים מתונים שיראו מדרגות שכבה");
    if (o.flatTopAreaMm2 > total * 0.15) o.reasonsHe.push("משטח ישר גדול פונה למעלה (רגיש לשקיעות)");
    if (o === best && o.reasonsHe.length === 1) o.reasonsHe.push("בלי שיפועים בעייתיים או משטח עליון גדול");
  }
  return options;
}
