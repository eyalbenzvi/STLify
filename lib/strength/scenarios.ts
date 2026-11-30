/**
 * Load scenarios: from "what the user means" to boundary conditions.
 *
 * A finite-element solve needs to know which nodes are held and which are
 * pushed. Asking a non-specialist to paint those regions on a mesh is where
 * most simulation tools lose their users, so the first version takes the
 * regions from the SIDES OF THE PART'S BOUNDING BOX (docs/MJF-PLAN.md §8א):
 * "hold the left end, push the right end down" covers the common cases and
 * needs no training.
 *
 * A side's region is a thin band of the solid nearest that side — a band,
 * not a single node layer, because a single layer of fixed nodes on a coarse
 * grid behaves like a knife edge.
 */

import type { VoxelGrid } from "@/lib/voxel/grid";
import { G_CM3_TO_TONNE_MM3, nodeLatticeDims, type FeaVec3 } from "./fea";

export type BoxSide = "x-" | "x+" | "y-" | "y+" | "z-" | "z+";

export const BOX_SIDES: BoxSide[] = ["x-", "x+", "y-", "y+", "z-", "z+"];

export const BOX_SIDE_LABELS_HE: Record<BoxSide, string> = {
  "x-": "צד שמאל (‎−X)",
  "x+": "צד ימין (‎+X)",
  "y-": "צד קדמי (‎−Y)",
  "y+": "צד אחורי (‎+Y)",
  "z-": "תחתית (‎−Z)",
  "z+": "חלק עליון (‎+Z)",
};

/** Standard gravity, mm/s². */
export const GRAVITY_MM_S2 = 9806.65;

export type StrengthScenario =
  | {
      kind: "force";
      fixedSide: BoxSide;
      loadSide: BoxSide;
      /** Total force in N, spread evenly over the load region. */
      forceN: FeaVec3;
    }
  | {
      kind: "torque";
      fixedSide: BoxSide;
      loadSide: BoxSide;
      /** Torque in N·mm about the load side's axis (right-hand rule about +axis). */
      torqueNmm: number;
    }
  | {
      kind: "pressure";
      fixedSide: BoxSide;
      loadSide: BoxSide;
      /** Pressure in MPa pushing INTO the part on the load side. */
      pressureMpa: number;
    }
  | {
      kind: "gravity";
      fixedSide: BoxSide;
      /** The side gravity pulls toward. */
      directionSide: BoxSide;
      /** Multiples of g (1 = the part's own weight). */
      gMultiplier: number;
    }
  | {
      kind: "drop";
      /** The side that hits the ground. */
      impactSide: BoxSide;
      dropHeightM: number;
      /**
       * Mass the part carries when it falls (contents of a housing, a
       * mounted device), grams. It adds to the energy the part must absorb.
       */
      extraMassGrams?: number;
    };

export type StrengthScenarioKind = StrengthScenario["kind"];

export function sideAxis(side: BoxSide): 0 | 1 | 2 {
  return side[0] === "x" ? 0 : side[0] === "y" ? 1 : 2;
}

/** Unit vector pointing OUT of the part through the side. */
export function sideOutward(side: BoxSide): FeaVec3 {
  const sign = side[1] === "+" ? 1 : -1;
  const axis = sideAxis(side);
  return { x: axis === 0 ? sign : 0, y: axis === 1 ? sign : 0, z: axis === 2 ? sign : 0 };
}

export function oppositeSide(side: BoxSide): BoxSide {
  return `${side[0]}${side[1] === "+" ? "-" : "+"}` as BoxSide;
}

export interface SolidBoundsVoxels {
  min: [number, number, number];
  max: [number, number, number];
}

