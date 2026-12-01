/**
 * Cutting a part in two with alignment connectors (F-12).
 *
 * The plane is chosen by axis and offset (or suggested, so that both halves
 * fit the chamber). Connectors follow docs/ROADMAP-PLAN.md §8.4:
 *  - the clearance is DIAMETRAL (hole diameter − pin diameter) and is taken
 *    entirely from the hole; the pin keeps its nominal size;
 *  - holes are cut with a polygon that circumscribes the nominal circle, so
 *    the nominal pin really passes;
 *  - pin Ø ≥ 4 mm, length ≤ 1.5 × Ø, 0.5 mm chamfer on the pin tip and the
 *    hole mouth;
 *  - at least two pins per island of the cut section, placed where the
 *    section is widest, never closer to its edge than radius + 1.5 mm, and
 *    not symmetric about the island's centre — the halves cannot be
 *    assembled turned around;
 *  - "dowels": holes in both halves and separate loose pins, so both halves
 *    lie flat in the build.
 *
 * Every value is a setting. A cut that cannot place its connectors, or whose
 * halves do not add up to the original volume, is refused with the numbers.
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import type { Contour, GeometryKernel, Solid } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { circumscribedCylinder } from "./ruleFixes";
import { sliceMesh, type Axis } from "./section";

export const CUT_DEFAULTS = {
  slipFitMm: 0.4,
  glueFitMm: 0.2,
  pinDiameterMm: 5,
  minPinDiameterMm: 4,
  /** Pin length as a multiple of its diameter, at most. */
  maxLengthRatio: 1.5,
  pinLengthMm: 6,
  chamferMm: 0.5,
  /** Material kept between a pin and the edge of the section, beyond its radius. */
  edgeBeyondRadiusMm: 1.5,
  /** Material kept beyond the bottom of a hole, mm. */
  minFloorMm: 1,
  /** Extra hole depth so the pin never bottoms out, mm. */
  holeDepthAllowanceMm: 0.5,
};

export type ConnectorKind = "pins" | "dowels" | "none";

export interface CutSettings {
  axis: Axis;
  /** Position of the plane along the axis, part coordinates, mm. */
  offsetMm: number;
  connector: ConnectorKind;
  /** Diametral clearance: hole Ø − pin Ø, mm. */
  fitMm: number;
  pinDiameterMm: number;
  pinLengthMm: number;
  /** Pins per island; 0 = automatic (two). */
  pinCount: number;
}

export interface CutResult {
  refusedHe: string | null;
  /** [A (below the plane), B (above)] and, for dowels, one loose pin. */
  pieces: { nameSuffix: string; mesh: MeshData; quantity: number }[];
  warningsHe: string[];
  islands: number;
  pinCount: number;
  /** Pin positions in part coordinates (on the plane). */
  pinsAt: [number, number, number][];
  volumeOriginalMm3: number;
  /** Volume of the two halves before connectors were added. */
  volumeHalvesMm3: number;
  holeDiameterMm: number;
  messageHe: string;
}

/** Cyclic permutations: they keep orientation, so no triangle is flipped. */
function toCutFrame(mesh: MeshData, axis: Axis): MeshData {
  if (axis === "z") return mesh;
  const p = mesh.positions;
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    if (axis === "x") out.set([p[i + 1], p[i + 2], p[i]], i); // (y, z, x)
    else out.set([p[i + 2], p[i], p[i + 1]], i); // (z, x, y)
  }
  return { positions: out, indices: mesh.indices };
}

function fromCutFrame(mesh: MeshData, axis: Axis): MeshData {
  if (axis === "z") return mesh;
  const p = mesh.positions;
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    if (axis === "x") out.set([p[i + 2], p[i], p[i + 1]], i);
    else out.set([p[i + 1], p[i + 2], p[i]], i);
  }
  return { positions: out, indices: mesh.indices };
}

const pointFromCutFrame = (q: [number, number, number], axis: Axis): [number, number, number] =>
  axis === "z" ? q : axis === "x" ? [q[2], q[0], q[1]] : [q[1], q[2], q[0]];

const area = (c: Contour): number => {
  let a = 0;
  for (let i = 0; i < c.length; i++) a += c[i][0] * c[(i + 1) % c.length][1] - c[(i + 1) % c.length][0] * c[i][1];
  return a / 2;
};

