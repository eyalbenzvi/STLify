/**
 * Constraint sketch solver.
 *
 * Method (docs/ROADMAP-PLAN.md §8.3): residual equations, Levenberg–Marquardt
 * with a dense Jacobian. Degrees of freedom are n − rank(J) — never n − m,
 * which is wrong as soon as two constraints say the same thing. A new
 * constraint that does not raise the rank is redundant; one whose residual
 * cannot be driven to zero conflicts with the ones already there. Both are
 * REFUSED, with the list of constraints involved, so the stored sketch is
 * always a solved one. When a solve does not converge the last valid state
 * is kept.
 */

import { applySolution, buildSystem, dimensionValueError, type SketchSystem } from "./constraints";
import { jacobiSvd, matrix, rankFromSingular, solveSpd, type Matrix } from "./linalg";
import {
  constraintLabelHe,
  entityLabelHe,
  formatNumber,
  isDimensionKind,
  type SkConstraint,
  type SketchData,
} from "./types";

export interface SolverSettings {
  /** A residual below this (mm, or radians) counts as satisfied. */
  toleranceMm: number;
  maxIterations: number;
  /** Singular values below this fraction of the largest are rank-deficient. */
  rankTolerance: number;
  /** A dimension change is walked in this many steps so the sketch stays on its branch. */
  dimensionSteps: number;
  /** Step used for the finite-difference Jacobian, mm. */
  jacobianStepMm: number;
}

export const DEFAULT_SOLVER_SETTINGS: SolverSettings = {
  toleranceMm: 1e-8,
  maxIterations: 200,
  rankTolerance: 1e-7,
  dimensionSteps: 8,
  jacobianStepMm: 1e-6,
};

function evaluate(system: SketchSystem, x: Float64Array): Float64Array {
  const r = new Float64Array(system.rows.length);
  for (let i = 0; i < r.length; i++) r[i] = system.rows[i].evaluate(x);
  return r;
}

/** Central-difference Jacobian (rows × unknowns). */
function jacobian(system: SketchSystem, x: Float64Array, stepMm: number): Matrix {
  const m = system.rows.length;
  const n = system.layout.size;
  const j = matrix(m, n);
  const probe = Float64Array.from(x);
  for (let col = 0; col < n; col++) {
    const h = stepMm * Math.max(1, Math.abs(x[col]));
    probe[col] = x[col] + h;
    const plus = evaluate(system, probe);
    probe[col] = x[col] - h;
    const minus = evaluate(system, probe);
    probe[col] = x[col];
    for (let row = 0; row < m; row++) j.data[row * n + col] = (plus[row] - minus[row]) / (2 * h);
  }
  return j;
}

function maxAbs(values: Float64Array): number {
  let max = 0;
  for (const v of values) max = Math.max(max, Math.abs(v));
  return max;
}

function sumSquares(values: Float64Array): number {
  let sum = 0;
  for (const v of values) sum += v * v;
  return sum;
}

interface LmResult {
  x: Float64Array;
  residuals: Float64Array;
  converged: boolean;
  iterations: number;
}