/** Inclusive voxel bounds of the solid; null for an empty grid. */
export function solidVoxelBounds(grid: VoxelGrid): SolidBoundsVoxels | null {
  const { nx, ny, nz, data } = grid;
  const min: [number, number, number] = [nx, ny, nz];
  const max: [number, number, number] = [-1, -1, -1];
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (!data[i + nx * (j + ny * k)]) continue;
        if (i < min[0]) min[0] = i;
        if (j < min[1]) min[1] = j;
        if (k < min[2]) min[2] = k;
        if (i > max[0]) max[0] = i;
        if (j > max[1]) max[1] = j;
        if (k > max[2]) max[2] = k;
      }
    }
  }
  return max[0] < 0 ? null : { min, max };
}

export interface SideRegion {
  /** 1 per lattice node in the region. */
  nodes: Uint8Array;
  nodeCount: number;
  /** 1 per solid voxel in the band. */
  voxels: Uint8Array;
  voxelCount: number;
  /** Band thickness in voxels. */
  bandVoxels: number;
  /** Area of the band projected onto the side's plane, mm². */
  projectedAreaMm2: number;
  /**
   * Projected area as a share of the side's whole bounding-box rectangle,
   * 0..1. Small means the band only catches a protruding tip.
   */
  silhouetteFraction: number;
  /** Mean position of the region's nodes, mm. */
  centroid: FeaVec3;
}

export interface RegionOptions {
  /** Band thickness as a fraction of the part's extent on the axis. Default 0.04. */
  bandFraction?: number;
}

/** The band of solid nearest one side of the solid's bounding box. */
export function sideRegion(grid: VoxelGrid, side: BoxSide, options: RegionOptions = {}): SideRegion {
  const { nx, ny, nz, voxelMm: h, origin, data } = grid;
  const lattice = nodeLatticeDims(grid);
  const nodes = new Uint8Array(lattice.count);
  const voxels = new Uint8Array(nx * ny * nz);
  const bounds = solidVoxelBounds(grid);
  const empty: SideRegion = {
    nodes,
    nodeCount: 0,
    voxels,
    voxelCount: 0,
    bandVoxels: 0,
    projectedAreaMm2: 0,
    silhouetteFraction: 0,
    centroid: { x: 0, y: 0, z: 0 },
  };
  if (!bounds) return empty;
  const axis = sideAxis(side);
  const extent = bounds.max[axis] - bounds.min[axis] + 1;
  const band = Math.max(1, Math.min(extent, Math.round((options.bandFraction ?? 0.04) * extent)));
  const lo = side[1] === "-" ? bounds.min[axis] : bounds.max[axis] - band + 1;
  const hi = lo + band - 1;

  const dims = [nx, ny, nz];
  const u = (axis + 1) % 3;
  const w = (axis + 2) % 3;
  const columns = new Uint8Array(dims[u] * dims[w]);
  let voxelCount = 0;
  const ijk = [0, 0, 0];
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const v = i + nx * (j + ny * k);
        if (!data[v]) continue;
        ijk[0] = i; ijk[1] = j; ijk[2] = k;
        if (ijk[axis] < lo || ijk[axis] > hi) continue;
        voxels[v] = 1;
        voxelCount++;
        columns[ijk[u] + dims[u] * ijk[w]] = 1;
        for (let a = 0; a < 8; a++) {
          nodes[i + (a & 1) + lattice.nx * (j + ((a >> 1) & 1) + lattice.ny * (k + ((a >> 2) & 1)))] = 1;
        }
      }
    }
  }
  let columnCount = 0;
  for (let c = 0; c < columns.length; c++) columnCount += columns[c];

  let nodeCount = 0;
  let sx = 0, sy = 0, sz = 0;
  for (let k = 0; k < lattice.nz; k++) {
    for (let j = 0; j < lattice.ny; j++) {
      for (let i = 0; i < lattice.nx; i++) {
        if (!nodes[i + lattice.nx * (j + lattice.ny * k)]) continue;
        nodeCount++;
        sx += i; sy += j; sz += k;
      }
    }
  }
  return {
    nodes,
    nodeCount,
    voxels,
    voxelCount,
    bandVoxels: band,
    projectedAreaMm2: columnCount * h * h,
    silhouetteFraction:
      columnCount / ((bounds.max[u] - bounds.min[u] + 1) * (bounds.max[w] - bounds.min[w] + 1)),
    centroid:
      nodeCount === 0
        ? { x: 0, y: 0, z: 0 }
        : {
            x: origin.x + (sx / nodeCount) * h,
            y: origin.y + (sy / nodeCount) * h,
            z: origin.z + (sz / nodeCount) * h,
          },
  };
}

