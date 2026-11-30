/**
 * Weight reduction: hollowing, internal lattice and drain holes.
 *
 * The editor's hollow (operations/hollow.ts) erodes with a Minkowski
 * difference and has to simplify the body to about 6,000 triangles first —
 * fine for a name plate, not for an industrial part. Here the erosion is a
 * distance transform on the voxel grid: its cost depends on the grid, not on
 * the triangle count, and the ORIGINAL outer surface is kept untouched
 * because the only thing built from voxels is the void that gets subtracted.
 *
 * Hollow and lattice are one operation with one boolean:
 *   void = { deeper than the shell }  minus  { lattice walls }
 *   result = part − void
 * A plain hollow is the same thing with no lattice walls.
 */

import type { MeshBvh } from "@/lib/geometry/bvh";
import type { GeometryKernel, Solid } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { findTrappedCavities } from "@/lib/voxel/cavities";
import { distanceToSources, interiorDepthMm } from "@/lib/voxel/distance";
import { chooseVoxelSize, gridIndex, trilinearSampler, type VoxelGrid } from "@/lib/voxel/grid";
import { markSurfaceVoxels, voxelizeMesh } from "@/lib/voxel/voxelize";
import { massProperties } from "./massProperties";

export class LightenError extends Error {
  constructor(messageHe: string) {
    super(messageHe);
    this.name = "LightenError";
  }
}

export type LatticeKind = "gyroid" | "schwarzP";

export interface LightenSettings {
  /** Solid skin kept on the outside, mm. */
  shellMm: number;
  /** Fill the void with a lattice instead of leaving it empty. */
  lattice: { kind: LatticeKind; cellMm: number; wallMm: number } | null;
  /** Voxel budget for the erosion field. */
  maxVoxels?: number;
}

export interface LightenOutcome {
  mesh: MeshData;
  volumeBeforeMm3: number;
  volumeAfterMm3: number;
  /** Fraction of material removed, 0..1. */
  savedFraction: number;
  /** Narrowest opening between lattice walls, mm (null without a lattice). */
  latticeGapMm: number | null;
  warningsHe: string[];
}

/**
 * Implicit lattice value in millimetres: `|value| < wall / 2` is a wall whose
 * THINNEST point is the requested thickness.
 *
 * The field is divided by its largest gradient on the surface, √3·k for both
 * surfaces (k = 2π / cell). Dividing by a mean gradient, as this did before,
 * made the wall come out 0.79–0.96 of the request for a gyroid — a "1 mm"
 * lattice wall thinner than the tool's own 1 mm design rule. With √3 the
 * wall is 1.0–1.23 of the request: never thinner than asked.
 */
export function latticeDistance(kind: LatticeKind, cellMm: number): (x: number, y: number, z: number) => number {
  const k = (Math.PI * 2) / cellMm;
  const inv = 1 / (Math.sqrt(3) * k);
  if (kind === "gyroid") {
    return (x, y, z) =>
      (Math.sin(x * k) * Math.cos(y * k) + Math.sin(y * k) * Math.cos(z * k) + Math.sin(z * k) * Math.cos(x * k)) * inv;
  }
  return (x, y, z) => (Math.cos(x * k) + Math.cos(y * k) + Math.cos(z * k)) * inv;
}

/**
 * Share of the void a lattice fills, 0..1 — shown before the operator waits
 * for the real thing. A sheet gyroid has about 3.1 cell-edges of surface per
 * cell volume; the mean wall is about 1.14 of the requested minimum.
 */
export function latticeFillFraction(kind: LatticeKind, cellMm: number, wallMm: number): number {
  const area = kind === "gyroid" ? 3.09 : 2.35;
  return Math.min(1, (area * wallMm * 1.14) / cellMm);
}

const MAX_LEVELSET_CELLS = 10_000_000;

