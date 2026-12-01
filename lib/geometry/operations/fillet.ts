/**
 * Fillet and chamfer, by morphological rounding.
 *
 * Manifold has no per-edge fillet operator, so this uses the morphological
 * identity every solid modeller falls back on:
 *
 *   opening  (erode then dilate) rounds CONVEX edges  — an outside fillet
 *   closing  (dilate then erode) rounds CONCAVE edges — an inside fillet
 *
 * Rounding with a sphere gives a true radius; rounding with an octahedron
 * (the L1 ball) gives a flat 45-degree cut, which is a chamfer.
 *
 * BE HONEST ABOUT THE LIMITATION: this rounds EVERY edge of the selected
 * kind at once, not a hand-picked subset. That is a real difference from
 * Fusion's edge-select fillet, and the UI says so. It is still the tool
 * people reach for most, because "soften all the sharp edges on this part"
 * is the common case — and unlike a cosmetic shader it produces genuine
 * printable geometry.
 *
 * Minkowski cost grows steeply with triangle count, so the operation runs on
 * a simplified proxy and reports when it had to, exactly like hollow.ts.
 */

import { MeshBvh } from "../bvh";
import type { GeometryKernel, Solid } from "../kernel";
import type { MeshData } from "../meshData";
import { OpError } from "./layerOps";
import { countSealedVoids, MECH_SETTINGS } from "./mechCommon";

/** Triangle budget for the Minkowski operands. */
const PROXY_MAX_TRIS = 4000;
const PROXY_HARD_LIMIT = PROXY_MAX_TRIS * 5;

export type RoundingStyle = "fillet" | "chamfer";
export type RoundingScope = "convex" | "concave" | "both";

export interface FilletSettings {
  /** Radius (fillet) or leg length (chamfer), mm. */
  sizeMm: number;
  style: RoundingStyle;
  scope: RoundingScope;
  /** Facets on the rounding ball. Higher is smoother and much slower. */
  quality?: number;
}

export interface FilletOutcome {
  solid: Solid;
  warningsHe: string[];
  volumeBeforeMm3: number;
  volumeAfterMm3: number;
}

/**
 * The structuring element. A sphere rounds; an octahedron cuts a flat
 * 45-degree face, which reads as a chamfer on axis-aligned edges.
 */
function structuringElement(
  kernel: GeometryKernel,
  style: RoundingStyle,
  sizeMm: number,
  quality: number
): Solid {
  if (style === "fillet") {
    return kernel.sphere(sizeMm, Math.max(8, Math.min(quality, 32)));
  }
  // Octahedron: the convex hull of the six axis points at distance sizeMm.
  const points: Solid[] = [];
  const eps = sizeMm * 0.02;
  for (const [x, y, z] of [
    [sizeMm, 0, 0],
    [-sizeMm, 0, 0],
    [0, sizeMm, 0],
    [0, -sizeMm, 0],
    [0, 0, sizeMm],
    [0, 0, -sizeMm],
  ]) {
    points.push(kernel.box(eps, eps, eps, true).translate(x, y, z));
  }
  return kernel.unionAll(points).hull();
}

/** Simplify to something Minkowski can chew, reporting any loss of fidelity. */
function proxyFor(solid: Solid, sizeMm: number, warningsHe: string[]): Solid {
  let proxy = solid.duplicate();
  if (proxy.numTriangles() > PROXY_MAX_TRIS) {
    proxy = proxy.simplify(Math.min(sizeMm * 0.15, 0.3));
  }
  if (proxy.numTriangles() > PROXY_MAX_TRIS) {
    proxy = proxy.simplify(sizeMm * 0.4);
    warningsHe.push(
      "המודל מורכב מאוד — פרטים דקים עשויים להיטשטש בעיגול הקצוות"
    );
  }
  if (proxy.numTriangles() > PROXY_HARD_LIMIT) {
    proxy.dispose();
    throw new OpError("המודל מורכב מדי לעיגול קצוות בדפדפן", [
      "הפעילו ״פישוט״ על הרשת ונסו שוב",
      "או הקטינו את רדיוס העיגול",
    ]);
  }
  return proxy;
}

/**
 * Round the edges of a solid.
 *
 * Consumes `solid` and returns a new one.
 */
