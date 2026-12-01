/**
 * The stages of the repair wizard (F-04): diagnose → standard repair → close
 * holes → shrink-wrap, with a measured result after each stage.
 *
 * Unlike the one-shot `repairMesh`, every stage here returns the mesh it
 * reached even when the part is not yet printable, so the next stage can
 * continue from it — and none of them rebuilds the surface. The only stage
 * that changes the customer's geometry is the shrink-wrap, which lives in
 * ./shrinkWrap.ts and is never run without an explicit acceptance.
 *
 * A stage that would leave the mesh worse than it found it (more open edges,
 * more non-manifold edges) hands back the mesh it was given.
 */

import type { GeometryKernel } from "@/lib/geometry/kernel";
import { signedMeshVolume, type MeshData } from "@/lib/geometry/meshData";
import { fillHoles } from "@/lib/geometry/repair/holeFill";
import { weldMesh } from "@/lib/geometry/repair/repair";
import { findSelfIntersections } from "@/lib/geometry/repair/selfIntersection";
import {
  analyzeTopology,
  orientConsistently,
  removeDegenerateTriangles,
  removeDuplicateTriangles,
  removeUnusedVertices,
  splitNonManifoldVertices,
} from "@/lib/geometry/repair/topology";
import { shellsOf } from "./bodies";

export interface RepairDiagnosis {
  triangles: number;
  /** Edges with a face on one side only. */
  openEdges: number;
  /** Closed loops of open edges. */
  holes: number;
  /** Edges shared by three or more faces. */
  nonManifoldEdges: number;
  /** Edges whose two faces are wound against each other. */
  flippedEdges: number;
  /** Pairs of faces that pass through each other (capped at 200). */
  selfIntersections: number;
  bodies: number;
  /** |signed volume|, mm³: exact only when the mesh is closed. */
  volumeMm3: number;
  /** Perimeter and centre of each remaining hole, largest first (at most 20). */
  holeList: { perimeterMm: number; center: { x: number; y: number; z: number } }[];
  /** The kernel accepts the mesh as a solid. */
  kernelAccepts: boolean;
  /** Closed, consistently wound, not self-intersecting, and a valid solid. */
  sound: boolean;
}

export function diagnoseForRepair(mesh: MeshData, kernel: GeometryKernel | null): RepairDiagnosis {
  const topo = analyzeTopology(mesh);
  const triangles = mesh.indices.length / 3;
  const selfIntersections = triangles > 0 && triangles <= 400_000 ? findSelfIntersections(mesh, 200).pairCount : 0;
  let kernelAccepts = false;
  if (kernel && triangles > 0) {
    const { solid, status } = kernel.fromMeshData(mesh);
    kernelAccepts = status === "NoError" && !solid.isEmpty();
    solid.dispose();
  }
  const structural = topo.boundaryEdgeCount === 0 && topo.nonManifoldEdgeCount === 0 && topo.inconsistentEdgeCount === 0 && topo.invalidTriangleCount === 0;
  return {
    triangles,
    openEdges: topo.boundaryEdgeCount,
    // Without an open edge there is no hole, whatever the loop tracer makes
    // of faces that are wound against each other.
    holes: topo.boundaryEdgeCount === 0 ? 0 : topo.boundaryLoops.length,
    nonManifoldEdges: topo.nonManifoldEdgeCount,
    flippedEdges: topo.inconsistentEdgeCount,
    selfIntersections,
    bodies: Math.max(1, shellsOf(mesh).bodies.length),
    volumeMm3: Math.abs(signedMeshVolume(mesh)),
    holeList: topo.boundaryEdgeCount === 0 ? [] : topo.boundaryLoops.slice(0, 20).map((l) => ({ perimeterMm: l.perimeterMm, center: l.center })),
    kernelAccepts,
    sound: structural && selfIntersections === 0 && (kernel ? kernelAccepts : true),
  };
}

export interface RepairStageResult {
  mesh: MeshData;
  /** What the stage did, in plain words. */
  notesHe: string[];
  /** True when the stage changed the mesh. */
  changed: boolean;
}

