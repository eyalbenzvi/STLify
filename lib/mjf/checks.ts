/**
 * Design-for-MJF checks on one part (docs/MJF-PLAN.md §4.2).
 *
 * Every finding carries a severity, a plain-Hebrew explanation and — where
 * one exists — the id of the operation that fixes it. A finding without a
 * "what do I do about it" is noise, so nothing is reported that the user
 * cannot act on.
 *
 * Kernel-free on purpose: all of this runs on raw triangles and a voxel
 * grid, so a mesh the Manifold kernel rejects still gets a full report
 * (including the reason it is rejected).
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import type { MeshData } from "@/lib/geometry/meshData";
import { findSelfIntersections } from "@/lib/geometry/repair/selfIntersection";
import { analyzeTopology } from "@/lib/geometry/repair/topology";
import { findTrappedCavities, type Cavity } from "@/lib/voxel/cavities";
import { interiorDepthMm } from "@/lib/voxel/distance";
import { chooseVoxelSize, type VoxelGrid } from "@/lib/voxel/grid";
import { fillGridFromMesh, voxelizeMesh } from "@/lib/voxel/voxelize";
import { analyzeBodies, bodiesWithVoids, type BodyPair } from "./bodies";
import { checkChamberFit, type ChamberFit } from "./chamberFit";
import { buildAdjacency, findCircularRims, findSmallDetails, planarRegions, type CircularRim } from "./features";
import { massGrams, massProperties, type MassProperties } from "./massProperties";
import { analyzeMeshQuality } from "./meshQuality";
import type { MjfDesignRules, MjfMachineProfile, MjfMaterialProfile } from "./profiles";
import { measureWallThickness } from "./wallThickness";

export type Severity = "error" | "warn" | "info";

export type FixId =
  | "repair"
  | "hollow"
  | "lattice"
  | "drain"
  | "split"
  | "thicken"
  | "rotateToFit"
  | "separate"
  | "widenGap"
  | "cleanMesh"
  | "enlargeHoles"
  | "reorient"
  | "unionBodies";

export type CheckId =
  | "meshOpen"
  | "meshNonManifold"
  | "meshLeaky"
  | "chamber"
  | "thinWall"
  | "thickSection"
  | "trappedPowder"
  | "multiBody"
  | "bodyClearance"
  | "warp"
  | "narrowGap"
  // F-31 mesh quality
  | "degenerate-tris"
  | "short-edges"
  | "sliver-faces"
  // F-32 design rules
  | "small-emboss"
  | "small-hole"
  | "deep-blind-hole"
  | "thin-pin"
  | "shallow-face"
  | "tiny-part"
  // F-33 bodies
  | "bodies-overlap";

/** A round hole a fix can act on. */
export interface HoleRef {
  center: [number, number, number];
  /** Unit axis from the mouth into the hole. */
  axisIn: [number, number, number];
  /** Largest pin that passes, mm. */
  diameterMm: number;
  depthMm: number;
  blind: boolean;
}

export interface Finding {
  id: CheckId;
  severity: Severity;
  titleHe: string;
  detailHe: string;
  fix: FixId | null;
  /** Which per-triangle overlay shows this finding in the viewer. */
  overlay: "thin" | "thick" | "gap" | "mark" | null;
  /** Triangles to paint when `overlay` is "mark". */
  markTriangles?: Uint32Array;
  /** Places the finding occurs, for stepping the camera through them, mm. */
  instances?: { x: number; y: number; z: number }[];
  /** Label of the fix button, when the generic one for `fix` does not fit. */
  fixLabelHe?: string;
  /** Holes the fix acts on (enlargeHoles). */
  holes?: HoleRef[];
  /** A point to aim the camera at, mm. */
  focusMm?: { x: number; y: number; z: number };
  /** Wall or gap size the fix should reach, mm (thicken, widenGap). */
  fixTargetMm?: number;
  /** Rotation (row-major 3×3) that makes the part fit (rotateToFit). */
  fixRotation?: number[];
  /** One line saying what the fix will do, with numbers. */
  fixHintHe?: string;
}

export interface PartReport {
  mass: MassProperties;
  triangleCount: number;
  bodyCount: number;
  /** Fused weight, g (excludes trapped powder). */
  weightGrams: number;
  /** Loose powder sealed inside the part, g. */
  trappedPowderGrams: number;
  chamberFit: ChamberFit;
  minWallMm: number;
  /** Thickest solid section (diameter of the largest inscribed sphere), mm. */
  maxSectionMm: number;
  cavities: Cavity[];
  findings: Finding[];
  /** Per-triangle wall thickness, mm. */
  wallThickness: Float32Array;
  /** Per-triangle thickness of the section behind it, mm. */
  sectionThickness: Float32Array;
  /**
   * Per-triangle width of the gap the face looks out onto, mm: the distance
   * to an opposing face of the same part. Infinity where the face looks at
   * open space.
   */
  gapWidth: Float32Array;
  /** Long and thin-walled: likely to warp as the build cools. */
  warpRisk: boolean;
  /** The chamber the fit was judged against, after margins, mm. */
  usableChamberMm: { x: number; y: number; z: number };
  /** Voxel size the volumetric checks ran at, mm. */
  voxelMm: number;
  errorCount: number;
  warnCount: number;
  /** True when nothing blocks printing. */
  printable: boolean;
}

export interface CheckOptions {
  /** Voxel budget for the volumetric checks. */
  maxVoxels?: number;
  onProgress?: (fraction: number, labelHe: string) => void;
  /**
   * Margins the nesting engine keeps from the chamber walls, mm. The fit is
   * judged against what nesting can actually use — a part that fits the raw
   * chamber but not the usable one would be accepted here and refused there.
   */
  margins?: { sideMm: number; bottomMm: number; topMm: number };
  /**
   * Exact overlap volume of two bodies, mm³ (a kernel boolean). Without it
   * the overlap is counted on voxels. Null = could not be computed.
   */
  exactOverlap?: (a: MeshData, b: MeshData) => number | null;
}