export interface ScenarioBoundaryConditions {
  fixedNodes: Uint8Array;
  nodalForces?: Float64Array;
  bodyAccelerationMmS2?: FeaVec3;
  /** Solid voxels in the fixture band (stress there is a modelling artefact). */
  fixedVoxels: Uint8Array;
  /** Solid voxels in the load band, when the scenario has one. */
  loadVoxels: Uint8Array | null;
  /** Sum of applied nodal forces, N. */
  totalForceN: FeaVec3;
  /** Projected area of the fixture band on its side, mm². */
  fixedAreaMm2: number;
  /** Projected area of the load band on its side, mm² (0 without one). */
  loadAreaMm2: number;
  /** Share of each side's bounding rectangle the band covers, 0..1. */
  fixedSilhouetteFraction: number;
  loadSilhouetteFraction: number;
}

/** Hebrew-message error for a scenario that cannot be applied to this part. */
export class ScenarioError extends Error {
  constructor(messageHe: string) {
    super(messageHe);
    this.name = "ScenarioError";
  }
}

/**
 * Build boundary conditions. For `drop` the body acceleration is ONE g
 * toward the impact side; the caller scales the solved result (see
 * `dropEquivalentG`).
 */
export function buildBoundaryConditions(
  grid: VoxelGrid,
  scenario: StrengthScenario,
  options: RegionOptions = {}
): ScenarioBoundaryConditions {
  const lattice = nodeLatticeDims(grid);
  const h = grid.voxelMm;
  const fixedSide = scenario.kind === "drop" ? scenario.impactSide : scenario.fixedSide;
  const fixed = sideRegion(grid, fixedSide, options);
  if (fixed.nodeCount === 0) throw new ScenarioError("אין חומר לחישוב — הרשת ריקה");
  const base: ScenarioBoundaryConditions = {
    fixedNodes: fixed.nodes,
    fixedVoxels: fixed.voxels,
    loadVoxels: null,
    totalForceN: { x: 0, y: 0, z: 0 },
    fixedAreaMm2: fixed.projectedAreaMm2,
    loadAreaMm2: 0,
    fixedSilhouetteFraction: fixed.silhouetteFraction,
    loadSilhouetteFraction: 0,
  };

  if (scenario.kind === "gravity") {
    const dir = sideOutward(scenario.directionSide);
    const a = GRAVITY_MM_S2 * scenario.gMultiplier;
    return { ...base, bodyAccelerationMmS2: { x: dir.x * a, y: dir.y * a, z: dir.z * a } };
  }
  if (scenario.kind === "drop") {
    // The part keeps moving toward the ground while the impact face stops.
    const dir = sideOutward(scenario.impactSide);
    return {
      ...base,
      bodyAccelerationMmS2: { x: dir.x * GRAVITY_MM_S2, y: dir.y * GRAVITY_MM_S2, z: dir.z * GRAVITY_MM_S2 },
    };
  }

  if (scenario.loadSide === scenario.fixedSide) {
    throw new ScenarioError("הצד העמוס והצד המקובע זהים — בחרו שני צדדים שונים");
  }
  const load = sideRegion(grid, scenario.loadSide, options);
  // Nodes shared with the fixture cannot carry load.
  const loadNodes: number[] = [];
  for (let n = 0; n < lattice.count; n++) if (load.nodes[n] && !fixed.nodes[n]) loadNodes.push(n);
  if (loadNodes.length === 0) {
    throw new ScenarioError("האזור העמוס חופף לאזור המקובע — החלק קצר מדי בכיוון הזה, בחרו צדדים אחרים");
  }
  const forces = new Float64Array(lattice.count * 3);
  const total = { x: 0, y: 0, z: 0 };

  if (scenario.kind === "force" || scenario.kind === "pressure") {
    let f: FeaVec3;
    if (scenario.kind === "force") {
      f = scenario.forceN;
    } else {
      const out = sideOutward(scenario.loadSide);
      const magnitude = scenario.pressureMpa * load.projectedAreaMm2;
      f = { x: -out.x * magnitude, y: -out.y * magnitude, z: -out.z * magnitude };
    }
    const share = 1 / loadNodes.length;
    for (const n of loadNodes) {
      forces[n * 3] = f.x * share;
      forces[n * 3 + 1] = f.y * share;
      forces[n * 3 + 2] = f.z * share;
    }
    total.x = f.x; total.y = f.y; total.z = f.z;
  } else {
    // Torque: tangential forces proportional to the distance from the axis
    // through the loaded nodes' centroid. Net force is zero by construction.
    const axis = sideAxis(scenario.loadSide);
    const u = (axis + 1) % 3;
    const w = (axis + 2) % 3;
    const coords = new Float64Array(loadNodes.length * 2);
    let cu = 0, cw = 0;
    loadNodes.forEach((n, q) => {
      const ijk = [n % lattice.nx, Math.floor(n / lattice.nx) % lattice.ny, Math.floor(n / (lattice.nx * lattice.ny))];
      coords[q * 2] = ijk[u] * h;
      coords[q * 2 + 1] = ijk[w] * h;
      cu += coords[q * 2];
      cw += coords[q * 2 + 1];
    });
    cu /= loadNodes.length;
    cw /= loadNodes.length;
    let polar = 0;
    for (let q = 0; q < loadNodes.length; q++) {
      polar += (coords[q * 2] - cu) ** 2 + (coords[q * 2 + 1] - cw) ** 2;
    }
    if (!(polar > 0)) throw new ScenarioError("האזור העמוס קטן מדי כדי להפעיל עליו פיתול");
    const c = scenario.torqueNmm / polar;
    loadNodes.forEach((n, q) => {
      const ru = coords[q * 2] - cu;
      const rw = coords[q * 2 + 1] - cw;
      // axis × r, with (axis, u, w) a right-handed triple: (0, ru, rw) → (0, −rw, ru).
      forces[n * 3 + u] = -c * rw;
      forces[n * 3 + w] = c * ru;
    });
  }
  return {
    ...base,
    nodalForces: forces,
    loadVoxels: load.voxels,
    totalForceN: total,
    loadAreaMm2: load.projectedAreaMm2,
    loadSilhouetteFraction: load.silhouetteFraction,
  };
}