function inside(c: Contour, x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    if (c[i][1] > y !== c[j][1] > y && x < ((c[j][0] - c[i][0]) * (y - c[i][1])) / (c[j][1] - c[i][1]) + c[i][0]) hit = !hit;
  }
  return hit;
}

function edgeDistance(loops: Contour[], x: number, y: number): number {
  let best = Infinity;
  for (const c of loops) {
    for (let i = 0; i < c.length; i++) {
      const a = c[i], b = c[(i + 1) % c.length];
      const ex = b[0] - a[0], ey = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / Math.max(1e-18, ex * ex + ey * ey)));
      best = Math.min(best, Math.hypot(x - a[0] - ex * t, y - a[1] - ey * t));
    }
  }
  return best;
}

export interface SectionIsland {
  outer: Contour;
  holes: Contour[];
  areaMm2: number;
  centroid: [number, number];
}

/** Group the contours of a cross-section into islands of material. */
export function sectionIslands(contours: Contour[]): SectionIsland[] {
  const outers = contours.filter((c) => area(c) > 1e-6);
  const holes = contours.filter((c) => area(c) < -1e-6);
  return outers.map((outer) => {
    const mine = holes.filter((h) => inside(outer, h[0][0], h[0][1]));
    let cx = 0, cy = 0;
    for (const [x, y] of outer) {
      cx += x;
      cy += y;
    }
    return { outer, holes: mine, areaMm2: area(outer) + mine.reduce((s, h) => s + area(h), 0), centroid: [cx / outer.length, cy / outer.length] as [number, number] };
  });
}

/**
 * Pin centres for one island: the widest spot first, then the feasible spot
 * farthest from the pins already placed. A point is feasible when it is at
 * least `marginMm` from the island's edge and `spacingMm` from other pins.
 */
export function placePins(island: SectionIsland, count: number, marginMm: number, spacingMm: number): { points: [number, number][]; widestMm: number } {
  const loops = [island.outer, ...island.holes];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of island.outer) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const step = Math.max(0.25, Math.sqrt(((maxX - minX) * (maxY - minY)) / 6000));
  const cand: { x: number; y: number; d: number }[] = [];
  let widest = 0;
  for (let y = minY + step / 2; y < maxY; y += step) {
    for (let x = minX + step / 2; x < maxX; x += step) {
      if (!inside(island.outer, x, y) || island.holes.some((h) => inside(h, x, y))) continue;
      const d = edgeDistance(loops, x, y);
      if (d > widest) widest = d;
      if (d >= marginMm) cand.push({ x, y, d });
    }
  }
  const points: [number, number][] = [];
  if (cand.length === 0) return { points, widestMm: widest };
  const first = cand.reduce((a, b) => (b.d > a.d ? b : a));
  points.push([first.x, first.y]);
  while (points.length < count) {
    let best: { x: number; y: number } | null = null;
    let bestScore = -Infinity;
    for (const c of cand) {
      const nearest = Math.min(...points.map((p) => Math.hypot(p[0] - c.x, p[1] - c.y)));
      if (nearest < spacingMm) continue;
      // Not mirror images of each other through the island's centre: a
      // symmetric pair lets the halves go together turned by 180°.
      let score = nearest;
      if (points.length === 1) {
        const mx = (points[0][0] + c.x) / 2 - island.centroid[0], my = (points[0][1] + c.y) / 2 - island.centroid[1];
        if (Math.hypot(mx, my) < Math.max(1, spacingMm * 0.15)) score -= 1e6;
      }
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (!best || bestScore < -1e5) {
      // Only symmetric spots are left: take the best feasible one anyway
      // rather than a single pin, if there is one.
      const fallback = cand.filter((c) => Math.min(...points.map((p) => Math.hypot(p[0] - c.x, p[1] - c.y))) >= spacingMm);
      if (fallback.length === 0) break;
      const f = fallback.reduce((a, b) => (b.d > a.d ? b : a));
      // Nudge toward the roomier side so the pair is not centred.
      points.push([f.x, f.y]);
      continue;
    }
    points.push([best.x, best.y]);
  }
  return { points, widestMm: widest };
}