/** Row-major rotation that turns a part-frame direction to +Z. */
const UP_ROTATIONS: { up: [number, number, number]; labelHe: string; m: number[] }[] = [
  { up: [0, 0, 1], labelHe: "כפי שהוא", m: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
  { up: [0, 0, -1], labelHe: "הפוך (−Z למעלה)", m: [1, 0, 0, 0, -1, 0, 0, 0, -1] },
  { up: [1, 0, 0], labelHe: "+X למעלה", m: [0, 0, -1, 0, 1, 0, 1, 0, 0] },
  { up: [-1, 0, 0], labelHe: "−X למעלה", m: [0, 0, 1, 0, 1, 0, -1, 0, 0] },
  { up: [0, 1, 0], labelHe: "+Y למעלה", m: [1, 0, 0, 0, 0, -1, 0, 1, 0] },
  { up: [0, -1, 0], labelHe: "−Y למעלה", m: [1, 0, 0, 0, 0, 1, 0, -1, 0] },
];

const vec = (c: [number, number, number]): { x: number; y: number; z: number } => ({ x: c[0], y: c[1], z: c[2] });
const holeRef = (r: CircularRim): HoleRef => ({ center: r.center, axisIn: r.axisIn, diameterMm: r.radiusMm * 2, depthMm: r.depthMm, blind: r.blind });
const unique = (lists: number[][]): Uint32Array => new Uint32Array([...new Set(lists.flat())]);

/**
 * Width of the gap each face looks out onto: a ray leaves the face along its
 * OUTWARD normal, and a hit on a face turned back toward it is the far wall
 * of a slot, a hinge clearance or a small hole. Gaps narrower than the
 * process can keep open fuse shut or stay packed with powder — the most
 * common MJF design failure after thin walls, and invisible to a check that
 * only measures material.
 */
export function measureGapWidth(mesh: MeshData, bvh: MeshBvh): Float32Array {
  const p = mesh.positions;
  const idx = mesh.indices;
  const n = idx.length / 3;
  const out = new Float32Array(n).fill(Infinity);
  const normal = (t: number): [number, number, number] | null => {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    return len < 1e-12 ? null : [nx / len, ny / len, nz / len];
  };
  const eps = 1e-3;
  for (let t = 0; t < n; t++) {
    const nt = normal(t);
    if (!nt) continue;
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const hit = bvh.raycastClosest(
      {
        x: (p[a] + p[b] + p[c]) / 3 + nt[0] * eps,
        y: (p[a + 1] + p[b + 1] + p[c + 1]) / 3 + nt[1] * eps,
        z: (p[a + 2] + p[b + 2] + p[c + 2]) / 3 + nt[2] * eps,
      },
      { x: nt[0], y: nt[1], z: nt[2] }
    );
    if (!hit || hit.triangleIndex === t) continue;
    const nh = normal(hit.triangleIndex);
    // Only a face turned back toward this one bounds a gap; a glancing hit
    // on a neighbouring face at a concave corner does not.
    if (!nh || nt[0] * nh[0] + nt[1] * nh[1] + nt[2] * nh[2] > -0.5) continue;
    out[t] = hit.distance + eps;
  }
  return out;
}

const mm = (v: number): string => (v < 10 ? v.toFixed(2) : v.toFixed(1));

/**
 * Section thickness seen from each triangle: twice the largest interior
 * depth found walking inward from the surface. A voxel deep inside a thick
 * block reads the block's half-thickness; walking a few voxels along the
 * inward normal finds it without painting inscribed spheres over the whole
 * grid.
 */
function sectionThicknessPerTriangle(mesh: MeshData, grid: VoxelGrid, depth: Float32Array): Float32Array {
  const p = mesh.positions;
  const idx = mesh.indices;
  const n = idx.length / 3;
  const out = new Float32Array(n);
  const { nx, ny, nz, voxelMm: h, origin } = grid;
  for (let t = 0; t < n; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nxn = uy * vz - uz * vy, nyn = uz * vx - ux * vz, nzn = ux * vy - uy * vx;
    const len = Math.hypot(nxn, nyn, nzn);
    if (len < 1e-12) continue;
    nxn /= len; nyn /= len; nzn /= len;
    const cx = (p[a] + p[b] + p[c]) / 3, cy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    let best = 0;
    // March inward until the depth stops growing (the medial surface).
    for (let s = 0.5; s < 400; s += 0.75) {
      const i = Math.floor((cx - nxn * s * h - origin.x) / h);
      const j = Math.floor((cy - nyn * s * h - origin.y) / h);
      const k = Math.floor((cz - nzn * s * h - origin.z) / h);
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) break;
      const d = depth[i + nx * (j + ny * k)];
      if (d <= 0 && s > 1.5) break;
      if (d > best) best = d;
      else if (d < best - h) break;
    }
    out[t] = best * 2;
  }
  return out;
}

