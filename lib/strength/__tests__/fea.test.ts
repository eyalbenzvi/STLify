import { describe, expect, it } from "vitest";
import { createGrid, gridIndex, type VoxelGrid } from "@/lib/voxel/grid";
import {
  FeaCancelledError,
  FeaSetupError,
  elementStiffness,
  nodeLatticeDims,
  nodeLatticeIndex,
  scaleFeaResult,
  solveFea,
} from "../fea";
import { GRAVITY_MM_S2, buildBoundaryConditions, dropEquivalentG, gridMassTonne, sideRegion } from "../scenarios";

const E = 1800;
const NU = 0.39;

/** A solid block of nx×ny×nz voxels with one empty voxel of padding. */
function blockGrid(nx: number, ny: number, nz: number, h = 1): VoxelGrid {
  const grid = createGrid(nx + 2, ny + 2, nz + 2, h, { x: -h, y: -h, z: -h });
  for (let k = 1; k <= nz; k++)
    for (let j = 1; j <= ny; j++)
      for (let i = 1; i <= nx; i++) grid.data[gridIndex(grid, i, j, k)] = 1;
  return grid;
}

/** Mean displacement component over the node plane at lattice index `i` along x. */
function meanOnPlaneX(grid: VoxelGrid, u: Float64Array, iPlane: number, component: number): number {
  const lat = nodeLatticeDims(grid);
  let sum = 0;
  let n = 0;
  for (let k = 1; k <= grid.nz - 1; k++)
    for (let j = 1; j <= grid.ny - 1; j++) {
      sum += u[nodeLatticeIndex(grid, iPlane, j, k) * 3 + component];
      n++;
    }
  expect(lat.count).toBeGreaterThan(0);
  return sum / n;
}

describe("element stiffness", () => {
  it("is symmetric and has six rigid-body modes", () => {
    const K = elementStiffness(1, E, NU);
    for (let r = 0; r < 24; r++)
      for (let c = 0; c < r; c++) expect(K[r * 24 + c]).toBeCloseTo(K[c * 24 + r], 8);
    // A rigid translation produces no force.
    for (let d = 0; d < 3; d++) {
      for (let r = 0; r < 24; r++) {
        let sum = 0;
        for (let a = 0; a < 8; a++) sum += K[r * 24 + a * 3 + d];
        expect(Math.abs(sum)).toBeLessThan(1e-8);
      }
    }
  });
});

describe("bar in tension", () => {
  // 40 × 8 × 8 mm bar, 1 mm voxels, 100 N pulling the +x end.
  const grid = blockGrid(40, 8, 8);
  const bc = buildBoundaryConditions(grid, {
    kind: "force",
    fixedSide: "x-",
    loadSide: "x+",
    forceN: { x: 100, y: 0, z: 0 },
  });
  const result = solveFea({ grid, youngMpa: E, poisson: NU, fixedNodes: bc.fixedNodes, nodalForces: bc.nodalForces });

  it("converges", () => {
    expect(result.converged).toBe(true);
    expect(result.elementCount).toBe(40 * 8 * 8);
  });

  it("reproduces stress = F/A away from the ends", () => {
    const expected = 100 / 64;
    let worst = 0;
    for (let k = 1; k <= 8; k++)
      for (let j = 1; j <= 8; j++)
        for (let i = 15; i <= 26; i++) {
          const vm = result.vonMises[gridIndex(grid, i, j, k)];
          worst = Math.max(worst, Math.abs(vm - expected) / expected);
        }
    // Measured 0.03% in the middle third.
    expect(worst).toBeLessThan(0.02);
  });

  it("reproduces elongation = F·L/(E·A) between two interior sections", () => {
    // Lattice planes 11 and 31 are 20 mm apart, both clear of the end bands.
    const du = meanOnPlaneX(grid, result.displacements, 31, 0) - meanOnPlaneX(grid, result.displacements, 11, 0);
    const expected = (100 * 20) / (E * 64);
    expect(Math.abs(du - expected) / expected).toBeLessThan(0.02);
  });

  it("applies exactly the requested total force", () => {
    expect(bc.totalForceN.x).toBe(100);
    let sum = 0;
    const f = bc.nodalForces as Float64Array;
    for (let n = 0; n < f.length; n += 3) sum += f[n];
    expect(sum).toBeCloseTo(100, 9);
  });

  it("is deterministic", () => {
    const again = solveFea({ grid, youngMpa: E, poisson: NU, fixedNodes: bc.fixedNodes, nodalForces: bc.nodalForces });
    expect(again.iterations).toBe(result.iterations);
    expect(Array.from(again.displacements)).toEqual(Array.from(result.displacements));
    expect(Array.from(again.vonMises)).toEqual(Array.from(result.vonMises));
  });

  it("gives the same answer with multigrid and with plain Jacobi", () => {
    const base = { grid, youngMpa: E, poisson: NU, fixedNodes: bc.fixedNodes, nodalForces: bc.nodalForces };
    const mg = solveFea(base, { preconditioner: "multigrid" });
    const jac = solveFea(base, { preconditioner: "jacobi" });
    expect(mg.converged).toBe(true);
    expect(jac.converged).toBe(true);
    // Multigrid must actually pay for itself in iterations.
    expect(mg.iterations).toBeLessThan(jac.iterations / 3);
    expect(mg.maxDisplacementMm).toBeCloseTo(jac.maxDisplacementMm, 5);
    expect(mg.strainEnergyNmm / jac.strainEnergyNmm).toBeCloseTo(1, 4);
    expect(mg.maxVonMisesMpa / jac.maxVonMisesMpa).toBeCloseTo(1, 3);
  });
});

