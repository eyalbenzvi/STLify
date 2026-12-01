/**
 * Volume, centre of mass and inertia straight from the triangles.
 *
 * Each triangle and the origin span a signed tetrahedron; summing their
 * integrals gives exact results for a closed, consistently wound mesh
 * (the divergence theorem). Cavities wound inward subtract themselves, so a
 * hollowed part needs no special case.
 */

import type { MeshData } from "@/lib/geometry/meshData";

export interface MassProperties {
  volumeMm3: number;
  surfaceAreaMm2: number;
  /** Centre of mass, mm. */
  centerMm: { x: number; y: number; z: number };
  /**
   * Principal-axis-agnostic inertia about the centre of mass for UNIT
   * density, mm⁵: [Ixx, Iyy, Izz]. Multiply by density for kg·mm² etc.
   */
  inertiaUnitDensity: [number, number, number];
  boundsMm: { min: [number, number, number]; max: [number, number, number] };
  sizeMm: { x: number; y: number; z: number };
}

export function massProperties(mesh: MeshData): MassProperties {
  const p = mesh.positions;
  const idx = mesh.indices;
  let vol = 0, area = 0;
  let cx = 0, cy = 0, cz = 0;
  let xx = 0, yy = 0, zz = 0;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      if (p[i + a] < min[a]) min[a] = p[i + a];
      if (p[i + a] > max[a]) max[a] = p[i + a];
    }
  }
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const qx = p[c], qy = p[c + 1], qz = p[c + 2];
    const nx = (by - ay) * (qz - az) - (bz - az) * (qy - ay);
    const ny = (bz - az) * (qx - ax) - (bx - ax) * (qz - az);
    const nz = (bx - ax) * (qy - ay) - (by - ay) * (qx - ax);
    area += Math.hypot(nx, ny, nz) / 2;
    // Signed volume of tetrahedron (origin, a, b, c), times 6.
    const d = ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx);
    vol += d;
    cx += d * (ax + bx + qx);
    cy += d * (ay + by + qy);
    cz += d * (az + bz + qz);
    // Second moments of the tetrahedron about the origin.
    xx += d * (ax * ax + bx * bx + qx * qx + ax * bx + ax * qx + bx * qx);
    yy += d * (ay * ay + by * by + qy * qy + ay * by + ay * qy + by * qy);
    zz += d * (az * az + bz * bz + qz * qz + az * bz + az * qz + bz * qz);
  }
  const volume = vol / 6;
  const safe = Math.abs(volume) > 1e-12 ? volume : 1;
  const center = { x: cx / 24 / safe, y: cy / 24 / safe, z: cz / 24 / safe };
  // ∫x² dV etc. about the origin, then shifted to the centre of mass.
  const sx = xx / 60 - volume * center.x * center.x;
  const sy = yy / 60 - volume * center.y * center.y;
  const sz = zz / 60 - volume * center.z * center.z;
  const sign = volume < 0 ? -1 : 1;
  if (!Number.isFinite(min[0])) {
    min.fill(0);
    max.fill(0);
  }
  return {
    volumeMm3: Math.abs(volume),
    surfaceAreaMm2: area,
    centerMm: center,
    inertiaUnitDensity: [sign * (sy + sz), sign * (sx + sz), sign * (sx + sy)],
    boundsMm: { min, max },
    sizeMm: { x: max[0] - min[0], y: max[1] - min[1], z: max[2] - min[2] },
  };
}

/** Grams of fused material for a volume in mm³. */
export function massGrams(volumeMm3: number, densityGCm3: number): number {
  return (volumeMm3 / 1000) * densityGCm3;
}

/**
 * Mass and centre of gravity of a part that keeps loose powder sealed inside
 * it. The scale reads fused material PLUS trapped powder, and the centre of
 * gravity moves toward the cavity that holds it.
 */
export function massWithTrappedPowder(
  mass: MassProperties,
  partDensityGCm3: number,
  powderDensityGCm3: number,
  cavities: { volumeMm3: number; centroid: { x: number; y: number; z: number } }[]
): { fusedGrams: number; powderGrams: number; totalGrams: number; centerMm: { x: number; y: number; z: number } } {
  const fusedGrams = massGrams(mass.volumeMm3, partDensityGCm3);
  let powderGrams = 0;
  let x = mass.centerMm.x * fusedGrams, y = mass.centerMm.y * fusedGrams, z = mass.centerMm.z * fusedGrams;
  for (const c of cavities) {
    const g = massGrams(c.volumeMm3, powderDensityGCm3);
    powderGrams += g;
    x += c.centroid.x * g;
    y += c.centroid.y * g;
    z += c.centroid.z * g;
  }
  const totalGrams = fusedGrams + powderGrams;
  const safe = totalGrams > 0 ? totalGrams : 1;
  return { fusedGrams, powderGrams, totalGrams, centerMm: { x: x / safe, y: y / safe, z: z / safe } };
}