/**
 * Equivalent static deceleration for a drop, in multiples of g.
 *
 * Energy method: all of the fall's potential energy m·g·h is assumed to end
 * up as elastic strain energy. Strain energy under a body acceleration grows
 * with its square, so if 1 g stores U₁, k g stores k²·U₁ and
 * k = √(m·g·h / U₁). It ignores what really protects a dropped part — the
 * floor giving, the part bouncing and rotating, damping — so it OVERSTATES
 * the load; it is a tool for comparing design variants, not a drop test.
 */
export function dropEquivalentG(massTonne: number, dropHeightM: number, energyAtOneGNmm: number): number {
  if (!(energyAtOneGNmm > 0) || !(massTonne > 0) || !(dropHeightM > 0)) return 0;
  return Math.sqrt((massTonne * GRAVITY_MM_S2 * dropHeightM * 1000) / energyAtOneGNmm);
}

/** Mass of the solid voxels in tonnes (the solver's mass unit). */
export function gridMassTonne(grid: VoxelGrid, densityGCm3: number, mask?: Uint8Array): number {
  let count = 0;
  const src = mask ?? grid.data;
  for (let i = 0; i < src.length; i++) count += src[i];
  return count * grid.voxelMm ** 3 * densityGCm3 * G_CM3_TO_TONNE_MM3;
}