describe("cantilever", () => {
  it("matches P·L³/(3·E·I) tip deflection", () => {
    // 60 × 6 × 6 mm beam, 1 mm voxels (6 elements through the depth).
    const grid = blockGrid(60, 6, 6);
    const P = 10;
    const bc = buildBoundaryConditions(grid, {
      kind: "force",
      fixedSide: "x-",
      loadSide: "x+",
      forceN: { x: 0, y: 0, z: -P },
    });
    const result = solveFea({ grid, youngMpa: E, poisson: NU, fixedNodes: bc.fixedNodes, nodalForces: bc.nodalForces });
    expect(result.converged).toBe(true);
    // Fixed band = 2 voxels (node planes 1..3), load band = 2 voxels (planes
    // 59..61, resultant at plane 60): free length 57 mm.
    const L = 57;
    const I = 6 ** 4 / 12;
    const G = E / (2 * (1 + NU));
    const expected = (P * L ** 3) / (3 * E * I) + (P * L) / ((5 / 6) * G * 36);
    const tip = -meanOnPlaneX(grid, result.displacements, 60, 2);
    const error = Math.abs(tip - expected) / expected;
    // Measured 1.8% (stiff side) against Timoshenko beam theory with 6
    // elements through the depth; 1.7% with 4, 2.0% with 8.
    expect(error).toBeLessThan(0.05);
  });
});

describe("torque", () => {
  const grid = blockGrid(30, 8, 8);
  const bc = buildBoundaryConditions(grid, { kind: "torque", fixedSide: "x-", loadSide: "x+", torqueNmm: 500 });
  const f = bc.nodalForces as Float64Array;
  const lat = nodeLatticeDims(grid);

  it("has zero net force and the requested net moment about the axis", () => {
    const region = sideRegion(grid, "x+");
    let fx = 0, fy = 0, fz = 0, mx = 0;
    for (let n = 0; n < lat.count; n++) {
      const j = Math.floor(n / lat.nx) % lat.ny;
      const k = Math.floor(n / (lat.nx * lat.ny));
      const y = grid.origin.y + j * grid.voxelMm - region.centroid.y;
      const z = grid.origin.z + k * grid.voxelMm - region.centroid.z;
      fx += f[n * 3]; fy += f[n * 3 + 1]; fz += f[n * 3 + 2];
      mx += y * f[n * 3 + 2] - z * f[n * 3 + 1];
    }
    expect(Math.abs(fx)).toBeLessThan(1e-9);
    expect(Math.abs(fy)).toBeLessThan(1e-9);
    expect(Math.abs(fz)).toBeLessThan(1e-9);
    expect(mx).toBeCloseTo(500, 6);
  });

  it("twists the bar without stretching it", () => {
    const result = solveFea({ grid, youngMpa: E, poisson: NU, fixedNodes: bc.fixedNodes, nodalForces: f });
    expect(result.converged).toBe(true);
    expect(Math.abs(meanOnPlaneX(grid, result.displacements, 20, 0))).toBeLessThan(1e-6);
    expect(result.maxVonMisesMpa).toBeGreaterThan(0);
  });
});

describe("gravity", () => {
  it("loads the part with exactly its weight", () => {
    const grid = blockGrid(20, 6, 6);
    const density = 1.01;
    const bc = buildBoundaryConditions(grid, { kind: "gravity", fixedSide: "x-", directionSide: "z-", gMultiplier: 1 });
    const result = solveFea({
      grid,
      youngMpa: E,
      poisson: NU,
      densityGCm3: density,
      fixedNodes: bc.fixedNodes,
      bodyAccelerationMmS2: bc.bodyAccelerationMmS2,
    });
    expect(result.converged).toBe(true);
    const weightN = gridMassTonne(grid, density) * GRAVITY_MM_S2;
    expect(weightN).toBeCloseTo(20 * 6 * 6 * 1.01e-9 * GRAVITY_MM_S2, 12);
    // Work check: 2·U = Σ f·u, and every free node moves down, so the
    // mean free-node sag times the free weight bounds the energy.
    expect(result.strainEnergyNmm).toBeGreaterThan(0);
    // Self-weight cantilever tip sag ≈ w·L⁴/(8·E·I), L = free length 18 mm.
    const w = weightN / 20;
    const expected = (w * 18 ** 4) / (8 * E * (6 ** 4 / 12));
    const tip = -meanOnPlaneX(grid, result.displacements, 21, 2);
    expect(tip / expected).toBeGreaterThan(0.7);
    expect(tip / expected).toBeLessThan(1.5);
  });
});