function levenbergMarquardt(system: SketchSystem, start: Float64Array, settings: SolverSettings): LmResult {
  const n = system.layout.size;
  const m = system.rows.length;
  let x = Float64Array.from(start);
  let r = evaluate(system, x);
  if (m === 0 || n === 0) return { x, residuals: r, converged: maxAbs(r) < settings.toleranceMm, iterations: 0 };
  let cost = sumSquares(r);
  let lambda = 1e-3;
  let iterations = 0;
  while (iterations < settings.maxIterations) {
    if (maxAbs(r) < settings.toleranceMm) break;
    iterations++;
    const j = jacobian(system, x, settings.jacobianStepMm);
    // Normal equations: (JᵀJ + λ·D) δ = −Jᵀr.
    const a = matrix(n, n);
    const g = new Float64Array(n);
    for (let row = 0; row < m; row++) {
      const base = row * n;
      for (let p = 0; p < n; p++) {
        const jp = j.data[base + p];
        if (jp === 0) continue;
        g[p] -= jp * r[row];
        for (let q = p; q < n; q++) a.data[p * n + q] += jp * j.data[base + q];
      }
    }
    for (let p = 0; p < n; p++) for (let q = 0; q < p; q++) a.data[p * n + q] = a.data[q * n + p];

    let stepped = false;
    while (lambda < 1e14) {
      const damped: Matrix = { rows: n, cols: n, data: Float64Array.from(a.data) };
      // The floor keeps unknowns no constraint touches (zero diagonal) fixed
      // in place instead of making the system singular.
      for (let p = 0; p < n; p++) damped.data[p * n + p] += lambda * Math.max(a.data[p * n + p], 1e-6);
      const delta = solveSpd(damped, g);
      if (delta) {
        const next = new Float64Array(n);
        for (let p = 0; p < n; p++) next[p] = x[p] + delta[p];
        const nextR = evaluate(system, next);
        const nextCost = sumSquares(nextR);
        if (Number.isFinite(nextCost) && nextCost < cost) {
          x = next;
          r = nextR;
          cost = nextCost;
          lambda = Math.max(lambda / 4, 1e-10);
          stepped = true;
          break;
        }
      }
      lambda *= 5;
    }
    // No damping makes progress: a stationary point of the least squares.
    if (!stepped) break;
  }
  return { x, residuals: r, converged: maxAbs(r) < settings.toleranceMm, iterations };
}

export interface SolveOutcome {
  converged: boolean;
  /** The solved sketch when converged; the INPUT sketch (last valid state) otherwise. */
  sketch: SketchData;
  maxResidual: number;
  iterations: number;
}

/** Solve a sketch from its stored coordinates. */
export function solveSketch(sketch: SketchData, settings: SolverSettings = DEFAULT_SOLVER_SETTINGS): SolveOutcome {
  const system = buildSystem(sketch);
  const result = levenbergMarquardt(system, system.initial, settings);
  return {
    converged: result.converged,
    sketch: result.converged ? applySolution(sketch, system.layout, result.x) : sketch,
    maxResidual: maxAbs(result.residuals),
    iterations: result.iterations,
  };
}

// ---------------------------------------------------------------------------
// Degrees of freedom
// ---------------------------------------------------------------------------

/** Jacobian with every row scaled to unit length (rank is scale-free; the numerics are not). */
function normalisedJacobian(system: SketchSystem, x: Float64Array, settings: SolverSettings): Matrix {
  const j = jacobian(system, x, settings.jacobianStepMm);
  for (let row = 0; row < j.rows; row++) {
    let norm = 0;
    for (let col = 0; col < j.cols; col++) norm += j.data[row * j.cols + col] ** 2;
    norm = Math.sqrt(norm);
    if (norm < 1e-12) continue;
    for (let col = 0; col < j.cols; col++) j.data[row * j.cols + col] /= norm;
  }
  return j;
}

function rankOf(j: Matrix, settings: SolverSettings): number {
  if (j.rows === 0 || j.cols === 0) return 0;
  return rankFromSingular(jacobiSvd(j).singular, settings.rankTolerance);
}

export interface SketchAnalysis {
  /** Remaining degrees of freedom: unknowns − rank(J). */
  dof: number;
  rank: number;
  unknowns: number;
  /** True when every constraint holds at the stored coordinates. */
  satisfied: boolean;
  maxResidual: number;
  fullyDefined: boolean;
  /** Points that can still move. */
  freePointIds: Set<string>;
  /** Entities with a point (or a radius) that can still move. */
  freeEntityIds: Set<string>;
}

/** How large a null-space component must be for an unknown to count as free. */
const FREE_COMPONENT_THRESHOLD = 1e-5;

