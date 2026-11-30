/**
 * Strength analysis of a part: mesh in, a verdict a non-specialist can read
 * out.
 *
 * The solver (fea.ts) answers a narrow numerical question exactly. This file
 * is where that answer is made HONEST: it picks a resolution the browser can
 * afford, reports the peak stress away from the artificial fixture and load
 * bands (a fully fixed band on a coarse grid is a stress singularity, not a
 * finding), and turns every situation in which the linear model should not
 * be trusted into an explicit Hebrew warning. docs/MJF-PLAN.md §4.5: the
 * result is an engineering estimate, never a design sign-off.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataBounds } from "@/lib/geometry/meshData";
import type { MjfMaterialProfile } from "@/lib/mjf/profiles";
import { interiorDepthMm } from "@/lib/voxel/distance";
import { chooseVoxelSize, createGrid, type VoxelGrid } from "@/lib/voxel/grid";
import { voxelizeMesh } from "@/lib/voxel/voxelize";
import {
  G_CM3_TO_TONNE_MM3,
  scaleFeaResult,
  solveFea,
  type FeaOptions,
  type FeaResult,
  type FeaVec3,
} from "./fea";
import {
  buildBoundaryConditions,
  describeScenarioHe,
  dropEquivalentG,
  type RegionOptions,
  type ScenarioBoundaryConditions,
  type StrengthScenario,
} from "./scenarios";

export interface StrengthOptions extends FeaOptions, RegionOptions {
  /** Upper bound on solid voxels (elements). Default 120 000. */
  maxElements?: number;
  /** Finest voxel allowed, mm. Default 0.3. */
  minVoxelMm?: number;
  /** Safety factor the verdict is judged against. Default 2. */
  requiredSafetyFactor?: number;
  /**
   * Per-voxel stiffness multiplier for a homogenised lattice region; receives
   * the analysis grid. Multiplied with the boundary fill fraction.
   */
  stiffnessScale?: (grid: VoxelGrid) => Float32Array | undefined;
}

/**
 * How far the numbers can be trusted.
 *  - "ok": nothing the tool knows of undermines the result.
 *  - "limited": usable for comparison, not for a margin — resolution too
 *    coarse somewhere, approximate geometry, an approximate scenario.
 *  - "invalid": the linear model does not apply to this load; no verdict.
 */
export type StrengthReliability = "ok" | "limited" | "invalid";

export interface StrengthResult {
  /**
   * Peak von Mises stress, MPa: the headline number. Taken outside the
   * fixture and load bands, EXCEPT for a drop, where the impact band is the
   * very place damage happens and is therefore included.
   */
  maxVonMisesMpa: number;
  /** Peak anywhere, including the bands (usually a singularity). */
  rawMaxVonMisesMpa: number;
  maxDisplacementMm: number;
  /** Peak equivalent strain outside the bands (fraction, not percent). */
  maxStrain: number;
  rawMaxStrain: number;
  /**
   * strength / stress for rigid materials. For flexible ones the SMALLER of
   * strength / stress and break strain / strain: every scenario here is
   * force-controlled, so the stress is what equilibrium fixes, and a strain
   * criterion alone lets a part pass at many times its tensile strength.
   */
  safetyFactor: number;
  /** Which quantity governs the safety factor. */
  criterion: "stress" | "strain";
  requiredSafetyFactor: number;
  /** False whenever `reliability` is "invalid": no verdict is not a pass. */
  passes: boolean;
  reliability: StrengthReliability;
  /** Why the reliability is not "ok" (machine-readable; the text is in `warningsHe`). */
  reliabilityReasons: string[];
  /** True for a drop: the factor is a comparative index, not a verdict. */
  comparativeOnly: boolean;
  /** strength / required safety factor, MPa: the "red" end of a stress map. */
  allowableMpa: number;
  /** Centre of the critical voxel, mm (null when nothing is stressed). */
  criticalPoint: FeaVec3 | null;
  /**
   * Elements across the thinnest direction of the wall at the critical
   * point. Stress is sampled at element centres, so with n elements through
   * a bent wall the surface stress is under-read by roughly 1/n.
   */
  elementsThroughCriticalWall: number;
  voxelMm: number;
  elementCount: number;
  excludedVoxelCount: number;
  converged: boolean;
  iterations: number;
  residual: number;
  strainEnergyNmm: number;
  /** Drop scenario only: equivalent static deceleration in g. */
  dropEquivalentG: number | null;
  /** Part mass used by the analysis, grams. */
  massGrams: number;
  /** Von Mises stress per mesh triangle, MPa (NaN where it could not be sampled). */
  triangleStressMpa: Float32Array;
  /** 1 per mesh triangle lying in the held band. */
  fixedTriangles: Uint8Array;
  /** 1 per mesh triangle lying in the loaded band (all 0 for body loads). */
  loadTriangles: Uint8Array;
  /** Area of the held band projected onto its side, mm². */
  fixedAreaMm2: number;
  /** Area of the loaded band projected onto its side, mm². */
  loadAreaMm2: number;
  /** Sum of the applied nodal forces, N (zero for gravity and drop). */
  totalForceN: FeaVec3;
  /** True when the voxelization hit leaky columns (open mesh): geometry is approximate. */
  leakyMesh: boolean;
  warningsHe: string[];
  /** Standing assumptions the reader should know; not warnings. */
  notesHe: string[];
  summaryHe: string;
}

