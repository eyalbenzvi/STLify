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
import { DEFAULT_NEST_SETTINGS, wallMargins, type MjfNestSettings, type NestZone } from "./settings";
import { Container } from "./container";
import { RX45, RY45, RZ45, axisPermutations, isQualityLean, meshExtent, minBoxOrientation, multiply3, sameMatrix } from "./extraOrientations";
import { ORIENTATIONS, allowedOrientations, rotateMesh, rotatedExtent } from "./orientations";
import { buildPartMask, type PartMask, type RowMask } from "./partMask";
import type {
  BuildResult,
  HeatMetrics,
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
  zone: "לא נכנס: המקום היחיד שמתאים לו נמצא באזור אסור",
  heat: "החלק לבדו חורג ממגבלת השטח המותך לשכבה",
  kit: "הערכה אינה נכנסת לתא כגוש אחד",
};

/**
 * Settings as the engine uses them: every field present. Records written
 * before a setting existed (stored results, old debug files) lack it.
 */
function completeSettings(settings: MjfNestSettings): MjfNestSettings {
  return { ...DEFAULT_NEST_SETTINGS, ...settings, zones: settings.zones ?? [] };
}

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
  /**
   * The part's orientation table: the 24 axis-aligned rotations, followed by
   * this part's own extra ones (F-10). Indices everywhere refer to it.
   */
  matrices: number[][];
  /** Bounding-box size per entry of `matrices`, mm. */
  extents: { x: number; y: number; z: number }[];
  /** Orientation indices allowed by the mode AND fitting the chamber. */
  orientations: number[];
  /** Entries of `matrices` that are the quality lean of a flat part. */
  tiltIndices: Set<number>;
  /** Why no orientation is available, when `orientations` is empty. */
  blocked: UnplacedReason | null;
  /** A more specific explanation than the reason's stock text. */
  blockedHe?: string;
  /** Extra halo that leaves room for the export scale (F-11a), mm. */
  reserveMm: number;
}

/** Index of `rotation` in the part's table, adding it when it is new. */
function orientationIndexFor(p: PreparedPart, rotation: number[]): number {
  for (let i = 0; i < p.matrices.length; i++) if (sameMatrix(p.matrices[i], rotation)) return i;
  p.matrices.push(rotation.slice());
  p.extents.push(meshExtent(p.part.mesh, rotation));
  return p.matrices.length - 1;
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
  /** Forbidden and reserved boxes in usable voxels: [x0, y0, z0, x1, y1, z1), with their zone. */
  zoneBoxes: { zone: NestZone; box: [number, number, number, number, number, number] }[];
}

export type NestFrame = Frame;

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
      m = rotateMesh(p.part.mesh, p.matrices[orientation]);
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
        spacingMm: p.spacingMm + p.reserveMm,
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

/** Largest growth factor of the export scale above 1 (0 when none). */
function scaleGrowth(settings: MjfNestSettings): number {
  const s = settings.exportScale;
  return s ? Math.max(0, s[0] - 1, s[1] - 1, s[2] - 1) : 0;
}