export function roundEdges(
  kernel: GeometryKernel,
  solid: Solid,
  settings: FilletSettings
): FilletOutcome {
  const size = settings.sizeMm;
  if (!(size > 0)) {
    solid.dispose();
    throw new OpError("רדיוס העיגול חייב להיות גדול מאפס");
  }
  const bounds = solid.boundingBox();
  const smallest = Math.min(
    bounds.max.x - bounds.min.x,
    bounds.max.y - bounds.min.y,
    bounds.max.z - bounds.min.z
  );
  if (size >= smallest / 2) {
    solid.dispose();
    throw new OpError(
      `רדיוס העיגול (${size} מ״מ) גדול מדי — הוא חייב להיות קטן ממחצית המידה הקטנה של הגוף (${(smallest / 2).toFixed(2)} מ״מ)`
    );
  }

  const warningsHe: string[] = [];
  const quality = settings.quality ?? 12;
  const volumeBefore = solid.volumeMm3();
  const proxy = proxyFor(solid, size, warningsHe);
  solid.dispose();

  let result = proxy;

  // Concave first: closing an already-opened solid would re-sharpen nothing,
  // but opening an already-closed one still rounds the outside correctly.
  if (settings.scope === "concave" || settings.scope === "both") {
    const ball = structuringElement(kernel, settings.style, size, quality);
    const grown = result.minkowskiSum(ball);
    const ball2 = structuringElement(kernel, settings.style, size, quality);
    result = grown.minkowskiDifference(ball2);
    if (result.isEmpty()) {
      result.dispose();
      throw new OpError("עיגול הפינות הפנימיות מחק את הגוף — הקטינו את הרדיוס");
    }
  }

  if (settings.scope === "convex" || settings.scope === "both") {
    const ball = structuringElement(kernel, settings.style, size, quality);
    const shrunk = result.minkowskiDifference(ball);
    if (shrunk.isEmpty()) {
      shrunk.dispose();
      throw new OpError(
        "רדיוס העיגול גדול מדי — הגוף נעלם בשלב הכיווץ. הקטינו את הרדיוס"
      );
    }
    const ball2 = structuringElement(kernel, settings.style, size, quality);
    result = shrunk.minkowskiSum(ball2);
  }

  if (result.status() !== "NoError" || result.isEmpty()) {
    result.dispose();
    throw new OpError("עיגול הקצוות נכשל — נסו רדיוס קטן יותר");
  }

  return {
    solid: result,
    warningsHe,
    volumeBeforeMm3: volumeBefore,
    volumeAfterMm3: result.volumeMm3(),
  };
}

// ---------------------------------------------------------------------------
// Open shell
// ---------------------------------------------------------------------------

export type ShellOpening = "top" | "bottom" | "front" | "back" | "left" | "right" | "none";

export interface ShellSettings {
  wallThicknessMm: number;
  /** Which face to leave open. "none" produces a sealed hollow body. */
  opening: ShellOpening;
}

export interface ShellOutcome {
  solid: Solid;
  warningsHe: string[];
  volumeBeforeMm3: number;
  volumeAfterMm3: number;
  /** Thinnest and thickest wall MEASURED between the cavity and the outside (mm). */
  minWallMm: number;
  maxWallMm: number;
  /** Cavities with no way out. Always 0 unless the opening is "none". */
  sealedVoids: number;
}

/** Facets of the eroding ball; more is rounder inside corners and much slower. */
const SHELL_BALL_SEGMENTS = 12;
/** The opening is cut this much past the cavity, so no skin is left over it (mm). */
const SHELL_OPENING_OVERCUT_MM = 0.01;
/** Cavity points sampled for the wall measurement. */
const SHELL_MEASURE_SAMPLES = 4000;

const OPENING_NAMES_HE: Record<Exclude<ShellOpening, "none">, string> = {
  top: "למעלה",
  bottom: "למטה",
  front: "קדימה",
  back: "אחורה",
  right: "ימין",
  left: "שמאל",
};

/**
 * The body the cavity is eroded with: a convex shape that CONTAINS the sphere
 * of radius `wall`, so no wall can come out thinner than `wall`.
 *
 * A tessellated sphere has its vertices on the sphere and its flats inside
 * it; eroding with that leaves walls up to several percent too thin. Scaling
 * it until its flats touch the sphere fixes that, and clipping it to the cube
 * around the sphere keeps axis-aligned walls at exactly `wall`.
 */
