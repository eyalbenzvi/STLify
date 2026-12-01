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
import { chooseVoxelSize, trilinearSampler, type VoxelGrid } from "@/lib/voxel/grid";
import { markSurfaceVoxels, voxelizeMesh } from "@/lib/voxel/voxelize";
import { shellsOf } from "./bodies";
import { massProperties } from "./massProperties";

export class LightenError extends Error {
  constructor(messageHe: string) {
    super(messageHe);
    this.name = "LightenError";
  }
}

export type LatticeKind = "gyroid" | "schwarzP" | "honeycomb";

/** Process defaults of the honeycomb lattice (docs/ROADMAP-PLAN.md §8.2). */
export const HONEYCOMB_DEFAULTS = {
  /** Thinnest cell wall allowed, mm. */
  minWallMm: 1,
  /** Diameter of the passages between cells, so the powder drains, mm. */
  crossHoleMm: 3,
};

export interface LightenSettings {
  /** Solid skin kept on the outside, mm. */
  shellMm: number;
  /** Fill the void with a lattice instead of leaving it empty. */
  lattice: {
    kind: LatticeKind;
    cellMm: number;
    wallMm: number;
    /** Honeycomb: the axis the cells run along (default z). */
    axis?: "x" | "y" | "z";
    /** Honeycomb: diameter of the passages between cells, mm. */
    crossHoleMm?: number;
  } | null;
  /** Voxel budget for the erosion field. */
  maxVoxels?: number;
  /** Largest result accepted, in triangles (default `MAX_RESULT_TRIANGLES`). */
  maxResultTriangles?: number;
}

/**
 * Largest lightened part that is handed back, in triangles. A honeycomb in a
 * 200 × 300 mm plate comes out at 6.4 million: the re-check runs out of
 * memory on it, the STL is 320 MB, and nothing downstream can nest it. The
 * biggest result seen to work end to end is about 1.8 million.
 */
export const MAX_RESULT_TRIANGLES = 2_500_000;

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
export function latticeDistance(kind: Exclude<LatticeKind, "honeycomb">, cellMm: number): (x: number, y: number, z: number) => number {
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
  // Hexagonal cells of width c with walls w: the open share is ((c − w)/c)².
  if (kind === "honeycomb") return Math.min(1, 1 - ((cellMm - wallMm) / cellMm) ** 2);
  const area = kind === "gyroid" ? 3.09 : 2.35;
  return Math.min(1, (area * wallMm * 1.14) / cellMm);
}

/**
 * Honeycomb as a void field, in millimetres: POSITIVE where there is no
 * lattice material. Hexagonal cells of width `cellMm` (flat to flat) run
 * along one axis with walls `wallMm` thick. Closed tubes would each trap
 * their own powder, so round passages of `crossHoleMm` cross the walls in
 * the three directions that join neighbouring cells, on staggered levels:
 * every cell opens into all six of its neighbours.
 */
export function honeycombVoid(cellMm: number, wallMm: number, axis: "x" | "y" | "z", crossHoleMm: number): (x: number, y: number, z: number) => number {
  const c = cellMm, half = wallMm / 2, r = crossHoleMm / 2;
  const rectX = c, rectY = c * Math.sqrt(3);
  const rowGap = (c * Math.sqrt(3)) / 2;
  const pitch = Math.max(c * 1.5, crossHoleMm * 3);
  const wrap = (v: number, period: number): number => v - period * Math.round(v / period);
  const dirs = [0, 1, 2].map((i) => {
    const t = (i * Math.PI) / 3;
    return { nx: -Math.sin(t), ny: Math.cos(t), level: (i * pitch) / 3 };
  });
  return (x, y, z) => {
    const u = axis === "x" ? y : axis === "y" ? z : x;
    const v = axis === "x" ? z : axis === "y" ? x : y;
    const t = axis === "x" ? x : axis === "y" ? y : z;
    // Nearest cell centre: the hexagonal lattice is two offset rectangular ones.
    const ax = wrap(u, rectX), ay = wrap(v, rectY);
    const bx = wrap(u - rectX / 2, rectX), by = wrap(v - rectY / 2, rectY);
    const useA = ax * ax + ay * ay <= bx * bx + by * by;
    const qx = Math.abs(useA ? ax : bx), qy = Math.abs(useA ? ay : by);
    // Distance to the cell's wall, measured square to it.
    const toWall = c / 2 - Math.max(qx, qx / 2 + (qy * Math.sqrt(3)) / 2);
    let open = toWall - half;
    for (const d of dirs) {
      const across = wrap(u * d.nx + v * d.ny, rowGap);
      const along = wrap(t - d.level, pitch);
      const tunnel = r - Math.hypot(across, along);
      if (tunnel > open) open = tunnel;
    }
    return open;
  };
}