/** What a scenario would hold and load on a part, without solving. */
export interface RegionPreview {
  fixedTriangles: Uint8Array;
  loadTriangles: Uint8Array;
  fixedAreaMm2: number;
  loadAreaMm2: number;
  totalForceN: FeaVec3;
  voxelMm: number;
  warningsHe: string[];
}

const NOTE_Z_DIRECTION_HE =
  "החישוב מניח את הכיוון החלש (Z). בחלקים עם קליפסים, לשוניות או צירים גמישים, " +
  "נעלו את כיוון ההדפסה בטבלת הקינון כך שהלשונית שוכבת במישור XY.";
const WARN_SMALL_REGION_HE = "האזור שנבחר נוגע רק בחלק קטן מהצד; בדקו שזה האזור הנכון";

function formatFactor(value: number): string {
  if (!Number.isFinite(value)) return "גבוה מאוד";
  return value >= 100 ? "מעל 100" : value.toFixed(value >= 10 ? 0 : 1);
}

/** Share of solid voxels sitting in features at most two voxels thick. */
function thinFeatureFraction(grid: VoxelGrid): number {
  const { nx, ny, nz, voxelMm: h, data } = grid;
  const depth = interiorDepthMm(grid);
  let solid = 0;
  let thin = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const v = i + nx * (j + ny * k);
        if (!data[v]) continue;
        solid++;
        // A voxel is "thin" when neither it nor a face neighbour is a full
        // voxel below the surface: the wall there is one or two voxels thick
        // and cannot represent bending.
        if (depth[v] >= h) continue;
        // All 26 neighbours: the edge and corner voxels of a solid block
        // have their deep neighbour on a diagonal, and they are not walls.
        let deepNeighbour = false;
        for (let dk = -1; dk <= 1 && !deepNeighbour; dk++) {
          for (let dj = -1; dj <= 1 && !deepNeighbour; dj++) {
            for (let di = -1; di <= 1; di++) {
              const ii = i + di, jj = j + dj, kk = k + dk;
              if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= nz) continue;
              if (depth[ii + nx * (jj + ny * kk)] >= h) {
                deepNeighbour = true;
                break;
              }
            }
          }
        }
        if (!deepNeighbour) thin++;
      }
    }
  }
  return solid === 0 ? 0 : thin / solid;
}

/**
 * Share of the material that is finer than the mesh: volume in partly
 * filled elements with no completely filled element anywhere around them.
 * The skin of a solid block always has a full element behind it; the walls
 * of a lattice thinner than an element never do. (The test is "not full",
 * not "under half full": a 0.5 mm fin sampled on the half-size grid reads as
 * exactly half full about as often as not.)
 */
