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
  dropEquivalentG,
  type RegionOptions,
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

export interface StrengthResult {
  /** Peak von Mises stress outside the fixture/load bands, MPa. The headline number. */
  maxVonMisesMpa: number;
  /** Peak anywhere, including the bands (usually a singularity). */
  rawMaxVonMisesMpa: number;
  maxDisplacementMm: number;
  /** Peak equivalent strain outside the bands (fraction, not percent). */
  maxStrain: number;
  rawMaxStrain: number;
  /** strength / stress for rigid materials, break strain / strain for flexible ones. */
  safetyFactor: number;
  /** Which quantity the safety factor is based on. */
  criterion: "stress" | "strain";
  requiredSafetyFactor: number;
  passes: boolean;
  /** Centre of the critical voxel, mm (null when nothing is stressed). */
  criticalPoint: FeaVec3 | null;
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
  /** True when the voxelization hit leaky columns (open mesh): geometry is approximate. */
  leakyMesh: boolean;
  warningsHe: string[];
  summaryHe: string;
}

function formatFactor(value: number): string {
  if (!Number.isFinite(value)) return "גבוה מאוד";
  return value >= 100 ? "מעל 100" : value.toFixed(value >= 10 ? 0 : 1);
}

/** Share of solid voxels sitting in features at most two voxels thick. */
function thinFeatureFraction(grid: VoxelGrid): number {
  const { nx, ny, nz, voxelMm: h, data } = grid;
  const depth = interiorDepthMm(grid);
  const slab = nx * ny;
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
        const deepNeighbour =
          (i > 0 && depth[v - 1] >= h) ||
          (i < nx - 1 && depth[v + 1] >= h) ||
          (j > 0 && depth[v - nx] >= h) ||
          (j < ny - 1 && depth[v + nx] >= h) ||
          (k > 0 && depth[v - slab] >= h) ||
          (k < nz - 1 && depth[v + slab] >= h);
        if (!deepNeighbour) thin++;
      }
    }
  }
  return solid === 0 ? 0 : thin / solid;
}