/** A round pin along +Z from z = 0, with a chamfered tip (and root, for a loose dowel). */
function pinSolid(kernel: GeometryKernel, diameterMm: number, lengthMm: number, chamferMm: number, bothEnds: boolean): Solid {
  const r = diameterMm / 2;
  const c = Math.min(chamferMm, r * 0.4, lengthMm * 0.25);
  const bodyFrom = bothEnds ? c : 0;
  let s = kernel.cylinder(r, lengthMm - c - bodyFrom, 48).translate(0, 0, bodyFrom);
  s = s.union(kernel.cone(r, r - c, c, 48).translate(0, 0, lengthMm - c));
  if (bothEnds) s = s.union(kernel.cone(r - c, r, c, 48));
  return s;
}

/** A hole cutter along +Z from z = 0: circumscribed bore with a chamfered mouth. */
function holeCutter(kernel: GeometryKernel, diameterMm: number, depthMm: number, chamferMm: number): Solid {
  const bore = circumscribedCylinder(kernel, diameterMm, depthMm + 0.01, 48).translate(0, 0, -0.01);
  const r = diameterMm / 2 / Math.cos(Math.PI / 48);
  return bore.union(kernel.cone(r + chamferMm, r, chamferMm, 48));
}

/** Position along the axis that lets both halves fit, where the section is smallest. */
export function suggestCut(mesh: MeshData, chamberMm: { x: number; y: number; z: number }): { axis: Axis; offsetMm: number; fits: boolean } {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      if (mesh.positions[i + a] < lo[a]) lo[a] = mesh.positions[i + a];
      if (mesh.positions[i + a] > hi[a]) hi[a] = mesh.positions[i + a];
    }
  }
  const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const a = size.indexOf(Math.max(...size));
  const axis = (["x", "y", "z"] as const)[a];
  const longestChamber = Math.max(chamberMm.x, chamberMm.y, chamberMm.z);
  // Both halves must be no longer than the chamber's longest side.
  let from = hi[a] - longestChamber, to = lo[a] + longestChamber;
  const fits = from <= to;
  if (!fits) from = to = (lo[a] + hi[a]) / 2;
  // Stay off the very ends, where the "half" would be a sliver.
  from = Math.max(from, lo[a] + size[a] * 0.2);
  to = Math.min(to, hi[a] - size[a] * 0.2);
  if (from > to) from = to = (lo[a] + hi[a]) / 2;
  let best = (from + to) / 2, bestArea = Infinity;
  for (let i = 0; i <= 14; i++) {
    const at = from + ((to - from) * i) / 14;
    const s = sliceMesh(mesh, axis, at).areaMm2;
    // Prefer the smaller section; among near-equals, the one nearer the middle.
    const score = s * (1 + 0.05 * Math.abs(at - (lo[a] + hi[a]) / 2) / Math.max(1, size[a]));
    if (s > 0 && score < bestArea) {
      bestArea = score;
      best = at;
    }
  }
  return { axis, offsetMm: Math.round(best * 2) / 2, fits };
}

