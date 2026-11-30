/**
 * STL carries no units. A file modelled in inches or metres loads as a part
 * 25.4× or 1000× too small, and nothing downstream can tell — every check
 * simply runs on the wrong object. Guessing from the size is the only signal
 * available, so this module makes the guess explicit and leaves the decision
 * with the user.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataBounds } from "@/lib/geometry/meshData";

export type LengthUnit = "mm" | "cm" | "inch" | "m";

export const UNIT_SCALE: Record<LengthUnit, number> = { mm: 1, cm: 10, inch: 25.4, m: 1000 };

export const UNIT_LABEL_HE: Record<LengthUnit, string> = {
  mm: "מילימטרים",
  cm: "סנטימטרים",
  inch: "אינצ׳ים",
  m: "מטרים",
};

export interface UnitGuess {
  /** Largest dimension read as millimetres. */
  largestMm: number;
  suggested: LengthUnit;
  scaleToMm: number;
  /** True when the file is plausibly millimetres and no question is needed. */
  confident: boolean;
  questionHe: string | null;
}

/**
 * Suggest the unit a mesh was probably modelled in.
 *
 * Anything between 10 mm and a couple of chamber lengths is taken as
 * millimetres. Below that the file is suspect: under 1 it reads as metres,
 * otherwise as inches (the common CAD-export mistake). Nothing is rescaled
 * here — the caller asks first.
 */
export function detectUnits(mesh: MeshData): UnitGuess {
  const b = meshDataBounds(mesh);
  const largestMm = Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
  let suggested: LengthUnit = "mm";
  if (largestMm > 0 && largestMm < 1) suggested = "m";
  else if (largestMm >= 1 && largestMm < 10) suggested = "inch";
  const confident = suggested === "mm";
  const shown = largestMm < 10 ? largestMm.toFixed(2) : largestMm.toFixed(0);
  return {
    largestMm,
    suggested,
    scaleToMm: UNIT_SCALE[suggested],
    confident,
    questionHe: confident
      ? null
      : `החלק נראה קטן מאוד (${shown} מ״מ בממד הגדול). ייתכן שהוא שורטט ב${UNIT_LABEL_HE[suggested]}.`,
  };
}

/** Uniformly scale a mesh about the origin (indices are shared). */
export function scaleMesh(mesh: MeshData, factor: number): MeshData {
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < positions.length; i++) positions[i] = mesh.positions[i] * factor;
  return { positions, indices: mesh.indices };
}