/**
 * Interior depth that also respects features thinner than a voxel.
 *
 * The plain interior depth measures from the voxelized surface, and centre
 * sampling does not see what is narrower than a voxel. A tread groove or a
 * thin slot is "solid" to it, so a void placed a shell-thickness below the
 * voxel surface can come out through the groove's real wall — which is what
 * happened on a tyre model: the shell was pierced in twenty places, leaving
 * loose slivers and a cavity that was neither sealed nor drainable.
 *
 * Voxels that a triangle passes through although they sit well below the
 * voxel surface are exactly those hidden features. They become a second set
 * of distance sources, with a full voxel of margin for the unknown position
 * of the surface inside its voxel. Ordinary faces are unaffected, so a plain
 * block still gets the wall it was asked for.
 */
function conservativeDepthMm(grid: VoxelGrid, mesh: MeshData): Float32Array {
  const depth = interiorDepthMm(grid);
  const total = grid.data.length;
  const touched = new Uint8Array(total);
  markSurfaceVoxels(grid, mesh, touched);
  const hidden = new Uint8Array(total);
  let any = false;
  for (let i = 0; i < total; i++) {
    if (touched[i] && depth[i] > grid.voxelMm * 1.5) {
      hidden[i] = 1;
      any = true;
    }
  }
  if (!any) return depth;
  const dist = distanceToSources(grid.nx, grid.ny, grid.nz, hidden);
  for (let i = 0; i < total; i++) {
    if (depth[i] > 0) depth[i] = Math.max(0, Math.min(depth[i], (dist[i] - 1) * grid.voxelMm));
  }
  return depth;
}

/**
 * Keep only the voids worth having.
 *
 * Wherever a part is only just thicker than two shells, the eroded region
 * breaks up into crumbs: pockets of a few cubic millimetres that save no
 * weight and each need their own drain hole. A void is kept when it is at
 * least 1% of the largest one (and at least 30 mm³). Consumes `cavity`.
 */
function dropSmallVoids(kernel: GeometryKernel, cavity: Solid): Solid {
  if (cavity.isEmpty()) return cavity;
  const pieces = cavity.decompose();
  if (pieces.length <= 1) return pieces.length === 1 ? pieces[0] : kernel.box(0, 0, 0, false);
  const volumes = pieces.map((p) => p.volumeMm3());
  const limit = Math.max(30, Math.max(...volumes) * 0.01);
  const keep: Solid[] = [];
  pieces.forEach((p, i) => {
    if (volumes[i] >= limit) keep.push(p);
    else p.dispose();
  });
  return keep.length === 0 ? kernel.box(0, 0, 0, false) : keep.length === 1 ? keep[0] : kernel.unionAll(keep);
}

/** Build the void solid for the given field over the grid's bounds. */
function buildVoid(
  kernel: GeometryKernel,
  grid: VoxelGrid,
  depth: Float32Array,
  settings: LightenSettings,
  warningsHe: string[]
): Solid {
  const sample = trilinearSampler(grid, depth, 0);
  const lattice = settings.lattice;
  const dist = lattice ? latticeDistance(lattice.kind, lattice.cellMm) : null;
  const halfWall = lattice ? lattice.wallMm / 2 : 0;
  const shell = settings.shellMm;
  const sdf = (p: { x: number; y: number; z: number }): number => {
    const inside = sample(p.x, p.y, p.z) - shell;
    if (!dist) return inside;
    return Math.min(inside, Math.abs(dist(p.x, p.y, p.z)) - halfWall);
  };
  const bounds = {
    min: { ...grid.origin },
    max: {
      x: grid.origin.x + grid.nx * grid.voxelMm,
      y: grid.origin.y + grid.ny * grid.voxelMm,
      z: grid.origin.z + grid.nz * grid.voxelMm,
    },
  };
  let edge = lattice ? Math.min(lattice.wallMm / 2, lattice.cellMm / 12) : Math.max(grid.voxelMm, shell / 3);
  const cells =
    ((bounds.max.x - bounds.min.x) * (bounds.max.y - bounds.min.y) * (bounds.max.z - bounds.min.z)) / edge ** 3;
  if (cells > MAX_LEVELSET_CELLS) {
    edge *= Math.cbrt(cells / MAX_LEVELSET_CELLS);
    if (lattice) {
      warningsHe.push("השריג עדין ביחס לגודל החלק, ולכן הרזולוציה שלו הופחתה. דפנות השריג עשויות לצאת עבות או דקות מעט מהמבוקש.");
    }
  }
  return kernel.levelSet(sdf, bounds, edge);
}

