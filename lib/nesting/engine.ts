/**
 * Build nesting: fill HP MJF "cakes" from a pool of parts.
 *
 * The problem is two decisions at once — WHICH parts go into this build and
 * WHERE each one sits — and neither has an exact solution at this size. The
 * engine is a deterministic greedy construction wrapped in a restart search:
 *
 *  1. Order the pool largest first. Rank (mandatory, priority, due date)
 *     decides which parts a build takes, not the order they are laid down:
 *     lower-ranked parts are moved behind the rest only when they keep a
 *     higher-ranked part out.
 *  2. Place each instance at the lowest feasible position over all of its
 *     allowed orientations ("lowest top wins"), on a bit-packed voxel grid.
 *  3. Re-run with perturbed orders while the time budget lasts and keep the
 *     best build.
 *  4. Check real mesh distances; re-place any part the check rejects.
 *  5. Whatever is left becomes the pool of the next build.
 *
 * Two properties make step 2 affordable. Placements only ever ADD material,
 * so a position that was infeasible for a shape stays infeasible: each
 * (shape, orientation) keeps a cursor and never rescans. And an orientation
 * whose best possible top cannot beat the current best is skipped before
 * its mask is even built.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataBounds, meshDataVolume } from "@/lib/geometry/meshData";
import type { MjfMachineProfile } from "@/lib/mjf/profiles";
import type { MjfNestSettings } from "./settings";
import { Container } from "./container";
import { ORIENTATIONS, allowedOrientations, rotateMesh, rotatedExtent } from "./orientations";
import { buildPartMask, type PartMask } from "./partMask";
import type {
  BuildResult,
  NestHooks,
  NestPart,
  NestResult,
  Placement,
  UnplacedPart,
  UnplacedReason,
} from "./types";
import { findSpacingViolations, makeVerifyShape, type VerifyItem, type VerifyShape } from "./verify";

const REASON_HE: Record<UnplacedReason, string> = {
  tooLarge: "גדול מתא ההדפסה בכל כיוון מותר",
  noSpace: "לא נשאר מקום בעוגות שתוכננו",
  density: "הצפיפות המרבית הושגה",
  orientation: "אינו נכנס בכיוון ההדפסה שנבחר",
  filler: "חלק מילוי: לא נפתחת עוגה חדשה בשבילו",
  nextBuild: "נשאר בתור לעוגה הבאה",
};

/** Fill assumed when splitting the time budget between builds, percent. */
const ASSUMED_FILL_PCT = 12;

/** Deterministic PRNG (mulberry32). */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface PreparedPart {
  part: NestPart;
  sizeMm: { x: number; y: number; z: number };
  volumeMm3: number;
  spacingMm: number;
  massive: boolean;
  /** Orientation indices allowed by the mode AND fitting the chamber. */
  orientations: number[];
  /** Why no orientation is available, when `orientations` is empty. */
  blocked: UnplacedReason | null;
}

interface Instance {
  prepared: PreparedPart;
  instance: number;
}

interface Frame {
  h: number;
  nx: number;
  ny: number;
  nz: number;
  pad: number;
  /** World position of usable voxel (0,0,0)'s min corner. */
  originMm: [number, number, number];
  chamberVolumeMm3: number;
  chamberAreaMm2: number;
}

/** Caches shared by every pass of one nesting run. */
class ShapeCache {
  private masks = new Map<string, PartMask>();
  private oriented = new Map<string, MeshData>();
  private verify = new Map<string, VerifyShape>();

  constructor(private settings: MjfNestSettings) {}

  orientedMesh(p: PreparedPart, orientation: number): MeshData {
    const key = `${p.part.id}|${orientation}`;
    let m = this.oriented.get(key);
    if (!m) {
      m = rotateMesh(p.part.mesh, ORIENTATIONS[orientation]);
      this.oriented.set(key, m);
    }
    return m;
  }

  /** `solid` closes the part's concavities whatever the build setting says. */
  mask(p: PreparedPart, orientation: number, extraHalo = 0, solid = false): PartMask {
    const key = `${p.part.id}|${orientation}|${extraHalo}|${solid ? 1 : 0}`;
    let m = this.masks.get(key);
    if (!m) {
      m = buildPartMask(this.orientedMesh(p, orientation), {
        voxelMm: this.settings.voxelMm,
        spacingMm: p.spacingMm,
        extraKeepOutMm: p.massive ? this.settings.massiveSpacingMm : 0,
        fillConcavities: solid || !this.settings.allowNestingInside || p.part.solidEnvelope === true,
        extraHaloVoxels: extraHalo,
        volumeMm3: p.volumeMm3,
      });
      this.masks.set(key, m);
    }
    return m;
  }

  verifyShape(p: PreparedPart, orientation: number): VerifyShape {
    const key = `${p.part.id}|${orientation}`;
    let s = this.verify.get(key);
    if (!s) {
      s = makeVerifyShape(this.orientedMesh(p, orientation), Math.max(1, p.spacingMm / 2));
      this.verify.set(key, s);
    }
    return s;
  }
}