function unresolvedFraction(grid: VoxelGrid, fill: Float32Array): number {
  const { nx, ny, nz } = grid;
  let total = 0;
  let loose = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const f = fill[i + nx * (j + ny * k)];
        if (f <= 0) continue;
        total += f;
        if (f >= 0.999) continue;
        let anchored = false;
        for (let dk = -1; dk <= 1 && !anchored; dk++) {
          for (let dj = -1; dj <= 1 && !anchored; dj++) {
            for (let di = -1; di <= 1; di++) {
              const ii = i + di, jj = j + dj, kk = k + dk;
              if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= nz) continue;
              if (fill[ii + nx * (jj + ny * kk)] >= 0.999) {
                anchored = true;
                break;
              }
            }
          }
        }
        if (!anchored) loose += f;
      }
    }
  }
  return total === 0 ? 0 : loose / total;
}

/**
 * Elements across the wall at a voxel: the shortest run of material through
 * it along the three axes. Only elements at least half full are counted —
 * summing fill fractions would read a run ALONG a half-filled surface layer
 * as half as thick as it is.
 */
function elementsThroughWall(grid: VoxelGrid, fill: Float32Array, voxel: number): number {
  const { nx, ny, nz } = grid;
  const dims = [nx, ny, nz];
  const strides = [1, nx, nx * ny];
  const at = [voxel % nx, Math.floor(voxel / nx) % ny, Math.floor(voxel / (nx * ny))];
  let best = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    let run = 1;
    for (const dir of [-1, 1]) {
      let c = at[axis] + dir;
      let v = voxel + dir * strides[axis];
      while (c >= 0 && c < dims[axis] && fill[v] >= 0.5) {
        run++;
        c += dir;
        v += dir * strides[axis];
      }
    }
    if (run < best) best = run;
  }
  return Number.isFinite(best) ? best : 0;
}

/**
 * The voxel each triangle belongs to, looked up just under the surface
 * (falling back to the nearest accepted voxel around it). −1 when none.
 * One lookup serves the stress map and the fixture/load overlays, so the
 * three always agree about which triangle sits where.
 */
function triangleVoxels(mesh: MeshData, grid: VoxelGrid, accept: Uint8Array): Int32Array {
  const { nx, ny, nz, voxelMm: h, origin } = grid;
  const p = mesh.positions;
  const idx = mesh.indices;
  const triCount = idx.length / 3;
  const out = new Int32Array(triCount).fill(-1);
  const lookup = (x: number, y: number, z: number): number => {
    const i = Math.floor((x - origin.x) / h);
    const j = Math.floor((y - origin.y) / h);
    const k = Math.floor((z - origin.z) / h);
    if (i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz) {
      const v = i + nx * (j + ny * k);
      if (accept[v]) return v;
    }
    let best = -1;
    let bestD = Infinity;
    for (let dk = -1; dk <= 1; dk++) {
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const ii = i + di, jj = j + dj, kk = k + dk;
          if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= nz) continue;
          const v = ii + nx * (jj + ny * kk);
          if (!accept[v]) continue;
          const cx = origin.x + (ii + 0.5) * h - x;
          const cy = origin.y + (jj + 0.5) * h - y;
          const cz = origin.z + (kk + 0.5) * h - z;
          const d = cx * cx + cy * cy + cz * cz;
          if (d < bestD) {
            bestD = d;
            best = v;
          }
        }
      }
    }
    return best;
  };
  for (let t = 0; t < triCount; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const cx = (p[a] + p[b] + p[c]) / 3;
    const cy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3;
    const cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nxn = uy * vz - uz * vy;
    let nyn = uz * vx - ux * vz;
    let nzn = ux * vy - uy * vx;
    const len = Math.hypot(nxn, nyn, nzn);
    let voxel = -1;
    if (len > 0) {
      nxn /= len; nyn /= len; nzn /= len;
      const s = 0.75 * h;
      voxel = lookup(cx - nxn * s, cy - nyn * s, cz - nzn * s);
    }
    if (voxel < 0) voxel = lookup(cx, cy, cz);
    out[t] = voxel;
  }
  return out;
}