/**
 * Hollow a closed mesh, optionally filling the void with a lattice.
 * The mesh must be one the kernel accepts — run the repair first.
 */
export function lightenPart(kernel: GeometryKernel, mesh: MeshData, settings: LightenSettings): LightenOutcome {
  if (!(settings.shellMm > 0)) throw new LightenError("עובי הדופן חייב להיות גדול מאפס");
  const lattice = settings.lattice;
  if (lattice) {
    if (!(lattice.cellMm > 0) || !(lattice.wallMm > 0)) throw new LightenError("גודל התא ועובי הדופן של השריג חייבים להיות גדולים מאפס");
    if (lattice.wallMm >= lattice.cellMm / 3) throw new LightenError("דופן השריג עבה מדי ביחס לגודל התא, ולא יישאר חלל");
  }
  const warningsHe: string[] = [];
  const before = massProperties(mesh);
  // Three voxels across the shell keep its thickness error well under a mm.
  const voxelMm = Math.max(
    chooseVoxelSize(before.sizeMm, settings.maxVoxels ?? 4_000_000, 0.2),
    Math.min(settings.shellMm / 3, 1)
  );
  if (voxelMm > settings.shellMm / 1.5) {
    warningsHe.push("החלק גדול ביחס לעובי הדופן שנבחר, ולכן עובי הדופן בפועל עשוי לסטות עד כמילימטר.");
  }
  const { grid } = voxelizeMesh(mesh, voxelMm, { padVoxels: 2 });
  const depth = conservativeDepthMm(grid, mesh);
  let deepest = 0;
  for (let i = 0; i < depth.length; i++) if (depth[i] > deepest) deepest = depth[i];
  if (deepest <= settings.shellMm + voxelMm) {
    throw new LightenError(
      `החלק דק מדי לריקון: החתך העבה ביותר הוא ${(deepest * 2).toFixed(1)} מ״מ, ועובי הדופן שנבחר הוא ${settings.shellMm} מ״מ לכל צד.`
    );
  }

  const { solid, status } = kernel.fromMeshData(mesh);
  if (status !== "NoError" || solid.isEmpty()) {
    solid.dispose();
    throw new LightenError("הרשת אינה סגורה ותקינה. הריצו תיקון אוטומטי לפני הריקון.");
  }
  let cavity: Solid | null = null;
  try {
    cavity = dropSmallVoids(kernel, buildVoid(kernel, grid, depth, settings, warningsHe));
    if (cavity.isEmpty()) throw new LightenError("לא נוצר חלל. נסו דופן דקה יותר.");
    const result = solid.subtract(cavity);
    cavity = null;
    try {
      if (result.status() !== "NoError" || result.isEmpty()) {
        throw new LightenError("הריקון נכשל בחישוב הגאומטרי. נסו ערכים אחרים.");
      }
      const out = result.toMeshData();
      const after = massProperties(out);
      return {
        mesh: out,
        volumeBeforeMm3: before.volumeMm3,
        volumeAfterMm3: after.volumeMm3,
        savedFraction: before.volumeMm3 > 0 ? 1 - after.volumeMm3 / before.volumeMm3 : 0,
        latticeGapMm: lattice ? lattice.cellMm / 2 - lattice.wallMm : null,
        warningsHe,
      };
    } finally {
      result.dispose();
    }
  } finally {
    cavity?.dispose();
    solid.dispose();
  }
}