function makeFrame(machine: MjfMachineProfile, settings: MjfNestSettings): Frame {
  const h = settings.voxelMm;
  const v = machine.buildVolumeMm;
  const zMax = settings.maxBuildHeightMm > 0 ? Math.min(settings.maxBuildHeightMm, v.z) : v.z;
  const nx = Math.floor((v.x - settings.marginSideMm * 2) / h + 1e-9);
  const ny = Math.floor((v.y - settings.marginSideMm * 2) / h + 1e-9);
  const nz = Math.floor((zMax - settings.marginBottomMm - settings.marginTopMm) / h + 1e-9);
  const maxSpacing = Math.max(settings.spacingMm, settings.massiveSpacingMm);
  return {
    h,
    nx: Math.max(0, nx),
    ny: Math.max(0, ny),
    nz: Math.max(0, nz),
    pad: Math.ceil(maxSpacing / h) + 5,
    originMm: [settings.marginSideMm, settings.marginSideMm, settings.marginBottomMm],
    chamberVolumeMm3: v.x * v.y * v.z,
    chamberAreaMm2: v.x * v.y,
  };
}

/**
 * Thin a "free" orientation list to `limit` entries, spread evenly over the
 * three choices of vertical axis. Each extra orientation is another full
 * scan of the chamber per shape; most of the 24 differ only by a flip or a
 * quarter turn that a greedy voxel packer rarely exploits.
 */
function sampleOrientations(
  list: number[],
  sizeMm: { x: number; y: number; z: number },
  limit: number
): number[] {
  if (list.length <= limit) return list;
  const groups = new Map<string, number[]>();
  for (const i of list) {
    const e = rotatedExtent(sizeMm, ORIENTATIONS[i]);
    // Same vertical extent AND same footprint = same family.
    const key = `${e.z.toFixed(3)}|${e.x.toFixed(3)}`;
    const g = groups.get(key) ?? [];
    g.push(i);
    groups.set(key, g);
  }
  const out: number[] = [];
  const families = [...groups.values()];
  for (let round = 0; out.length < limit; round++) {
    let added = false;
    for (const f of families) {
      if (round < f.length && out.length < limit) {
        out.push(f[round]);
        added = true;
      }
    }
    if (!added) break;
  }
  return out;
}

function prepareParts(parts: NestPart[], frame: Frame, settings: MjfNestSettings): PreparedPart[] {
  const usable = { x: frame.nx * frame.h, y: frame.ny * frame.h, z: frame.nz * frame.h };
  return parts.map((part) => {
    const b = meshDataBounds(part.mesh);
    const sizeMm = { x: b.max.x - b.min.x, y: b.max.y - b.min.y, z: b.max.z - b.min.z };
    const massive = (part.maxThicknessMm ?? 0) > settings.massiveThicknessMm;
    const fits = (i: number): boolean => {
      const e = rotatedExtent(sizeMm, ORIENTATIONS[i]);
      return e.x <= usable.x + 1e-6 && e.y <= usable.y + 1e-6 && e.z <= usable.z + 1e-6;
    };
    const byMode = allowedOrientations(part.orientation, sizeMm);
    const orientations = sampleOrientations(byMode.filter(fits), sizeMm, settings.orientationSamples);
    let blocked: UnplacedReason | null = null;
    if (orientations.length === 0) {
      blocked = ORIENTATIONS.some((_, i) => fits(i)) ? "orientation" : "tooLarge";
    }
    // Lowest first: the search stops as soon as an orientation cannot beat
    // the best top found, so trying flat orientations first prunes the rest.
    orientations.sort(
      (i, j) => rotatedExtent(sizeMm, ORIENTATIONS[i]).z - rotatedExtent(sizeMm, ORIENTATIONS[j]).z || i - j
    );
    return {
      part,
      sizeMm,
      volumeMm3: part.volumeMm3 ?? meshDataVolume(part.mesh),
      spacingMm: massive ? settings.massiveSpacingMm : settings.spacingMm,
      massive,
      orientations,
      blocked,
    };
  });
}

interface PlacedRecord {
  instance: Instance;
  orientation: number;
  /** Body min corner in usable voxels. */
  ox: number;
  oy: number;
  oz: number;
  mask: PartMask;
}

interface PassResult {
  placed: PlacedRecord[];
  rejectedByDensity: Set<string>;
  fusedVolumeMm3: number;
  topVoxel: number;
  mandatoryPlaced: number;
  /** Placed instances per priority level. */
  byPriority: Map<number, number>;
  value: number;
}