function makeFrame(machine: MjfMachineProfile, settings: MjfNestSettings): Frame {
  const h = settings.voxelMm;
  const v = machine.buildVolumeMm;
  const zMax = settings.maxBuildHeightMm > 0 ? Math.min(settings.maxBuildHeightMm, v.z) : v.z;
  const [mx0, mx1, my0, my1] = wallMargins(settings);
  const nx = Math.floor((v.x - mx0 - mx1) / h + 1e-9);
  const ny = Math.floor((v.y - my0 - my1) / h + 1e-9);
  const nz = Math.floor((zMax - settings.marginBottomMm - settings.marginTopMm) / h + 1e-9);
  const maxSpacing = Math.max(settings.spacingMm, settings.massiveSpacingMm);
  const originMm: [number, number, number] = [mx0, my0, settings.marginBottomMm];
  // A zone covers every voxel it touches: rounded outward.
  const zoneBoxes = (settings.zones ?? []).map((zone) => {
    const box = [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number];
    for (let a = 0; a < 3; a++) {
      box[a] = Math.floor((zone.minMm[a] - originMm[a]) / h + 1e-9);
      box[a + 3] = Math.ceil((zone.minMm[a] + zone.sizeMm[a] - originMm[a]) / h - 1e-9);
    }
    return { zone, box };
  });
  return {
    h,
    nx: Math.max(0, nx),
    ny: Math.max(0, ny),
    nz: Math.max(0, nz),
    // Room for the widest halo: the spacing, the repair passes' extra voxels
    // and, when an export scale is set, the reserve that covers the growth.
    pad: Math.ceil(maxSpacing / h) + 5 + Math.ceil((scaleGrowth(settings) * 1200) / h),
    originMm,
    chamberVolumeMm3: v.x * v.y * v.z,
    chamberAreaMm2: v.x * v.y,
    zoneBoxes,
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

/**
 * The extra, off-axis candidates of a part (F-10): 45° about the vertical on
 * top of each allowed "which way is up", and — for freely orientable parts —
 * the smallest bounding box with each of its axes vertical.
 */
function extraMatrices(part: NestPart, byMode: number[]): number[][] {
  const out: number[][] = [];
  const add = (m: number[]): void => {
    if (!out.some((o) => sameMatrix(o, m)) && !ORIENTATIONS.some((o) => sameMatrix(o, m))) out.push(m);
  };
  const seenUp = new Set<string>();
  for (const i of byMode) {
    const m = ORIENTATIONS[i];
    // Which part axis is vertical, and which way: the third row.
    const up = `${m[6]},${m[7]},${m[8]}`;
    if (seenUp.has(up)) continue;
    seenUp.add(up);
    add(multiply3(RZ45, m));
  }
  if (part.orientation === "free") {
    // Free parts may also lean: 45° about a horizontal axis uses the
    // chamber's height for a part that is too long for its floor.
    for (const m of [ORIENTATIONS[0], ORIENTATIONS[1]]) {
      add(multiply3(RX45, m));
      add(multiply3(RY45, m));
    }
    const box = minBoxOrientation(part.mesh);
    if (box) for (const m of axisPermutations(box)) add(m);
  }
  return out;
}

function prepareParts(parts: NestPart[], frame: Frame, settings: MjfNestSettings): PreparedPart[] {
  const usable = { x: frame.nx * frame.h, y: frame.ny * frame.h, z: frame.nz * frame.h };
  const growth = scaleGrowth(settings);
  let largest = 0;
  if (growth > 0) {
    for (const part of parts) {
      const b = meshDataBounds(part.mesh);
      largest = Math.max(largest, Math.hypot(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z));
    }
  }
  return parts.map((part) => {
    const b = meshDataBounds(part.mesh);
    const sizeMm = { x: b.max.x - b.min.x, y: b.max.y - b.min.y, z: b.max.z - b.min.z };
    const massive = (part.maxThicknessMm ?? 0) > settings.massiveThicknessMm;
    const matrices = ORIENTATIONS.slice();
    const extents = ORIENTATIONS.map((m) => rotatedExtent(sizeMm, m));
    const fits = (i: number): boolean => {
      const e = extents[i];
      return e.x <= usable.x + 1e-6 && e.y <= usable.y + 1e-6 && e.z <= usable.z + 1e-6;
    };
    const byMode = allowedOrientations(part.orientation, sizeMm);
    let orientations = sampleOrientations(byMode.filter(fits), sizeMm, settings.orientationSamples);
    let blocked: UnplacedReason | null = null;
    let blockedHe: string | undefined;

    // Quality orientation, for a part the operator gave no instruction for.
    // The machine is least accurate along Z, so long dimensions belong in
    // the XY plane; and a large face lying exactly in the layer plane shows
    // the layers, so a flat part leans a little. The lean is about the
    // part's LONG horizontal axis: that axis stays exactly in XY, and the
    // build height grows by the short side's share only.
    const tiltIndices = new Set<number>();
    if (settings.autoOrientation === "quality" && part.orientation === "free" && !part.keepOrientation) {
      const sorted = [sizeMm.x, sizeMm.y, sizeMm.z].sort((p, q) => p - q);
      const flat = sorted[1] > 0 && sorted[0] / sorted[1] <= settings.flatRatio;
      const lying = allowedOrientations("flat", sizeMm);
      let chosen: number[] = [];
      if (flat && settings.tiltDeg > 0) {
        const a = (settings.tiltDeg * Math.PI) / 180;
        const c = Math.cos(a), sn = Math.sin(a);
        const seen = new Set<string>();
        for (const i of lying) {
          const e = extents[i];
          for (const sign of [1, -1]) {
            const k = sn * sign;
            const lean = e.x >= e.y ? [1, 0, 0, 0, c, -k, 0, k, c] : [c, 0, k, 0, 1, 0, -k, 0, c];
            const m = multiply3(lean, ORIENTATIONS[i]);
            const key = m.map((v) => v.toFixed(4)).join(",");
            if (seen.has(key)) continue;
            seen.add(key);
            const ext = meshExtent(part.mesh, m);
            if (ext.x > usable.x + 1e-6 || ext.y > usable.y + 1e-6 || ext.z > usable.z + 1e-6) continue;
            matrices.push(m);
            extents.push(ext);
            tiltIndices.add(matrices.length - 1);
            chosen.push(matrices.length - 1);
          }
        }
        // Both long-axis directions and both lean signs before a second flip.
        chosen = chosen.slice(0, Math.max(4, settings.orientationSamples));
      }
      // A flat part too large to lean lies flat; anything else keeps its
      // longest dimension out of Z where the chamber allows it.
      if (chosen.length === 0 && flat) chosen = sampleOrientations(lying.filter(fits), sizeMm, settings.orientationSamples);
      if (chosen.length === 0) {
        const tol = sorted[2] * 0.01 + 1e-6;
        const cubic = sorted[2] - sorted[1] <= tol;
        if (!cubic) chosen = sampleOrientations(byMode.filter((i) => fits(i) && extents[i].z < sorted[2] - tol), sizeMm, settings.orientationSamples);
      }
      if (chosen.length > 0) orientations = chosen;
    }

    // Off-axis candidates, only where they are worth their stair-stepping.
    const dims = [sizeMm.x, sizeMm.y, sizeMm.z].sort((p, q) => p - q);
    const slender = dims[1] > 0 && dims[2] / dims[1] >= settings.slenderRatio;
    const wanted = orientations.length === 0 || (settings.diagonalMode === "slender" && slender);
    const offAxisAllowed = part.orientation !== "locked" && !part.keepOrientation;
    if (wanted && settings.diagonalMode !== "never") {
      const extra = extraMatrices(part, part.orientation === "locked" ? [0] : byMode);
      const fitting: number[] = [];
      const seen = new Set<string>();
      for (const m of extra) {
        const e = meshExtent(part.mesh, m);
        if (e.x > usable.x + 1e-6 || e.y > usable.y + 1e-6 || e.z > usable.z + 1e-6) continue;
        // Two candidates with the same box are the same candidate to a packer.
        const box = `${e.x.toFixed(1)}|${e.y.toFixed(1)}|${e.z.toFixed(1)}`;
        if (seen.has(box)) continue;
        seen.add(box);
        if (offAxisAllowed) {
          matrices.push(m);
          extents.push(e);
          fitting.push(matrices.length - 1);
        } else if (orientations.length === 0) {
          const longest = Math.max(...byMode.map((i) => Math.max(extents[i].x, extents[i].y)));
          blockedHe = `לא נכנס בכיוון הנעול (אורך ${Math.round(longest)} מ״מ, התא ${Math.round(Math.max(usable.x, usable.y))}). באלכסון הוא היה נכנס.`;
        }
      }
      orientations = [...orientations, ...fitting];
    }
    if (orientations.length === 0) {
      blocked = blockedHe || ORIENTATIONS.some((_, i) => fits(i)) ? "orientation" : "tooLarge";
    }
    // Lowest first: the search stops as soon as an orientation cannot beat
    // the best top found, so trying flat orientations first prunes the rest.
    // Axis-aligned before off-axis at equal height.
    orientations.sort((i, j) => extents[i].z - extents[j].z || i - j);
    const own = Math.hypot(sizeMm.x, sizeMm.y, sizeMm.z);
    return {
      part,
      sizeMm,
      volumeMm3: part.volumeMm3 ?? meshDataVolume(part.mesh),
      spacingMm: massive ? settings.massiveSpacingMm : settings.spacingMm,
      massive,
      matrices,
      extents,
      orientations,
      tiltIndices,
      blocked,
      blockedHe,
      // Each part grows by half its size times the excess on every side; the
      // one-sided halo test has to cover both partners of a pair.
      reserveMm: growth > 0 ? Math.ceil(growth * (own + largest) * 0.5 * 10) / 10 : 0,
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
  /** Locked by the operator: kept where it is, never evicted. */
  locked?: boolean;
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
  // Zones are occupied before anything is placed. They go into the keep-out
  // grid, which is tested against a newcomer's BODY: a part may come right
  // up to a zone, it just may not reach into it.
  for (const { box } of frame.zoneBoxes) keepOuts.stampBox(box[0], box[1], box[2], box[3], box[4], box[5]);
  // Fused area per layer so far, mm² — only tracked when it is enforced.
  // A layer's area only ever grows, so a height that was over the cap for a
  // shape stays over it and the cursors remain valid.
  const capMm2 = settings.heatEnforce ? (settings.heatAreaWarnPct / 100) * frame.chamberAreaMm2 : Infinity;
  const layerArea = new Float32Array(Number.isFinite(capMm2) ? frame.nz + 1 : 0);
  const voxelArea = frame.h * frame.h;
  const underCap = (mask: PartMask, z: number): boolean => {
    const lv = mask.layerVoxels;
    for (let k = 0; k < lv.length; k++) {
      if (layerArea[z + k] + lv[k] * voxelArea > capMm2 + 1e-6) return false;
    }
    return true;
  };

  const commit = (rec: PlacedRecord): void => {
    if (layerArea.length > 0) {
      const lv = rec.mask.layerVoxels;
      for (let k = 0; k < lv.length && rec.oz + k < layerArea.length; k++) layerArea[rec.oz + k] += lv[k] * voxelArea;
    }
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
      const e = p.extents[orientation];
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
        if (layerArea.length > 0 && !underCap(mask, z)) {
          x = 0;
          continue;
        }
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
    rotation: rec.instance.prepared.matrices[rec.orientation].slice(),
    translationMm: t,
    boundsMm: { min, max: [min[0] + m.extentMm.x, min[1] + m.extentMm.y, min[2] + m.extentMm.z] },
    ...(rec.locked ? { locked: true } : {}),
    ...(rec.instance.prepared.tiltIndices.has(rec.orientation)
      ? { tilted: true }
      : rec.orientation >= ORIENTATIONS.length
        ? { diagonal: true }
        : {}),
  };
}

/** True when a set voxel of `mask`, placed at (ox, oy, oz), lies inside `box`. */
function maskHitsBox(mask: RowMask, ox: number, oy: number, oz: number, box: number[]): boolean {
  if (ox >= box[3] || oy >= box[4] || oz >= box[5] || ox + mask.nx <= box[0] || oy + mask.ny <= box[1] || oz + mask.nz <= box[2]) return false;
  const i0 = Math.max(0, box[0] - ox), i1 = Math.min(mask.nx, box[3] - ox);
  for (let r = 0; r < mask.rowJ.length; r++) {
    const j = oy + mask.rowJ[r], k = oz + mask.rowK[r];
    if (j < box[1] || j >= box[4] || k < box[2] || k >= box[5]) continue;
    for (let i = i0; i < i1; i++) {
      if (mask.words[r * mask.rowWords + (i >>> 5)] & (1 << (i & 31))) return true;
    }
  }
  return false;
}

/**
 * The three fused-area measures of a build (F-07).
 *
 * "Adjacent layers" are layers of the collision grid (a few millimetres),
 * not the printer's 80 µm layers: a jump reported here is a change over one
 * grid step. The local measure spreads each part's true layer area evenly
 * over the voxels its body touches in that layer and looks at windows that
 * slide by half their size.
 */
function heatMetrics(records: PlacedRecord[], frame: Frame, settings: MjfNestSettings, layers: Float32Array, top: number): HeatMetrics {
  const bed = frame.chamberAreaMm2 || 1;
  const h = frame.h;
  const zOf = (k: number): number => frame.originMm[2] + k * h;
  let peak = 0, peakK = 0, jump = 0, jumpK = 0;
  for (let k = 0; k < top; k++) {
    if (layers[k] > peak) {
      peak = layers[k];
      peakK = k;
    }
    if (k > 0 && Math.abs(layers[k] - layers[k - 1]) > jump) {
      jump = Math.abs(layers[k] - layers[k - 1]);
      jumpK = k;
    }
  }
  // Half-window cells; a window is 2 × 2 of them.
  const cell = Math.max(1, Math.round(settings.heatLocalWindowMm / 2 / h));
  const cx = Math.max(1, Math.ceil(frame.nx / cell)), cy = Math.max(1, Math.ceil(frame.ny / cell));
  const cells = new Float32Array(cx * cy * Math.max(1, top));
  for (const r of records) {
    const body = r.mask.body;
    const perLayer = new Float32Array(body.nz);
    for (let row = 0; row < body.rowJ.length; row++) {
      for (let w = 0; w < body.rowWords; w++) {
        let bits = body.words[row * body.rowWords + w];
        while (bits) {
          bits &= bits - 1;
          perLayer[body.rowK[row]]++;
        }
      }
    }
    for (let row = 0; row < body.rowJ.length; row++) {
      const lk = body.rowK[row];
      const k = r.oz + lk;
      if (k < 0 || k >= top || perLayer[lk] === 0) continue;
      const weight = (r.mask.layerVoxels[lk] ?? 0) / perLayer[lk];
      const j = Math.min(cy - 1, Math.max(0, Math.floor((r.oy + body.rowJ[row]) / cell)));
      const base = cx * (j + cy * k);
      for (let i = 0; i < body.nx; i++) {
        if (body.words[row * body.rowWords + (i >>> 5)] & (1 << (i & 31))) {
          cells[base + Math.min(cx - 1, Math.max(0, Math.floor((r.ox + i) / cell)))] += weight;
        }
      }
    }
  }
  const windowVoxels = (cell * 2) ** 2;
  let local = 0, localK = 0, localI = 0, localJ = 0;
  for (let k = 0; k < top; k++) {
    for (let j = 0; j < Math.max(1, cy - 1); j++) {
      for (let i = 0; i < Math.max(1, cx - 1); i++) {
        const at = (ii: number, jj: number): number => (ii < cx && jj < cy ? cells[ii + cx * (jj + cy * k)] : 0);
        const sum = at(i, j) + at(i + 1, j) + at(i, j + 1) + at(i + 1, j + 1);
        if (sum > local) {
          local = sum;
          localK = k;
          localI = i;
          localJ = j;
        }
      }
    }
  }
  return {
    peakPct: (peak / bed) * 100,
    peakZMm: zOf(peakK),
    jumpPct: (jump / bed) * 100,
    jumpZMm: zOf(jumpK),
    jumpFromPct: jumpK > 0 ? (layers[jumpK - 1] / bed) * 100 : 0,
    jumpToPct: (layers[jumpK] / bed) * 100,
    localPct: Math.min(100, (local / windowVoxels) * 100),
    localZMm: zOf(localK),
    localXYMm: [frame.originMm[0] + localI * cell * h, frame.originMm[1] + localJ * cell * h],
    windowMm: cell * 2 * h,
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
  let top = 0;
  for (const r of records) top = Math.max(top, r.oz + r.mask.bodyDims.nz);
  // A hand-placed part may stand above the usable height; keep its layers.
  const layers = new Float32Array(Math.max(frame.nz, top));
  let fused = 0;
  const zoneViolations: NonNullable<BuildResult["zoneViolations"]> = [];
  const outOfBounds: NonNullable<BuildResult["outOfBounds"]> = [];
  for (const r of records) {
    fused += r.instance.prepared.volumeMm3;
    for (let k = 0; k < r.mask.layerVoxels.length; k++) {
      if (r.oz + k >= 0) layers[r.oz + k] += r.mask.layerVoxels[k] * frame.h * frame.h;
    }
    const ref = { partId: r.instance.prepared.part.id, instance: r.instance.instance };
    const d = r.mask.bodyDims;
    if (r.ox < 0 || r.oy < 0 || r.oz < 0 || r.ox + d.nx > frame.nx || r.oy + d.ny > frame.ny || r.oz + d.nz > frame.nz) outOfBounds.push(ref);
    for (const { zone, box } of frame.zoneBoxes) {
      if (maskHitsBox(r.mask.body, r.ox, r.oy, r.oz, box)) zoneViolations.push({ ...ref, zoneId: zone.id });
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
    ...(verify ? { heat: heatMetrics(records, frame, settings, layers, top) } : {}),
    ...(zoneViolations.length > 0 ? { zoneViolations } : {}),
    ...(outOfBounds.length > 0 ? { outOfBounds } : {}),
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
  rawSettings: MjfNestSettings,
  hooks: NestHooks = {},
  options: NestOptions = {}
): Promise<NestResult> {
  const settings = completeSettings(rawSettings);
  const now = hooks.now ?? (() => Date.now());
  const started = now();
  const frame = makeFrame(machine, settings);
  const cache = new ShapeCache(settings);
  const prepared = prepareParts(parts, frame, settings);
  const maxBuilds = options.maxBuilds ?? 20;

  let pool: Instance[] = [];
  let requested = 0;
  const unplaced = new Map<string, { count: number; reason: UnplacedReason; reasonHe?: string }>();
  for (const p of prepared) {
    const quantity = Math.max(0, Math.floor(p.part.quantity));
    requested += quantity;
    if (p.blocked) {
      if (quantity > 0) unplaced.set(p.part.id, { count: quantity, reason: p.blocked, reasonHe: p.blockedHe });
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
  // "No room" deserves a second look when a zone or the fused-area cap is in
  // force: a part that does not fit an EMPTY chamber because of one of them
  // will not fit the next build either, and the operator can do something
  // about it. One instance into an empty chamber is cheap to try.
  if ((frame.zoneBoxes.length > 0 || settings.heatEnforce) && !hooks.shouldStop?.()) {
    const byId = new Map(prepared.map((p) => [p.part.id, p]));
    for (const [id, entry] of unplaced) {
      if (entry.reason !== "noSpace") continue;
      const p = byId.get(id) as PreparedPart;
      const alone = async (f: Frame, s: MjfNestSettings): Promise<boolean> =>
        (await runPass([{ prepared: p, instance: 0 }], f, { ...s, maxDensityPct: 100 }, cache, {})).placed.length > 0;
      if (await alone(frame, settings)) continue;
      if (settings.heatEnforce && (await alone(frame, { ...settings, heatEnforce: false }))) {
        let least = Infinity;
        for (const o of p.orientations) {
          let peak = 0;
          for (const v of cache.mask(p, o).layerVoxels) peak = Math.max(peak, v * frame.h * frame.h);
          least = Math.min(least, peak);
        }
        entry.reason = "heat";
        entry.reasonHe = `החלק לבדו ממיס ${((least / frame.chamberAreaMm2) * 100).toFixed(0)}% מהשכבה, מעל המגבלה שהגדרתם (${settings.heatAreaWarnPct}%). סובבו אותו כך שיעמוד, או בטלו את האכיפה.`;
      } else if (frame.zoneBoxes.length > 0 && (await alone({ ...frame, zoneBoxes: [] }, { ...settings, heatEnforce: false }))) {
        entry.reason = "zone";
        const names = frame.zoneBoxes.map((z) => `'${z.zone.name}'`);
        entry.reasonHe = `לא נכנס: המקום היחיד שמתאים לו נמצא ${names.length === 1 ? `באזור האסור ${names[0]}` : "באזורים האסורים"}.`;
      }
    }
  }
  const unplacedList: UnplacedPart[] = [...unplaced.entries()].map(([partId, u]) => ({
    partId,
    count: u.count,
    reason: u.reason,
    reasonHe: u.reasonHe ?? REASON_HE[u.reason],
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

export type BuildEditRequest =
  | { mode: "remove"; remove: { partId: string; instance: number }[] }
  | { mode: "rearrange" }
  /** Replace the build's placements with these (a saved manual edit). */
  | { mode: "apply"; placements: Placement[] }
  /** Keep the locked parts where they are and place all the others again. */
  | { mode: "renest" };

const refKey = (r: { partId: string; instance: number }): string => `${r.partId}#${r.instance}`;
const recKey = (r: PlacedRecord): string => `${r.instance.prepared.part.id}#${r.instance.instance}`;

/** Rebuild the engine's records from stored placements. */
function recordsOf(placements: Placement[], prepared: Map<string, PreparedPart>, frame: Frame, cache: ShapeCache): PlacedRecord[] {
  const records: PlacedRecord[] = [];
  for (const pl of placements) {
    const p = prepared.get(pl.partId);
    if (!p) continue;
    // The rotation is the authority: the index of an extra orientation is
    // only meaningful inside the run that made it.
    const orientation = orientationIndexFor(p, pl.rotation);
    records.push({
      instance: { prepared: p, instance: pl.instance },
      orientation,
      ox: Math.round((pl.boundsMm.min[0] - frame.originMm[0]) / frame.h),
      oy: Math.round((pl.boundsMm.min[1] - frame.originMm[1]) / frame.h),
      oz: Math.round((pl.boundsMm.min[2] - frame.originMm[2]) / frame.h),
      mask: cache.mask(p, orientation),
      ...(pl.locked ? { locked: true } : {}),
    });
  }
  return records;
}

function insideFrame(r: PlacedRecord, frame: Frame): boolean {
  const d = r.mask.bodyDims;
  return r.ox >= 0 && r.oy >= 0 && r.oz >= 0 && r.ox + d.nx <= frame.nx && r.oy + d.ny <= frame.ny && r.oz + d.nz <= frame.nz;
}

/**
 * Change one finished build without planning it again.
 *
 *  - `remove`: take these parts out and leave everything else where it is.
 *  - `rearrange`: lift every part that is locked into a neighbour and place
 *    it again with ALL the other parts treated as solid blocks, so it cannot
 *    slip into anyone's cavity this time. A part that finds no such place
 *    is taken out.
 *  - `apply`: take the given placements as they are (the operator moved
 *    parts by hand) and report what the exact checks say about them.
 *  - `renest`: the parts marked `locked` stay; every other part is placed
 *    again around them. A locked part is never moved or taken out, not even
 *    to repair a spacing failure — the unlocked partner goes instead.
 */
export async function editBuild(
  parts: NestPart[],
  machine: MjfMachineProfile,
  rawSettings: MjfNestSettings,
  build: BuildResult,
  edit: BuildEditRequest,
  hooks: NestHooks = {}
): Promise<BuildEdit> {
  const settings = completeSettings(rawSettings);
  const frame = makeFrame(machine, settings);
  const cache = new ShapeCache(settings);
  const prepared = new Map(prepareParts(parts, frame, settings).map((p) => [p.part.id, p]));
  const records = recordsOf(build.placements, prepared, frame, cache);
  const finish = (kept: PlacedRecord[], edited = build.manuallyEdited === true): BuildEdit => {
    const keptKeys = new Set(kept.map(recKey));
    const next = toBuild(build.index, kept, frame, machine, settings, cache);
    next.closedBy = build.closedBy ?? (kept.length < records.length ? "space" : null);
    if (edited) next.manuallyEdited = true;
    return {
      build: next,
      removed: records.filter((r) => !keptKeys.has(recKey(r))).map((r) => ({ partId: r.instance.prepared.part.id, instance: r.instance.instance })),
    };
  };

  if (edit.mode === "remove") {
    const drop = new Set(edit.remove.map(refKey));
    return finish(records.filter((r) => !drop.has(recKey(r))));
  }

  if (edit.mode === "apply") {
    const next = recordsOf(edit.placements, prepared, frame, cache);
    const outside = next.find((r) => !insideFrame(r, frame));
    if (outside) throw new Error(`״${outside.instance.prepared.part.name}״ יוצא מהתא. השינויים לא נשמרו.`);
    return finish(next, true);
  }

  if (edit.mode === "renest") {
    const locked = records.filter((r) => r.locked);
    const loose = records.filter((r) => !r.locked);
    hooks.onProgress?.(0.15, `מקנן ${loose.length} חלקים סביב ${locked.length} נעולים`);
    const order = buildOrder(loose.map((r) => r.instance), new Set(), null);
    const lockedKeys = new Set(locked.map(recKey));
    const relock = (list: PlacedRecord[]): PlacedRecord[] => list.map((r) => (lockedKeys.has(recKey(r)) ? { ...r, locked: true } : r));
    let current = relock((await runPass(order, frame, { ...settings, maxDensityPct: 100, searchStepMm: frame.h }, cache, hooks, locked)).placed);
    let result = toBuild(build.index, current, frame, machine, settings, cache);
    // Of a pair that is too close, the unlocked part is the one that moves.
    const offenders = (b: BuildResult): Set<string> => {
      const out = new Set<string>();
      for (const v of b.spacingViolations) {
        const ka = refKey(v.a), kb = refKey(v.b);
        if (out.has(ka) || out.has(kb)) continue;
        if (!lockedKeys.has(kb)) out.add(kb);
        else if (!lockedKeys.has(ka)) out.add(ka);
      }
      for (const v of b.interlocked) if (!lockedKeys.has(refKey(v.part))) out.add(refKey(v.part));
      return out;
    };
    for (let round = 0; round < 2; round++) {
      const evict = offenders(result);
      if (evict.size === 0 || hooks.shouldStop?.()) break;
      hooks.onProgress?.(0.5 + round * 0.2, "מתקן מרחקים");
      const keep = current.filter((r) => !evict.has(recKey(r)));
      const redo = current.filter((r) => evict.has(recKey(r))).map((r) => r.instance);
      current = relock((await runPass(redo, frame, { ...settings, maxDensityPct: 100, searchStepMm: frame.h }, cache, {}, keep, 2 + round * 2)).placed);
      result = toBuild(build.index, current, frame, machine, settings, cache);
    }
    const last = offenders(result);
    if (last.size > 0) current = current.filter((r) => !last.has(recKey(r)));
    return finish(current, true);
  }

  let current = records;
  let result = finish(current);
  for (let round = 0; round < 3 && result.build.interlocked.length > 0; round++) {
    if (hooks.shouldStop?.()) break;
    hooks.onProgress?.(0.2 + round * 0.25, "מסדר מחדש את החלקים הלכודים");
    const held = new Set(result.build.interlocked.filter((p) => !current.find((r) => recKey(r) === refKey(p.part))?.locked).map((p) => refKey(p.part)));
    if (held.size === 0) break;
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

// --- Manual editing (F-09) -------------------------------------------------

/** One placed part as the manual editor holds it: lattice position and mask. */
export interface EditRecord {
  partId: string;
  instance: number;
  rotation: number[];
  /** Body min corner in usable voxels. */
  ox: number;
  oy: number;
  oz: number;
  mask: PartMask;
  spacingMm: number;
  locked: boolean;
}

/** Everything the manual editor needs to test positions without the worker. */
export interface EditSessionData {
  frame: NestFrame;
  records: EditRecord[];
}

/** The lattice records and masks of a build, for the manual editor. */
export function editSessionData(parts: NestPart[], machine: MjfMachineProfile, rawSettings: MjfNestSettings, build: BuildResult): EditSessionData {
  const settings = completeSettings(rawSettings);
  const frame = makeFrame(machine, settings);
  const cache = new ShapeCache(settings);
  const prepared = new Map(prepareParts(parts, frame, settings).map((p) => [p.part.id, p]));
  return {
    frame,
    records: recordsOf(build.placements, prepared, frame, cache).map((r) => ({
      partId: r.instance.prepared.part.id,
      instance: r.instance.instance,
      rotation: r.instance.prepared.matrices[r.orientation].slice(),
      ox: r.ox,
      oy: r.oy,
      oz: r.oz,
      mask: r.mask,
      spacingMm: r.instance.prepared.spacingMm,
      locked: r.locked === true,
    })),
  };
}

/** The mask of one part in one rotation (a part being turned by hand). */
export function editMask(part: NestPart, machine: MjfMachineProfile, rawSettings: MjfNestSettings, rotation: number[]): PartMask {
  const settings = completeSettings(rawSettings);
  const frame = makeFrame(machine, settings);
  const [p] = prepareParts([part], frame, settings);
  return new ShapeCache(settings).mask(p, orientationIndexFor(p, rotation));
}

/** An editor record as a stored placement. */
export function editRecordPlacement(r: EditRecord, frame: NestFrame): Placement {
  const min: [number, number, number] = [
    frame.originMm[0] + r.ox * frame.h,
    frame.originMm[1] + r.oy * frame.h,
    frame.originMm[2] + r.oz * frame.h,
  ];
  const m = r.mask;
  const axis = ORIENTATIONS.findIndex((o) => sameMatrix(o, r.rotation));
  return {
    partId: r.partId,
    instance: r.instance,
    orientationIndex: axis >= 0 ? axis : ORIENTATIONS.length,
    rotation: r.rotation.slice(),
    translationMm: [m.offsetMm.x + min[0], m.offsetMm.y + min[1], m.offsetMm.z + min[2]],
    boundsMm: { min, max: [min[0] + m.extentMm.x, min[1] + m.extentMm.y, min[2] + m.extentMm.z] },
    ...(r.locked ? { locked: true } : {}),
    ...(axis >= 0 ? {} : isQualityLean(r.rotation) ? { tilted: true } : { diagonal: true }),
  };
}

export interface PlacementCheck {
  ok: boolean;
  /** Pairs with the moved part that are closer than their spacing. */
  violations: BuildResult["spacingViolations"];
  /** Zones the moved part reaches into, by id. */
  zones: string[];
  outOfBounds: boolean;
}

/**
 * Exact check of ONE moved part against the rest of its build: true mesh
 * distances to every neighbour in range, the zones, and the usable chamber.
 * `placements` is the build as edited; `moved` names the part to check.
 */
export function checkPlacement(
  parts: NestPart[],
  machine: MjfMachineProfile,
  rawSettings: MjfNestSettings,
  placements: Placement[],
  moved: { partId: string; instance: number }
): PlacementCheck {
  const settings = completeSettings(rawSettings);
  const frame = makeFrame(machine, settings);
  const cache = new ShapeCache(settings);
  const prepared = new Map(prepareParts(parts, frame, settings).map((p) => [p.part.id, p]));
  const key = refKey(moved);
  const target = placements.find((pl) => refKey(pl) === key);
  if (!target) return { ok: true, violations: [], zones: [], outOfBounds: false };
  const reach = Math.max(settings.spacingMm, settings.massiveSpacingMm);
  const near = placements.filter(
    (pl) =>
      pl === target ||
      [0, 1, 2].every((a) => pl.boundsMm.min[a] <= target.boundsMm.max[a] + reach && target.boundsMm.min[a] <= pl.boundsMm.max[a] + reach)
  );
  const recs = recordsOf(near, prepared, frame, cache);
  const items: VerifyItem[] = recs.map((r, i) => ({
    placement: near[i],
    shape: cache.verifyShape(r.instance.prepared, r.orientation),
    spacingMm: r.instance.prepared.spacingMm,
  }));
  const violations = findSpacingViolations(items).filter((v) => refKey(v.a) === key || refKey(v.b) === key);
  const rec = recs[near.indexOf(target)];
  const zones = rec ? frame.zoneBoxes.filter(({ box }) => maskHitsBox(rec.mask.body, rec.ox, rec.oy, rec.oz, box)).map((z) => z.zone.id) : [];
  const outOfBounds = rec ? !insideFrame(rec, frame) : false;
  return { ok: violations.length === 0 && zones.length === 0 && !outOfBounds, violations, zones, outOfBounds };
}
