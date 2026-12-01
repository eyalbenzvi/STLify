/**
 * Shrink-wrap (F-03): a new closed surface drawn around a mesh that the
 * ordinary repair could not close.
 *
 * NEVER automatic. It changes the customer's geometry — it rounds concave
 * corners, closes narrow slots and fills internal voids — so the caller must
 * show the proposal (deviation map, volume change, list of what closed) and
 * get an explicit acceptance before the part is replaced (gate G1b).
 *
 * Method (docs/ROADMAP-PLAN.md §8.3). Column parity cannot be trusted on an
 * open mesh, so inside/outside is decided by reachability instead:
 *
 *   1. mark the voxels the surface passes through; EDT gives every voxel its
 *      distance d to the surface (refined with the exact point-to-triangle
 *      distance near the threshold);
 *   2. flood the OUTSIDE from the grid boundary through {d > r}. A hole or a
 *      slot narrower than 2r cannot be entered, which is what closes it;
 *   3. a second EDT measures the distance D to the flooded set; the solid is
 *      {D > r}. Growing the outside back by r returns the surface to where
 *      the mesh is, except where step 2 could not get in;
 *   4. next to the real surface the sign is corrected by testing whether the
 *      segment to a decided neighbour crosses a triangle, and the magnitude
 *      is the exact distance — so flat faces come back where they were
 *      instead of half a voxel off;
 *   5. marching tetrahedra (the kernel's level set) extracts the surface.
 *
 * Acceptance is measured, not assumed. "Original → wrap" asks whether the
 * wrap LOST anything: for points on the original surface it is the distance
 * to the wrap, counted as zero for a point the wrap contains (the wall of a
 * hole that closed is inside the wrap, not lost). It must not exceed one
 * voxel, otherwise the wrap is refused. "Wrap → original" asks what the wrap
 * ADDED: it is large exactly where something was closed, and is reported
 * separately together with the list of what closed.
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import type { GeometryKernel } from "@/lib/geometry/kernel";
import { signedMeshVolume, type MeshData } from "@/lib/geometry/meshData";
import { analyzeTopology } from "@/lib/geometry/repair/topology";
import { distanceToSources } from "@/lib/voxel/distance";
import { createGrid, trilinearSampler, type VoxelGrid } from "@/lib/voxel/grid";
import { fillGridFromMesh, markSurfaceVoxels } from "@/lib/voxel/voxelize";
import { bodiesWithVoids } from "./bodies";
import { buildAdjacency, findCircularRims } from "./features";

/** Process defaults; every one is a setting the caller may override. */
export const SHRINK_WRAP_DEFAULTS = {
  /** Preferred voxel, mm (§8.2: ≤ 0.15 mm when the part size allows). */
  voxelMm: 0.15,
  /** Voxel budget of the grid. */
  maxVoxels: 8_000_000,
  /** Closing radius r, in voxels: openings narrower than 2r close. */
  closingRadiusVoxels: 1.5,
  /** Largest allowed original→wrap distance, in voxels. */
  maxDeviationVoxels: 1,
  /** A wrap of a closed part that loses more than this share of its volume is refused. */
  maxVolumeLoss: 0.03,
};

export interface ClosedFeature {
  kind: "meshHole" | "roundHole" | "gap" | "cavity";
  /** Diameter, width or perimeter (meshHole), mm; volume for a cavity, mm³. */
  sizeMm: number;
  at: { x: number; y: number; z: number };
  labelHe: string;
}

export interface ShrinkWrapResult {
  /** The wrap, or null when it was refused. */
  mesh: MeshData | null;
  refusedHe: string | null;
  voxelMm: number;
  /** True when the requested voxel had to be enlarged to fit the budget. */
  voxelRaised: boolean;
  /** Largest distance from the ORIGINAL surface to the wrap, mm. */
  originalToWrapMm: number;
  /** Largest distance from the WRAP to the original surface, mm. */
  wrapToOriginalMm: number;
  /** Per wrap triangle: distance to the original, mm (the colour map). */
  deviationMm: Float32Array | null;
  volumeBeforeMm3: number;
  /** False when the original was open, so its volume is only indicative. */
  volumeBeforeReliable: boolean;
  /**
   * False when the original was open: what closed is then found from the
   * surface alone, and the list may be incomplete.
   */
  closedListComplete: boolean;
  volumeAfterMm3: number;
  closed: ClosedFeature[];
  triangleCount: number;
}