function erodingBall(kernel: GeometryKernel, wall: number): Solid {
  const unit = kernel.sphere(1, SHELL_BALL_SEGMENTS);
  const mesh = unit.toMeshData();
  let inradius = 1;
  const p = mesh.positions;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t] * 3;
    const b = mesh.indices[t + 1] * 3;
    const c = mesh.indices[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-12) continue;
    inradius = Math.min(inradius, Math.abs(nx * p[a] + ny * p[a + 1] + nz * p[a + 2]) / length);
  }
  const scale = wall / inradius;
  return unit.scale(scale, scale, scale).intersect(kernel.box(wall * 2, wall * 2, wall * 2, true));
}

/** Smallest and largest distance from the cavity surface to the outside surface. */
function measureWalls(outer: MeshData, cavity: MeshData): { min: number; max: number } {
  const bvh = new MeshBvh(outer);
  const vertexCount = cavity.positions.length / 3;
  const stride = Math.max(1, Math.floor(vertexCount / SHELL_MEASURE_SAMPLES));
  let min = Infinity;
  let max = 0;
  const sample = (x: number, y: number, z: number) => {
    const nearest = bvh.closestPoint({ x, y, z });
    if (!nearest) return;
    const distance = Math.sqrt(nearest.distanceSq);
    if (distance < min) min = distance;
    if (distance > max) max = distance;
  };
  const p = cavity.positions;
  for (let i = 0; i < vertexCount; i += stride) sample(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
  // Triangle centres too: on a concave outside the nearest point need not be
  // under a vertex.
  const triangleCount = cavity.indices.length / 3;
  const triangleStride = Math.max(1, Math.floor(triangleCount / SHELL_MEASURE_SAMPLES));
  for (let t = 0; t < triangleCount; t += triangleStride) {
    const a = cavity.indices[t * 3] * 3;
    const b = cavity.indices[t * 3 + 1] * 3;
    const c = cavity.indices[t * 3 + 2] * 3;
    sample((p[a] + p[b] + p[c]) / 3, (p[a + 1] + p[b + 1] + p[c + 1]) / 3, (p[a + 2] + p[b + 2] + p[c + 2]) / 3);
  }
  return { min, max };
}

/**
 * Hollow a solid and cut an opening in one face — the difference between a
 * sealed hollow blob and an actual box, cup or tray.
 *
 * `hollow.ts` can only produce sealed cavities (which then need a drain
 * hole); this produces a usable open container.
 *
 * ACCEPTANCE (F-24), checked on the result and refused otherwise:
 *  - the thinnest MEASURED wall is at least the requested thickness;
 *  - with an opening, no sealed void is left (powder would be trapped in it),
 *    which is what happens when the opening does not reach the cavity.
 *
 * Consumes `solid`.
 */
export function shellSolid(
  kernel: GeometryKernel,
  solid: Solid,
  settings: ShellSettings
): ShellOutcome {
  const wall = settings.wallThicknessMm;
  if (!(wall > 0)) {
    solid.dispose();
    throw new OpError("עובי הדופן חייב להיות גדול מאפס");
  }
  const bounds = solid.boundingBox();
  const smallest = Math.min(
    bounds.max.x - bounds.min.x,
    bounds.max.y - bounds.min.y,
    bounds.max.z - bounds.min.z
  );
  if (wall >= smallest / 2) {
    solid.dispose();
    throw new OpError(
      `עובי הדופן (${wall} מ״מ) גדול מדי ביחס לגוף — המקסימום הוא ${(smallest / 2).toFixed(2)} מ״מ`
    );
  }

  const warningsHe: string[] = [];
  const volumeBefore = solid.volumeMm3();
  const detailed = solid.duplicate();
  const outerMesh = solid.toMeshData();
  const proxy = proxyFor(solid, wall, warningsHe);
  solid.dispose();

  // The cavity is eroded from the PROXY, which may sit up to its simplify
  // tolerance inside the real surface: erode by that much more, so the wall
  // measured against the real surface still holds.
  let proxySlack = 0;
  if (proxy.numTriangles() !== detailed.numTriangles()) {
    const bvh = new MeshBvh(outerMesh);
    const proxyMesh = proxy.toMeshData();
    for (let i = 0; i < proxyMesh.positions.length; i += 3) {
      const nearest = bvh.closestPoint({ x: proxyMesh.positions[i], y: proxyMesh.positions[i + 1], z: proxyMesh.positions[i + 2] });
      if (nearest) proxySlack = Math.max(proxySlack, Math.sqrt(nearest.distanceSq));
    }
  }
  const erode = wall + proxySlack;

  const cavity = proxy.minkowskiDifference(erodingBall(kernel, erode));
  if (cavity.isEmpty()) {
    cavity.dispose();
    detailed.dispose();
    throw new OpError("עובי הדופן גדול מדי — לא נותר חלל פנימי");
  }
  const walls = measureWalls(outerMesh, cavity.toMeshData());

  let result = detailed.subtract(cavity);

  if (settings.opening !== "none") {
    // Cut a slab off the chosen face, down to the cavity, so it is exposed.
    const sizeX = bounds.max.x - bounds.min.x;
    const sizeY = bounds.max.y - bounds.min.y;
    const sizeZ = bounds.max.z - bounds.min.z;
    const pad = Math.max(sizeX, sizeY, sizeZ);
    const half = erode + SHELL_OPENING_OVERCUT_MM;
    let cutter: Solid;
    switch (settings.opening) {
      case "top":
        cutter = kernel.box(pad * 2, pad * 2, half * 2, true).translate(0, 0, bounds.max.z);
        break;
      case "bottom":
        cutter = kernel.box(pad * 2, pad * 2, half * 2, true).translate(0, 0, bounds.min.z);
        break;
      case "right":
        cutter = kernel.box(half * 2, pad * 2, pad * 2, true).translate(bounds.max.x, 0, 0);
        break;
      case "left":
        cutter = kernel.box(half * 2, pad * 2, pad * 2, true).translate(bounds.min.x, 0, 0);
        break;
      case "back":
        cutter = kernel.box(pad * 2, half * 2, pad * 2, true).translate(0, bounds.max.y, 0);
        break;
      case "front":
        cutter = kernel.box(pad * 2, half * 2, pad * 2, true).translate(0, bounds.min.y, 0);
        break;
    }
    result = result.subtract(cutter);
  }

  if (result.status() !== "NoError" || result.isEmpty()) {
    result.dispose();
    throw new OpError("החילול נכשל — נסו עובי דופן קטן יותר");
  }

  // --- acceptance -----------------------------------------------------------
  const sealedVoids = countSealedVoids(result.toMeshData());
  if (settings.opening !== "none" && sealedVoids > 0) {
    result.dispose();
    throw new OpError(
      `הקליפה לא נוצרה. הפתח שבחרתם (${OPENING_NAMES_HE[settings.opening]}) אינו מגיע ${
        sealedVoids > 1 ? `לכל החללים הפנימיים, ונשארו ${sealedVoids} חללים סגורים` : "לחלל הפנימי, ונשאר חלל סגור"
      } שאבקה תיכלא בו. בחרו פאה גדולה יותר.`,
      ["בחרו פאה אחרת כפתח", "או הקטינו את עובי הדופן"]
    );
  }
  if (walls.min < wall - MECH_SETTINGS.shellMeasureToleranceMm) {
    result.dispose();
    const suggestion = Math.max(0.1, Math.floor(walls.min * 10) / 10);
    throw new OpError(
      `הקליפה לא נוצרה. הדופן הנמדדת יורדת ל-${walls.min.toFixed(2)} מ״מ, פחות מהעובי המבוקש (${wall} מ״מ). הקטינו את העובי המבוקש ל-${suggestion} מ״מ.`,
      [`הקטינו את עובי הדופן ל-${suggestion} מ״מ`]
    );
  }
  if (settings.opening === "none") {
    warningsHe.push("הקליפה סגורה: נשאר חלל פנימי בלי פתח. בהדפסת אבקה האבקה תיכלא בו; הוסיפו פתח או חור ניקוז.");
  }

  return {
    solid: result,
    warningsHe,
    volumeBeforeMm3: volumeBefore,
    volumeAfterMm3: result.volumeMm3(),
    minWallMm: walls.min,
    maxWallMm: walls.max,
    sealedVoids,
  };
}