const worse = (after: MeshData, before: MeshData): boolean => {
  const a = analyzeTopology(after), b = analyzeTopology(before);
  return a.boundaryEdgeCount > b.boundaryEdgeCount || a.nonManifoldEdgeCount > b.nonManifoldEdgeCount;
};

/**
 * Standard repair: weld coincident vertices, drop triangles without area and
 * duplicates, split "bow-tie" vertices, make the winding consistent. Nothing
 * here adds or moves a surface.
 */
export function standardRepair(input: MeshData): RepairStageResult {
  const notesHe: string[] = [];
  let mesh = input;
  const step = (next: MeshData, noteHe: string | null): void => {
    if (noteHe === null) return;
    if (worse(next, mesh)) {
      notesHe.push(`${noteHe}: בוטל, כי פתח קצוות חדשים`);
      return;
    }
    mesh = next;
    notesHe.push(noteHe);
  };
  const welded = weldMesh(mesh, 1e-5);
  const weldedCount = mesh.positions.length / 3 - welded.positions.length / 3;
  step(welded, weldedCount > 0 ? `אוחו ${weldedCount.toLocaleString("en-US")} קודקודים כפולים` : null);
  const degenerate = removeDegenerateTriangles(mesh);
  const duplicates = removeDuplicateTriangles(degenerate.mesh);
  const cleaned = removeUnusedVertices(duplicates.mesh);
  const removed = degenerate.removed + duplicates.removed;
  step(cleaned.mesh, removed > 0 ? `הוסרו ${removed.toLocaleString("en-US")} משולשים מנוונים או כפולים` : null);
  const split = splitNonManifoldVertices(mesh);
  step(split.mesh, split.split > 0 ? `הופרדו ${split.split} קודקודים שמחברים שני משטחים בנקודה אחת` : null);
  const oriented = orientConsistently(mesh);
  step(oriented.mesh, oriented.flipped > 0 ? `תוקן כיוונם של ${oriented.flipped.toLocaleString("en-US")} משולשים` : null);
  if (notesHe.length === 0) notesHe.push("לא נמצא מה לתקן בשלב הזה");
  return { mesh, notesHe, changed: mesh !== input };
}

export interface CloseHolesResult extends RepairStageResult {
  filled: number;
  /** Holes that are still open, largest first. */
  remaining: { perimeterMm: number; center: { x: number; y: number; z: number } }[];
}

/** Close the holes with flat-ish patches. Adds triangles, moves none. */
export function closeHoles(input: MeshData): CloseHolesResult {
  const before = analyzeTopology(input);
  if (before.boundaryLoops.length === 0) return { mesh: input, notesHe: ["אין חורים לסגור"], changed: false, filled: 0, remaining: [] };
  const result = fillHoles(input, { maxPerimeterMm: 0 });
  // Two holes that touch at one point get patches that share a chord: four
  // faces on one edge, a fin of no thickness. The indices do not show it
  // (the touching point is two vertices), the positions do — and so does
  // every program that reads the exported file. Those patches are taken out
  // again; their holes stay open for the next stage.
  const pruned = dropFinPatches(result.mesh, input.indices.length / 3);
  // A patch can cross another face; re-orient so patches agree with the shell.
  const candidate = orientConsistently(pruned.mesh).mesh;
  const after = analyzeTopology(candidate);
  if (after.nonManifoldEdgeCount > before.nonManifoldEdgeCount) {
    return {
      mesh: input,
      notesHe: [`החורים לא נסגרו: הטלאים יוצרים ${after.nonManifoldEdgeCount - before.nonManifoldEdgeCount} קצוות שמשותפים ליותר משתי פאות`],
      changed: false,
      filled: 0,
      remaining: before.boundaryLoops.slice(0, 20).map((l) => ({ perimeterMm: l.perimeterMm, center: l.center })),
    };
  }
  // A flat patch over a large opening, or over one with features inside it,
  // cuts through the part. That is not a repair: the next stage would wrap
  // the patched shape and measure its deviation from the patch, not from the
  // customer's file.
  if (candidate.indices.length / 3 <= 400_000) {
    const crossed = findSelfIntersections(candidate, 200).pairCount - findSelfIntersections(input, 200).pairCount;
    if (crossed > 0) {
      return {
        mesh: input,
        notesHe: [`החורים לא נסגרו: הטלאים חוצים פאות אחרות של החלק (${crossed >= 200 ? "200 ומעלה" : crossed} חיתוכים עצמיים חדשים). פתח גדול, או פתח שיש בתוכו פרטים, אי אפשר לסגור בטלאי שטוח בלי לשנות את הצורה`],
        changed: false,
        filled: 0,
        remaining: before.boundaryLoops.slice(0, 20).map((l) => ({ perimeterMm: l.perimeterMm, center: l.center })),
      };
    }
  }
  const remaining = after.boundaryLoops.slice(0, 20).map((l) => ({ perimeterMm: l.perimeterMm, center: l.center }));
  const left = after.boundaryLoops.length;
  const filled = before.boundaryLoops.length - after.boundaryLoops.length;
  const notesHe = [`נסגרו ${Math.max(0, filled)} מתוך ${before.boundaryLoops.length} חורים (${result.trianglesAdded - pruned.removed} משולשים חדשים)`];
  if (pruned.removed > 0) notesHe.push("חורים שנוגעים זה בזה בנקודה אחת לא נסגרו: הטלאים שלהם יוצרים דופן כפולה בלי עובי");
  if (remaining.length > 0) {
    notesHe.push(`${left === 1 ? "נשאר חור אחד" : `נשארו ${left} חורים`}; הגדול בהיקף ${remaining[0].perimeterMm.toFixed(1)} מ״מ`);
  }
  return { mesh: filled > 0 ? candidate : input, notesHe, changed: filled > 0, filled: Math.max(0, filled), remaining };
}