/** One greedy pass over `order` into an empty chamber. */
async function runPass(
  order: Instance[],
  frame: Frame,
  settings: MjfNestSettings,
  cache: ShapeCache,
  hooks: NestHooks,
  preplaced: PlacedRecord[] = [],
  extraHalo = 0
): Promise<PassResult> {
  const bodies = new Container(frame.nx, frame.ny, frame.nz, frame.pad);
  const keepOuts = new Container(frame.nx, frame.ny, frame.nz, frame.pad);
  const cursors = new Map<string, { x: number; y: number; z: number }>();
  const fixedOrientation = new Map<string, number>();
  const exhausted = new Set<string>();
  const rejectedByDensity = new Set<string>();
  const placed: PlacedRecord[] = [];
  let fused = 0;
  let topVoxel = 0;
  let mandatoryPlaced = 0;
  const byPriority = new Map<number, number>();
  let value = 0;
  const maxFused = (settings.maxDensityPct / 100) * frame.chamberVolumeMm3;

  const commit = (rec: PlacedRecord): void => {
    bodies.stamp(rec.mask.body, rec.ox, rec.oy, rec.oz);
    if (rec.mask.keepOut) {
      keepOuts.stamp(rec.mask.keepOut, rec.ox - rec.mask.haloPad, rec.oy - rec.mask.haloPad, rec.oz - rec.mask.haloPad);
    }
    placed.push(rec);
    const p = rec.instance.prepared;
    fused += p.volumeMm3;
    topVoxel = Math.max(topVoxel, rec.oz + rec.mask.bodyDims.nz);
    if (p.part.mandatory) mandatoryPlaced++;
    byPriority.set(p.part.priority, (byPriority.get(p.part.priority) ?? 0) + 1);
    value += p.part.priority * p.volumeMm3;
    if (p.part.sameOrientation) fixedOrientation.set(p.part.id, rec.orientation);
  };
  for (const rec of preplaced) commit(rec);

  const stride = Math.max(1, Math.round(settings.searchStepMm / frame.h));
  let sinceCheckpoint = 0;
  for (let n = 0; n < order.length; n++) {
    if (hooks.shouldStop?.()) break;
    const inst = order[n];
    const p = inst.prepared;
    if (p.orientations.length === 0 || exhausted.has(p.part.id)) continue;
    if (fused + p.volumeMm3 > maxFused + 1e-6) {
      rejectedByDensity.add(p.part.id);
      continue;
    }

    const fixed = fixedOrientation.get(p.part.id);
    const candidates = fixed !== undefined ? [fixed] : p.orientations;
    let best: PlacedRecord | null = null;
    let bestTop = Infinity;
    let anyOpen = false;

    for (const orientation of candidates) {
      const e = rotatedExtent(p.sizeMm, ORIENTATIONS[orientation]);
      const bnz = Math.max(1, Math.ceil(e.z / frame.h - 1e-9));
      // Cheap bound before the mask exists: even sitting on the floor this
      // orientation cannot beat the best top.
      if (bnz >= bestTop) continue;
      const mask = cache.mask(p, orientation, extraHalo);
      const key = `${mask.shapeKey}|${p.spacingMm}|${extraHalo}`;
      const cursor = cursors.get(key) ?? { x: 0, y: 0, z: 0 };
      const { nx: bnx, ny: bny } = mask.bodyDims;
      const maxX = frame.nx - bnx;
      const maxY = frame.ny - bny;
      const maxZ = Math.min(frame.nz - bnz, bestTop - bnz - 1);
      const hp = mask.haloPad;
      let found = false;
      let z = cursor.z, y = cursor.y, x = cursor.x;
      const free = (fx: number, fy: number, fz: number): boolean =>
        !bodies.collides(mask.halo, fx - hp, fy - hp, fz - hp) && !keepOuts.collides(mask.body, fx, fy, fz);
      // Candidates are sampled every `stride` voxels in X and Y (every voxel
      // in Z, where height is the objective); the last column and row are
      // always tried so a part that only just fits is not skipped.
      scan: for (; z <= maxZ; z++, y = 0) {
        for (; y <= maxY; y = y === maxY ? maxY + 1 : Math.min(y + stride, maxY), x = 0) {
          for (; x <= maxX; x = x === maxX ? maxX + 1 : Math.min(x + stride, maxX)) {
            if (free(x, y, z)) {
              found = true;
              break scan;
            }
          }
        }
      }
      if (found) {
        cursors.set(key, { x, y, z });
        // Close the gap the stride left: slide back toward the corner.
        while (y > 0 && free(x, y - 1, z)) y--;
        while (x > 0 && free(x - 1, y, z)) x--;
        anyOpen = true;
        const top = z + bnz;
        if (top < bestTop) {
          bestTop = top;
          best = { instance: inst, orientation, ox: x, oy: y, oz: z, mask };
        }
      } else if (z > frame.nz - bnz) {
        // Scanned to the real end: this shape never fits this build again.
        cursors.set(key, { x: 0, y: 0, z: frame.nz });
      } else {
        // Stopped at the "cannot beat best" bound; resume there next time.
        // (When the bound was already below the cursor nothing was scanned
        // and the cursor's progress within its layer is kept.)
        if (z > cursor.z) cursors.set(key, { x: 0, y: 0, z });
        anyOpen = true;
      }
    }

    if (best) commit(best);
    else if (!anyOpen && fixed === undefined) exhausted.add(p.part.id);

    if (++sinceCheckpoint >= 8) {
      sinceCheckpoint = 0;
      hooks.onProgress?.(n / order.length, `ממקם חלקים (${placed.length})`);
      await hooks.checkpoint?.();
    }
  }
  return { placed, rejectedByDensity, fusedVolumeMm3: fused, topVoxel, mandatoryPlaced, byPriority, value };
}

function better(a: PassResult, b: PassResult | null): boolean {
  if (!b) return true;
  if (a.mandatoryPlaced !== b.mandatoryPlaced) return a.mandatoryPlaced > b.mandatoryPlaced;
  // Higher priorities first: one more urgent part beats any number of
  // ordinary ones, which is what "priority" means to the operator.
  const levels = [...new Set([...a.byPriority.keys(), ...b.byPriority.keys()])].sort((x, y) => y - x);
  for (const level of levels) {
    const ca = a.byPriority.get(level) ?? 0, cb = b.byPriority.get(level) ?? 0;
    if (ca !== cb) return ca > cb;
  }
  const scale = Math.max(a.value, b.value, 1);
  if (Math.abs(a.value - b.value) > scale * 1e-9) return a.value > b.value;
  return a.topVoxel < b.topVoxel;
}

/** Negative when `a` outranks `b`: mandatory, then priority, then due date. */
function compareClass(a: NestPart, b: NestPart): number {
  if (a.mandatory !== b.mandatory) return a.mandatory ? -1 : 1;
  if (a.priority !== b.priority) return b.priority - a.priority;
  const da = a.dueDate ?? "9999", db = b.dueDate ?? "9999";
  return da === db ? 0 : da < db ? -1 : 1;
}

