/**
 * Fixes that turn one part into several: cutting a part that is larger than
 * the chamber, and separating bodies that share a file.
 */

import type { GeometryKernel, Solid } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { mergeComponents, splitComponents } from "@/lib/geometry/repair/cleanup";

export interface PiecesResult {
  pieces: MeshData[];
  messageHe: string;
}

const AXES = [
  { id: "x" as const, n: [1, 0, 0] as const },
  { id: "y" as const, n: [0, 1, 0] as const },
  { id: "z" as const, n: [0, 0, 1] as const },
];

function fitsChamber(size: number[], chamber: { x: number; y: number; z: number }): boolean {
  const s = [...size].sort((a, b) => a - b);
  const c = [chamber.x, chamber.y, chamber.z].sort((a, b) => a - b);
  return s[0] <= c[0] + 1e-6 && s[1] <= c[1] + 1e-6 && s[2] <= c[2] + 1e-6;
}

/**
 * Cut a part into the fewest halves that each fit the chamber: the piece
 * that does not fit is cut across the middle of its longest side, again and
 * again. Straight cuts only — the pieces are glued after printing, and
 * where exactly a joint may run is the designer's call, so the result is a
 * starting point that prints, not a finished joint design.
 */
export function splitToFitChamber(
  kernel: GeometryKernel,
  mesh: MeshData,
  chamberMm: { x: number; y: number; z: number },
  maxPieces = 8
): PiecesResult {
  const { solid, status } = kernel.fromMeshData(mesh);
  if (status !== "NoError" || solid.isEmpty()) {
    solid.dispose();
    return { pieces: [], messageHe: "אי אפשר לחתוך את החלק כי הרשת שלו אינה סגורה. תקנו אותה קודם." };
  }
  const queue: Solid[] = [solid];
  const done: Solid[] = [];
  while (queue.length > 0) {
    const s = queue.shift() as Solid;
    const b = s.boundingBox();
    const size = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
    if (fitsChamber(size, chamberMm) || done.length + queue.length + 2 > maxPieces) {
      done.push(s);
      continue;
    }
    const axis = size.indexOf(Math.max(...size));
    const n = AXES[axis].n;
    const mid = ([b.min.x, b.min.y, b.min.z][axis] + [b.max.x, b.max.y, b.max.z][axis]) / 2;
    const [above, below] = s.splitByPlane(n[0], n[1], n[2], mid);
    s.dispose();
    for (const half of [above, below]) {
      if (half.isEmpty()) half.dispose();
      else queue.push(half);
    }
  }
  const pieces = done.map((s) => {
    const out = s.toMeshData();
    s.dispose();
    return out;
  });
  const allFit = pieces.every((m) => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.positions.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], m.positions[i + a]);
        hi[a] = Math.max(hi[a], m.positions[i + a]);
      }
    }
    return fitsChamber([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]], chamberMm);
  });
  return {
    pieces,
    messageHe: allFit
      ? `החלק נחתך ל-${pieces.length} חלקים שכל אחד מהם נכנס לתא. החיתוך ישר, דרך אמצע הצלע הארוכה; את החלקים מדביקים אחרי ההדפסה.`
      : `החלק נחתך ל-${pieces.length} חלקים, אבל חלק מהם עדיין גדול מהתא. נדרש חיתוך ידני נוסף.`,
  };
}

/** Each connected body of the file as a part of its own. */
export function separateBodies(kernel: GeometryKernel, mesh: MeshData): PiecesResult {
  const { solid, status } = kernel.fromMeshData(mesh);
  let pieces: MeshData[];
  if (status !== "NoError" || solid.isEmpty()) {
    solid.dispose();
    // A mesh the kernel refuses can still be told apart by connectivity.
    // Inward-wound shells are cavity walls and stay with the largest body.
    const components = splitComponents(mesh);
    const bodies = components.filter((c) => c.volumeMm3 > 1e-6);
    const voids = components.filter((c) => c.volumeMm3 <= 1e-6);
    pieces = bodies.map((c, i) => (i === 0 && voids.length > 0 ? mergeComponents([c, ...voids]) : c.mesh));
  } else {
    const parts = solid.decompose();
    solid.dispose();
    pieces = parts.map((s) => {
      const out = s.toMeshData();
      s.dispose();
      return out;
    });
  }
  return { pieces, messageHe: `הקובץ הופרד ל-${pieces.length} חלקים נפרדים.` };
}