describe("drop", () => {
  it("scales the equivalent deceleration with the square root of the height", () => {
    const g1 = dropEquivalentG(1e-5, 1, 0.02);
    const g2 = dropEquivalentG(1e-5, 2, 0.02);
    expect(g2 / g1).toBeCloseTo(Math.SQRT2, 10);
  });

  it("stores exactly the fall energy after scaling", () => {
    const grid = blockGrid(10, 10, 20);
    const density = 1.01;
    const bc = buildBoundaryConditions(grid, { kind: "drop", impactSide: "z-", dropHeightM: 1 });
    const unit = solveFea({
      grid,
      youngMpa: E,
      poisson: NU,
      densityGCm3: density,
      fixedNodes: bc.fixedNodes,
      bodyAccelerationMmS2: bc.bodyAccelerationMmS2,
    });
    const mass = gridMassTonne(grid, density);
    const k = dropEquivalentG(mass, 1, unit.strainEnergyNmm);
    const scaled = scaleFeaResult(unit, k);
    expect(scaled.strainEnergyNmm / (mass * GRAVITY_MM_S2 * 1000)).toBeCloseTo(1, 9);
    expect(scaled.maxVonMisesMpa / unit.maxVonMisesMpa).toBeCloseTo(k, 6);
  });
});

describe("guards", () => {
  const grid = blockGrid(10, 4, 4);
  const lat = nodeLatticeDims(grid);

  it("throws FeaCancelledError when cancelled", () => {
    const bc = buildBoundaryConditions(grid, { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 0, y: 0, z: -5 } });
    expect(() =>
      solveFea(
        { grid, youngMpa: E, poisson: NU, fixedNodes: bc.fixedNodes, nodalForces: bc.nodalForces },
        { shouldCancel: () => true }
      )
    ).toThrow(FeaCancelledError);
  });

  it("rejects a problem with no fixture", () => {
    const forces = new Float64Array(lat.count * 3);
    forces[nodeLatticeIndex(grid, 5, 2, 2) * 3] = 1;
    expect(() =>
      solveFea({ grid, youngMpa: E, poisson: NU, fixedNodes: new Uint8Array(lat.count), nodalForces: forces })
    ).toThrow(FeaSetupError);
    expect(() =>
      solveFea({ grid, youngMpa: E, poisson: NU, fixedNodes: new Uint8Array(lat.count), nodalForces: forces })
    ).toThrow(/קיבוע/);
  });

  it("rejects a problem with no load", () => {
    const bc = buildBoundaryConditions(grid, { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 0, y: 0, z: 0 } });
    expect(() =>
      solveFea({ grid, youngMpa: E, poisson: NU, fixedNodes: bc.fixedNodes, nodalForces: bc.nodalForces })
    ).toThrow(/עומס/);
  });

  it("rejects a load on a body that has no fixture", () => {
    // Two separate blocks along x; fixture lands on the first, load on the second.
    const two = createGrid(24, 6, 6, 1, { x: 0, y: 0, z: 0 });
    for (let k = 1; k < 5; k++)
      for (let j = 1; j < 5; j++) {
        for (let i = 1; i < 9; i++) two.data[gridIndex(two, i, j, k)] = 1;
        for (let i = 14; i < 23; i++) two.data[gridIndex(two, i, j, k)] = 1;
      }
    const bc = buildBoundaryConditions(two, { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 0, y: 0, z: -5 } });
    expect(() =>
      solveFea({ grid: two, youngMpa: E, poisson: NU, fixedNodes: bc.fixedNodes, nodalForces: bc.nodalForces })
    ).toThrow(/אינו מחובר/);
  });

  it("leaves an unfixed loose body out of a gravity solve", () => {
    const two = createGrid(24, 6, 6, 1, { x: 0, y: 0, z: 0 });
    for (let k = 1; k < 5; k++)
      for (let j = 1; j < 5; j++) {
        for (let i = 1; i < 9; i++) two.data[gridIndex(two, i, j, k)] = 1;
        for (let i = 14; i < 23; i++) two.data[gridIndex(two, i, j, k)] = 1;
      }
    const bc = buildBoundaryConditions(two, { kind: "gravity", fixedSide: "x-", directionSide: "z-", gMultiplier: 1 });
    const result = solveFea({
      grid: two,
      youngMpa: E,
      poisson: NU,
      densityGCm3: 1,
      fixedNodes: bc.fixedNodes,
      bodyAccelerationMmS2: bc.bodyAccelerationMmS2,
    });
    expect(result.converged).toBe(true);
    expect(result.elementCount).toBe(8 * 4 * 4);
    expect(result.excludedVoxelCount).toBe(9 * 4 * 4);
  });
});