// ---------------------------------------------------------------------------
// Drain holes
// ---------------------------------------------------------------------------

export interface DrainHole {
  /** Point on the hole axis inside the cavity, mm. */
  fromMm: { x: number; y: number; z: number };
  /** Unit direction the hole is drilled in, toward the outside. */
  direction: { x: number; y: number; z: number };
  /** Length drilled, mm. */
  lengthMm: number;
  diameterMm: number;
  /** The side an automatic hole was planned for; null for a clicked one. */
  side: DrainSide | null;
}

export interface DrainOutcome {
  mesh: MeshData;
  holes: DrainHole[];
  /** Sealed volume left after drilling, mm³ (0 = everything drains). */
  remainingTrappedMm3: number;
  warningsHe: string[];
}

export type DrainSide = "z-" | "z+" | "x-" | "x+" | "y-" | "y+";

/** Where a hole can be drilled from, in the order they are offered. */
export const DRAIN_SIDES: { id: DrainSide; labelHe: string; direction: { x: number; y: number; z: number } }[] = [
  { id: "z-", labelHe: "מלמטה (‎−Z)", direction: { x: 0, y: 0, z: -1 } },
  { id: "z+", labelHe: "מלמעלה (‎+Z)", direction: { x: 0, y: 0, z: 1 } },
  { id: "x-", labelHe: "משמאל (‎−X)", direction: { x: -1, y: 0, z: 0 } },
  { id: "x+", labelHe: "מימין (‎+X)", direction: { x: 1, y: 0, z: 0 } },
  { id: "y-", labelHe: "מלפנים (‎−Y)", direction: { x: 0, y: -1, z: 0 } },
  { id: "y+", labelHe: "מאחור (‎+Y)", direction: { x: 0, y: 1, z: 0 } },
];

/**
 * Plan one drain hole per requested side for every cavity that cannot
 * empty: from the cavity's extreme point on that side, straight out through
 * the wall. Down lets powder leave by gravity; a second hole on the opposite
 * side lets air in and gives blasting a through path.
 *
 * @param minPassageMm 0 plans for sealed cavities only; a positive value
 *   also treats cavities behind a narrower opening as needing a hole.
 */
export function planDrainHoles(
  grid: VoxelGrid,
  sides: DrainSide[],
  diameterMm: number,
  minPassageMm = 0
): DrainHole[] {
  const report = findTrappedCavities(grid, minPassageMm);
  const { nx, ny, nz, voxelMm: h, origin, data } = grid;
  const holes: DrainHole[] = [];
  const minVoxels = minPassageMm > 0 ? Math.max(30, 50 / h ** 3) : 8;
  for (const cavity of report.cavities) {
    if (cavity.voxelCount < minVoxels) continue;
    for (const sideId of sides) {
      const dir = DRAIN_SIDES.find((d) => d.id === sideId)?.direction;
      if (!dir) continue;
      // Extreme cavity voxel along the drilling direction, nearest the
      // cavity's centroid in the other two axes.
      let best = -1;
      let bestScore = -Infinity;
      for (let k = cavity.min.k; k <= cavity.max.k; k++) {
        for (let j = cavity.min.j; j <= cavity.max.j; j++) {
          for (let i = cavity.min.i; i <= cavity.max.i; i++) {
            const idx = gridIndex(grid, i, j, k);
            if (!report.trappedMask[idx]) continue;
            const x = origin.x + (i + 0.5) * h, y = origin.y + (j + 0.5) * h, z = origin.z + (k + 0.5) * h;
            const along = x * dir.x + y * dir.y + z * dir.z;
            const off = Math.hypot(
              (x - cavity.centroid.x) * (1 - Math.abs(dir.x)),
              (y - cavity.centroid.y) * (1 - Math.abs(dir.y)),
              (z - cavity.centroid.z) * (1 - Math.abs(dir.z))
            );
            const score = along * 1000 - off;
            if (score > bestScore) {
              bestScore = score;
              best = idx;
            }
          }
        }
      }
      if (best < 0) continue;
      let i = best % nx;
      let j = Math.floor(best / nx) % ny;
      let k = Math.floor(best / (nx * ny));
      const start = { x: origin.x + (i + 0.5) * h, y: origin.y + (j + 0.5) * h, z: origin.z + (k + 0.5) * h };
      // Walk out through the wall until open air.
      let steps = 0;
      let exited = false;
      while (!exited) {
        i += dir.x; j += dir.y; k += dir.z;
        steps++;
        // Leaving the grid, or reaching an empty voxel that is not part of a
        // trapped void, both mean open air.
        if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) exited = true;
        else {
          const idx = gridIndex(grid, i, j, k);
          exited = !data[idx] && !report.trappedMask[idx];
        }
      }
      holes.push({
        fromMm: { x: start.x - dir.x * diameterMm, y: start.y - dir.y * diameterMm, z: start.z - dir.z * diameterMm },
        direction: dir,
        lengthMm: steps * h + diameterMm * 2,
        diameterMm,
        side: sideId,
      });
    }
  }
  return holes;
}

