/**
 * Sketch datum planes: where a sketch's (u, v) lands in 3D.
 *
 * Each plane is one of the three principal planes moved along its positive
 * axis by an offset. The frame is right-handed (u × v = w); w is the
 * direction an extrusion grows in.
 *
 *   xy: u = +X, v = +Y, w = +Z, origin (0, 0, offset)
 *   xz: u = +X, v = +Z, w = −Y, origin (0, offset, 0)
 *   yz: u = +Y, v = +Z, w = +X, origin (offset, 0, 0)
 */

import type { SketchPlane } from "./types";

export const SKETCH_PLANES: readonly SketchPlane[] = ["xy", "xz", "yz"];

export const PLANE_NAMES_HE: Record<SketchPlane, string> = {
  xy: "XY (מלמעלה)",
  xz: "XZ (מלפנים)",
  yz: "YZ (מהצד)",
};

/**
 * Column-major 4×4 (three.js / kernel layout) taking sketch space
 * (u, v, w) to the layer's local 3D space.
 */
export function planeMatrix(plane: SketchPlane, offsetMm: number): number[] {
  switch (plane) {
    case "xy":
      return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, offsetMm, 1];
    case "xz":
      // u → +X, v → +Z, w → −Y
      return [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, offsetMm, 0, 1];
    case "yz":
      // u → +Y, v → +Z, w → +X
      return [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, offsetMm, 0, 0, 1];
  }
}