function flagTriangles(voxels: Int32Array, mask: Uint8Array | null): Uint8Array {
  const out = new Uint8Array(voxels.length);
  if (!mask) return out;
  for (let t = 0; t < voxels.length; t++) if (voxels[t] >= 0 && mask[voxels[t]]) out[t] = 1;
  return out;
}

/**
 * Voxelize for analysis with PARTIAL-VOLUME boundary elements.
 *
 * A plain solid/empty grid gets every dimension wrong by up to a voxel, and
 * bending stiffness goes with thickness cubed: a 6 mm beam that lands on 9
 * voxels of 0.71 mm is analysed as 6.4 mm thick and comes out 20% too stiff.
 * So the mesh is voxelized at half the element size and each element keeps
 * the FRACTION of its eight sub-voxels that are solid. That fraction scales
 * the element's stiffness and mass, which moves the effective surface to
 * within a quarter element of the real one for the price of one cheap extra
 * voxelization.
 */
function voxelizeForAnalysis(
  mesh: MeshData,
  elementMm: number
): { grid: VoxelGrid; fill: Float32Array; oddColumns: number; solidCount: number } {
  const fine = voxelizeMesh(mesh, elementMm / 2, { padVoxels: 2 });
  const f = fine.grid;
  const nx = Math.ceil(f.nx / 2);
  const ny = Math.ceil(f.ny / 2);
  const nz = Math.ceil(f.nz / 2);
  const grid = createGrid(nx, ny, nz, elementMm, f.origin);
  const fill = new Float32Array(nx * ny * nz);
  for (let k = 0; k < f.nz; k++) {
    for (let j = 0; j < f.ny; j++) {
      const row = f.nx * (j + f.ny * k);
      const crow = nx * ((j >> 1) + ny * (k >> 1));
      for (let i = 0; i < f.nx; i++) {
        if (f.data[row + i]) fill[crow + (i >> 1)] += 0.125;
      }
    }
  }
  let solidCount = 0;
  for (let v = 0; v < fill.length; v++) {
    if (fill[v] > 0) {
      grid.data[v] = 1;
      solidCount++;
    }
  }
  return { grid, fill, oddColumns: fine.oddColumns, solidCount };
}

interface PreparedGrid {
  grid: VoxelGrid;
  fill: Float32Array;
  oddColumns: number;
  sizeMm: { x: number; y: number; z: number };
}

/**
 * Pick the element size and voxelize. Shared by the solve and the region
 * preview so that the regions shown before "calculate" are the regions the
 * calculation then uses.
 */
function prepareGrid(mesh: MeshData, opts: StrengthOptions): PreparedGrid {
  const maxElements = Math.max(1000, opts.maxElements ?? 120_000);
  const minVoxelMm = opts.minVoxelMm ?? 0.3;
  // The budget is on SOLID voxels, but only the bounding box is known up
  // front. Start as if the box were full and refine while the solid count
  // leaves room — a thin shell fills a few percent of its box.
  const b = meshDataBounds(mesh);
  const size = { x: b.max.x - b.min.x, y: b.max.y - b.min.y, z: b.max.z - b.min.z };
  let voxelMm = chooseVoxelSize(size, maxElements, minVoxelMm);
  let vox = voxelizeForAnalysis(mesh, voxelMm);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (vox.solidCount === 0 || voxelMm <= minVoxelMm) break;
    const refined = Math.max(minVoxelMm, voxelMm * Math.cbrt((vox.solidCount / maxElements) * 1.1));
    if (refined > voxelMm * 0.9) break;
    // The refined grid's box must stay tractable even if mostly empty
    // (the sub-voxel grid has 8× as many cells).
    if ((size.x / refined + 2) * (size.y / refined + 2) * (size.z / refined + 2) > 4_000_000) break;
    const next = voxelizeForAnalysis(mesh, refined);
    if (next.solidCount > maxElements * 1.25) break;
    voxelMm = refined;
    vox = next;
  }
  if (vox.solidCount === 0) {
    throw new Error("החלק דק מדי ביחס לרזולוציית החישוב — לא נמצא חומר לנתח");
  }
  return { grid: vox.grid, fill: vox.fill, oddColumns: vox.oddColumns, sizeMm: size };
}