function boxVolume(i: Instance): number {
  const s = i.prepared.sizeMm;
  return s.x * s.y * s.z;
}

/**
 * Placement order for one pass.
 *
 * Rank decides WHICH parts a build takes, not the sequence they are laid
 * down in: placing a class of small urgent parts first carpets the floor and
 * shuts out larger parts that the same chamber holds easily when the large
 * ones go down first. So everything outside `demoted` is placed largest
 * first whatever its rank, and the `demoted` instances follow in rank order
 * as gap fillers. The search decides who has to be demoted.
 */
function buildOrder(instances: Instance[], demoted: ReadonlySet<Instance>, noise: (() => number) | null): Instance[] {
  const key = (i: Instance): number => {
    // Longest dimension matters as much as bulk: a long thin part is the
    // hardest thing to find room for once the chamber has started to fill.
    const s = i.prepared.sizeMm;
    const v = Math.max(s.x, s.y, s.z) * Math.cbrt(s.x * s.y * s.z);
    return noise ? v * Math.exp((noise() * 2 - 1) * 1.2) : v;
  };
  const keyed = instances.map((i, n) => ({ i, n, k: key(i), late: demoted.has(i) }));
  keyed.sort((a, b) => {
    if (a.late !== b.late) return a.late ? 1 : -1;
    if (a.late) {
      const c = compareClass(a.i.prepared.part, b.i.prepared.part);
      if (c !== 0) return c;
    }
    return b.k - a.k || a.n - b.n;
  });
  return keyed.map((k) => k.i);
}

/**
 * Instances to move behind the rest so that higher-ranked parts left out of
 * `result` find room: the lowest-ranked of the still-protected instances,
 * largest first, until about one and a half times the stranded bulk is freed.
 * Empty when nothing placed is outranked by something left out.
 */
function pickDemotions(pool: Instance[], result: PassResult, demoted: ReadonlySet<Instance>): Instance[] {
  const placed = new Set(result.placed.map((r) => r.instance));
  const stranded = pool.filter((i) => !placed.has(i) && i.prepared.orientations.length > 0);
  if (stranded.length === 0) return [];
  let top = stranded[0];
  for (const i of stranded) if (compareClass(i.prepared.part, top.prepared.part) < 0) top = i;
  const lower = pool.filter(
    (i) => !demoted.has(i) && compareClass(top.prepared.part, i.prepared.part) < 0
  );
  if (!lower.some((i) => placed.has(i))) return [];
  const need = 1.5 * stranded
    .filter((i) => compareClass(i.prepared.part, top.prepared.part) === 0)
    .reduce((s, i) => s + boxVolume(i), 0);
  lower.sort((a, b) => compareClass(b.prepared.part, a.prepared.part) || boxVolume(b) - boxVolume(a));
  const out: Instance[] = [];
  let freed = 0;
  for (const i of lower) {
    if (freed >= need) break;
    out.push(i);
    if (placed.has(i)) freed += boxVolume(i);
  }
  return out;
}

function toPlacement(rec: PlacedRecord, frame: Frame): Placement {
  const m = rec.mask;
  const t: [number, number, number] = [
    m.offsetMm.x + frame.originMm[0] + rec.ox * frame.h,
    m.offsetMm.y + frame.originMm[1] + rec.oy * frame.h,
    m.offsetMm.z + frame.originMm[2] + rec.oz * frame.h,
  ];
  const min: [number, number, number] = [
    frame.originMm[0] + rec.ox * frame.h,
    frame.originMm[1] + rec.oy * frame.h,
    frame.originMm[2] + rec.oz * frame.h,
  ];
  return {
    partId: rec.instance.prepared.part.id,
    instance: rec.instance.instance,
    orientationIndex: rec.orientation,
    rotation: ORIENTATIONS[rec.orientation].slice(),
    translationMm: t,
    boundsMm: { min, max: [min[0] + m.extentMm.x, min[1] + m.extentMm.y, min[2] + m.extentMm.z] },
  };
}

/**
 * Find parts that cannot be separated from a neighbour.
 *
 * Nesting inside concavities is what makes a voxel packer dense, and it is
 * also how a pin ends up through a ring. For every pair whose boxes overlap,
 * the smaller part is slid out of the larger one along each of the six axis
 * directions on the collision grid; if every direction is blocked the pair
 * is reported. Only straight pulls are tried — a part that needs a twist to
 * come out is flagged too, which is the safe side of the error.
 */