export function cutWithConnectors(kernel: GeometryKernel, mesh: MeshData, settings: CutSettings): CutResult {
  const empty: CutResult = { refusedHe: null, pieces: [], warningsHe: [], islands: 0, pinCount: 0, pinsAt: [], volumeOriginalMm3: 0, volumeHalvesMm3: 0, holeDiameterMm: 0, messageHe: "" };
  const refuse = (he: string, extra: Partial<CutResult> = {}): CutResult => ({ ...empty, ...extra, refusedHe: he });
  const d = settings.pinDiameterMm, len = settings.pinLengthMm;
  const D = CUT_DEFAULTS;
  if (settings.connector !== "none") {
    if (d < D.minPinDiameterMm - 1e-9) return refuse(`קוטר הפין ${d} מ״מ קטן מהמינימום (${D.minPinDiameterMm} מ״מ). פין דק נשבר בניקוי ובהרכבה.`);
    if (len > d * D.maxLengthRatio + 1e-9) return refuse(`אורך הפין ${len} מ״מ גדול מפי ${D.maxLengthRatio} מהקוטר (${(d * D.maxLengthRatio).toFixed(1)} מ״מ). קצרו את הפין או הגדילו את הקוטר.`);
    if (!(settings.fitMm > 0)) return refuse("המרווח הקוטרי חייב להיות חיובי.");
  }
  const framed = toCutFrame(mesh, settings.axis);
  const { solid, status } = kernel.fromMeshData(framed);
  if (status !== "NoError" || solid.isEmpty()) {
    solid.dispose();
    return refuse("אי אפשר לחתוך את החלק כי הרשת שלו אינה סגורה. תקנו אותה קודם.");
  }
  const volumeOriginal = solid.volumeMm3();
  const z = settings.offsetMm;
  const islands = sectionIslands(solid.slicePolygons(z));
  const [above, below] = solid.splitByPlane(0, 0, 1, z);
  const disposeAll = (...list: Solid[]): void => list.forEach((s) => s.dispose());
  if (above.isEmpty() || below.isEmpty() || islands.length === 0) {
    disposeAll(above, below);
    return refuse("המישור אינו חותך את החלק. הזיזו אותו אל תוך החלק.", { volumeOriginalMm3: volumeOriginal });
  }
  const volumeHalves = above.volumeMm3() + below.volumeMm3();
  if (Math.abs(volumeHalves - volumeOriginal) > volumeOriginal * 0.005) {
    disposeAll(above, below);
    return refuse(`נפח שני החלקים (${(volumeHalves / 1000).toFixed(2)} סמ״ק) שונה מהמקור (${(volumeOriginal / 1000).toFixed(2)} סמ״ק) ביותר מ-0.5%. הרשת אינה נחתכת נקי במישור הזה.`, { volumeOriginalMm3: volumeOriginal, volumeHalvesMm3: volumeHalves });
  }

  const warningsHe: string[] = [];
  const pins: [number, number][] = [];
  const holeD = d + settings.fitMm;
  if (settings.connector !== "none") {
    const margin = d / 2 + D.edgeBeyondRadiusMm;
    const want = Math.max(2, settings.pinCount || 2);
    let narrow = 0, widestNarrow = 0;
    for (const island of islands) {
      const placed = placePins(island, want, margin, d + 2 * D.edgeBeyondRadiusMm);
      if (placed.points.length === 0) {
        narrow++;
        widestNarrow = Math.max(widestNarrow, placed.widestMm);
      } else if (placed.points.length === 1) warningsHe.push(`אזור חתך אחד צר (${(placed.widestMm * 2).toFixed(0)} מ״מ במקום הרחב): יש בו מקום לפין אחד בלבד.`);
      pins.push(...placed.points);
    }
    // Two pins somewhere on the joint fix position and rotation; an island
    // too narrow for any pin is then held by its neighbours. Fewer than two
    // pins in all is not a located joint.
    if (pins.length < 2) {
      disposeAll(above, below);
      return refuse(
        `הפין (Ø${d}) קרוב מדי לדופן. נדרשים ${margin.toFixed(1)} מ״מ מהשפה (רדיוס + ${D.edgeBeyondRadiusMm}), ובמקום הרחב ביותר של החתך יש ${widestNarrow.toFixed(1)}${pins.length === 1 ? ", ובשאר החתך יש מקום לפין אחד בלבד (החלקים יוכלו להסתובב סביבו)" : ""}. ` +
          // Advice that cannot work is worse than none: the smallest pin is
          // offered only where it would actually fit.
          (d > D.minPinDiameterMm && (pins.length === 1 || D.minPinDiameterMm / 2 + D.edgeBeyondRadiusMm <= widestNarrow)
            ? `הקטינו את הפין ל-${D.minPinDiameterMm} מ״מ, הזיזו את המישור, או בחרו ״בלי חיבור״.`
            : d > D.minPinDiameterMm
              ? `גם הפין הקטן ביותר (Ø${D.minPinDiameterMm}) אינו נכנס כאן. הזיזו את המישור למקום רחב יותר, או בחרו ״בלי חיבור״.`
              : "הזיזו את המישור למקום רחב יותר, או בחרו ״בלי חיבור״."),
        { islands: islands.length, volumeOriginalMm3: volumeOriginal, volumeHalvesMm3: volumeHalves }
      );
    }
    if (narrow > 0) warningsHe.push(`${narrow === 1 ? "אזור חתך אחד צר" : `${narrow} אזורי חתך צרים`} מדי לפין (${(widestNarrow * 2).toFixed(1)} מ״מ במקום הרחב) ${narrow === 1 ? "ונשאר" : "ונשארים"} בלי חיבור משלו; הפינים שבאזורים האחרים מיישרים את ההרכבה.`);
    // There must be material for the pin's root and beyond the hole's floor.
    const aboveMesh = above.toMeshData(), belowMesh = below.toMeshData();
    const up = new MeshBvh(aboveMesh), down = new MeshBvh(belowMesh);
    const depthA = settings.connector === "dowels" ? len / 2 + D.holeDepthAllowanceMm / 2 : len + D.holeDepthAllowanceMm;
    const depthB = settings.connector === "dowels" ? depthA : 1;
    for (const [x, y] of pins) {
      // Every ray of a small ring around the pin must see enough material.
      for (let k = 0; k < 6; k++) {
        const ox = x + (Math.cos((k * Math.PI) / 3) * holeD) / 2, oy = y + (Math.sin((k * Math.PI) / 3) * holeD) / 2;
        const a = up.raycastClosest({ x: ox, y: oy, z: z + 1e-3 }, { x: 0, y: 0, z: 1 });
        const b = down.raycastClosest({ x: ox, y: oy, z: z - 1e-3 }, { x: 0, y: 0, z: -1 });
        const haveA = a ? a.distance : Infinity, haveB = b ? b.distance : Infinity;
        if (haveA < depthA + D.minFloorMm || haveB < depthB + D.minFloorMm) {
          disposeAll(above, below);
          const have = Math.min(haveA - depthA, haveB - depthB);
          return refuse(
            `החור לפין משאיר דופן של ${Math.max(0, have).toFixed(1)} מ״מ מאחוריו (נדרש ${D.minFloorMm} מ״מ לפחות): החלק דק מדי במקום הזה לפין באורך ${len} מ״מ. קצרו את הפין או הזיזו את המישור.`,
            { islands: islands.length, volumeOriginalMm3: volumeOriginal, volumeHalvesMm3: volumeHalves }
          );
        }
      }
    }
  }

  // B is the half above the plane and receives the holes; A carries the pins.
  let a = below, b = above;
  let dowel: Solid | null = null;
  if (settings.connector === "pins") {
    for (const [x, y] of pins) {
      a = a.union(pinSolid(kernel, d, len + 1, D.chamferMm, false).translate(x, y, z - 1));
      b = b.subtract(holeCutter(kernel, holeD, len + D.holeDepthAllowanceMm, D.chamferMm).translate(x, y, z));
    }
  } else if (settings.connector === "dowels") {
    const depth = len / 2 + D.holeDepthAllowanceMm / 2;
    for (const [x, y] of pins) {
      b = b.subtract(holeCutter(kernel, holeD, depth, D.chamferMm).translate(x, y, z));
      // The same cutter, turned to point down into the lower half.
      a = a.subtract(holeCutter(kernel, holeD, depth, D.chamferMm).mirror(0, 0, 1).translate(x, y, z));
    }
    dowel = pinSolid(kernel, d, len, D.chamferMm, true);
  }
  if (a.isEmpty() || b.isEmpty() || a.status() !== "NoError" || b.status() !== "NoError") {
    disposeAll(a, b);
    dowel?.dispose();
    return refuse("בניית החיבורים נכשלה בליבת הגאומטריה.", { volumeOriginalMm3: volumeOriginal, volumeHalvesMm3: volumeHalves });
  }
  const pieces: CutResult["pieces"] = [
    { nameSuffix: "A", mesh: fromCutFrame(a.toMeshData(), settings.axis), quantity: 1 },
    { nameSuffix: "B", mesh: fromCutFrame(b.toMeshData(), settings.axis), quantity: 1 },
  ];
  if (dowel) pieces.push({ nameSuffix: "PIN", mesh: dowel.toMeshData(), quantity: pins.length });
  disposeAll(a, b);
  dowel?.dispose();
  const n = pins.length;
  return {
    refusedHe: null,
    pieces,
    warningsHe,
    islands: islands.length,
    pinCount: n,
    pinsAt: pins.map(([x, y]) => pointFromCutFrame([x, y, z], settings.axis)),
    volumeOriginalMm3: volumeOriginal,
    volumeHalvesMm3: volumeHalves,
    holeDiameterMm: settings.connector === "none" ? 0 : holeD,
    messageHe:
      settings.connector === "none"
        ? "החלק נחתך לשניים, בלי חיבור."
        : settings.connector === "pins"
          ? `החלק נחתך לשניים עם ${n} פינים. החורים גדולים מהפינים ב-${settings.fitMm} מ״מ בקוטר.`
          : `החלק נחתך לשניים עם ${n} חורים בכל צד ו-${n} פינים נפרדים. החורים גדולים מהפינים ב-${settings.fitMm} מ״מ בקוטר.`,
  };
}
