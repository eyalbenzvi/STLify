/**
 * Fixes for design-rule findings that need the geometry kernel: drilling
 * small holes out to the minimum diameter, and merging overlapping bodies.
 *
 * Both follow the safety gate: the result is measured, and when it is worse
 * than the part that came in (a wall below the minimum, a body lost, a
 * volume that does not add up) the part is returned unchanged with the
 * reason and the numbers.
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import type { GeometryKernel, Solid } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { bodiesWithVoids, shellsOf } from "./bodies";
import type { HoleRef } from "./checks";
import { planeBasis, type V3 } from "./features";
import { measureWallThickness } from "./wallThickness";

export interface RuleFixResult {
  mesh: MeshData;
  /** Null when the part was changed. */
  refusedHe: string | null;
  messageHe: string;
  volumeBeforeMm3: number;
  volumeAfterMm3: number;
}

/** Column-major 4×4 that maps +Z to `axis` and the origin to `at`. */
export function frameMatrix(at: V3, axis: V3): number[] {
  const { u, v } = planeBasis(axis);
  return [u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, axis[0], axis[1], axis[2], 0, at[0], at[1], at[2], 1];
}

/**
 * A cylinder whose polygon CIRCUMSCRIBES the nominal circle: a cutter built
 * this way leaves a hole that passes a pin of the nominal diameter, where an
 * inscribed polygon would leave it tight by 1 − cos(π/n).
 */
export function circumscribedCylinder(kernel: GeometryKernel, diameterMm: number, heightMm: number, segments = 48): Solid {
  return kernel.cylinder(diameterMm / 2 / Math.cos(Math.PI / segments), heightMm, segments);
}

function bodyCount(mesh: MeshData): number {
  return shellsOf(mesh).bodies.length;
}

/** Drill every listed hole out to `targetDiameterMm` along its own axis. */
export function enlargeHoles(kernel: GeometryKernel, mesh: MeshData, holes: HoleRef[], targetDiameterMm: number, minWallMm: number): RuleFixResult {
  const { solid, status } = kernel.fromMeshData(mesh);
  const none = (refusedHe: string, v = 0): RuleFixResult => ({ mesh, refusedHe, messageHe: "", volumeBeforeMm3: v, volumeAfterMm3: v });
  if (status !== "NoError" || solid.isEmpty()) {
    solid.dispose();
    return none("הרשת אינה סגורה, ולכן אי אפשר לקדוח בה. תקנו אותה קודם.");
  }
  const volumeBefore = solid.volumeMm3();
  let work = solid;
  const over = 0.5;
  for (const h of holes) {
    // A through hole is drilled past both mouths; a blind one keeps its floor.
    const start: V3 = [h.center[0] - h.axisIn[0] * over, h.center[1] - h.axisIn[1] * over, h.center[2] - h.axisIn[2] * over];
    const length = h.depthMm + (h.blind ? over : over * 2);
    const cutter = circumscribedCylinder(kernel, targetDiameterMm, length).transform(frameMatrix(start, h.axisIn));
    work = work.subtract(cutter);
  }
  if (work.isEmpty() || work.status() !== "NoError") {
    work.dispose();
    return none("הקידוח נכשל בליבת הגאומטריה.", volumeBefore);
  }
  const out = work.toMeshData();
  const volumeAfter = work.volumeMm3();
  work.dispose();
  if (bodyCount(out) !== bodyCount(mesh)) {
    return none(`אחרי ההגדלה ל-${targetDiameterMm} מ״מ החורים חותכים את החלק לכמה גופים (הם קרובים מדי זה לזה או לשפה).`, volumeBefore);
  }
  const wallBefore = measureWallThickness(mesh, new MeshBvh(mesh)).minMm;
  const wallAfter = measureWallThickness(out, new MeshBvh(out)).minMm;
  if (wallAfter < minWallMm && wallAfter < wallBefore - 1e-3) {
    return none(
      `אחרי ההגדלה ל-${targetDiameterMm} מ״מ הדופן שליד החורים יורדת ל-${wallAfter.toFixed(2)} מ״מ; המינימום לחומר הוא ${minWallMm} מ״מ. הגדילו את המרחק בין החורים בתוכנת התכן.`,
      volumeBefore
    );
  }
  return {
    mesh: out,
    refusedHe: null,
    messageHe: `${holes.length === 1 ? "חור אחד הוגדל" : `${holes.length} חורים הוגדלו`} ל-${targetDiameterMm} מ״מ. הוסרו ${(volumeBefore - volumeAfter).toFixed(1)} ממ״ק; הדופן הדקה ביותר ${Number.isFinite(wallAfter) ? wallAfter.toFixed(2) : "—"} מ״מ.`,
    volumeBeforeMm3: volumeBefore,
    volumeAfterMm3: volumeAfter,
  };
}

/** Exact volume shared by two closed meshes, mm³; null when the kernel refuses one. */
export function exactOverlapMm3(kernel: GeometryKernel, a: MeshData, b: MeshData): number | null {
  const sa = kernel.fromMeshData(a);
  const sb = kernel.fromMeshData(b);
  if (sa.status !== "NoError" || sb.status !== "NoError" || sa.solid.isEmpty() || sb.solid.isEmpty()) {
    sa.solid.dispose();
    sb.solid.dispose();
    return null;
  }
  const both = sa.solid.intersect(sb.solid);
  const v = both.volumeMm3();
  both.dispose();
  return v;
}

/** Merge all bodies of the file into their boolean union. */
export function unionBodies(kernel: GeometryKernel, mesh: MeshData): RuleFixResult {
  const parts = bodiesWithVoids(mesh);
  const none = (refusedHe: string): RuleFixResult => ({ mesh, refusedHe, messageHe: "", volumeBeforeMm3: 0, volumeAfterMm3: 0 });
  if (parts.length < 2) return none("בקובץ יש גוף אחד בלבד.");
  const solids: Solid[] = [];
  let sum = 0;
  for (const part of parts) {
    const { solid, status } = kernel.fromMeshData(part);
    if (status !== "NoError" || solid.isEmpty()) {
      solid.dispose();
      for (const s of solids) s.dispose();
      return none("אחד הגופים אינו סגור, ולכן אי אפשר לאחד. תקנו את הרשת קודם.");
    }
    sum += solid.volumeMm3();
    solids.push(solid);
  }
  const merged = kernel.unionAll(solids);
  if (merged.isEmpty() || merged.status() !== "NoError") {
    merged.dispose();
    return none("האיחוד נכשל בליבת הגאומטריה.");
  }
  const volume = merged.volumeMm3();
  const out = merged.toMeshData();
  merged.dispose();
  // A union can only remove the doubly-counted volume, never add any.
  if (volume > sum * (1 + 1e-6) || volume < sum * 0.5) {
    return none(`הנפח אחרי האיחוד (${(volume / 1000).toFixed(2)} סמ״ק) אינו מתיישב עם סכום הגופים (${(sum / 1000).toFixed(2)} סמ״ק).`);
  }
  const after = bodyCount(out);
  return {
    mesh: out,
    refusedHe: null,
    messageHe: `${parts.length} גופים אוחדו ל-${after === 1 ? "גוף אחד" : `${after} גופים`}. הוסר נפח כפול של ${((sum - volume) / 1000).toFixed(2)} סמ״ק; הצורה החיצונית לא השתנתה.`,
    volumeBeforeMm3: sum,
    volumeAfterMm3: volume,
  };
}