/** Voxel stress at each triangle, sampled just under the surface. */
function sampleTriangleStress(mesh: MeshData, grid: VoxelGrid, stress: Float32Array, solved: Uint8Array): Float32Array {
  const { nx, ny, nz, voxelMm: h, origin } = grid;
  const p = mesh.positions;
  const idx = mesh.indices;
  const triCount = idx.length / 3;
  const out = new Float32Array(triCount);
  const lookup = (x: number, y: number, z: number): number => {
    const i = Math.floor((x - origin.x) / h);
    const j = Math.floor((y - origin.y) / h);
    const k = Math.floor((z - origin.z) / h);
    if (i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz) {
      const v = i + nx * (j + ny * k);
      if (solved[v]) return stress[v];
    }
    // Nearest solved voxel in the 3×3×3 neighbourhood.
    let best = NaN;
    let bestD = Infinity;
    for (let dk = -1; dk <= 1; dk++) {
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const ii = i + di, jj = j + dj, kk = k + dk;
          if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= nz) continue;
          const v = ii + nx * (jj + ny * kk);
          if (!solved[v]) continue;
          const cx = origin.x + (ii + 0.5) * h - x;
          const cy = origin.y + (jj + 0.5) * h - y;
          const cz = origin.z + (kk + 0.5) * h - z;
          const d = cx * cx + cy * cy + cz * cz;
          if (d < bestD) {
            bestD = d;
            best = stress[v];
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
    let value = NaN;
    if (len > 0) {
      nxn /= len; nyn /= len; nzn /= len;
      const s = 0.75 * h;
      value = lookup(cx - nxn * s, cy - nyn * s, cz - nzn * s);
    }
    if (Number.isNaN(value)) value = lookup(cx, cy, cz);
    out[t] = value;
  }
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

/** Run one scenario on a mesh. Synchronous and CPU-heavy: call it from a worker. */
export function runStrengthAnalysis(
  mesh: MeshData,
  material: MjfMaterialProfile,
  scenario: StrengthScenario,
  opts: StrengthOptions = {}
): StrengthResult {
  const maxElements = Math.max(1000, opts.maxElements ?? 120_000);
  const minVoxelMm = opts.minVoxelMm ?? 0.3;
  const requiredSafetyFactor = opts.requiredSafetyFactor ?? 2;
  const warningsHe: string[] = [];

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
  const grid = vox.grid;
  const fill = vox.fill;
  if (vox.solidCount === 0) {
    throw new Error("החלק דק מדי ביחס לרזולוציית החישוב — לא נמצא חומר לנתח");
  }
  const leakyMesh = vox.oddColumns > 0;
  if (leakyMesh) {
    warningsHe.push("הרשת אינה סגורה לגמרי — הגאומטריה שנותחה מקורבת. מומלץ לתקן את הרשת ולחשב שוב.");
  }

  const bc = buildBoundaryConditions(grid, scenario, opts);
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

  let equivalentG: number | null = null;
  if (scenario.kind === "drop") {
    equivalentG = dropEquivalentG(massTonne, scenario.dropHeightM, fea.strainEnergyNmm);
    fea = scaleFeaResult(fea, equivalentG);
    warningsHe.push(
      `נפילה מחושבת כעומס סטטי שקול (כ-${Math.round(equivalentG)} g) בהנחה שכל אנרגיית הנפילה נספגת בחלק. ` +
        "זו הערכה גסה שמחמירה עם החלק — מתאימה להשוואה בין חלופות, לא לאישור עמידות בנפילה."
    );
  }

  // Stress IN THE MATERIAL of each element: the solver's value is scaled by
  // the element's stiffness factor (right for a homogenised lattice, wrong
  // for a boundary element that is merely half full).
  const stress = new Float32Array(fill.length);
  for (let v = 0; v < fill.length; v++) {
    stress[v] = fea.equivalentStrain[v] * material.youngMpa * (latticeScale ? latticeScale[v] : 1);
  }
  // Headline peaks: outside the fixture and load bands.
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
    if (bc.fixedVoxels[v] || (bc.loadVoxels && bc.loadVoxels[v])) continue;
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
  } else if (rawPeakStress > peakStress * 1.5 && rawPeakStress > 0) {
    warningsHe.push(
      `המאמץ הגבוה ביותר בחישוב (${rawPeakStress.toFixed(1)} MPa) נמצא באזור הקיבוע או העומס. ` +
        "זה ריכוז מלאכותי של המודל, ולכן הערך המדווח הוא השיא מחוץ לאזורים אלה."
    );
  }

  const criterion: "stress" | "strain" = material.flexible ? "strain" : "stress";
  const safetyFactor =
    criterion === "stress"
      ? peakStress > 0 ? material.strengthMpa / peakStress : Infinity
      : peakStrain > 0 ? material.breakStrain / peakStrain : Infinity;
  const passes = safetyFactor >= requiredSafetyFactor;
  const criticalVoxel = criterion === "stress" ? peakStressVoxel : peakStrainVoxel;
  const criticalPoint =
    criticalVoxel < 0
      ? null
      : {
          x: grid.origin.x + ((criticalVoxel % grid.nx) + 0.5) * grid.voxelMm,
          y: grid.origin.y + ((Math.floor(criticalVoxel / grid.nx) % grid.ny) + 0.5) * grid.voxelMm,
          z: grid.origin.z + (Math.floor(criticalVoxel / (grid.nx * grid.ny)) + 0.5) * grid.voxelMm,
        };

  if (!fea.converged) {
    warningsHe.push(
      `החישוב לא התכנס במלואו (שארית יחסית ${fea.residual.toExponential(1)}) — התוצאות מקורבות. ` +
        "נסו רזולוציה נמוכה יותר או זמן חישוב ארוך יותר."
    );
  }
  if (fea.excludedVoxelCount > 0) {
    warningsHe.push("חלק מהגופים בקובץ אינם מחוברים לאזור המקובע ולא נכללו בחישוב.");
  }
  const thin = thinFeatureFraction(grid);
  if (thin > 0.05) {
    warningsHe.push(
      `כ-${Math.round(thin * 100)}% מהחומר נמצא בדפנות דקות מ-${(2 * grid.voxelMm).toFixed(1)} מ״מ, ` +
        "מתחת לרזולוציית החישוב. המאמץ באזורים אלה אינו אמין, והחלק עשוי להיראות קשיח מכפי שהוא."
    );
  }
  if (peakStrain > material.linearStrainLimit) {
    warningsHe.push(
      `העיוות המרבי (${(peakStrain * 100).toFixed(1)}%) חורג מתחום התקפות של חישוב ליניארי לחומר זה ` +
        `(${(material.linearStrainLimit * 100).toFixed(0)}%). החישוב ליניארי; בעיוות כזה התוצאה אינה אמינה.`
    );
  }
  const diagonal = Math.hypot(size.x, size.y, size.z);
  if (diagonal > 0 && fea.maxDisplacementMm > 0.1 * diagonal) {
    warningsHe.push("התזוזה המחושבת גדולה ביחס לממדי החלק — החישוב מניח תזוזות קטנות ואינו תקף כאן.");
  }

  let summaryHe: string;
  if (!Number.isFinite(safetyFactor)) {
    summaryHe = "העומס שהוגדר אינו יוצר מאמץ מדיד בחלק.";
  } else if (safetyFactor < 1) {
    summaryHe = `החלק צפוי להיכשל בעומס הזה: מקדם הביטחון ${formatFactor(safetyFactor)}, קטן מ-1.`;
  } else if (!passes) {
    summaryHe =
      `החלק עומד בעומס אך בלי מרווח מספיק: מקדם ביטחון ${formatFactor(safetyFactor)}, ` +
      `מתחת לנדרש (${formatFactor(requiredSafetyFactor)}).`;
  } else {
    summaryHe = `החלק עומד בעומס עם מקדם ביטחון ${formatFactor(safetyFactor)}.`;
  }
  summaryHe += " זו הערכה הנדסית, לא אישור תכן.";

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
    criticalPoint,
    voxelMm: grid.voxelMm,
    elementCount: fea.elementCount,
    excludedVoxelCount: fea.excludedVoxelCount,
    converged: fea.converged,
    iterations: fea.iterations,
    residual: fea.residual,
    strainEnergyNmm: fea.strainEnergyNmm,
    dropEquivalentG: equivalentG,
    massGrams: massTonne * 1e6,
    triangleStressMpa: sampleTriangleStress(mesh, grid, stress, fea.solvedMask),
    leakyMesh,
    warningsHe,
    summaryHe,
  };
}