export function checkPart(
  mesh: MeshData,
  machine: MjfMachineProfile,
  material: MjfMaterialProfile,
  rules: MjfDesignRules,
  options: CheckOptions = {}
): PartReport {
  const progress = options.onProgress ?? (() => {});
  const findings: Finding[] = [];
  const mass = massProperties(mesh);
  const triangleCount = mesh.indices.length / 3;

  // --- Mesh validity -------------------------------------------------------
  progress(0.05, "בודק את תקינות הרשת");
  const topology = analyzeTopology(mesh);
  if (topology.boundaryEdgeCount > 0) {
    findings.push({
      id: "meshOpen",
      severity: "error",
      titleHe: "הרשת אינה סגורה",
      detailHe: `נמצאו ${topology.boundaryLoops.length} פתחים במעטפת. חלק לא סגור אינו מגדיר נפח, ולכן אי אפשר להדפיס אותו או לחשב לו משקל אמין.`,
      fix: "repair",
      overlay: null,
      focusMm: topology.boundaryLoops[0]?.center,
    });
  }
  if (topology.nonManifoldEdgeCount > 0 || topology.inconsistentEdgeCount > 0 || topology.invalidTriangleCount > 0) {
    findings.push({
      id: "meshNonManifold",
      severity: "error",
      titleHe: "גאומטריה פגומה ברשת",
      detailHe: "יש קצוות שמשותפים ליותר משתי פאות, או פאות שפונות לכיוונים סותרים. תיקון אוטומטי פותר זאת ברוב המקרים.",
      fix: "repair",
      overlay: null,
    });
  }

  // A closed mesh can still pass through itself. Topology cannot see that,
  // and neither can the kernel (it validates connectivity only), but the
  // build software will fuse or double-count the overlap.
  let selfIntersections = 0;
  if (topology.boundaryEdgeCount === 0 && triangleCount <= 400_000) {
    selfIntersections = findSelfIntersections(mesh, 25).pairCount;
    if (selfIntersections > 0) {
      findings.push({
        id: "meshLeaky",
        severity: "warn",
        titleHe: "הרשת חותכת את עצמה",
        detailHe: "חלקים של המעטפת חודרים זה לזה. הנפח והמשקל כאן מקורבים, ותוכנת ההדפסה עלולה לפרש את האזור החופף אחרת מהמצופה. תיקון אוטומטי בונה את המעטפת מחדש.",
        fix: "repair",
        overlay: null,
      });
    }
  }

  // --- Mesh quality (F-31) -------------------------------------------------
  const quality = analyzeMeshQuality(mesh, rules.shortEdgeMm, rules.sliverAspectRatio);
  const triCentre = (t: number): { x: number; y: number; z: number } => {
    const a = mesh.indices[t * 3] * 3, b = mesh.indices[t * 3 + 1] * 3, c = mesh.indices[t * 3 + 2] * 3;
    const q = mesh.positions;
    return { x: (q[a] + q[b] + q[c]) / 3, y: (q[a + 1] + q[b + 1] + q[c + 1]) / 3, z: (q[a + 2] + q[b + 2] + q[c + 2]) / 3 };
  };
  const cleanHint = "הניקוי מאחד קודקודים סמוכים והופך את האלכסון של משולשים שטוחים. אם הוא פוגע במעטפת או משנה את הנפח, החלק נשאר כפי שהיה.";
  if (quality.degenerate.length > 0) {
    findings.push({
      id: "degenerate-tris",
      severity: "warn",
      titleHe: "משולשים מנוונים",
      detailHe: quality.degenerate.length === 1 ? "משולש אחד בלי שטח. הוא לא נראה, אבל מבלבל את תוכנת המכונה." : `${quality.degenerate.length.toLocaleString("en-US")} משולשים בלי שטח. הם לא נראים, אבל מבלבלים את תוכנת המכונה.`,
      fix: "cleanMesh",
      fixLabelHe: "הסר אותם",
      fixHintHe: cleanHint,
      overlay: "mark",
      markTriangles: new Uint32Array(quality.degenerate),
      instances: quality.degenerate.slice(0, 20).map(triCentre),
    });
  }
  if (quality.shortEdgeCount > 0) {
    findings.push({
      id: "short-edges",
      severity: "info",
      titleHe: "קצוות קצרים מאוד",
      detailHe: `${quality.shortEdgeCount === 1 ? "קצה אחד קצר" : `${quality.shortEdgeCount.toLocaleString("en-US")} קצוות קצרים`} מ-${rules.shortEdgeMm} מ״מ (הקצר ביותר ${quality.shortestEdgeMm.toExponential(1)} מ״מ).`,
      fix: "cleanMesh",
      fixLabelHe: "אחד קודקודים סמוכים",
      fixHintHe: cleanHint,
      overlay: "mark",
      markTriangles: new Uint32Array(quality.shortEdgeTriangles),
      instances: quality.shortEdgeTriangles.slice(0, 20).map(triCentre),
    });
  }
  if (quality.slivers.length > 0) {
    findings.push({
      id: "sliver-faces",
      severity: "info",
      titleHe: "פאות דקיקות",
      detailHe: `${quality.slivers.length === 1 ? "משולש אחד" : `${quality.slivers.length.toLocaleString("en-US")} משולשים`} ביחס רוחב-אורך מעל 1:${rules.sliverAspectRatio}.`,
      fix: "cleanMesh",
      fixLabelHe: "נקה פאות דקיקות",
      fixHintHe: cleanHint,
      overlay: "mark",
      markTriangles: new Uint32Array(quality.slivers),
      instances: quality.slivers.slice(0, 20).map(triCentre),
    });
  }

  // --- Chamber fit ---------------------------------------------------------
  progress(0.15, "בודק התאמה לתא ההדפסה");
  const margins = options.margins ?? { sideMm: 5, bottomMm: 5, topMm: 5 };
  const v = {
    x: machine.buildVolumeMm.x - margins.sideMm * 2,
    y: machine.buildVolumeMm.y - margins.sideMm * 2,
    z: machine.buildVolumeMm.z - margins.bottomMm - margins.topMm,
  };
  const fit = checkChamberFit(mesh, v);
  if (fit.fit === "tooLarge") {
    findings.push({
      id: "chamber",
      severity: "error",
      titleHe: "החלק גדול מתא ההדפסה",
      detailHe: `מידות החלק ${mm(mass.sizeMm.x)}×${mm(mass.sizeMm.y)}×${mm(mass.sizeMm.z)} מ״מ, והנפח השמיש בתא (אחרי שוליים) ${v.x}×${v.y}×${v.z} מ״מ. החלק אינו נכנס גם באלכסון.`,
      fix: "split",
      fixHintHe: "הפתרון: לחתוך את החלק לחלקים שנכנסים לתא (חיתוך ישר באמצע הצלע הארוכה) ולהדביק אחרי ההדפסה.",
      overlay: null,
    });
  } else if (fit.fit === "fitsDiagonally") {
    findings.push({
      id: "chamber",
      severity: "warn",
      titleHe: "החלק נכנס לתא רק באלכסון",
      detailHe: "הקינון האוטומטי ממקם חלקים רק בכיוונים ישרים, ולכן לא ימקם את החלק הזה כפי שהוא.",
      fix: fit.rotation ? "rotateToFit" : "split",
      fixRotation: fit.rotation ?? undefined,
      fixHintHe: fit.rotation
        ? "הפתרון: לסובב את החלק לאלכסון שבו הוא נכנס. אחרי הסיבוב נעלו את כיוון ההדפסה שלו בטבלת הקינון."
        : "הפתרון: לחתוך את החלק לחלקים שנכנסים לתא ולהדביק אחרי ההדפסה.",
      overlay: null,
    });
  }

  // --- Thin walls ----------------------------------------------------------
  progress(0.25, "מודד עובי דפנות");
  const bvh = new MeshBvh(mesh);
  const walls = measureWallThickness(mesh, bvh);
  // A handful of sliver triangles at a sharp edge is not a thin wall.
  const minArea = Math.max(1, mass.surfaceAreaMm2 * 0.0005);
  const errorArea = walls.areaBelow(rules.minWallErrorMm);
  const warnArea = walls.areaBelow(rules.minWallWarnMm);
  if (errorArea > minArea) {
    findings.push({
      id: "thinWall",
      severity: "error",
      titleHe: "דפנות דקות מדי",
      detailHe: `כ-${mm(errorArea)} ממ״ר מהמשטח דקים מ-${rules.minWallErrorMm} מ״מ (הדק ביותר ${mm(walls.minMm)} מ״מ). דופן כזו עלולה לא להיווצר או להישבר בניקוי.`,
      fix: "thicken",
      fixTargetMm: rules.minWallErrorMm,
      fixHintHe: `העיבוי המינימלי הנחוץ: ${mm(rules.minWallErrorMm - walls.minMm)} מ״מ במקום הדק ביותר (מ-${mm(walls.minMm)} ל-${rules.minWallErrorMm} מ״מ). רק האזורים הדקים מעובים; שאר החלק אינו משתנה.`,
      overlay: "thin",
    });
  } else if (warnArea > minArea) {
    findings.push({
      id: "thinWall",
      severity: "warn",
      titleHe: "דפנות דקות",
      detailHe: `כ-${mm(warnArea)} ממ״ר מהמשטח דקים מ-${rules.minWallWarnMm} מ״מ. הדופן תודפס, אבל תהיה שבירה; לחלק נושא עומס מומלצים 2 מ״מ.`,
      fix: "thicken",
      fixTargetMm: rules.minWallWarnMm,
      fixHintHe: `העיבוי המינימלי הנחוץ: ${mm(rules.minWallWarnMm - walls.minMm)} מ״מ במקום הדק ביותר (מ-${mm(walls.minMm)} ל-${rules.minWallWarnMm} מ״מ). רק האזורים הדקים מעובים; שאר החלק אינו משתנה.`,
      overlay: "thin",
    });
  }

  // --- Design rules on recognised features (F-32) --------------------------
  progress(0.32, "מזהה חורים, פינים ופרטים קטנים");
  const longestSide = Math.max(mass.sizeMm.x, mass.sizeMm.y, mass.sizeMm.z);
  if (triangleCount > 0 && triangleCount <= 1_500_000) {
    const adj = buildAdjacency(mesh);
    const rims = findCircularRims(mesh, adj, bvh);
    const holes = rims.filter((r) => r.kind === "hole");
    // Judged on the fitted (nominal) diameter with a 1% allowance, so a
    // faceted hole drawn at exactly the limit is not flagged.
    const small = holes.filter((r) => r.radiusMm * 2 < rules.minHoleDiameterMm * 0.99);
    if (small.length > 0) {
      const dMin = Math.min(...small.map((r) => r.radiusMm * 2));
      const closed = small.filter((r) => r.radiusMm * 2 < rules.minHoleClosedMm * 0.99).length;
      findings.push({
        id: "small-hole",
        severity: "warn",
        titleHe: "חור קטן מדי",
        detailHe:
          `${small.length === 1 ? "חור אחד" : `${small.length} חורים`} בקוטר ${mm(dMin)} מ״מ${small.length > 1 ? " ומעלה" : ""}. מתחת ל-${rules.minHoleDiameterMm} מ״מ החור עלול להיסתם; מתחת ל-${rules.minHoleClosedMm} מ״מ הוא ייסתם.` +
          (closed > 0 && small.length > 1 ? ` ${closed === 1 ? "אחד מהם" : `${closed} מהם`} מתחת ל-${rules.minHoleClosedMm} מ״מ.` : ""),
        fix: "enlargeHoles",
        fixTargetMm: rules.minHoleDiameterMm,
        fixLabelHe: `הגדל ל-${rules.minHoleDiameterMm} מ״מ`,
        fixHintHe: `ההגדלה קודחת כל חור קטן לקוטר ${rules.minHoleDiameterMm} מ״מ לאורך הציר שלו. אם הדופן שסביב החור יורדת מתחת למינימום, החלק נשאר כפי שהיה.`,
        overlay: "mark",
        markTriangles: unique(small.map((r) => r.wallTriangles)),
        instances: small.map((r) => vec(r.center)),
        holes: small.map(holeRef),
        focusMm: vec(small[0].center),
      });
    }
    const deep = holes.filter((r) => r.blind && r.depthMm > rules.blindHoleDepthRatio * r.radiusMm * 2 * 1.01);
    if (deep.length > 0) {
      const worst = deep.reduce((a, b) => (a.depthMm / a.radiusMm > b.depthMm / b.radiusMm ? a : b));
      const d = worst.radiusMm * 2;
      findings.push({
        id: "deep-blind-hole",
        severity: "warn",
        titleHe: "חור עיוור עמוק",
        detailHe: `${deep.length > 1 ? `${deep.length} חורים עיוורים עמוקים. העמוק ביותר: ` : ""}חור Ø${mm(d)} בעומק ${mm(worst.depthMm)} מ״מ (פי ${(worst.depthMm / d).toFixed(1)} מהקוטר). קשה לנקות ממנו אבקה.`,
        fix: null,
        fixHintHe: `הפתרון: להפוך את החור לעובר, להרחיב אותו, או לקצר אותו לעומק של עד ${mm(rules.blindHoleDepthRatio * d)} מ״מ (פי ${rules.blindHoleDepthRatio} מהקוטר) בתוכנת התכן. אם החור חייב להישאר, ציינו זאת לניקוי ידני.`,
        overlay: "mark",
        markTriangles: unique(deep.map((r) => r.wallTriangles)),
        instances: deep.map((r) => vec(r.center)),
        focusMm: vec(worst.center),
      });
    }
    // A pin is a round boss at least as long as it is wide.
    const pins = rims.filter((r) => r.kind === "boss" && r.depthMm >= r.radiusMm * 2 * 0.99);
    const thin = pins.filter((r) => {
      const d = r.radiusMm * 2;
      return d < rules.minPinDiameterMm * 0.99 || (d < rules.minLongPinDiameterMm * 0.99 && r.depthMm > rules.longPinLengthMm);
    });
    if (thin.length > 0) {
      const worst = thin.reduce((a, b) => (a.radiusMm < b.radiusMm ? a : b));
      const d = worst.radiusMm * 2;
      const long = worst.depthMm > rules.longPinLengthMm;
      const need = long ? rules.minLongPinDiameterMm : rules.minPinDiameterMm;
      findings.push({
        id: "thin-pin",
        severity: "warn",
        titleHe: "פין דק",
        detailHe: `${thin.length > 1 ? `${thin.length} פינים דקים. הדק ביותר: ` : ""}פין Ø${mm(d)} באורך ${mm(worst.depthMm)} מ״מ. ${long ? `מתחת ל-${rules.minLongPinDiameterMm} מ״מ באורך כזה הוא נשבר בניקוי.` : `מתחת ל-${rules.minPinDiameterMm} מ״מ הוא שביר מאוד.`}`,
        fix: null,
        fixHintHe: `הפתרון: לעבות את הפין ל-${need} מ״מ לפחות בתוכנת התכן${long ? `, או לקצר אותו מתחת ל-${rules.longPinLengthMm} מ״מ` : ""}. רדיוס בבסיס הפין מפחית את הסיכון לשבר.`,
        overlay: "mark",
        markTriangles: unique(thin.map((r) => r.wallTriangles)),
        instances: thin.map((r) => vec(r.center)),
        focusMm: vec(worst.center),
      });
    }
    const details = triangleCount <= 400_000 ? findSmallDetails(mesh, adj, planarRegions(mesh, adj), rules.minEmbossMm) : [];
    if (details.length > 0) {
      const lowest = Math.min(...details.map((d) => d.heightMm));
      findings.push({
        id: "small-emboss",
        severity: "warn",
        titleHe: "פרט מובלט או מוטבע קטן מדי",
        detailHe: `${details.length === 1 ? "פרט אחד" : `${details.length} פרטים`} בגובה ${mm(lowest)} מ״מ${details.length > 1 ? " ומעלה" : ""}; מתחת ל-${rules.minEmbossMm} מ״מ הם נמחקים בניקוי.`,
        fix: null,
        fixHintHe: `הפתרון: להגדיל את גובה ההבלטה או עומק ההטבעה ל-${rules.minEmbossMm} מ״מ לפחות בתוכנת התכן. תווית חדשה אפשר להוסיף כאן, בשלב השיפור.`,
        overlay: "mark",
        markTriangles: unique(details.map((d) => d.triangles)),
        instances: details.slice(0, 20).map((d) => vec(d.center)),
        focusMm: vec(details[0].center),
      });
    }

    // Faces a few degrees off the bed print as visible layer steps.
    const cosFlat = Math.cos((2 * Math.PI) / 180);
    const cosShallow = Math.cos((rules.shallowFaceAngleDeg * Math.PI) / 180);
    const shallowArea = new Float64Array(UP_ROTATIONS.length);
    const shallowNow: number[] = [];
    let steepest = 90;
    for (let t = 0; t < triangleCount; t++) {
      if (adj.areas[t] <= 0) continue;
      for (let d = 0; d < UP_ROTATIONS.length; d += 2) {
        const up = UP_ROTATIONS[d].up;
        const dot = Math.abs(adj.normals[t * 3] * up[0] + adj.normals[t * 3 + 1] * up[1] + adj.normals[t * 3 + 2] * up[2]);
        if (dot < cosShallow || dot >= cosFlat) continue;
        shallowArea[d] += adj.areas[t];
        shallowArea[d + 1] += adj.areas[t];
        if (d === 0) {
          shallowNow.push(t);
          steepest = Math.min(steepest, (Math.acos(Math.min(1, dot)) * 180) / Math.PI);
        }
      }
    }
    if (shallowArea[0] > Math.max(25, mass.surfaceAreaMm2 * 0.02)) {
      let bestDir = 0;
      for (let d = 1; d < UP_ROTATIONS.length; d++) if (shallowArea[d] < shallowArea[bestDir] - 1e-9) bestDir = d;
      const helps = bestDir !== 0 && shallowArea[bestDir] < shallowArea[0] * 0.5;
      findings.push({
        id: "shallow-face",
        severity: helps ? "warn" : "info",
        titleHe: "פאה כמעט שטוחה",
        detailHe: `כ-${mm(shallowArea[0])} ממ״ר של פאות בזווית ${steepest.toFixed(0)}° ומעלה מהמצע (מתחת ל-${rules.shallowFaceAngleDeg}°): ייראו מדרגות שכבה.`,
        fix: helps ? "reorient" : null,
        fixRotation: helps ? UP_ROTATIONS[bestDir].m : undefined,
        fixLabelHe: helps ? `סובב: ${UP_ROTATIONS[bestDir].labelHe}` : undefined,
        fixHintHe: helps
          ? `הפתרון: לסובב את החלק כך ש-${UP_ROTATIONS[bestDir].labelHe}. בכיוון הזה נשארים ${mm(shallowArea[bestDir])} ממ״ר של פאות כאלה במקום ${mm(shallowArea[0])}.`
          : "אין כיוון ישר שמבטל את המדרגות בחלק הזה (משטח מעוגל). אם המשטח קוסמטי, הטו את החלק ב-20° ומעלה בקינון, או תכננו ליטוש.",
        overlay: "mark",
        markTriangles: new Uint32Array(shallowNow),
      });
    }
  }
  if (longestSide > 0 && longestSide < rules.tinyPartMm) {
    findings.push({
      id: "tiny-part",
      severity: "warn",
      titleHe: "חלק זעיר",
      detailHe: `הממד הגדול ביותר של החלק הוא ${mm(longestSide)} מ״מ, מתחת ל-${rules.tinyPartMm} מ״מ. חלק כזה הולך לאיבוד בפירוק העוגה ובניקוי בחול.`,
      fix: null,
      fixHintHe: "הפתרון: להדפיס אותו בתוך כלוב (בהגדרות הקינון), או לחבר כמה עותקים בגשר דק שנשבר אחרי הניקוי. בדקו גם את יחידות הקובץ: ייתכן שהחלק שורטט באינצ׳ים או בסנטימטרים.",
      overlay: null,
    });
  }

  // --- Volumetric checks ---------------------------------------------------
  progress(0.4, "ממיר לווקסלים");
  const voxelMm = chooseVoxelSize(mass.sizeMm, options.maxVoxels ?? 2_500_000, 0.25);
  const { grid, oddColumns } = voxelizeMesh(mesh, voxelMm, { padVoxels: 2 });
  // Column parity reads the region shared by two overlapping bodies as
  // EMPTY (inside both = outside). Filling body by body gives their union,
  // so an overlap is not reported as a sealed pocket of powder.
  const voxelBodies = bodiesWithVoids(mesh);
  if (voxelBodies.length > 1 && voxelBodies.length <= 64) {
    grid.data.fill(0);
    for (const body of voxelBodies) fillGridFromMesh(grid, body);
  }
  const columnCount = grid.nx * grid.ny;
  if (oddColumns > columnCount * 0.002 && topology.boundaryEdgeCount === 0 && selfIntersections === 0) {
    findings.push({
      id: "meshLeaky",
      severity: "warn",
      titleHe: "הרשת חותכת את עצמה",
      detailHe: "חלקים של המעטפת חודרים זה לזה, ולכן חישובי הנפח והמשקל כאן מקורבים. תיקון אוטומטי בונה את המעטפת מחדש.",
      fix: "repair",
      overlay: null,
    });
  }

  progress(0.55, "מחפש אזורים עבים");
  const depth = interiorDepthMm(grid);
  let maxDepth = 0;
  let deepest = 0;
  for (let i = 0; i < depth.length; i++) {
    if (depth[i] > maxDepth) {
      maxDepth = depth[i];
      deepest = i;
    }
  }
  const maxSectionMm = maxDepth * 2;
  const sectionThickness = sectionThicknessPerTriangle(mesh, grid, depth);
  if (maxSectionMm > rules.thickSectionWarnMm) {
    const i = deepest % grid.nx;
    const j = Math.floor(deepest / grid.nx) % grid.ny;
    const k = Math.floor(deepest / (grid.nx * grid.ny));
    findings.push({
      id: "thickSection",
      severity: "warn",
      titleHe: "אזור עבה מדי",
      detailHe: `החתך העבה ביותר הוא כ-${mm(maxSectionMm)} מ״מ. מעל ${rules.thickSectionWarnMm} מ״מ החומר מתקרר לא אחיד, ונוצרות שקיעות ועיוותים. ריקון או שריג פנימי פותרים זאת וגם חוסכים משקל.`,
      fix: "hollow",
      overlay: "thick",
      focusMm: {
        x: grid.origin.x + (i + 0.5) * voxelMm,
        y: grid.origin.y + (j + 0.5) * voxelMm,
        z: grid.origin.z + (k + 0.5) * voxelMm,
      },
    });
  }

  progress(0.7, "מחפש אבקה כלואה");
  const sealed = findTrappedCavities(grid, 0);
  // Ignore voids a couple of voxels big: they are voxelization noise.
  const realSealed = sealed.cavities.filter((c) => c.voxelCount >= 8);
  let trappedVolume = realSealed.reduce((s, c) => s + c.volumeMm3, 0);
  let cavities = realSealed;
  if (realSealed.length > 0) {
    findings.push({
      id: "trappedPowder",
      severity: "error",
      titleHe: "אבקה כלואה בחלל סגור",
      // A pocket of a few cubic millimetres must not read as "0.00 cm³, 0.00 g".
      detailHe:
        trappedVolume < 100
          ? `יש ${realSealed.length === 1 ? "חלל סגור זעיר אחד" : `${realSealed.length} חללים סגורים זעירים`}, בנפח כולל של כ-${Math.max(1, Math.round(trappedVolume))} ממ״ק. האבקה שבתוכם לא תצא; המשקל שהיא מוסיפה זניח, אבל החלק אינו נקי.`
          : `יש ${realSealed.length === 1 ? "חלל סגור אחד" : `${realSealed.length} חללים סגורים`} בנפח כולל של ${mm(trappedVolume / 1000)} סמ״ק. האבקה שבתוכם לא תצא, והחלק ישקול כ-${mm(massGrams(trappedVolume, material.powderBulkDensityGCm3))} גרם יותר.`,
      fix: "drain",
      overlay: null,
      focusMm: realSealed[0].centroid,
    });
  } else {
    const narrow = findTrappedCavities(grid, rules.minPowderPassageMm);
    const realNarrow = narrow.cavities.filter((c) => c.volumeMm3 > Math.max(50, voxelMm ** 3 * 30));
    if (realNarrow.length > 0) {
      trappedVolume = realNarrow.reduce((s, c) => s + c.volumeMm3, 0);
      cavities = realNarrow;
      findings.push({
        id: "trappedPowder",
        severity: "warn",
        titleHe: "פינוי אבקה קשה",
        detailHe: `יש חללים שנפתחים החוצה רק במעבר צר מ-${rules.minPowderPassageMm} מ״מ (כ-${mm(trappedVolume / 1000)} סמ״ק). ייתכן שהאבקה לא תתפנה מהם בניקוי.`,
        fix: "drain",
        overlay: null,
        focusMm: realNarrow[0].centroid,
      });
    } else {
      trappedVolume = 0;
    }
  }

  // --- Bodies (F-33) -------------------------------------------------------
  progress(0.85, "בודק גופים נפרדים");
  const bodyReport = analyzeBodies(mesh, { nearMm: rules.minBodyClearanceMm, exactOverlap: options.exactOverlap });
  const bodies = bodyReport.bodies;
  if (bodies.length > 1) {
    const overlapping = bodyReport.pairs.filter((q) => q.overlapMm3 > 0);
    const close = bodyReport.pairs.filter((q) => q.overlapMm3 === 0 && q.gapMm < rules.minBodyClearanceMm);
    // Faces of either body that lie at the interface of a pair.
    const markPairs = (pairs: BodyPair[], reachMm: number): Uint32Array | undefined => {
      if (triangleCount > 300_000) return undefined;
      const marked: number[] = [];
      const trees = new Map<number, MeshBvh>();
      const tree = (i: number): MeshBvh => trees.get(i) ?? (trees.set(i, new MeshBvh(bodies[i].mesh)), trees.get(i) as MeshBvh);
      for (let t = 0; t < triangleCount; t++) {
        const c = triCentre(t);
        for (const q of pairs) {
          const da = tree(q.a).closestPoint(c), db = tree(q.b).closestPoint(c);
          if (da && db && Math.max(da.distanceSq, db.distanceSq) <= reachMm * reachMm) {
            marked.push(t);
            break;
          }
        }
      }
      return new Uint32Array(marked);
    };
    if (overlapping.length > 0) {
      const worst = overlapping.reduce((a, b) => (a.overlapMm3 > b.overlapMm3 ? a : b));
      const total = overlapping.reduce((sum, q) => sum + q.overlapMm3, 0);
      const marks = markPairs(overlapping, Math.max(rules.minBodyClearanceMm, Math.cbrt(worst.overlapMm3)));
      findings.push({
        id: "bodies-overlap",
        severity: "warn",
        titleHe: "גופים חופפים",
        detailHe:
          `גוף ${worst.a + 1} וגוף ${worst.b + 1} חופפים ב-${(worst.overlapMm3 / 1000).toFixed(2)} סמ״ק.` +
          (overlapping.length > 1 ? ` בסך הכול ${overlapping.length} זוגות חופפים, ${(total / 1000).toFixed(2)} סמ״ק.` : "") +
          " תוכנת ההדפסה עלולה לספור את האזור המשותף פעמיים, והמשקל כאן מוטה כלפי מעלה.",
        fix: "unionBodies",
        fixLabelHe: "אחד את הגופים",
        fixHintHe: "האיחוד ממזג את הגופים החופפים לגוף אחד ומסיר את הנפח הכפול. הצורה החיצונית אינה משתנה.",
        overlay: marks ? "mark" : null,
        markTriangles: marks,
        instances: overlapping.map((q) => q.at),
        focusMm: worst.at,
      });
    }
    if (close.length > 0) {
      const worst = close.reduce((a, b) => (a.gapMm < b.gapMm ? a : b));
      const marks = markPairs(close, rules.minBodyClearanceMm);
      findings.push({
        id: "bodyClearance",
        severity: "warn",
        titleHe: "גופים קרובים מדי זה לזה",
        detailHe: `הקובץ מכיל ${bodies.length} גופים. המרחק הקטן ביותר בין גוף ${worst.a + 1} לגוף ${worst.b + 1}: ${mm(worst.gapMm)} מ״מ (מינימום ${rules.minBodyClearanceMm}). מתחת לזה הגופים מתאחים בהדפסה.`,
        fix: "separate",
        fixHintHe: `הפתרון: להפריד את הגופים לחלקים נפרדים; הקינון ימקם כל אחד במרווח התקין. אם אלה חלקים נעים שמודפסים מורכבים, יש להגדיל את המרווח ל-${rules.minBodyClearanceMm} מ״מ בתוכנת התכן.`,
        overlay: marks ? "mark" : null,
        markTriangles: marks,
        instances: close.map((q) => q.at),
        focusMm: worst.at,
      });
    }
    if (overlapping.length === 0 && close.length === 0) {
      findings.push({
        id: "multiBody",
        severity: "info",
        titleHe: `הקובץ מכיל ${bodies.length} גופים נפרדים`,
        detailHe: "הם יודפסו יחד כיחידה אחת. אם אלה חלקים שונים, עדיף לטעון כל אחד בנפרד כדי שהקינון יוכל לסדר אותם.",
        fix: "separate",
        fixHintHe: "הפתרון: להפריד את הגופים לחלקים נפרדים ברשימת הקינון.",
        overlay: null,
      });
    }
  }

  // --- Narrow gaps --------------------------------------------------------
  const gapWidth = measureGapWidth(mesh, bvh);
  let gapArea = 0;
  let narrowest = Infinity;
  for (let t = 0; t < gapWidth.length; t++) {
    if (gapWidth[t] < rules.minBodyClearanceMm) {
      gapArea += walls.area[t];
      if (gapWidth[t] < narrowest) narrowest = gapWidth[t];
    }
  }
  if (gapArea > minArea) {
    findings.push({
      id: "narrowGap",
      severity: "warn",
      titleHe: "מרווחים צרים מדי",
      detailHe: `כ-${mm(gapArea)} ממ״ר מהמשטח נמצאים מול משטח אחר של החלק במרחק קטן מ-${rules.minBodyClearanceMm} מ״מ (הצר ביותר ${mm(narrowest)} מ״מ). חריץ, ציר או חור צר כזה עלול להתאחות בהדפסה או להישאר מלא אבקה.`,
      fix: "widenGap",
      fixTargetMm: rules.minBodyClearanceMm,
      fixHintHe: `ההרחבה המינימלית הנחוצה: ${mm(rules.minBodyClearanceMm - narrowest)} מ״מ במקום הצר ביותר (מ-${mm(narrowest)} ל-${rules.minBodyClearanceMm} מ״מ), על חשבון הדפנות שמשני צידי המרווח.`,
      overlay: "gap",
    });
  }

  // --- Warp ----------------------------------------------------------------
  // Judged on the typical WALL, not the bounding box: a 300 mm cover with a
  // 20 mm rim is a thin part, and it is the one that comes out bowed.
  const longest = Math.max(mass.sizeMm.x, mass.sizeMm.y, mass.sizeMm.z);
  const finite: { t: number; a: number }[] = [];
  let finiteArea = 0;
  for (let t = 0; t < walls.thickness.length; t++) {
    if (Number.isFinite(walls.thickness[t]) && walls.area[t] > 0) {
      finite.push({ t: walls.thickness[t], a: walls.area[t] });
      finiteArea += walls.area[t];
    }
  }
  finite.sort((p, q) => p.t - q.t);
  let typicalWall = longest;
  for (let i = 0, acc = 0; i < finite.length; i++) {
    acc += finite[i].a;
    if (acc >= finiteArea / 2) {
      typicalWall = finite[i].t;
      break;
    }
  }
  const slenderness = typicalWall > 0 ? longest / typicalWall : 0;
  const warpRisk = longest >= rules.warpMinLengthMm && slenderness >= rules.warpAspectRatio;
  const warpTargetMm = Math.ceil((longest / rules.warpAspectRatio) * 10 + 1) / 10;
  if (longest >= rules.warpMinLengthMm && slenderness >= rules.warpAspectRatio / 2) {
    findings.push({
      id: "warp",
      severity: warpRisk ? "warn" : "info",
      titleHe: warpRisk ? "סיכון לעיוות" : "חלק גדול ודק-דופן",
      // No orientation advice here on purpose: the reviewers disagreed on
      // whether such parts print better flat or tilted, so neither is claimed.
      detailHe: `אורך ${mm(longest)} מ״מ ודופן טיפוסית ${mm(typicalWall)} מ״מ. חלקים גדולים ודקי-דופן נוטים להתעקם בקירור. הקפידו על קירור מלא לפני הפירוק.`,
      // Thickening is offered only where it is a modest change; asking a
      // 2 mm cover to become 8 mm thick is a redesign, not a fix.
      fix: !warpRisk ? null : warpTargetMm <= Math.max(typicalWall * 2, 3) ? "thicken" : null,
      fixTargetMm: warpTargetMm,
      fixHintHe:
        // Below the risk line the typical wall is already as thick as the
        // rule asks: there is nothing to thicken, and saying so is the hint.
        !warpRisk
          ? `אין מה לתקן בחלק: הדופן הטיפוסית (${mm(typicalWall)} מ״מ) עבה מספיק לאורך הזה. החלק קרוב לתחום הסיכון, ולכן כדאי לקנן אותו שטוח ולתת לו קירור מלא.`
          : warpTargetMm <= Math.max(typicalWall * 2, 3)
          ? `הפתרון: לעבות את הדפנות הדקות ל-${warpTargetMm.toFixed(1)} מ״מ, העובי שמוציא חלק באורך הזה מתחום הסיכון. החלק יהיה כבד יותר; החלופה היא צלעות חיזוק.`
          : `הפתרון: להוסיף בתוכנת התכן צלעות חיזוק לאורך הצלע הארוכה, או לחלק את החלק לשניים קצרים מ-${rules.warpMinLengthMm} מ״מ. עיבוי הדופן לבדו אינו מעשי כאן: נדרשים ${warpTargetMm.toFixed(1)} מ״מ במקום ${mm(typicalWall)}.`,
      overlay: null,
    });
  }

  progress(1, "הבדיקה הסתיימה");
  const order: Record<Severity, number> = { error: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warnCount = findings.filter((f) => f.severity === "warn").length;
  return {
    mass,
    triangleCount,
    bodyCount: Math.max(1, bodies.length),
    weightGrams: massGrams(mass.volumeMm3, material.partDensityGCm3),
    trappedPowderGrams: realSealed.length > 0 ? massGrams(trappedVolume, material.powderBulkDensityGCm3) : 0,
    chamberFit: fit.fit,
    minWallMm: walls.minMm,
    maxSectionMm,
    cavities,
    findings,
    wallThickness: walls.thickness,
    sectionThickness,
    gapWidth,
    warpRisk,
    usableChamberMm: v,
    voxelMm,
    errorCount,
    warnCount,
    printable: errorCount === 0,
  };
}