export function analyzeSketch(sketch: SketchData, settings: SolverSettings = DEFAULT_SOLVER_SETTINGS): SketchAnalysis {
  const system = buildSystem(sketch);
  const n = system.layout.size;
  const residuals = evaluate(system, system.initial);
  const maxResidual = maxAbs(residuals);
  const freeUnknown = new Uint8Array(n);
  let rank = 0;
  if (n > 0 && system.rows.length > 0) {
    const j = normalisedJacobian(system, system.initial, settings);
    const svd = jacobiSvd(j);
    let max = 0;
    for (const s of svd.singular) max = Math.max(max, s);
    for (let col = 0; col < n; col++) {
      if (max > 0 && svd.singular[col] > settings.rankTolerance * max) {
        rank++;
        continue;
      }
      // A null-space direction: every unknown it moves is still free.
      for (let i = 0; i < n; i++) {
        if (Math.abs(svd.v[i * n + col]) > FREE_COMPONENT_THRESHOLD) freeUnknown[i] = 1;
      }
    }
  } else {
    freeUnknown.fill(1);
  }

  const freePointIds = new Set<string>();
  for (const [id, index] of system.layout.pointIndex) {
    if (freeUnknown[index] || freeUnknown[index + 1]) freePointIds.add(id);
  }
  const freeEntityIds = new Set<string>();
  for (const entity of sketch.entities) {
    const pointIds =
      entity.kind === "point"
        ? [entity.p]
        : entity.kind === "line"
          ? [entity.a, entity.b]
          : entity.kind === "circle"
            ? [entity.c]
            : [entity.c, entity.a, entity.b];
    const radiusIndex = system.layout.radiusIndex.get(entity.id);
    if (pointIds.some((id) => freePointIds.has(id)) || (radiusIndex !== undefined && freeUnknown[radiusIndex])) {
      freeEntityIds.add(entity.id);
    }
  }
  const dof = n - rank;
  const satisfied = maxResidual < settings.toleranceMm * 100;
  return {
    dof,
    rank,
    unknowns: n,
    satisfied,
    maxResidual,
    fullyDefined: dof === 0 && satisfied && sketch.entities.length > 0,
    freePointIds,
    freeEntityIds,
  };
}

// ---------------------------------------------------------------------------
// Adding a constraint: redundant / conflicting detection
// ---------------------------------------------------------------------------

export type AddConstraintResult =
  | { ok: true; sketch: SketchData }
  | {
      ok: false;
      reason: "redundant" | "conflict" | "invalid";
      /** Ids of the existing constraints it duplicates or fights. */
      conflictsWith: string[];
      messageHe: string;
      /** The sketch as it was: nothing changed. */
      sketch: SketchData;
    };

/**
 * Which existing rows a new row is a combination of: least squares
 * J_oldᵀ·λ ≈ j_new. Rows with a non-negligible λ are the ones that already
 * determine what the new constraint asks for.
 */
function dependencyOwners(old: Matrix, owners: string[], newRow: Float64Array): string[] {
  const m = old.rows;
  const n = old.cols;
  if (m === 0) return [];
  const gram = matrix(m, m);
  const rhs = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    for (let k = 0; k < n; k++) rhs[i] += old.data[i * n + k] * newRow[k];
    for (let j = i; j < m; j++) {
      let sum = 0;
      for (let k = 0; k < n; k++) sum += old.data[i * n + k] * old.data[j * n + k];
      gram.data[i * m + j] = sum;
      gram.data[j * m + i] = sum;
    }
    gram.data[i * m + i] += 1e-9;
  }
  const lambda = solveSpd(gram, rhs);
  if (!lambda) return [];
  const peak = maxAbs(lambda);
  if (peak < 1e-9) return [];
  const result = new Set<string>();
  for (let i = 0; i < m; i++) if (Math.abs(lambda[i]) > 1e-3 * peak) result.add(owners[i]);
  return [...result];
}