function findInterlocked(records: PlacedRecord[], frame: Frame): BuildResult["interlocked"] {
  const out: BuildResult["interlocked"] = [];
  if (records.length < 2) return out;
  const scratch = new Container(frame.nx, frame.ny, frame.nz, frame.pad);
  const box = (r: PlacedRecord) => ({
    min: [r.ox, r.oy, r.oz],
    max: [r.ox + r.mask.bodyDims.nx, r.oy + r.mask.bodyDims.ny, r.oz + r.mask.bodyDims.nz],
  });
  const ref = (r: PlacedRecord) => ({ partId: r.instance.prepared.part.id, instance: r.instance.instance });
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  for (let bi = 0; bi < records.length; bi++) {
    const B = records[bi];
    const bb = box(B);
    let stamped = false;
    for (let ai = 0; ai < records.length; ai++) {
      if (ai === bi) continue;
      const A = records[ai];
      // The smaller of a pair is the one that would have to come out.
      if (A.mask.body.count > B.mask.body.count || (A.mask.body.count === B.mask.body.count && ai < bi)) continue;
      const ab = box(A);
      if ([0, 1, 2].some((a) => ab.min[a] >= bb.max[a] || bb.min[a] >= ab.max[a])) continue;
      if (!stamped) {
        scratch.clear();
        scratch.stamp(B.mask.body, B.ox, B.oy, B.oz);
        stamped = true;
      }
      const free = dirs.some((d) => {
        // Steps until A's box has cleared B's box in this direction.
        let steps = 0;
        for (let a = 0; a < 3; a++) {
          if (d[a] > 0) steps = Math.max(steps, bb.max[a] - ab.min[a]);
          if (d[a] < 0) steps = Math.max(steps, ab.max[a] - bb.min[a]);
        }
        for (let s = 1; s <= steps; s++) {
          const x = A.ox + d[0] * s, y = A.oy + d[1] * s, z = A.oz + d[2] * s;
          // Sliding off the grid means the part is already clear of B.
          if (x < -frame.pad || y < -frame.pad || z < -frame.pad) return true;
          if (x + A.mask.bodyDims.nx > frame.nx + frame.pad || y + A.mask.bodyDims.ny > frame.ny + frame.pad || z + A.mask.bodyDims.nz > frame.nz + frame.pad) return true;
          if (scratch.collides(A.mask.body, x, y, z)) return false;
        }
        return true;
      });
      if (!free) out.push({ part: ref(A), heldBy: ref(B) });
    }
  }
  return out;
}

function toBuild(
  index: number,
  records: PlacedRecord[],
  frame: Frame,
  machine: MjfMachineProfile,
  settings: MjfNestSettings,
  cache: ShapeCache,
  /** The exact spacing check is the expensive part; previews skip it. */
  verify = true
): BuildResult {
  const placements = records.map((r) => toPlacement(r, frame));
  const layers = new Float32Array(frame.nz);
  let fused = 0;
  let top = 0;
  for (const r of records) {
    fused += r.instance.prepared.volumeMm3;
    top = Math.max(top, r.oz + r.mask.bodyDims.nz);
    for (let k = 0; k < r.mask.layerVoxels.length; k++) {
      layers[r.oz + k] += r.mask.layerVoxels[k] * frame.h * frame.h;
    }
  }
  const heightMm = records.length ? settings.marginBottomMm + top * frame.h : 0;
  const items: VerifyItem[] = records.map((r, i) => ({
    placement: placements[i],
    shape: cache.verifyShape(r.instance.prepared, r.orientation),
    spacingMm: r.instance.prepared.spacingMm,
  }));
  void machine;
  return {
    index,
    placements,
    fusedVolumeMm3: fused,
    densityPct: (fused / frame.chamberVolumeMm3) * 100,
    densityOfUsedHeightPct: heightMm > 0 ? (fused / (frame.chamberAreaMm2 * heightMm)) * 100 : 0,
    heightMm,
    layerAreaMm2: layers.slice(0, Math.max(1, top)),
    layerStepMm: frame.h,
    closedBy: null,
    spacingViolations: verify ? findSpacingViolations(items) : [],
    interlocked: findInterlocked(records, frame),
  };
}

export interface NestOptions {
  /** Cap on restart passes per build (tests use this for determinism). */
  maxIterations?: number;
  /** Cap on the number of builds planned in one run. */
  maxBuilds?: number;
}