/** Warnings about what the scenario grabs, shared by preview and solve. */
function regionWarnings(scenario: StrengthScenario, bc: ScenarioBoundaryConditions): string[] {
  const small =
    bc.fixedSilhouetteFraction < 0.3 ||
    (scenario.kind !== "gravity" && scenario.kind !== "drop" && bc.loadSilhouetteFraction < 0.3);
  return small ? [WARN_SMALL_REGION_HE] : [];
}

/**
 * Which triangles a scenario would hold and load, and how much force that
 * comes to — without solving. Cheap enough to run on every change of side,
 * so the user sees the boundary conditions BEFORE trusting a result built
 * on them.
 */
export function previewRegions(mesh: MeshData, scenario: StrengthScenario, opts: StrengthOptions = {}): RegionPreview {
  const { grid } = prepareGrid(mesh, opts);
  const bc = buildBoundaryConditions(grid, scenario, opts);
  const voxels = triangleVoxels(mesh, grid, grid.data);
  return {
    fixedTriangles: flagTriangles(voxels, bc.fixedVoxels),
    loadTriangles: flagTriangles(voxels, bc.loadVoxels),
    fixedAreaMm2: bc.fixedAreaMm2,
    loadAreaMm2: bc.loadAreaMm2,
    totalForceN: bc.totalForceN,
    voxelMm: grid.voxelMm,
    warningsHe: regionWarnings(scenario, bc),
  };
}