/** "'מקביל (קו 2, קו 5)' ואת 'מרחק 40 מ״מ (קו 1)'" — the constraints behind a refusal, by name. */
export function describeOwners(sketch: SketchData, owners: string[]): string {
  const names = owners.map((owner) => {
    if (owner.startsWith("arc:")) return `'${entityLabelHe(sketch, owner.slice(4))}'`;
    const constraint = sketch.constraints.find((c) => c.id === owner);
    return constraint ? `'${constraintLabelHe(sketch, constraint)}'` : "'אילוץ'";
  });
  if (names.length === 0) return "האילוצים הקיימים";
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", את ")} ואת ${names[names.length - 1]}`;
}

/**
 * Add a constraint and solve. The constraint is accepted only when the
 * sketch still solves AND the constraint removes at least one degree of
 * freedom; otherwise nothing changes and the result names what it fights.
 */
export function addConstraint(
  sketch: SketchData,
  constraint: SkConstraint,
  settings: SolverSettings = DEFAULT_SOLVER_SETTINGS
): AddConstraintResult {
  const candidate: SketchData = { ...sketch, constraints: [...sketch.constraints, constraint] };
  const system = buildSystem(candidate);
  if (system.danglingConstraintIds.includes(constraint.id)) {
    return {
      ok: false,
      reason: "invalid",
      conflictsWith: [],
      messageHe: "האילוץ לא נוסף: הוא אינו מתאים לישויות שנבחרו.",
      sketch,
    };
  }
  const owners = system.rows.map((row) => row.owner);
  const isNew = owners.map((owner) => owner === constraint.id);
  const result = levenbergMarquardt(system, system.initial, settings);
  const n = system.layout.size;

  const splitRows = (j: Matrix) => {
    const oldRows: number[] = [];
    const newRows: number[] = [];
    isNew.forEach((flag, index) => (flag ? newRows : oldRows).push(index));
    const old = matrix(oldRows.length, n);
    oldRows.forEach((row, i) => old.data.set(j.data.subarray(row * n, row * n + n), i * n));
    return { old, oldOwners: oldRows.map((row) => owners[row]), newRows };
  };

  if (!result.converged) {
    // Stationary point of the least squares: the residual that is left is
    // shared between exactly the constraints that cannot all hold.
    const peak = maxAbs(result.residuals);
    const fighting = new Set<string>();
    result.residuals.forEach((value, index) => {
      if (!isNew[index] && Math.abs(value) > 1e-3 * peak) fighting.add(owners[index]);
    });
    let conflictsWith = [...fighting];
    if (conflictsWith.length === 0) {
      const j = normalisedJacobian(system, system.initial, settings);
      const { old, oldOwners, newRows } = splitRows(j);
      const found = new Set<string>();
      for (const row of newRows) {
        for (const owner of dependencyOwners(old, oldOwners, j.data.subarray(row * n, row * n + n))) found.add(owner);
      }
      conflictsWith = [...found];
    }
    return {
      ok: false,
      reason: "conflict",
      conflictsWith,
      messageHe: `האילוץ לא נוסף: הוא סותר את ${describeOwners(sketch, conflictsWith)}.`,
      sketch,
    };
  }

  const j = normalisedJacobian(system, result.x, settings);
  const { old, oldOwners, newRows } = splitRows(j);
  if (rankOf(j, settings) <= rankOf(old, settings)) {
    const found = new Set<string>();
    for (const row of newRows) {
      for (const owner of dependencyOwners(old, oldOwners, j.data.subarray(row * n, row * n + n))) found.add(owner);
    }
    const conflictsWith = [...found];
    return {
      ok: false,
      reason: "redundant",
      conflictsWith,
      messageHe: `האילוץ לא נוסף: הוא עודף, כי הוא כבר נובע מ${describeOwners(sketch, conflictsWith)}.`,
      sketch,
    };
  }
  return { ok: true, sketch: applySolution(candidate, system.layout, result.x) };
}

// ---------------------------------------------------------------------------
// Changing a dimension
// ---------------------------------------------------------------------------

export type ChangeDimensionResult =
  | { ok: true; sketch: SketchData }
  | { ok: false; messageHe: string; sketch: SketchData };

/**
 * Set a dimension's value and re-solve. The change is walked in small steps
 * from the old value, each warm-started from the previous one, so a large
 * change follows the same solution branch instead of jumping to a mirrored
 * one. If any step fails the sketch is returned as it was.
 */
export function changeDimension(
  sketch: SketchData,
  constraintId: string,
  value: number,
  settings: SolverSettings = DEFAULT_SOLVER_SETTINGS
): ChangeDimensionResult {
  const target = sketch.constraints.find((c) => c.id === constraintId);
  if (!target || !isDimensionKind(target.kind)) {
    return { ok: false, messageHe: "המידה לא נמצאה.", sketch };
  }
  const invalid = dimensionValueError(target.kind, target.refs.length, value);
  if (invalid) return { ok: false, messageHe: invalid, sketch };
  const from = target.value ?? value;
  if (from === value) {
    // Same value: still make sure the stored coordinates satisfy it.
    const solved = solveSketch(sketch, settings);
    return solved.converged
      ? { ok: true, sketch: solved.sketch }
      : { ok: false, messageHe: "הסקיצה לא נפתרה.", sketch };
  }
  const steps = Math.max(1, Math.round(settings.dimensionSteps));
  let current = sketch;
  for (let step = 1; step <= steps; step++) {
    const stepValue = step === steps ? value : from + ((value - from) * step) / steps;
    const next: SketchData = {
      ...current,
      constraints: current.constraints.map((c) => (c.id === constraintId ? { ...c, value: stepValue } : c)),
    };
    const solved = solveSketch(next, settings);
    if (!solved.converged) {
      return {
        ok: false,
        messageHe: `הסקיצה לא נפתרה עם הערך ${formatNumber(value)}. הוחזר הערך הקודם (${formatNumber(from)}).`,
        sketch,
      };
    }
    current = solved.sketch;
  }
  return { ok: true, sketch: current };
}

/**
 * Drag a point towards a position and re-solve. A point the constraints pin
 * down simply stays where it is; a failed solve keeps the sketch unchanged.
 */
export function movePoint(
  sketch: SketchData,
  pointId: string,
  x: number,
  y: number,
  settings: SolverSettings = DEFAULT_SOLVER_SETTINGS
): SketchData {
  if (!sketch.points.some((p) => p.id === pointId)) return sketch;
  const moved: SketchData = {
    ...sketch,
    points: sketch.points.map((p) => (p.id === pointId ? { ...p, x, y } : p)),
  };
  // First try with the point held at the cursor, so the REST of the sketch
  // follows it; without the hold the least-squares step splits the movement
  // and the point lags behind the pointer.
  const hold: SkConstraint = { id: "drag-hold", kind: "fix", refs: [pointId], at: [x, y] };
  const held = solveSketch({ ...moved, constraints: [...moved.constraints, hold] }, settings);
  if (held.converged) return { ...held.sketch, constraints: sketch.constraints };
  const solved = solveSketch(moved, settings);
  return solved.converged ? solved.sketch : sketch;
}

/** Remove a constraint. Removing can never make a solved sketch unsolved. */
export function removeConstraint(sketch: SketchData, constraintId: string): SketchData {
  return { ...sketch, constraints: sketch.constraints.filter((c) => c.id !== constraintId) };
}

/** Remove an entity, the points only it used, and every constraint that referenced them. */
export function removeEntity(sketch: SketchData, entityId: string): SketchData {
  const entities = sketch.entities.filter((e) => e.id !== entityId);
  const used = new Set<string>();
  for (const entity of entities) {
    if (entity.kind === "point") used.add(entity.p);
    else if (entity.kind === "line") [entity.a, entity.b].forEach((id) => used.add(id));
    else if (entity.kind === "circle") used.add(entity.c);
    else [entity.c, entity.a, entity.b].forEach((id) => used.add(id));
  }
  const points = sketch.points.filter((p) => used.has(p.id));
  const alive = new Set<string>([...points.map((p) => p.id), ...entities.map((e) => e.id), "origin"]);
  const constraints = sketch.constraints.filter((c) => c.refs.every((ref) => alive.has(ref)));
  return { points, entities, constraints };
}