/**
 * A hole where the user clicked: straight in along the surface normal,
 * through the wall and a little way into whatever is behind it. The wall
 * thickness is measured by a ray, so the hole is as deep as that spot needs.
 */
export function manualDrainHole(
  bvh: MeshBvh,
  point: { x: number; y: number; z: number },
  normal: { x: number; y: number; z: number },
  diameterMm: number
): DrainHole {
  const len = Math.hypot(normal.x, normal.y, normal.z) || 1;
  const n = { x: normal.x / len, y: normal.y / len, z: normal.z / len };
  const eps = 0.02;
  const hit = bvh.raycastClosest(
    { x: point.x - n.x * eps, y: point.y - n.y * eps, z: point.z - n.z * eps },
    { x: -n.x, y: -n.y, z: -n.z }
  );
  // No surface behind the click (or an implausibly deep one): fall back to
  // a short hole rather than a spear through the part.
  const wall = hit && hit.distance < 60 ? hit.distance + eps : diameterMm;
  const depth = wall + diameterMm;
  return {
    fromMm: { x: point.x - n.x * depth, y: point.y - n.y * depth, z: point.z - n.z * depth },
    direction: n,
    lengthMm: depth + diameterMm,
    diameterMm,
    side: null,
  };
}

/** Column-major matrix placing a +Z cylinder at `from`, pointing along `dir`. */
function drillMatrix(from: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }): number[] {
  const ref = Math.abs(dir.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  let ux = ref.y * dir.z - ref.z * dir.y, uy = ref.z * dir.x - ref.x * dir.z, uz = ref.x * dir.y - ref.y * dir.x;
  const ul = Math.hypot(ux, uy, uz);
  ux /= ul; uy /= ul; uz /= ul;
  const vx = dir.y * uz - dir.z * uy, vy = dir.z * ux - dir.x * uz, vz = dir.x * uy - dir.y * ux;
  return [ux, uy, uz, 0, vx, vy, vz, 0, dir.x, dir.y, dir.z, 0, from.x, from.y, from.z, 1];
}

/** Drill planned holes and report whether anything is still sealed. */
export function drillDrainHoles(
  kernel: GeometryKernel,
  mesh: MeshData,
  holes: DrainHole[],
  checkVoxelMm: number
): DrainOutcome {
  const warningsHe: string[] = [];
  const { solid, status } = kernel.fromMeshData(mesh);
  if (status !== "NoError" || solid.isEmpty()) {
    solid.dispose();
    throw new LightenError("הרשת אינה סגורה ותקינה. הריצו תיקון אוטומטי לפני קידוח חורי ניקוז.");
  }
  let current = solid;
  for (const hole of holes) {
    const drill = kernel.cylinder(hole.diameterMm / 2, hole.lengthMm, 32).transform(drillMatrix(hole.fromMm, hole.direction));
    current = current.subtract(drill);
  }
  try {
    if (current.status() !== "NoError" || current.isEmpty()) {
      throw new LightenError("קידוח חורי הניקוז נכשל בחישוב הגאומטרי.");
    }
    const out = current.toMeshData();
    const { grid } = voxelizeMesh(out, checkVoxelMm, { padVoxels: 2 });
    const left = findTrappedCavities(grid, 0);
    const remaining = left.cavities.filter((c) => c.voxelCount >= 8).reduce((s, c) => s + c.volumeMm3, 0);
    if (remaining > 0) {
      warningsHe.push(
        `נשארו כ-${(remaining / 1000).toFixed(1)} סמ״ק של חלל סגור שהחורים לא הגיעו אליו. הוסיפו חורים או הגדילו את הקוטר.`
      );
    }
    return { mesh: out, holes, remainingTrappedMm3: remaining, warningsHe };
  } finally {
    current.dispose();
  }
}

/**
 * Predict the weight a given shell thickness would leave, without building
 * any geometry: material kept = voxels shallower than the shell. Used by the
 * "target weight" search, where a boolean per candidate would take minutes.
 */
export function predictHollowVolumeMm3(grid: VoxelGrid, depth: Float32Array, shellMm: number): number {
  let kept = 0;
  for (let i = 0; i < depth.length; i++) if (grid.data[i] && depth[i] <= shellMm) kept++;
  return kept * grid.voxelMm ** 3;
}

export interface WeightTargetResult {
  /** Shell thickness that meets the target, mm; null when unreachable. */
  shellMm: number | null;
  predictedVolumeMm3: number;
  messageHe: string;
}

/**
 * Find the shell thickness whose predicted volume matches a target, by
 * bisection between a minimum printable shell and "no hollowing at all".
 */
export function solveShellForVolume(
  mesh: MeshData,
  targetVolumeMm3: number,
  minShellMm: number,
  maxVoxels = 1_500_000
): WeightTargetResult {
  const props = massProperties(mesh);
  const voxelMm = chooseVoxelSize(props.sizeMm, maxVoxels, 0.25);
  const { grid } = voxelizeMesh(mesh, voxelMm, { padVoxels: 1 });
  const depth = interiorDepthMm(grid);
  let deepest = 0;
  for (let i = 0; i < depth.length; i++) if (depth[i] > deepest) deepest = depth[i];
  const full = predictHollowVolumeMm3(grid, depth, Infinity);
  // Voxel volume drifts from the mesh volume by a surface layer; rescale so
  // the prediction agrees with the exact figure at "no hollowing".
  const scale = full > 0 ? props.volumeMm3 / full : 1;
  const at = (shell: number): number => predictHollowVolumeMm3(grid, depth, shell) * scale;
  if (targetVolumeMm3 >= props.volumeMm3) {
    return { shellMm: null, predictedVolumeMm3: props.volumeMm3, messageHe: "החלק כבר קל מהיעד, אין צורך בריקון." };
  }
  const lightest = at(minShellMm);
  if (targetVolumeMm3 < lightest) {
    return {
      shellMm: null,
      predictedVolumeMm3: lightest,
      messageHe: `היעד אינו ניתן להשגה בריקון בלבד: גם בדופן המינימלית (${minShellMm} מ״מ) החלק נשאר כבד מהיעד.`,
    };
  }
  let lo = minShellMm;
  let hi = Math.max(minShellMm, deepest);
  for (let n = 0; n < 30; n++) {
    const mid = (lo + hi) / 2;
    if (at(mid) > targetVolumeMm3) hi = mid;
    else lo = mid;
  }
  const shell = Math.round(lo * 10) / 10;
  return { shellMm: Math.max(minShellMm, shell), predictedVolumeMm3: at(shell), messageHe: `דופן של ${shell} מ״מ מביאה את החלק ליעד.` };
}