export interface ShrinkWrapOptions {
  voxelMm?: number;
  maxVoxels?: number;
  closingRadiusVoxels?: number;
  maxDeviationVoxels?: number;
  onProgress?: (fraction: number, labelHe: string) => void;
  /** Yield to the worker's message loop; throws when the job is cancelled. */
  checkpoint?: () => Promise<void>;
}

/** The smallest voxel the budget allows for a mesh of this size, mm. */
export function smallestWrapVoxelMm(sizeMm: { x: number; y: number; z: number }, maxVoxels = SHRINK_WRAP_DEFAULTS.maxVoxels): number {
  // Solve (sx/h + pad)(sy/h + pad)(sz/h + pad) = maxVoxels for h by bisection.
  const pad = 10;
  const count = (h: number): number => (sizeMm.x / h + pad) * (sizeMm.y / h + pad) * (sizeMm.z / h + pad);
  let lo = 1e-3, hi = Math.max(sizeMm.x, sizeMm.y, sizeMm.z, 1);
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (count(mid) > maxVoxels) lo = mid;
    else hi = mid;
  }
  return Math.ceil(hi * 100) / 100;
}

function floodFromBoundary(nx: number, ny: number, nz: number, passable: Uint8Array): Uint8Array {
  const reached = new Uint8Array(nx * ny * nz);
  const stack = new Int32Array(nx * ny * nz);
  const slab = nx * ny;
  let top = 0;
  const push = (i: number): void => {
    if (passable[i] && !reached[i]) {
      reached[i] = 1;
      stack[top++] = i;
    }
  };
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) push(i + nx * (j + ny * k));
      }
    }
  }
  while (top > 0) {
    const q = stack[--top];
    const i = q % nx, j = Math.floor(q / nx) % ny, k = Math.floor(q / slab);
    if (i > 0) push(q - 1);
    if (i < nx - 1) push(q + 1);
    if (j > 0) push(q - nx);
    if (j < ny - 1) push(q + nx);
    if (k > 0) push(q - slab);
    if (k < nz - 1) push(q + slab);
  }
  return reached;
}

/** Points spread over the surface: vertices, centroids, and a grid on large triangles. */
function surfaceSamples(mesh: MeshData, spacingMm: number, cap: number): Float32Array {
  const p = mesh.positions;
  const idx = mesh.indices;
  const out: number[] = [];
  const vStride = Math.max(1, Math.ceil(p.length / 3 / cap));
  for (let v = 0; v < p.length / 3; v += vStride) out.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);
  const tStride = Math.max(1, Math.ceil(idx.length / 3 / cap));
  for (let t = 0; t < idx.length / 3; t += tStride) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const longest = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz));
    const n = Math.min(12, Math.max(1, Math.round(longest / spacingMm)));
    for (let s = 0; s <= n; s++) {
      for (let q = 0; q <= n - s; q++) {
        // Strictly inside the triangle, so shared edges are not sampled twice.
        const fu = (s + 1 / 3) / (n + 1), fv = (q + 1 / 3) / (n + 1);
        out.push(p[a] + ux * fu + vx * fv, p[a + 1] + uy * fu + vy * fv, p[a + 2] + uz * fu + vz * fv);
      }
    }
  }
  return new Float32Array(out);
}