/** The side's Hebrew name without the axis in brackets. */
function plainSideHe(side: BoxSide): string {
  return BOX_SIDE_LABELS_HE[side].replace(/\s*\(.*\)\s*$/, "");
}

function trimNumber(value: number): string {
  const rounded = Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 100) / 100;
  return String(rounded);
}

/**
 * The scenario as the opening of a Hebrew sentence, e.g. "בכפיפה של 50
 * ניוטון, קיבוע בצד שמאל". A verdict that does not name the load it was
 * computed for gets quoted for a different one.
 */
export function describeScenarioHe(scenario: StrengthScenario): string {
  if (scenario.kind === "drop") {
    const carried = scenario.extraMassGrams ? ` עם ${trimNumber(scenario.extraMassGrams)} ג׳ נוספים` : "";
    return `בנפילה מגובה ${trimNumber(scenario.dropHeightM)} מ׳${carried}, פגיעה ב${plainSideHe(scenario.impactSide)}`;
  }
  const held = `קיבוע ב${plainSideHe(scenario.fixedSide)}`;
  if (scenario.kind === "gravity") {
    const g = scenario.gMultiplier === 1 ? "במשקל עצמי" : `במשקל עצמי כפול ${trimNumber(scenario.gMultiplier)}`;
    return `${g} לכיוון ${plainSideHe(scenario.directionSide)}, ${held}`;
  }
  if (scenario.kind === "torque") return `בפיתול של ${trimNumber(Math.abs(scenario.torqueNmm))} ניוטון·מ״מ, ${held}`;
  if (scenario.kind === "pressure") return `בלחץ של ${trimNumber(scenario.pressureMpa)} MPa, ${held}`;
  const f = scenario.forceN;
  const magnitude = Math.hypot(f.x, f.y, f.z);
  const out = sideOutward(scenario.loadSide);
  const along = magnitude > 0 ? (f.x * out.x + f.y * out.y + f.z * out.z) / magnitude : 0;
  const kind = along > 0.9 ? "במתיחה" : along < -0.9 ? "בלחיצה" : "בכפיפה";
  return `${kind} של ${trimNumber(magnitude)} ניוטון, ${held}`;
}

export interface ScenarioPreset {
  id: string;
  kind: StrengthScenarioKind;
  nameHe: string;
  descriptionHe: string;
  /** Hebrew label + unit of the one number the user tunes. */
  magnitudeLabelHe: string;
  unitHe: string;
  defaultMagnitude: number;
  /** Build the scenario from the user's magnitude and (optional) side choices. */
  build: (magnitude: number, sides?: { fixedSide?: BoxSide; loadSide?: BoxSide }) => StrengthScenario;
}

/** v·k without negative zeros (they leak into equality checks and JSON). */
function scaled(v: FeaVec3, k: number): FeaVec3 {
  return { x: v.x * k || 0, y: v.y * k || 0, z: v.z * k || 0 };
}