/**
 * Remove the patches (triangles from `firstPatch` on) that put more than two
 * faces on one edge when vertices are compared by POSITION. Whole patches go:
 * every patch triangle connected to an offending one.
 */
function dropFinPatches(mesh: MeshData, firstPatch: number): { mesh: MeshData; removed: number } {
  const total = mesh.indices.length / 3;
  if (firstPatch >= total) return { mesh, removed: 0 };
  const p = mesh.positions;
  const ids = new Map<string, number>();
  const at = new Uint32Array(p.length / 3);
  for (let v = 0; v < at.length; v++) {
    const k = `${Math.round(p[v * 3] * 1e5)},${Math.round(p[v * 3 + 1] * 1e5)},${Math.round(p[v * 3 + 2] * 1e5)}`;
    let id = ids.get(k);
    if (id === undefined) ids.set(k, (id = ids.size));
    at[v] = id;
  }
  const edges = new Map<number, number[]>();
  const edgeKey = (a: number, b: number): number => (a < b ? a * ids.size + b : b * ids.size + a);
  for (let t = 0; t < total; t++) {
    for (let e = 0; e < 3; e++) {
      const k = edgeKey(at[mesh.indices[t * 3 + e]], at[mesh.indices[t * 3 + ((e + 1) % 3)]]);
      const list = edges.get(k);
      if (list) list.push(t);
      else edges.set(k, [t]);
    }
  }
  // Patch triangles joined edge to edge are one patch.
  const parent = new Int32Array(total - firstPatch).map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const bad: number[] = [];
  for (const faces of edges.values()) {
    const patch = faces.filter((t) => t >= firstPatch);
    for (let i = 1; i < patch.length; i++) parent[find(patch[i] - firstPatch)] = find(patch[0] - firstPatch);
    if (faces.length > 2) bad.push(...patch);
  }
  if (bad.length === 0) return { mesh, removed: 0 };
  const doomed = new Set(bad.map((t) => find(t - firstPatch)));
  const kept: number[] = [];
  let removed = 0;
  for (let t = 0; t < total; t++) {
    if (t >= firstPatch && doomed.has(find(t - firstPatch))) {
      removed++;
      continue;
    }
    kept.push(mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]);
  }
  return { mesh: removeUnusedVertices({ positions: mesh.positions, indices: new Uint32Array(kept) }).mesh, removed };
}
