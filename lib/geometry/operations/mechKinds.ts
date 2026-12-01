/**
 * Modifier kinds of the mechanical-design operations (WP-E2), registered in
 * ../registry/areas/operations.ts.
 *
 * A modifier is a FLAT record of numbers and short strings (that is what the
 * design-file sanitizer and the generic edit dialog understand), so a pick is
 * stored as six numbers: the point `px,py,pz` and the normal `nx,ny,nz`, in
 * the layer's local frame. It is re-found on the body at every rebuild.
 *
 * IMPORT RULE (../registry/define.ts): types only from ../modifiers and
 * ../kernel; the operations imported here import nothing from the document
 * pipeline.
 */

import type { GeometryKernel, Solid } from "../kernel";
import { defineModifierKind } from "../registry/define";
import { chamferEdge } from "./chamferEdges";
import {
  drillHoleConsuming,
  HOLE_TYPES,
  INSERT_MJF_ALLOWANCE_MM,
  resolveHoleDimensions,
  type HoleSize,
  type HoleSpec,
  type HoleType,
} from "./holeWizard";
import { addRib } from "./rib";

export interface HoleWizardParams {
  kind: "holeWizard";
  holeType: string;
  size: string;
  customDiameterMm: number;
  depthMm: number;
  insertDiameterMm: number;
  insertLengthMm: number;
  allowanceMm: number;
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
  u: number;
  v: number;
}

/** A chamfer on one picked edge; several edges are several modifiers. */
export interface EdgeChamferParams {
  kind: "edgeChamfer";
  distanceMm: number;
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
}

/** A rib between two picked points `a` and `b` of one flat face (normal `n`). */
export interface RibParams {
  kind: "rib";
  thicknessMm: number;
  heightMm: number;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  nx: number;
  ny: number;
  nz: number;
}

declare module "@/lib/geometry/modifiers" {
  interface ExtensionModifierMap {
    holeWizard: HoleWizardParams;
    edgeChamfer: EdgeChamferParams;
    rib: RibParams;
  }
}

export function holeSpecOf(modifier: HoleWizardParams): HoleSpec {
  return {
    holeType: (HOLE_TYPES as readonly string[]).includes(modifier.holeType) ? (modifier.holeType as HoleType) : "through",
    size: modifier.size as HoleSize,
    customDiameterMm: modifier.customDiameterMm,
    depthMm: modifier.depthMm,
    insertDiameterMm: modifier.insertDiameterMm,
    insertLengthMm: modifier.insertLengthMm,
    allowanceMm: modifier.allowanceMm,
  };
}

/** Run an operation that owns `solid` only when it succeeds. */
export function consuming<T>(solid: Solid, run: () => T): T {
  try {
    return run();
  } catch (err) {
    solid.dispose();
    throw err;
  }
}

export const HOLE_WIZARD_DEFAULTS: HoleWizardParams = {
  kind: "holeWizard",
  holeType: "through",
  size: "M4",
  customDiameterMm: 5,
  depthMm: 5,
  insertDiameterMm: 5.6,
  insertLengthMm: 8.1,
  allowanceMm: INSERT_MJF_ALLOWANCE_MM,
  px: 0,
  py: 0,
  pz: 0,
  // A zero normal means "no point picked yet": the hole then reports that,
  // instead of drilling somewhere arbitrary.
  nx: 0,
  ny: 0,
  nz: 0,
  u: 0,
  v: 0,
};

export const holeWizardModifierKind = defineModifierKind<"holeWizard">({
  kind: "holeWizard",
  nameHe: "חור (אשף חורים)",
  createDefault: () => ({ ...HOLE_WIZARD_DEFAULTS }),
  describe: (modifier) => {
    try {
      return resolveHoleDimensions(holeSpecOf(modifier)).summaryHe;
    } catch {
      return "הגדרה לא תקינה";
    }
  },
  apply: (kernel: GeometryKernel, solid: Solid, modifier, warningsHe) => {
    const outcome = drillHoleConsuming(kernel, solid, holeSpecOf(modifier), {
      point: { x: modifier.px, y: modifier.py, z: modifier.pz },
      normal: { x: modifier.nx, y: modifier.ny, z: modifier.nz },
      u: modifier.u,
      v: modifier.v,
    });
    warningsHe.push(...outcome.warningsHe);
    return outcome.solid;
  },
});

export const edgeChamferModifierKind = defineModifierKind<"edgeChamfer">({
  kind: "edgeChamfer",
  nameHe: "שיפוע קצה",
  createDefault: () => ({ kind: "edgeChamfer", distanceMm: 1, px: 0, py: 0, pz: 0, nx: 0, ny: 0, nz: 0 }),
  describe: (modifier) => `${modifier.distanceMm} מ״מ, קצה נבחר`,
  apply: (kernel: GeometryKernel, solid: Solid, modifier) =>
    chamferEdge(
      kernel,
      solid,
      { point: { x: modifier.px, y: modifier.py, z: modifier.pz }, normal: { x: modifier.nx, y: modifier.ny, z: modifier.nz } },
      modifier.distanceMm
    ).solid,
});

export const RIB_DEFAULTS: RibParams = {
  kind: "rib",
  thicknessMm: 2,
  heightMm: 10,
  ax: 0,
  ay: 0,
  az: 0,
  bx: 0,
  by: 0,
  bz: 0,
  nx: 0,
  ny: 0,
  nz: 0,
};

export const ribModifierKind = defineModifierKind<"rib">({
  kind: "rib",
  nameHe: "צלע חיזוק",
  createDefault: () => ({ ...RIB_DEFAULTS }),
  describe: (modifier) => `עובי ${modifier.thicknessMm} מ״מ, גובה ${modifier.heightMm} מ״מ`,
  apply: (kernel: GeometryKernel, solid: Solid, modifier) =>
    addRib(kernel, solid, {
      a: { x: modifier.ax, y: modifier.ay, z: modifier.az },
      b: { x: modifier.bx, y: modifier.by, z: modifier.bz },
      normal: { x: modifier.nx, y: modifier.ny, z: modifier.nz },
      thicknessMm: modifier.thicknessMm,
      heightMm: modifier.heightMm,
    }).solid,
});