/** Plan as many builds as the pool needs. */
export async function nestBuilds(
  parts: NestPart[],
  machine: MjfMachineProfile,
  settings: MjfNestSettings,
  hooks: NestHooks = {},
  options: NestOptions = {}
): Promise<NestResult> {
  const now = hooks.now ?? (() => Date.now());
  const started = now();
  const frame = makeFrame(machine, settings);
  const cache = new ShapeCache(settings);
  const prepared = prepareParts(parts, frame, settings);
  const maxBuilds = options.maxBuilds ?? 20;

  let pool: Instance[] = [];
  let requested = 0;
  const unplaced = new Map<string, { count: number; reason: UnplacedReason }>();
  for (const p of prepared) {
    const quantity = Math.max(0, Math.floor(p.part.quantity));
    requested += quantity;
    if (p.blocked) {
      if (quantity > 0) unplaced.set(p.part.id, { count: quantity, reason: p.blocked });
      continue;
    }
    for (let q = 0; q < quantity; q++) pool.push({ prepared: p, instance: q });
  }

  const totalVolume = pool.reduce((s, i) => s + i.prepared.volumeMm3, 0);
  // The time budget is for the WHOLE run, so it has to be split by a
  // realistic build count. With no density cap "volume / chamber" says one
  // build for almost any pool; real builds of mixed parts fill to roughly an
  // eighth of the chamber, and that is what the split assumes.
  const fillPct = Math.min(settings.maxDensityPct, ASSUMED_FILL_PCT);
  const expectedBuilds = Math.max(1, Math.ceil(totalVolume / ((fillPct / 100) * frame.chamberVolumeMm3 || 1)));
  const perBuildVolume = (fillPct / 100) * frame.chamberVolumeMm3 || 1;

  const builds: BuildResult[] = [];
  let fillersLeft = false;
  let iterations = 0;
  const snapshot = (): NestResult => ({
    builds: builds.slice(),
    unplaced: [],
    requested,
    placed: builds.reduce((s, b) => s + b.placements.length, 0),
    iterations,
    elapsedMs: now() - started,
  });
  const densityRejected = new Set<string>();

  while (pool.length > 0 && builds.length < maxBuilds && frame.nx > 0 && frame.ny > 0 && frame.nz > 0) {
    if (hooks.shouldStop?.() && builds.length > 0) break;
    // Filler parts ride along when there is room; they never justify a
    // build of their own.
    if (builds.length > 0 && pool.every((i) => i.prepared.part.priority <= 1 && !i.prepared.part.mandatory)) {
      fillersLeft = true;
      break;
    }
    const buildStart = now();
    // Whatever is left of the budget, split over the builds still expected:
    // time a quick build did not use goes to the ones after it.
    const poolVolume = pool.reduce((s, i) => s + i.prepared.volumeMm3, 0);
    const buildsLeft = Math.max(1, Math.min(Math.ceil(poolVolume / perBuildVolume), maxBuilds - builds.length));
    const budgetPerBuildMs = Math.max(0, settings.timeBudgetSec * 1000 - (buildStart - started)) / buildsLeft;
    const rng = makeRng(settings.seed + builds.length * 7919);
    let best = null as PassResult | null;
    let bestDemoted: ReadonlySet<Instance> = new Set();
    let pass = 0;
    let stale = 0;
    const labelled: NestHooks = {
      ...hooks,
      onProgress: (f, label) =>
        hooks.onProgress?.(
          Math.min(0.99, (builds.length + f) / Math.max(expectedBuilds, builds.length + 1)),
          `עוגה ${builds.length + 1}, מעבר ${pass + 1}: ${label}`
        ),
    };
    const tried = new Set<string>();
    const attempt = async (
      demoted: ReadonlySet<Instance>,
      noise: (() => number) | null,
      stepMm = settings.searchStepMm
    ): Promise<PassResult | null> => {
      const order = buildOrder(pool, demoted, noise);
      // Copies of one part are interchangeable, so two orders with the same
      // sequence of part ids build the same chamber. Do not pay for it twice.
      let h = Math.round(stepMm * 16) | 0;
      let prev = "";
      for (const i of order) {
        if (i.prepared.part.id === prev) continue;
        prev = i.prepared.part.id;
        for (let c = 0; c < prev.length; c++) h = (Math.imul(h, 31) + prev.charCodeAt(c)) | 0;
        h = Math.imul(h ^ 0x9e3779b9, 0x85ebca6b);
      }
      let runs = 0;
      prev = "";
      for (const i of order) if (i.prepared.part.id !== prev) { prev = i.prepared.part.id; runs++; }
      const signature = `${h}|${runs}`;
      if (tried.has(signature)) {
        stale++;
        return null;
      }
      tried.add(signature);
      const result = await runPass(order, frame, { ...settings, searchStepMm: stepMm }, cache, labelled);
      if (better(result, best)) {
        stale = 0;
        best = result;
        bestDemoted = demoted;
        if (hooks.onSnapshot) {
          const preview = toBuild(builds.length, result.placed, frame, machine, settings, cache, false);
          hooks.onSnapshot({ ...snapshot(), builds: [...builds, preview] });
        }
      } else stale++;
      return result;
    };

    // Selection. Start with everything placed largest first; while a part is
    // left out that outranks one that got in, push the lowest-ranked parts
    // behind the rest and try again. Strict rank order (what a naive
    // "priority first" packer does) is always tried too, so the choice is
    // never worse than that.
    {
      const all = new Set(pool);
      let demoted = new Set<Instance>();
      let result = (await attempt(demoted, null)) as PassResult;
      for (let round = 0; round < 12 && result.placed.length < pool.length; round++) {
        if (hooks.shouldStop?.()) break;
        const more = pickDemotions(pool, result, demoted);
        if (more.length === 0) break;
        demoted = new Set([...demoted, ...more]);
        if (demoted.size === all.size) break;
        // An order that packs the same chamber as an earlier one is skipped;
        // keep demoting from the last real result.
        result = (await attempt(demoted, null)) ?? result;
      }
      if (result.placed.length < pool.length && !hooks.shouldStop?.()) await attempt(all, null);
      iterations++;
      pass++;
    }
    for (;;) {
      if (hooks.shouldStop?.()) break;
      if (options.maxIterations !== undefined && pass >= options.maxIterations) break;
      if (now() - buildStart >= budgetPerBuildMs) break;
      // A search that has stopped finding anything is not worth the budget.
      if (stale >= 25) break;
      // Everything that was waiting is in: the job is done. Further passes
      // could only shave the height, and the operator is waiting.
      if (best && best.placed.length === pool.length) break;
      // Vary what actually changes the result: the sampling step as well as
      // the order.
      const stepMm = settings.searchStepMm * [1, 2, 0.67, 1.5][pass % 4];
      await attempt(bestDemoted, rng, Math.max(frame.h, stepMm));
      iterations++;
      pass++;
    }

    // Last call for what was left out: the search samples positions on a
    // coarse step to stay fast, so a gap a part fits exactly can be missed.
    // One fine-step pass over the leftovers, in rank order, on top of the
    // chosen build.
    if (best && best.placed.length < pool.length && !hooks.shouldStop?.()) {
      const taken = new Set(best.placed.map((r) => r.instance));
      // Only for parts that outrank something already in: a fine scan of a
      // full chamber is slow, and ordinary leftovers simply open the next build.
      let lowest: NestPart | null = null;
      for (const r of best.placed) {
        const part = r.instance.prepared.part;
        if (!lowest || compareClass(lowest, part) < 0) lowest = part;
      }
      const low = lowest;
      const leftover = buildOrder(
        pool.filter((i) => !taken.has(i) && (i.prepared.part.mandatory || (low !== null && compareClass(i.prepared.part, low) < 0))),
        new Set(pool),
        null
      );
      const fill = await runPass(leftover, frame, { ...settings, searchStepMm: frame.h }, cache, {}, best.placed);
      if (leftover.length > 0 && fill.placed.length > best.placed.length) {
        fill.rejectedByDensity = new Set([...best.rejectedByDensity, ...fill.rejectedByDensity]);
        best = fill;
      }
    }
    if (!best || best.placed.length === 0) break;
    for (const id of best.rejectedByDensity) densityRejected.add(id);

    // Exact check; anything too close is re-placed with a wider halo. Of a
    // pair that is too close the lower-ranked part is the one that moves, so
    // a repair never costs a mandatory part its place to a filler.
    const keyOf = (r: PlacedRecord): string => `${r.instance.prepared.part.id}#${r.instance.instance}`;
    let records = best.placed;
    const victims = (list: BuildResult["spacingViolations"]): Set<string> => {
      const byKey = new Map(records.map((r) => [keyOf(r), r]));
      const out = new Set<string>();
      for (const v of list) {
        const ka = `${v.a.partId}#${v.a.instance}`, kb = `${v.b.partId}#${v.b.instance}`;
        if (out.has(ka) || out.has(kb)) continue;
        const ra = byKey.get(ka), rb = byKey.get(kb);
        if (!ra || !rb) continue;
        const c = compareClass(ra.instance.prepared.part, rb.instance.prepared.part);
        // Same rank: move the smaller one, it is the easier to find room for.
        out.add(c < 0 ? kb : c > 0 ? ka : boxVolume(ra.instance) < boxVolume(rb.instance) ? ka : kb);
      }
      return out;
    };
    let build = toBuild(builds.length, records, frame, machine, settings, cache);
    for (let round = 0; round < 2 && build.spacingViolations.length > 0; round++) {
      const evict = victims(build.spacingViolations);
      const keep = records.filter((r) => !evict.has(keyOf(r)));
      const redo = buildOrder(records.filter((r) => evict.has(keyOf(r))).map((r) => r.instance), new Set(pool), null);
      const retry = await runPass(redo, frame, { ...settings, maxDensityPct: 100 }, cache, {}, keep, 2 + round * 2);
      records = retry.placed;
      build = toBuild(builds.length, records, frame, machine, settings, cache);
    }
    if (build.spacingViolations.length > 0) {
      // Still too close after two attempts: drop the offenders from this
      // build rather than export a build that breaks its own rule.
      const evict = victims(build.spacingViolations);
      records = records.filter((r) => !evict.has(keyOf(r)));
      build = toBuild(builds.length, records, frame, machine, settings, cache);
    }

    // A part locked inside another (a pin through a ring, a ball in a
    // cage-like housing) is taken out and placed again with its holder
    // treated as solid. If there is no other room it waits for the next
    // build: two scrapped customer parts cost more than a little density.
    if (build.interlocked.length > 0) {
      const held = new Set(build.interlocked.map((p) => `${p.part.partId}#${p.part.instance}`));
      const holders = new Set(build.interlocked.map((p) => `${p.heldBy.partId}#${p.heldBy.instance}`));
      const original = new Map(records.map((r) => [keyOf(r), r]));
      const preplaced = records
        .filter((r) => !held.has(keyOf(r)))
        .map((r) => (holders.has(keyOf(r)) ? { ...r, mask: cache.mask(r.instance.prepared, r.orientation, 0, true) } : r));
      const redo = records.filter((r) => held.has(keyOf(r))).map((r) => r.instance);
      const retry = await runPass(redo, frame, { ...settings, maxDensityPct: 100 }, cache, {}, preplaced);
      // Holders go back to their real masks for the report and the export.
      records = retry.placed.map((r) => (holders.has(keyOf(r)) ? (original.get(keyOf(r)) as PlacedRecord) : r));
      build = toBuild(builds.length, records, frame, machine, settings, cache);
    }

    // A repair that took parts out leaves room behind. Offer it to whatever
    // is waiting, in rank order, with the wider halo that makes a second
    // spacing failure unlikely; anything the exact check still rejects goes.
    if (records.length < best.placed.length && !hooks.shouldStop?.()) {
      const inBuild = new Set(records.map((r) => r.instance));
      const waiting = buildOrder(pool.filter((i) => !inBuild.has(i)), new Set(pool), null);
      const refill = await runPass(waiting, frame, settings, cache, {}, records, 2);
      if (refill.placed.length > records.length) {
        const before = records;
        records = refill.placed;
        build = toBuild(builds.length, records, frame, machine, settings, cache);
        if (build.spacingViolations.length > 0 || build.interlocked.length > 0) {
          const old = new Set(before.map(keyOf));
          const bad = new Set<string>();
          for (const v of build.spacingViolations) for (const k of [`${v.a.partId}#${v.a.instance}`, `${v.b.partId}#${v.b.instance}`]) if (!old.has(k)) bad.add(k);
          for (const v of build.interlocked) for (const k of [`${v.part.partId}#${v.part.instance}`, `${v.heldBy.partId}#${v.heldBy.instance}`]) if (!old.has(k)) bad.add(k);
          records = records.filter((r) => !bad.has(keyOf(r)));
          build = toBuild(builds.length, records, frame, machine, settings, cache);
        }
      }
    }

    const placedKeys = new Set(records.map((r) => `${r.instance.prepared.part.id}#${r.instance.instance}`));
    pool = pool.filter((i) => !placedKeys.has(`${i.prepared.part.id}#${i.instance}`));
    // Say WHY this build did not take everything: an operator who sees a
    // second build needs to know whether a setting or the chamber caused it.
    // With no cap set, "more volume than the chamber holds" is a lack of
    // room, not a setting.
    if (pool.length > 0) {
      build.closedBy = settings.maxDensityPct < 100 && best.rejectedByDensity.size > 0 ? "density" : "space";
    }
    builds.push(build);
    hooks.onSnapshot?.(snapshot());
    await hooks.checkpoint?.();
  }

  for (const inst of pool) {
    const id = inst.prepared.part.id;
    const entry = unplaced.get(id);
    if (entry) entry.count++;
    else {
      // A part left over once every build is closed either never fitted an
      // empty chamber's density cap or simply ran out of planned builds.
      // What is left when the run stops is one of: filler that did not earn
      // a build, parts waiting for a build that was not asked for, parts a
      // density cap kept out, or parts that found no room.
      const part = inst.prepared.part;
      const reason: UnplacedReason =
        fillersLeft && part.priority <= 1 && !part.mandatory
          ? "filler"
          : builds.length >= maxBuilds && builds.length > 0
            ? "nextBuild"
            : densityRejected.has(id)
              ? "density"
              : "noSpace";
      unplaced.set(id, { count: 1, reason });
    }
  }
  const unplacedList: UnplacedPart[] = [...unplaced.entries()].map(([partId, u]) => ({
    partId,
    count: u.count,
    reason: u.reason,
    reasonHe: REASON_HE[u.reason],
  }));

  hooks.onProgress?.(1, "הקינון הסתיים");
  return {
    builds,
    unplaced: unplacedList,
    requested,
    placed: builds.reduce((s, b) => s + b.placements.length, 0),
    iterations,
    elapsedMs: now() - started,
  };
}