export async function shrinkWrap(kernel: GeometryKernel, mesh: MeshData, options: ShrinkWrapOptions = {}): Promise<ShrinkWrapResult> {
  const progress = options.onProgress ?? (() => {});
  const checkpoint = options.checkpoint ?? (async () => {});
  const rVox = options.closingRadiusVoxels ?? SHRINK_WRAP_DEFAULTS.closingRadiusVoxels;
  const maxVoxels = options.maxVoxels ?? SHRINK_WRAP_DEFAULTS.maxVoxels;
  const maxDevVox = options.maxDeviationVoxels ?? SHRINK_WRAP_DEFAULTS.maxDeviationVoxels;

  const bvh = new MeshBvh(mesh);
  const b = bvh.bounds();
  const size = { x: b.max.x - b.min.x, y: b.max.y - b.min.y, z: b.max.z - b.min.z };
  const floor = smallestWrapVoxelMm(size, maxVoxels);
  const asked = options.voxelMm ?? SHRINK_WRAP_DEFAULTS.voxelMm;
  const h = Math.max(asked, floor);
  const topology = analyzeTopology(mesh);
  let volumeBefore = Math.abs(signedMeshVolume(mesh));
  const base: ShrinkWrapResult = {
    mesh: null,
    refusedHe: null,
    voxelMm: h,
    voxelRaised: h > asked + 1e-9,
    originalToWrapMm: 0,
    wrapToOriginalMm: 0,
    deviationMm: null,
    volumeBeforeMm3: volumeBefore,
    volumeBeforeReliable: topology.boundaryEdgeCount === 0,
    closedListComplete: topology.boundaryEdgeCount === 0,
    volumeAfterMm3: 0,
    closed: [],
    triangleCount: 0,
  };
  if (mesh.indices.length === 0) return { ...base, refusedHe: "אין ברשת משולשים." };

  // --- 1. surface voxels and distance to the surface -----------------------
  progress(0.05, "מסמן משטח");
  const pad = Math.ceil(rVox) + 3;
  const nx = Math.ceil(size.x / h) + pad * 2, ny = Math.ceil(size.y / h) + pad * 2, nz = Math.ceil(size.z / h) + pad * 2;
  const origin = {
    x: (b.min.x + b.max.x) / 2 - (nx * h) / 2,
    y: (b.min.y + b.max.y) / 2 - (ny * h) / 2,
    z: (b.min.z + b.max.z) / 2 - (nz * h) / 2,
  };
  const grid = createGrid(nx, ny, nz, h, origin);
  const total = nx * ny * nz;
  markSurfaceVoxels(grid, mesh, grid.data);
  await checkpoint();
  progress(0.15, "מחשב מרחקים");
  const dVox = distanceToSources(nx, ny, nz, grid.data);
  await checkpoint();

  const slab = nx * ny;
  const centre = (q: number): { x: number; y: number; z: number } => ({
    x: origin.x + ((q % nx) + 0.5) * h,
    y: origin.y + ((Math.floor(q / nx) % ny) + 0.5) * h,
    z: origin.z + (Math.floor(q / slab) + 0.5) * h,
  });
  /** Exact distance to the mesh, in voxels, computed on demand. */
  const exact = new Float32Array(total).fill(-1);
  const exactAt = (q: number): number => {
    if (exact[q] < 0) {
      const hit = bvh.closestPoint(centre(q));
      exact[q] = hit ? Math.sqrt(hit.distanceSq) / h : Infinity;
    }
    return exact[q];
  };

  // --- 2. flood the outside through {d > r} --------------------------------
  // The EDT is to voxel CENTRES of the marked layer, up to √3/2 voxel off
  // the true distance; near the threshold the exact distance decides.
  const passable = new Uint8Array(total);
  for (let q = 0; q < total; q++) {
    const d = dVox[q];
    if (d > rVox + 1) passable[q] = 1;
    else if (d > rVox - 1) passable[q] = exactAt(q) > rVox ? 1 : 0;
  }
  await checkpoint();
  const outside = floodFromBoundary(nx, ny, nz, passable);
  await checkpoint();

  // --- 3. distance back from the flooded outside ----------------------------
  progress(0.35, "מחשב מרחקים");
  const dOut = distanceToSources(nx, ny, nz, outside);
  await checkpoint();
  // D is measured between voxel centres of a staircase set, so it reads the
  // offset surface about 0.4 voxel far. psi > 0 = inside the wrap.
  const BIAS = 0.4;
  const field = new Float32Array(total);
  let insideCount = 0;
  for (let q = 0; q < total; q++) {
    field[q] = Number.isFinite(dOut[q]) ? dOut[q] - rVox - BIAS : rVox;
    if (field[q] > 0) insideCount++;
  }
  const widest = topology.boundaryLoops[0]?.perimeterMm ?? 0;
  /** The mesh has an opening the closing radius cannot bridge. */
  const tooOpenHe = (): string => {
    const need = Math.ceil((widest / Math.PI / (2 * rVox)) * 1.2 * 100) / 100;
    return (
      `העטיפה לא הוצעה: הרשת פתוחה מדי. בפתחים רחבים מ-${(2 * rVox * h).toFixed(2)} מ״מ החוץ נכנס פנימה, ולא נשאר נפח לעטוף.` +
      (widest > 0 ? ` הפתח הגדול ביותר בהיקף ${widest.toFixed(1)} מ״מ; סגרו אותו קודם בשלב ״סגירת חורים״, נסו גודל ווקסל של ${need} מ״מ לפחות, או בקשו מהלקוח קובץ תקין.` : "")
    );
  };
  if (insideCount === 0) return { ...base, refusedHe: tooOpenHe() };

  // --- 4. exact sign and magnitude next to the real surface -----------------
  progress(0.5, "מדייק את המעטפת ליד המשטח");
  const band: number[] = [];
  for (let q = 0; q < total; q++) if (Math.abs(field[q]) < 1.25 && dVox[q] <= 2.5) band.push(q);
  const decided = new Int8Array(total);
  for (let q = 0; q < total; q++) decided[q] = field[q] >= 0.6 ? 1 : field[q] <= -0.6 ? -1 : 0;
  const offsets = [1, -1, nx, -nx, slab, -slab];
  const dirs = [
    { x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 },
  ];
  /** Number of surface crossings on the segment from voxel q to its neighbour. */
  const crosses = (q: number, dir: number): boolean => {
    const hit = bvh.raycastClosest(centre(q), dirs[dir]);
    return !!hit && hit.distance <= h;
  };
  const sign = new Int8Array(total);
  for (let pass = 0; pass < 2; pass++) {
    for (let n = 0; n < band.length; n++) {
      const q = band[n];
      if (decided[q] !== 0 || sign[q] !== 0) continue;
      let votes = 0;
      for (let dir = 0; dir < 6; dir++) {
        const o = q + offsets[dir];
        if (o < 0 || o >= total) continue;
        const known = decided[o] !== 0 ? decided[o] : pass === 1 ? sign[o] : 0;
        if (known === 0) continue;
        votes += crosses(q, dir) ? -known : known;
      }
      if (votes !== 0) sign[q] = votes > 0 ? 1 : -1;
      if ((n & 0x3fff) === 0) await checkpoint();
    }
  }
  for (const q of band) {
    const s = decided[q] !== 0 ? decided[q] : sign[q] !== 0 ? sign[q] : field[q] >= 0 ? 1 : -1;
    const dTrue = exactAt(q);
    // Where the mesh really is, its exact distance is the field. Where the
    // wrap bridges an opening the mesh is far away, and the closing field stays.
    const mag = dTrue <= Math.abs(field[q]) + 0.75 ? dTrue : Math.abs(field[q]);
    field[q] = s * Math.max(mag, 1e-4);
  }
  await checkpoint();

  // --- 5. level set ---------------------------------------------------------
  progress(0.65, "בונה מעטפת");
  const sample = trilinearSampler(grid, field, -rVox);
  const solid = kernel.levelSet(
    (pt) => sample(pt.x, pt.y, pt.z) * h,
    { min: { x: origin.x + h, y: origin.y + h, z: origin.z + h }, max: { x: origin.x + (nx - 1) * h, y: origin.y + (ny - 1) * h, z: origin.z + (nz - 1) * h } },
    h
  );
  if (solid.isEmpty() || solid.status() !== "NoError") {
    solid.dispose();
    return { ...base, refusedHe: "העטיפה לא הוצעה: לא נוצר גוף סגור מהרשת הזאת." };
  }
  const wrap = solid.toMeshData();
  const volumeAfter = solid.volumeMm3();
  solid.dispose();
  await checkpoint();

  // --- Deviation, both ways -------------------------------------------------
  progress(0.8, "מודד סטייה מהמקור");
  const wrapBvh = new MeshBvh(wrap);
  const samples = surfaceSamples(mesh, h * 2, 60_000);
  let o2w = 0;
  for (let i = 0; i < samples.length; i += 3) {
    // A point the wrap contains was covered, not lost.
    if (sample(samples[i], samples[i + 1], samples[i + 2]) > 0) continue;
    const hit = wrapBvh.closestPoint({ x: samples[i], y: samples[i + 1], z: samples[i + 2] });
    if (hit && hit.distanceSq > o2w) o2w = hit.distanceSq;
    if ((i & 0xffff) === 0) await checkpoint();
  }
  o2w = Math.sqrt(o2w);
  const wp = wrap.positions;
  const vertexDev = new Float32Array(wp.length / 3);
  let w2o = 0;
  for (let v = 0; v < vertexDev.length; v++) {
    const hit = bvh.closestPoint({ x: wp[v * 3], y: wp[v * 3 + 1], z: wp[v * 3 + 2] });
    vertexDev[v] = hit ? Math.sqrt(hit.distanceSq) : 0;
    if (vertexDev[v] > w2o) w2o = vertexDev[v];
    if ((v & 0x7fff) === 0) await checkpoint();
  }
  const triCount = wrap.indices.length / 3;
  const deviation = new Float32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    deviation[t] = Math.max(vertexDev[wrap.indices[t * 3]], vertexDev[wrap.indices[t * 3 + 1]], vertexDev[wrap.indices[t * 3 + 2]]);
  }

  const result: ShrinkWrapResult = {
    ...base,
    originalToWrapMm: o2w,
    wrapToOriginalMm: w2o,
    volumeAfterMm3: volumeAfter,
    triangleCount: triCount,
  };
  if (o2w > maxDevVox * h + 1e-6) {
    return {
      ...result,
      refusedHe: widest / Math.PI > 2 * rVox * h && o2w > 3 * h ? tooOpenHe() :
        `העטיפה לא הוצעה: הסטייה מהמקור היא ${o2w.toFixed(2)} מ״מ, יותר מ${maxDevVox === 1 ? "ווקסל אחד" : `-${maxDevVox} ווקסלים`} (${h.toFixed(2)}). ` +
        (h > floor + 1e-9
          ? `דפנות או פרטים דקים מהווקסל נעלמים בעטיפה; נסו גודל ווקסל קטן יותר (עד ${floor.toFixed(2)} מ״מ).`
          : "הקובץ שבור מכדי לשחזר אותו בביטחון, או שיש בו פרטים דקים מהווקסל הקטן ביותר האפשרי. בקשו מהלקוח קובץ תקין."),
    };
  }

  // The original on the same grid, filled body by body: parity over the
  // whole file would read the region shared by two overlapping bodies as
  // empty. Bodies that overlap are counted twice by the signed volume, so
  // there the voxel count of their union is the honest "before".
  let originalGrid: VoxelGrid | null = null;
  if (base.closedListComplete) {
    originalGrid = createGrid(nx, ny, nz, h, origin);
    const parts = bodiesWithVoids(mesh);
    for (const part of parts.length > 0 && parts.length <= 64 ? parts : [mesh]) fillGridFromMesh(originalGrid, part);
    if (parts.length > 1) {
      let count = 0;
      for (let q = 0; q < total; q++) count += originalGrid.data[q];
      const unionVolume = count * h ** 3;
      if (unionVolume < volumeBefore * 0.99) {
        volumeBefore = unionVolume;
        result.volumeBeforeMm3 = unionVolume;
        result.volumeBeforeReliable = false;
      }
    }
  }
  if (base.volumeBeforeReliable && volumeAfter < volumeBefore * (1 - SHRINK_WRAP_DEFAULTS.maxVolumeLoss)) {
    return {
      ...result,
      refusedHe:
        `העטיפה לא הוצעה: היא מאבדת ${(((volumeBefore - volumeAfter) / volumeBefore) * 100).toFixed(1)}% מנפח החלק. דפנות דקות מגודל הווקסל (${h.toFixed(2)} מ״מ) אינן שורדות את העטיפה.` +
        (h > floor + 1e-9 ? ` נסו גודל ווקסל קטן יותר (עד ${floor.toFixed(2)} מ״מ).` : " החלק הזה אינו מתאים לעטיפה."),
    };
  }

  // --- What closed ----------------------------------------------------------
  progress(0.92, "מאתר מה נסגר");
  const closed: ClosedFeature[] = [];
  for (const loop of topology.boundaryLoops.slice(0, 30)) {
    closed.push({ kind: "meshHole", sizeMm: loop.perimeterMm, at: loop.center, labelHe: `פתח או תפר פתוח ברשת, בהיקף ${loop.perimeterMm.toFixed(1)} מ״מ` });
  }
  const holeRims = mesh.indices.length / 3 <= 1_000_000 ? findCircularRims(mesh, buildAdjacency(mesh), null).filter((r) => r.kind === "hole") : [];
  if (base.closedListComplete) {
    // The original is closed, so column parity says which voxels it holds.
    // Whatever the wrap holds beyond that was ADDED: a slot, a hole or an
    // internal void that closed. Each connected lump is one entry.
    const original = originalGrid as VoxelGrid;
    const added = new Uint8Array(total);
    for (let q = 0; q < total; q++) added[q] = field[q] > 0.3 && !original.data[q] ? 1 : 0;
    const stack: number[] = [];
    const lumps: { n: number; x: number; y: number; z: number; reach: number; deep: number; open: boolean }[] = [];
    for (let seed = 0; seed < total; seed++) {
      if (!added[seed]) continue;
      added[seed] = 0;
      stack.push(seed);
      const lump = { n: 0, x: 0, y: 0, z: 0, reach: 0, deep: 0, open: false };
      while (stack.length > 0) {
        const q = stack.pop() as number;
        const c = centre(q);
        lump.n++;
        lump.x += c.x;
        lump.y += c.y;
        lump.z += c.z;
        if (lump.n <= 4000) lump.reach = Math.max(lump.reach, exactAt(q));
        if (field[q] > lump.deep) lump.deep = field[q];
        for (const off of offsets) {
          const o = q + off;
          if (o < 0 || o >= total) continue;
          if (added[o]) {
            added[o] = 0;
            stack.push(o);
          } else if (field[o] <= 0) lump.open = true;
        }
      }
      // A fill less than a voxel deep is the rounding of a concave corner,
      // which the deviation map shows; only real closures are listed.
      if (lump.n >= 4 && lump.deep >= 1) lumps.push(lump);
    }
    lumps.sort((p, q) => q.n - p.n);
    for (const lump of lumps.slice(0, 40)) {
      const at = { x: lump.x / lump.n, y: lump.y / lump.n, z: lump.z / lump.n };
      const volume = lump.n * h ** 3;
      const rim = holeRims.find((r) => {
        const dx = at.x - r.center[0], dy = at.y - r.center[1], dz = at.z - r.center[2];
        const along = dx * r.axisIn[0] + dy * r.axisIn[1] + dz * r.axisIn[2];
        const off = Math.hypot(dx - along * r.axisIn[0], dy - along * r.axisIn[1], dz - along * r.axisIn[2]);
        // Only a hole narrower than the closing width can have closed.
        return r.radiusMm <= rVox * h * 1.3 && off <= r.radiusMm && along >= -r.radiusMm && along <= r.depthMm + r.radiusMm;
      });
      if (rim) closed.push({ kind: "roundHole", sizeMm: rim.radiusMm * 2, at, labelHe: `חור Ø${(rim.radiusMm * 2).toFixed(2)} מ״מ` });
      else if (!lump.open) closed.push({ kind: "cavity", sizeMm: volume, at, labelHe: `חלל פנימי בנפח ${(volume / 1000).toFixed(2)} סמ״ק מולא` });
      else {
        const width = Math.max(lump.reach * 2 * h, h * 0.5);
        closed.push({ kind: "gap", sizeMm: width, at, labelHe: `חריץ או מרווח ברוחב כ-${width.toFixed(2)} מ״מ (${(volume / 1000).toFixed(2)} סמ״ק מולאו)` });
      }
    }
  } else {
    // An open original has no reliable inside, so only the surface can tell:
    // round holes whose mouth the wrap covers, and patches of wrap that sit
    // away from any original face.
    for (const rim of holeRims) {
      if (rim.radiusMm > rVox * h * 1.3) continue;
      const depth = Math.min(rim.radiusMm, rim.depthMm / 2);
      const at = { x: rim.center[0] + rim.axisIn[0] * depth, y: rim.center[1] + rim.axisIn[1] * depth, z: rim.center[2] + rim.axisIn[2] * depth };
      if (sample(at.x, at.y, at.z) > 0.25) {
        closed.push({ kind: "roundHole", sizeMm: rim.radiusMm * 2, at: { x: rim.center[0], y: rim.center[1], z: rim.center[2] }, labelHe: `חור Ø${(rim.radiusMm * 2).toFixed(2)} מ״מ` });
      }
    }
    const farLimit = Math.max(0.6 * h, 0.05);
    const parent = new Int32Array(wp.length / 3).fill(-1);
    const find = (v: number): number => {
      let r = v;
      while (parent[r] >= 0) r = parent[r];
      while (parent[v] >= 0) {
        const nxt = parent[v];
        parent[v] = r;
        v = nxt;
      }
      return r;
    };
    const far = new Uint8Array(triCount);
    for (let t = 0; t < triCount; t++) {
      if (deviation[t] <= farLimit) continue;
      far[t] = 1;
      const a = find(wrap.indices[t * 3]);
      for (const other of [wrap.indices[t * 3 + 1], wrap.indices[t * 3 + 2]]) {
        const o = find(other);
        if (o !== a) parent[o] = a;
      }
    }
    const groups = new Map<number, { dev: number; x: number; y: number; z: number; n: number }>();
    for (let t = 0; t < triCount; t++) {
      if (!far[t]) continue;
      const root = find(wrap.indices[t * 3]);
      let g = groups.get(root);
      if (!g) groups.set(root, (g = { dev: 0, x: 0, y: 0, z: 0, n: 0 }));
      const v = wrap.indices[t * 3] * 3;
      g.dev = Math.max(g.dev, deviation[t]);
      g.x += wp[v];
      g.y += wp[v + 1];
      g.z += wp[v + 2];
      g.n++;
    }
    const patches = [...groups.values()].filter((g) => g.n >= 6).sort((p, q) => q.dev - p.dev).slice(0, 30);
    for (const g of patches) {
      const at = { x: g.x / g.n, y: g.y / g.n, z: g.z / g.n };
      if (closed.some((c) => Math.hypot(c.at.x - at.x, c.at.y - at.y, c.at.z - at.z) < Math.max(c.kind === "meshHole" ? c.sizeMm / 3 : c.sizeMm, 3 * h))) continue;
      closed.push({ kind: "gap", sizeMm: g.dev * 2, at, labelHe: `חריץ או מרווח ברוחב כ-${(g.dev * 2).toFixed(2)} מ״מ` });
    }
  }
  progress(1, "ההצעה מוכנה");
  return { ...result, mesh: wrap, deviationMm: deviation, closed };
}