const MAX_LEVELSET_CELLS = 10_000_000;
/**
 * Honeycomb: the level-set grid above which the result is known to come out
 * too heavy (the 200 × 300 mm sample plate: 6.3 million cells, 6.4 million
 * triangles; the machined sample at 2.2 million cells gives 1.2 million).
 */
const MAX_HONEYCOMB_CELLS = 4_500_000;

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
  const honeycomb = lattice?.kind === "honeycomb";
  const crossHole = lattice?.crossHoleMm ?? HONEYCOMB_DEFAULTS.crossHoleMm;
  const dist = lattice && lattice.kind !== "honeycomb" ? latticeDistance(lattice.kind, lattice.cellMm) : null;
  const cells6 = lattice && honeycomb ? honeycombVoid(lattice.cellMm, lattice.wallMm, lattice.axis ?? "z", crossHole) : null;
  const halfWall = lattice ? lattice.wallMm / 2 : 0;
  const shell = settings.shellMm;
  const sdf = (p: { x: number; y: number; z: number }): number => {
    const inside = sample(p.x, p.y, p.z) - shell;
    if (cells6) return Math.min(inside, cells6(p.x, p.y, p.z));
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
  let edge = lattice ? (honeycomb ? Math.min(lattice.wallMm / 2, crossHole / 4) : Math.min(lattice.wallMm / 2, lattice.cellMm / 12)) : Math.max(grid.voxelMm, shell / 3);
  const cells =
    ((bounds.max.x - bounds.min.x) * (bounds.max.y - bounds.min.y) * (bounds.max.z - bounds.min.z)) / edge ** 3;
  if (cells > MAX_HONEYCOMB_CELLS && cells <= MAX_LEVELSET_CELLS && lattice && honeycomb) {
    // Refused BEFORE the surface is built: building it and then refusing the
    // result leaves the page without the memory for its next operation.
    const coarser = Math.ceil(Math.max(lattice.wallMm, edge * Math.cbrt(cells / MAX_HONEYCOMB_CELLS) * 2) * 10 + 1) / 10;
    throw new LightenError(
      `השריג לא נוצר: כוורת עם דופן תא של ${lattice.wallMm} מ״מ בחלק בגודל הזה יוצאת במיליוני משולשים, יותר ממה שהבדיקה, הקינון ותוכנת המכונה מסוגלים לעבד. הגדילו את דופן התא ל-${coarser.toFixed(1)} מ״מ לפחות, או בחרו ריקון בלי שריג.`
    );
  }
  if (cells > MAX_LEVELSET_CELLS && lattice && honeycomb) {
    // A coarser grid would thin the walls below what was asked for, silently.
    const possible = edge * Math.cbrt(cells / MAX_LEVELSET_CELLS) * 2;
    throw new LightenError(
      `השריג לא נוצר: החלק גדול מכדי לחשב דופן תא של ${lattice.wallMm} מ״מ בדיוק הנדרש. הדופן הדקה ביותר שאפשר לחשב לחלק הזה היא ${(Math.ceil(possible * 10) / 10).toFixed(1)} מ״מ.`
    );
  }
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
    if (lattice.kind === "honeycomb") {
      if (lattice.wallMm < HONEYCOMB_DEFAULTS.minWallMm - 1e-9) throw new LightenError(`השריג לא נוצר: דופן תא של ${lattice.wallMm} מ״מ דקה מהמינימום לכוורת (${HONEYCOMB_DEFAULTS.minWallMm} מ״מ).`);
      const hole = lattice.crossHoleMm ?? HONEYCOMB_DEFAULTS.crossHoleMm;
      if (lattice.cellMm - lattice.wallMm < hole + 1) {
        throw new LightenError(`השריג לא נוצר: בתא של ${lattice.cellMm} מ״מ אין מקום לחורי מעבר של ${hole} מ״מ, והאבקה תישאר כלואה. הגדילו את גודל התא ל-${Math.ceil(hole + 1 + lattice.wallMm)} מ״מ לפחות.`);
      }
    }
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
    if (lattice?.kind === "honeycomb") {
      // One connected void, by construction: a pocket the passages do not
      // reach (a cell clipped by the outer wall) is left solid instead of
      // becoming a second place for powder to stay.
      const pieces = cavity.decompose();
      cavity = null;
      let largest = 0;
      const volumes = pieces.map((p) => p.volumeMm3());
      volumes.forEach((v, i) => {
        if (v > volumes[largest]) largest = i;
      });
      let left = 0;
      pieces.forEach((p, i) => {
        if (i === largest) return;
        left += volumes[i];
        p.dispose();
      });
      cavity = pieces[largest];
      if (pieces.length > 1) warningsHe.push(`${pieces.length - 1} תאים קטועים שחורי המעבר אינם מגיעים אליהם נשארו מלאים (${(left / 1000).toFixed(2)} סמ״ק), כדי שלא תיכלא בהם אבקה.`);
    }
    const result = solid.subtract(cavity);
    cavity = null;
    try {
      if (result.status() !== "NoError" || result.isEmpty()) {
        throw new LightenError("הריקון נכשל בחישוב הגאומטרי. נסו ערכים אחרים.");
      }
      const out = result.toMeshData();
      const triangles = out.indices.length / 3;
      const limit = settings.maxResultTriangles ?? MAX_RESULT_TRIANGLES;
      if (triangles > limit) {
        const millions = (v: number): string => (v / 1_000_000).toFixed(1);
        throw new LightenError(
          lattice
            ? `השריג לא נוצר: התוצאה היא ${millions(triangles)} מיליון משולשים, יותר מ-${millions(limit)} מיליון שהבדיקה, הקינון ותוכנת המכונה מסוגלים לעבד. הגדילו את גודל התא (עכשיו ${lattice.cellMm} מ״מ) או את דופן התא, או בחרו ריקון בלי שריג.`
            : `החלק לא רוקן: התוצאה היא ${millions(triangles)} מיליון משולשים, יותר מ-${millions(limit)} מיליון שהבדיקה, הקינון ותוכנת המכונה מסוגלים לעבד. הגדילו את עובי הדופן.`
        );
      }
      if (lattice?.kind === "honeycomb") {
        // The lattice must hang together with the shell: no loose islands.
        const was = shellsOf(mesh), now = shellsOf(out);
        if (now.bodies.length > was.bodies.length) {
          throw new LightenError(`השריג לא נוצר: ${now.bodies.length - was.bodies.length} חלקי שריג נשארו מנותקים מהדופן. הגדילו את עובי דופן התא או הקטינו את חורי המעבר.`);
        }
      }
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

export interface DrainPlan {
  holes: DrainHole[];
  /** What the planner could not do as asked, for the operator. */
  notesHe: string[];
}

interface DrainCandidate {
  side: DrainSide;
  /** Voxel of the cavity the hole starts from. */
  i: number;
  j: number;
  k: number;
  /** Solid voxels between the cavity and open air. */
  wall: number;
  score: number;
}

/**
 * Every sound place to drill one cavity from one side.
 *
 * A hole is sound where the drill meets a flat patch of wall and nothing
 * else: the cavity is as wide as the hole plus a margin (so the drill does
 * not chew into the side walls or a rib), the outer surface is level over
 * the same patch (so the hole is not on an edge, a step or a boss), and the
 * way out is open air with room for the powder to leave. Thin wall and
 * roomy surroundings score best.
 */
function drainCandidates(
  grid: VoxelGrid,
  trapped: Uint8Array,
  cavity: { min: { i: number; j: number; k: number }; max: { i: number; j: number; k: number }; centroid: { x: number; y: number; z: number } },
  side: DrainSide,
  diameterMm: number,
  marginMm: number
): DrainCandidate[] {
  const dir = DRAIN_SIDES.find((d) => d.id === side)?.direction;
  if (!dir) return [];
  const { nx, ny, nz, voxelMm: h, origin, data } = grid;
  const axis = dir.x !== 0 ? 0 : dir.y !== 0 ? 1 : 2;
  const sign = dir.x + dir.y + dir.z;
  const ua = axis === 0 ? 1 : 0;
  const va = axis === 2 ? 1 : 2;
  const dims = [nx, ny, nz];
  const lo = [cavity.min.i, cavity.min.j, cavity.min.k];
  const hi = [cavity.max.i, cavity.max.j, cavity.max.k];
  const nu = hi[ua] - lo[ua] + 1;
  const nv = hi[va] - lo[va] + 1;
  const at = (u: number, v: number, w: number): number => {
    const c = [0, 0, 0];
    c[ua] = u; c[va] = v; c[axis] = w;
    return c[0] + nx * (c[1] + ny * c[2]);
  };
  // Per column: the cavity voxel nearest the requested side, the wall beyond
  // it, and whether the way out is clear.
  const top = new Int32Array(nu * nv).fill(-1);
  const wall = new Int32Array(nu * nv).fill(-1);
  const blocked = new Uint8Array(nu * nv);
  const clearNeed = Math.ceil(diameterMm / h) + 1;
  for (let v = 0; v < nv; v++) {
    for (let u = 0; u < nu; u++) {
      const gu = lo[ua] + u, gv = lo[va] + v;
      let w = sign > 0 ? hi[axis] : lo[axis];
      for (; w >= lo[axis] && w <= hi[axis]; w -= sign) if (trapped[at(gu, gv, w)]) break;
      if (w < lo[axis] || w > hi[axis]) continue;
      const c = u + nu * v;
      top[c] = w;
      let steps = 0;
      let q = w + sign;
      for (; q >= 0 && q < dims[axis]; q += sign) {
        const idx = at(gu, gv, q);
        if (data[idx]) steps++;
        else break;
      }
      // Stopped on another sealed void, or never met any wall: not a place.
      if (steps === 0 || (q >= 0 && q < dims[axis] && trapped[at(gu, gv, q)])) continue;
      wall[c] = steps;
      for (let n = 0; n < clearNeed && q >= 0 && q < dims[axis]; n++, q += sign) {
        if (data[at(gu, gv, q)]) {
          blocked[c] = 1;
          break;
        }
      }
    }
  }
  const radius = Math.max(1, Math.ceil((diameterMm / 2 + marginMm) / h));
  /** How many multiples of the patch radius stay flat around a column. */
  const room = (u: number, v: number): number => {
    const c = u + nu * v;
    const exit = top[c] + sign * wall[c];
    let rings = 0;
    for (let ring = 1; ring <= 3; ring++) {
      const r = radius * ring;
      const inner = radius * (ring - 1);
      for (let dv = -r; dv <= r; dv++) {
        for (let du = -r; du <= r; du++) {
          const d2 = du * du + dv * dv;
          if (d2 > r * r || d2 <= inner * inner - 1) continue;
          const uu = u + du, vv = v + dv;
          if (uu < 0 || vv < 0 || uu >= nu || vv >= nv) return rings;
          const cc = uu + nu * vv;
          if (wall[cc] < 0) return rings;
          if (Math.abs(top[cc] - top[c]) > 2) return rings;
          if (Math.abs(top[cc] + sign * wall[cc] - exit) > 2) return rings;
        }
      }
      rings = ring;
    }
    return rings;
  };
  const out: DrainCandidate[] = [];
  for (let v = 0; v < nv; v++) {
    for (let u = 0; u < nu; u++) {
      const c = u + nu * v;
      if (wall[c] < 0) continue;
      const rings = room(u, v);
      if (rings === 0) continue;
      const pos = [0, 0, 0];
      pos[ua] = lo[ua] + u; pos[va] = lo[va] + v; pos[axis] = top[c];
      const centre = [cavity.centroid.x, cavity.centroid.y, cavity.centroid.z];
      const org = [origin.x, origin.y, origin.z];
      const off = Math.hypot(
        org[ua] + (pos[ua] + 0.5) * h - centre[ua],
        org[va] + (pos[va] + 0.5) * h - centre[va]
      );
      out.push({
        side,
        i: pos[0],
        j: pos[1],
        k: pos[2],
        wall: wall[c],
        score: rings * radius * h - wall[c] * h * 1.5 - off * 0.1 - (blocked[c] ? 1000 : 0),
      });
    }
  }
  return out;
}

/**
 * Plan one drain hole per requested side for every cavity that cannot
 * empty. Down lets powder leave by gravity; a second hole on the opposite
 * side lets air in and gives blasting a through path.
 *
 * A side is only used where a sound place exists on it (see
 * `drainCandidates`), and never through a wall much thicker than the
 * cavity's thinnest: a long bore through a solid region removes material
 * the part was designed to have. When no requested side has a sound place
 * the best one on any side is used instead, and the plan says so.
 *
 * @param minPassageMm 0 plans for sealed cavities only; a positive value
 *   also treats cavities behind a narrower opening as needing a hole.
 */
export function planDrainHolesDetailed(
  grid: VoxelGrid,
  sides: DrainSide[],
  requestedMm: number,
  minPassageMm = 0
): DrainPlan {
  const report = findTrappedCavities(grid, minPassageMm);
  const { voxelMm: h, origin } = grid;
  const holes: DrainHole[] = [];
  const notesHe: string[] = [];
  const minVoxels = minPassageMm > 0 ? Math.max(30, 50 / h ** 3) : 8;
  const label = (id: DrainSide): string => DRAIN_SIDES.find((d) => d.id === id)?.labelHe ?? id;
  const toHole = (c: DrainCandidate, diameterMm: number): DrainHole => {
    const dir = (DRAIN_SIDES.find((d) => d.id === c.side) as (typeof DRAIN_SIDES)[number]).direction;
    const start = { x: origin.x + (c.i + 0.5) * h, y: origin.y + (c.j + 0.5) * h, z: origin.z + (c.k + 0.5) * h };
    return {
      fromMm: { x: start.x - dir.x * diameterMm, y: start.y - dir.y * diameterMm, z: start.z - dir.z * diameterMm },
      direction: dir,
      lengthMm: c.wall * h + diameterMm * 2,
      diameterMm,
      side: c.side,
    };
  };
  for (const cavity of report.cavities) {
    if (cavity.voxelCount < minVoxels) continue;
    // A margin of wall around the hole; a cavity too small for the asked
    // diameter gets a smaller hole rather than one that eats its walls.
    let bySide = new Map<DrainSide, DrainCandidate[]>();
    let holeMm = requestedMm;
    search: for (const d of [requestedMm, 3, 2].filter((v, i) => i === 0 || v < requestedMm)) {
      for (const marginMm of [Math.max(1, h), 0]) {
        bySide = new Map(DRAIN_SIDES.map((s) => [s.id, drainCandidates(grid, report.trappedMask, cavity, s.id, d, marginMm)]));
        if ([...bySide.values()].some((list) => list.length > 0)) {
          holeMm = d;
          break search;
        }
      }
    }
    if (holeMm < requestedMm) notesHe.push(`חלל קטן קיבל חור של ${holeMm} מ״מ במקום ${requestedMm} מ״מ, כי חור גדול יותר היה פוגע בדפנות שלו.`);
    let thinnest = Infinity;
    for (const list of bySide.values()) for (const c of list) thinnest = Math.min(thinnest, c.wall);
    const wallLimit = Math.max(thinnest * 2.5, thinnest + Math.ceil(2 / h));
    const best = (side: DrainSide): DrainCandidate | null => {
      let pick: DrainCandidate | null = null;
      for (const c of bySide.get(side) ?? []) {
        if (c.wall > wallLimit || c.score < -500) continue;
        if (!pick || c.score > pick.score) pick = c;
      }
      return pick;
    };
    let placed = 0;
    const refused: DrainSide[] = [];
    for (const side of sides) {
      const pick = best(side);
      if (pick) {
        holes.push(toHole(pick, holeMm));
        placed++;
      } else refused.push(side);
    }
    if (placed === 0 && sides.length > 0) {
      // Nothing sound on the requested sides: the best place anywhere beats
      // a sealed cavity.
      let pick: DrainCandidate | null = null;
      for (const d of DRAIN_SIDES) {
        const c = best(d.id);
        if (c && (!pick || c.score > pick.score)) pick = c;
      }
      if (pick) {
        holes.push(toHole(pick, holeMm));
        notesHe.push(`בצדדים שנבחרו אין מקום בטוח לחור (הדופן שם עבה, עקומה או קרובה לקצה), ולכן הוצע חור ${label(pick.side)}. אפשר להחליף אותו בחור ידני.`);
      } else {
        notesHe.push("לא נמצא מקום בטוח לחור אוטומטי בחלל הזה. הוסיפו חור ידנית בלחיצה על החלק.");
      }
    } else if (refused.length > 0) {
      notesHe.push(`לא הוצע חור ${refused.map(label).join(" ו")}: אין שם משטח ישר ודק מספיק, וקידוח היה פוגע בחלק.`);
    }
  }
  // The same remark about several cavities is said once, with a count.
  const counts = new Map<string, number>();
  for (const n of notesHe) counts.set(n, (counts.get(n) ?? 0) + 1);
  return { holes, notesHe: [...counts].map(([text, n]) => (n > 1 ? `${text} (${n} חללים)` : text)) };
}

export function planDrainHoles(grid: VoxelGrid, sides: DrainSide[], diameterMm: number, minPassageMm = 0): DrainHole[] {
  return planDrainHolesDetailed(grid, sides, diameterMm, minPassageMm).holes;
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
        `נשארו כ-${remaining < 100 ? `${Math.max(1, Math.round(remaining))} ממ״ק` : `${(remaining / 1000).toFixed(1)} סמ״ק`} של חלל סגור שהחורים לא הגיעו אליו${remaining < 100 ? " (כיסים זעירים בקצה השריג או הדופן)" : ""}. הוסיפו חורים או הגדילו את הקוטר.`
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