export interface BuildEdit {
  build: BuildResult;
  /** Parts taken out of the build, back to the queue. */
  removed: { partId: string; instance: number }[];
}

/**
 * Change one finished build without planning it again.
 *
 *  - `remove`: take these parts out and leave everything else where it is.
 *  - `rearrange`: lift every part that is locked into a neighbour and place
 *    it again with ALL the other parts treated as solid blocks, so it cannot
 *    slip into anyone's cavity this time. A part that finds no such place
 *    is taken out.
 */
export async function editBuild(
  parts: NestPart[],
  machine: MjfMachineProfile,
  settings: MjfNestSettings,
  build: BuildResult,
  edit: { mode: "remove"; remove: { partId: string; instance: number }[] } | { mode: "rearrange" },
  hooks: NestHooks = {}
): Promise<BuildEdit> {
  const frame = makeFrame(machine, settings);
  const cache = new ShapeCache(settings);
  const prepared = new Map(prepareParts(parts, frame, settings).map((p) => [p.part.id, p]));
  const keyOf = (r: { partId: string; instance: number }): string => `${r.partId}#${r.instance}`;
  const recKey = (r: PlacedRecord): string => `${r.instance.prepared.part.id}#${r.instance.instance}`;
  const records: PlacedRecord[] = [];
  for (const pl of build.placements) {
    const p = prepared.get(pl.partId);
    if (!p) continue;
    records.push({
      instance: { prepared: p, instance: pl.instance },
      orientation: pl.orientationIndex,
      ox: Math.round((pl.boundsMm.min[0] - frame.originMm[0]) / frame.h),
      oy: Math.round((pl.boundsMm.min[1] - frame.originMm[1]) / frame.h),
      oz: Math.round((pl.boundsMm.min[2] - frame.originMm[2]) / frame.h),
      mask: cache.mask(p, pl.orientationIndex),
    });
  }
  const finish = (kept: PlacedRecord[]): BuildEdit => {
    const keptKeys = new Set(kept.map(recKey));
    const next = toBuild(build.index, kept, frame, machine, settings, cache);
    next.closedBy = build.closedBy ?? (kept.length < records.length ? "space" : null);
    return {
      build: next,
      removed: records.filter((r) => !keptKeys.has(recKey(r))).map((r) => ({ partId: r.instance.prepared.part.id, instance: r.instance.instance })),
    };
  };

  if (edit.mode === "remove") {
    const drop = new Set(edit.remove.map(keyOf));
    return finish(records.filter((r) => !drop.has(recKey(r))));
  }

  let current = records;
  let result = finish(current);
  for (let round = 0; round < 3 && result.build.interlocked.length > 0; round++) {
    if (hooks.shouldStop?.()) break;
    hooks.onProgress?.(0.2 + round * 0.25, "מסדר מחדש את החלקים הלכודים");
    const held = new Set(result.build.interlocked.map((p) => keyOf(p.part)));
    const original = new Map(current.map((r) => [recKey(r), r]));
    const solid = current
      .filter((r) => !held.has(recKey(r)))
      .map((r) => ({ ...r, mask: cache.mask(r.instance.prepared, r.orientation, 0, true) }));
    const redo = buildOrder(current.filter((r) => held.has(recKey(r))).map((r) => r.instance), new Set(), null);
    // A fine step: these few parts are worth a thorough look for room.
    const retry = await runPass(redo, frame, { ...settings, maxDensityPct: 100, searchStepMm: frame.h }, cache, {}, solid);
    // The parts that stayed go back to their real masks; the moved ones keep
    // their new places.
    current = retry.placed.map((r) => (held.has(recKey(r)) ? r : (original.get(recKey(r)) ?? r)));
    result = finish(current);
  }
  return result;
}