/** Ready-made scenarios for the UI: one number and at most two sides each. */
export const SCENARIO_PRESETS: ScenarioPreset[] = [
  {
    id: "tension",
    kind: "force",
    nameHe: "מתיחה",
    descriptionHe: "צד אחד מקובע, והצד הנגדי נמשך החוצה",
    magnitudeLabelHe: "כוח משיכה",
    unitHe: "ניוטון",
    defaultMagnitude: 100,
    build: (magnitude, sides) => {
      const fixedSide = sides?.fixedSide ?? "x-";
      const loadSide = sides?.loadSide ?? oppositeSide(fixedSide);
      const out = sideOutward(loadSide);
      return { kind: "force", fixedSide, loadSide, forceN: scaled(out, magnitude) };
    },
  },
  {
    id: "compression",
    kind: "force",
    nameHe: "לחיצה",
    descriptionHe: "צד אחד מקובע, והצד הנגדי נלחץ פנימה",
    magnitudeLabelHe: "כוח לחיצה",
    unitHe: "ניוטון",
    defaultMagnitude: 100,
    build: (magnitude, sides) => {
      const fixedSide = sides?.fixedSide ?? "z-";
      const loadSide = sides?.loadSide ?? oppositeSide(fixedSide);
      const out = sideOutward(loadSide);
      return { kind: "force", fixedSide, loadSide, forceN: scaled(out, -magnitude) };
    },
  },
  {
    id: "bending",
    kind: "force",
    nameHe: "כפיפה",
    descriptionHe: "צד אחד מקובע, והצד הנגדי נדחף הצידה (כמו מדף או זרוע)",
    magnitudeLabelHe: "כוח בקצה",
    unitHe: "ניוטון",
    defaultMagnitude: 50,
    build: (magnitude, sides) => {
      const fixedSide = sides?.fixedSide ?? "x-";
      const loadSide = sides?.loadSide ?? oppositeSide(fixedSide);
      // Push across the beam: downward, unless the beam itself is vertical.
      const axis = sideAxis(loadSide);
      const forceN = axis === 2 ? { x: magnitude, y: 0, z: 0 } : { x: 0, y: 0, z: -magnitude };
      return { kind: "force", fixedSide, loadSide, forceN };
    },
  },
  {
    id: "torsion",
    kind: "torque",
    nameHe: "פיתול",
    descriptionHe: "צד אחד מקובע, והצד הנגדי מסובב סביב ציר החלק",
    magnitudeLabelHe: "מומנט פיתול",
    unitHe: "ניוטון·מ״מ",
    defaultMagnitude: 1000,
    build: (magnitude, sides) => {
      const fixedSide = sides?.fixedSide ?? "x-";
      return { kind: "torque", fixedSide, loadSide: sides?.loadSide ?? oppositeSide(fixedSide), torqueNmm: magnitude };
    },
  },
  {
    id: "pressure",
    kind: "pressure",
    nameHe: "לחץ",
    descriptionHe: "לחץ אחיד על הרצועה הקיצונית בצד שנבחר (לא על כל המשטח)",
    magnitudeLabelHe: "לחץ",
    unitHe: "MPa",
    defaultMagnitude: 0.1,
    build: (magnitude, sides) => {
      const fixedSide = sides?.fixedSide ?? "z-";
      return { kind: "pressure", fixedSide, loadSide: sides?.loadSide ?? oppositeSide(fixedSide), pressureMpa: magnitude };
    },
  },
  {
    id: "gravity",
    kind: "gravity",
    nameHe: "משקל עצמי",
    // `sides.loadSide` is the DIRECTION gravity pulls in, not a loaded face.
    descriptionHe: "צד אחד מקובע, והחלק נושא את משקלו בכיוון שנבחר",
    magnitudeLabelHe: "מכפיל כובד",
    unitHe: "g",
    defaultMagnitude: 1,
    build: (magnitude, sides) => ({
      kind: "gravity",
      fixedSide: sides?.fixedSide ?? "x-",
      directionSide: sides?.loadSide ?? "z-",
      gMultiplier: magnitude,
    }),
  },
  {
    id: "drop",
    kind: "drop",
    nameHe: "נפילה",
    descriptionHe: "החלק נופל מגובה ופוגע ברצפה בצד שנבחר (הערכה גסה)",
    magnitudeLabelHe: "גובה נפילה",
    unitHe: "מטר",
    defaultMagnitude: 1,
    build: (magnitude, sides) => ({
      kind: "drop",
      impactSide: sides?.fixedSide ?? "z-",
      dropHeightM: magnitude,
    }),
  },
];

export function getScenarioPreset(id: string): ScenarioPreset {
  return SCENARIO_PRESETS.find((p) => p.id === id) ?? SCENARIO_PRESETS[0];
}
