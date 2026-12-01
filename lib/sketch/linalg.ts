/**
 * Dense linear algebra for the sketch solver. Sketches are tens of unknowns,
 * so dense storage (row-major Float64Array) is both the simplest and the
 * fastest choice.
 */

export interface Matrix {
  rows: number;
  cols: number;
  data: Float64Array;
}

export function matrix(rows: number, cols: number): Matrix {
  return { rows, cols, data: new Float64Array(rows * cols) };
}

/**
 * Solve the symmetric positive-definite system A·x = b by Cholesky.
 * Returns null when A is not positive definite (the caller raises damping).
 */
export function solveSpd(a: Matrix, b: Float64Array): Float64Array | null {
  const n = a.rows;
  const l = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = a.data[i * n + j];
      for (let k = 0; k < j; k++) sum -= l[i * n + k] * l[j * n + k];
      if (i === j) {
        if (!(sum > 0) || !Number.isFinite(sum)) return null;
        l[i * n + i] = Math.sqrt(sum);
      } else {
        l[i * n + j] = sum / l[j * n + j];
      }
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) sum -= l[i * n + k] * y[k];
    y[i] = sum / l[i * n + i];
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = y[i];
    for (let k = i + 1; k < n; k++) sum -= l[k * n + i] * x[k];
    x[i] = sum / l[i * n + i];
  }
  return x;
}

export interface SvdResult {
  /** Singular values, one per COLUMN of the input (not sorted). */
  singular: Float64Array;
  /** Right singular vectors as columns (cols × cols, row-major). */
  v: Float64Array;
}

/**
 * One-sided Jacobi SVD (Hestenes). Orthogonalises the columns of A by plane
 * rotations; the column norms that remain are the singular values and the
 * accumulated rotations are V. Works for any shape — with fewer rows than
 * columns the surplus columns simply end at norm zero, which is exactly the
 * null space the solver needs for the degrees of freedom.
 */
export function jacobiSvd(a: Matrix): SvdResult {
  const m = a.rows;
  const n = a.cols;
  const u = Float64Array.from(a.data);
  const v = new Float64Array(n * n);
  for (let i = 0; i < n; i++) v[i * n + i] = 1;
  const MAX_SWEEPS = 60;
  const EPS = 1e-15;
  for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
    let rotated = false;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        let alpha = 0;
        let beta = 0;
        let gamma = 0;
        for (let i = 0; i < m; i++) {
          const up = u[i * n + p];
          const uq = u[i * n + q];
          alpha += up * up;
          beta += uq * uq;
          gamma += up * uq;
        }
        if (Math.abs(gamma) <= EPS * Math.sqrt(alpha * beta) || gamma === 0) continue;
        rotated = true;
        const zeta = (beta - alpha) / (2 * gamma);
        const t = Math.sign(zeta || 1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = c * t;
        for (let i = 0; i < m; i++) {
          const up = u[i * n + p];
          const uq = u[i * n + q];
          u[i * n + p] = c * up - s * uq;
          u[i * n + q] = s * up + c * uq;
        }
        for (let i = 0; i < n; i++) {
          const vp = v[i * n + p];
          const vq = v[i * n + q];
          v[i * n + p] = c * vp - s * vq;
          v[i * n + q] = s * vp + c * vq;
        }
      }
    }
    if (!rotated) break;
  }
  const singular = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    let sum = 0;
    for (let i = 0; i < m; i++) sum += u[i * n + j] * u[i * n + j];
    singular[j] = Math.sqrt(sum);
  }
  return { singular, v };
}

/** Numerical rank from singular values, relative to the largest one. */
export function rankFromSingular(singular: Float64Array, relativeTolerance: number): number {
  let max = 0;
  for (const s of singular) max = Math.max(max, s);
  if (max === 0) return 0;
  let rank = 0;
  for (const s of singular) if (s > relativeTolerance * max) rank++;
  return rank;
}