/** Run one scenario on a mesh. Synchronous and CPU-heavy: call it from a worker. */
export function runStrengthAnalysis(
  mesh: MeshData,
  material: MjfMaterialProfile,
  scenario: StrengthScenario,
  opts: StrengthOptions = {}
): StrengthResult {
  const requiredSafetyFactor = opts.requiredSafetyFactor ?? 2;
  const warningsHe: string[] = [];
  const limited = new Set<string>();
  const invalid = new Set<string>();

  const prepared = prepareGrid(mesh, opts);
  const { grid, fill, sizeMm: size } = prepared;
  const leakyMesh = prepared.oddColumns > 0;
  if (leakyMesh) {
    warningsHe.push("הרשת אינה סגורה לגמרי — הגאומטריה שנותחה מקורבת. מומלץ לתקן את הרשת ולחשב שוב.");
    limited.add("leakyMesh");
  }

  const bc = buildBoundaryConditions(grid, scenario, opts);
  const smallRegion = regionWarnings(scenario, bc);
  if (smallRegion.length > 0) {
    warningsHe.push(...smallRegion);
    limited.add("smallRegion");
  }
  // Element stiffness = boundary fill fraction × optional lattice factor.
  const latticeScale = opts.stiffnessScale?.(grid);
  const stiffnessScale = new Float32Array(fill.length);
  for (let v = 0; v < fill.length; v++) stiffnessScale[v] = fill[v] * (latticeScale ? latticeScale[v] : 1);
  let fea: FeaResult = solveFea(
    {
      grid,
      youngMpa: material.youngMpa,
      poisson: material.poisson,
      densityGCm3: material.partDensityGCm3,
      stiffnessScale,
      massScale: stiffnessScale,
      fixedNodes: bc.fixedNodes,
      nodalForces: bc.nodalForces,
      bodyAccelerationMmS2: bc.bodyAccelerationMmS2,
    },
    // 1e-5 is four clean digits in stress — past the model's own accuracy.
    { ...opts, tolerance: opts.tolerance ?? 1e-5 }
  );

  let solvedVolume = 0;
  for (let v = 0; v < fill.length; v++) if (fea.solvedMask[v]) solvedVolume += stiffnessScale[v];
  const massTonne = solvedVolume * grid.voxelMm ** 3 * material.partDensityGCm3 * G_CM3_TO_TONNE_MM3;

  const isDrop = scenario.kind === "drop";
  let equivalentG: number | null = null;
  if (scenario.kind === "drop") {
    // Whatever the part carries falls with it and must be stopped by it.
    const carriedTonne = Math.max(0, scenario.extraMassGrams ?? 0) * 1e-6;
    equivalentG = dropEquivalentG(massTonne + carriedTonne, scenario.dropHeightM, fea.strainEnergyNmm);
    fea = scaleFeaResult(fea, equivalentG);
    warningsHe.push(
      `נפילה מחושבת כעומס סטטי שקול (כ-${Math.round(equivalentG)} g) בהנחה שכל אנרגיית הנפילה נספגת בחלק. ` +
        "זו הערכה גסה: העומס מוערך ביתר, אבל היא אינה מביאה בחשבון שבירות בפינות חדות ובכיוון Z, " +
        "ומשתמשת בחוזק סטטי לעומס מהיר. מתאימה להשוואה בין חלופות, לא לאישור עמידות בנפילה."
    );
    limited.add("drop");
  }

  // Stress IN THE MATERIAL of each element: the solver's value is scaled by
  // the element's stiffness factor (right for a homogenised lattice, wrong
  // for a boundary element that is merely half full).
  const stress = new Float32Array(fill.length);
  for (let v = 0; v < fill.length; v++) {
    stress[v] = fea.equivalentStrain[v] * material.youngMpa * (latticeScale ? latticeScale[v] : 1);
  }
  // Headline peaks: outside the fixture and load bands — except for a drop,
  // where the held band IS the impact zone.
  const { data } = grid;
  let peakStress = 0;
  let peakStressVoxel = -1;
  let peakStrain = 0;
  let peakStrainVoxel = -1;
  let outsideCount = 0;
  let rawPeakStress = 0;
  let rawPeakStrain = 0;
  for (let v = 0; v < data.length; v++) {
    if (!fea.solvedMask[v]) continue;
    // A mostly-empty boundary element carries an extrapolated strain; the
    // material next to it is represented by its fuller neighbours.
    if (fill[v] < 0.5) continue;
    if (stress[v] > rawPeakStress) rawPeakStress = stress[v];
    if (fea.equivalentStrain[v] > rawPeakStrain) rawPeakStrain = fea.equivalentStrain[v];
    if (!isDrop && (bc.fixedVoxels[v] || (bc.loadVoxels && bc.loadVoxels[v]))) continue;
    outsideCount++;
    if (stress[v] > peakStress) {
      peakStress = stress[v];
      peakStressVoxel = v;
    }
    if (fea.equivalentStrain[v] > peakStrain) {
      peakStrain = fea.equivalentStrain[v];
      peakStrainVoxel = v;
    }
  }
  if (outsideCount === 0) {
    // The whole part lies inside the bands; there is nothing better to report.
    for (let v = 0; v < data.length; v++) {
      if (!fea.solvedMask[v] || fill[v] < 0.5) continue;
      if (stress[v] > peakStress) {
        peakStress = stress[v];
        peakStressVoxel = v;
      }
      if (fea.equivalentStrain[v] > peakStrain) {
        peakStrain = fea.equivalentStrain[v];
        peakStrainVoxel = v;
      }
    }
    warningsHe.push("החלק קטן ביחס לאזורי הקיבוע והעומס — המאמץ המדווח כולל את אזורי הקצה ועלול להיות מנופח.");
    limited.add("allInBands");
  } else if (!isDrop && rawPeakStress > peakStress * 1.5 && rawPeakStress > 0) {
    warningsHe.push(
      `המאמץ הגבוה ביותר בחישוב (${rawPeakStress.toFixed(1)} MPa) נמצא באזור הקיבוע או העומס. ` +
        "זה ריכוז מלאכותי של המודל, ולכן הערך המדווח הוא השיא מחוץ לאזורים אלה."
    );
  }

  const stressFactor = peakStress > 0 ? material.strengthMpa / peakStress : Infinity;
  const strainFactor = peakStrain > 0 ? material.breakStrain / peakStrain : Infinity;
  // Rigid: stress. Flexible: whichever is reached first — see StrengthResult.
  const criterion: "stress" | "strain" = material.flexible && strainFactor < stressFactor ? "strain" : "stress";
  const safetyFactor = criterion === "stress" ? stressFactor : strainFactor;
  const criticalVoxel = criterion === "stress" ? peakStressVoxel : peakStrainVoxel;
  const criticalPoint =
    criticalVoxel < 0
      ? null
      : {
          x: grid.origin.x + ((criticalVoxel % grid.nx) + 0.5) * grid.voxelMm,
          y: grid.origin.y + ((Math.floor(criticalVoxel / grid.nx) % grid.ny) + 0.5) * grid.voxelMm,
          z: grid.origin.z + (Math.floor(criticalVoxel / (grid.nx * grid.ny)) + 0.5) * grid.voxelMm,
        };
  const through = criticalVoxel < 0 ? 0 : elementsThroughWall(grid, fill, criticalVoxel);
  const failsOutright = Number.isFinite(safetyFactor) && safetyFactor < 1;

  if (!fea.converged) {
    warningsHe.push(
      `החישוב לא התכנס במלואו (שארית יחסית ${fea.residual.toExponential(1)}) — התוצאות מקורבות. ` +
        "נסו רזולוציה נמוכה יותר או זמן חישוב ארוך יותר."
    );
    invalid.add("notConverged");
  }
  if (fea.excludedVoxelCount > 0) {
    warningsHe.push("חלק מהגופים בקובץ אינם מחוברים לאזור המקובע ולא נכללו בחישוב.");
    limited.add("excludedBodies");
  }
  const thin = thinFeatureFraction(grid);
  if (thin > 0.05) {
    warningsHe.push(
      `כ-${Math.round(thin * 100)}% מהחומר נמצא בדפנות דקות מ-${(2 * grid.voxelMm).toFixed(1)} מ״מ, ` +
        "מתחת לרזולוציית החישוב. המאמץ באזורים אלה אינו אמין, והחלק עשוי להיראות קשיח מכפי שהוא."
    );
    limited.add("thinWalls");
  }
  if (unresolvedFraction(grid, fill) > 0.15) {
    warningsHe.push(
      "החלק מכיל שריג או דפנות עדינים מרזולוציית החישוב: הקשיחות מוערכת ביתר והמאמץ בשריג אינו נבדק"
    );
    limited.add("unresolved");
  }
  // Measured on cantilevers here: 16–26% under-read at 5 elements, about
  // 10% at 8 or more. Below 6 the margin is not to be trusted.
  if (criticalVoxel >= 0 && through < 6) {
    const n = Math.max(1, through);
    warningsHe.push(
      `באזור הקריטי יש רק ${n} אלמנטים לעובי הדופן; המאמץ בפני השטח מוערך בחסר של כ-${Math.round(100 / n)}%`
    );
    limited.add("fewElements");
  }
  if (peakStrain > material.linearStrainLimit) {
    warningsHe.push(
      `העיוות המרבי (${(peakStrain * 100).toFixed(1)}%) חורג מתחום התקפות של חישוב ליניארי לחומר זה ` +
        `(${(material.linearStrainLimit * 100).toFixed(0)}%). החישוב ליניארי; בעיוות כזה התוצאה אינה אמינה.`
    );
    // Past the linear range the material only gets softer, and the load is
    // a force: a part the linear model already fails does not get better.
    // Only a PASSING or marginal verdict is undermined.
    if (failsOutright) limited.add("beyondLinear");
    else invalid.add("beyondLinear");
  }
  if (!material.flexible && peakStrain > 0.03) {
    warningsHe.push("המעוות המקומי גבוה; בכיוון Z החומר נשבר בכ-10% התארכות ואינו סלחני לחריצים.");
  }
  const diagonal = Math.hypot(size.x, size.y, size.z);
  if (diagonal > 0 && fea.maxDisplacementMm > 0.1 * diagonal) {
    warningsHe.push("התזוזה המחושבת גדולה ביחס לממדי החלק — החישוב מניח תזוזות קטנות ואינו תקף כאן.");
    // As with strain: it voids a pass, not a failure the linear model
    // already shows at a fraction of this load.
    if (failsOutright) limited.add("largeDisplacement");
    else invalid.add("largeDisplacement");
  }

  const reliability: StrengthReliability = invalid.size > 0 ? "invalid" : limited.size > 0 ? "limited" : "ok";
  const passes = reliability !== "invalid" && safetyFactor >= requiredSafetyFactor;

  let verdict: string;
  if (isDrop) {
    verdict = `מדד השוואתי לנפילה: ${formatFactor(safetyFactor)} (גבוה = טוב יותר). אינו חיזוי עמידות בנפילה.`;
  } else if (!Number.isFinite(safetyFactor)) {
    verdict = "העומס שהוגדר אינו יוצר מאמץ מדיד בחלק.";
  } else if (reliability === "invalid") {
    verdict = "לא ניתן לקבוע: החישוב אינו תקף לעומס הזה.";
  } else if (failsOutright) {
    verdict = `החלק צפוי להיכשל בעומס הזה: מקדם הביטחון ${formatFactor(safetyFactor)}, קטן מ-1.`;
  } else if (reliability === "limited") {
    verdict =
      `מקדם ביטחון משוער ${formatFactor(safetyFactor)}, אמינות מוגבלת. ` +
      (passes
        ? "לפי החישוב החלק עומד בעומס."
        : `הערך מתחת לנדרש (${formatFactor(requiredSafetyFactor)}).`);
  } else if (!passes) {
    verdict =
      `החלק עומד בעומס אך בלי מרווח מספיק: מקדם ביטחון ${formatFactor(safetyFactor)}, ` +
      `מתחת לנדרש (${formatFactor(requiredSafetyFactor)}).`;
  } else {
    verdict = `החלק עומד בעומס עם מקדם ביטחון ${formatFactor(safetyFactor)}.`;
  }
  // For an elastomer the deflection is usually the real question, and the
  // linear figure is a floor.
  const deflection = material.flexible
    ? `תזוזה מחושבת ${fea.maxDisplacementMm.toFixed(fea.maxDisplacementMm >= 10 ? 0 : 1)} מ״מ ` +
      "(בפועל גדולה יותר: החומר מתרכך בעיוות). "
    : "";
  const summaryHe = `${describeScenarioHe(scenario)}: ${deflection}${verdict} זו הערכה הנדסית, לא אישור תכן.`;

  const solvedTriangles = triangleVoxels(mesh, grid, fea.solvedMask);
  const triangleStressMpa = new Float32Array(solvedTriangles.length);
  for (let t = 0; t < solvedTriangles.length; t++) {
    triangleStressMpa[t] = solvedTriangles[t] < 0 ? NaN : stress[solvedTriangles[t]];
  }
  const solidTriangles = triangleVoxels(mesh, grid, grid.data);

  return {
    maxVonMisesMpa: peakStress,
    rawMaxVonMisesMpa: Math.max(rawPeakStress, peakStress),
    maxDisplacementMm: fea.maxDisplacementMm,
    maxStrain: peakStrain,
    rawMaxStrain: Math.max(rawPeakStrain, peakStrain),
    safetyFactor,
    criterion,
    requiredSafetyFactor,
    passes,
    reliability,
    reliabilityReasons: [...invalid, ...limited],
    comparativeOnly: isDrop,
    allowableMpa: material.strengthMpa / requiredSafetyFactor,
    criticalPoint,
    elementsThroughCriticalWall: through,
    voxelMm: grid.voxelMm,
    elementCount: fea.elementCount,
    excludedVoxelCount: fea.excludedVoxelCount,
    converged: fea.converged,
    iterations: fea.iterations,
    residual: fea.residual,
    strainEnergyNmm: fea.strainEnergyNmm,
    dropEquivalentG: equivalentG,
    massGrams: massTonne * 1e6,
    triangleStressMpa,
    fixedTriangles: flagTriangles(solidTriangles, bc.fixedVoxels),
    loadTriangles: flagTriangles(solidTriangles, bc.loadVoxels),
    fixedAreaMm2: bc.fixedAreaMm2,
    loadAreaMm2: bc.loadAreaMm2,
    totalForceN: bc.totalForceN,
    leakyMesh,
    warningsHe,
    notesHe: [NOTE_Z_DIRECTION_HE],
    summaryHe,
  };
}
