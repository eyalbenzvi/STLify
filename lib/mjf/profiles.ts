/**
 * HP Multi Jet Fusion machine, material and default-setting profiles.
 *
 * Everything here is a PARAMETER, not a constant of nature: the UI exposes
 * each value and stores the user's edits. The shipped numbers are the
 * defaults agreed in docs/MJF-PLAN.md §1 and §1.1 — some come from HP/BASF
 * datasheets, some are deliberately conservative choices that should be
 * tuned after the first real builds. The `sourceHe` strings say which.
 */

export interface MjfMachineProfile {
  id: string;
  nameHe: string;
  /** Addressable build volume, mm. */
  buildVolumeMm: { x: number; y: number; z: number };
  /** Layer thickness, mm. */
  layerHeightMm: number;
  /** Rough time per layer, seconds — drives the print-time estimate only. */
  secondsPerLayer: number;
}

export interface MjfMaterialProfile {
  id: string;
  nameHe: string;
  /** Density of the fused part, g/cm³. */
  partDensityGCm3: number;
  /** Bulk density of loose powder, g/cm³ (trapped powder, cake mass). */
  powderBulkDensityGCm3: number;
  /** Tensile modulus used by the strength estimate, MPa (conservative). */
  youngMpa: number;
  poisson: number;
  /** Tensile strength used by the strength estimate, MPa (conservative). */
  strengthMpa: number;
  /** Elongation at break in the weak (Z) direction, fraction. */
  breakStrain: number;
  /**
   * Strain above which the linear solver's answer is not trustworthy for
   * this material. Rigid PA12 stays linear almost to yield; TPU does not.
   */
  linearStrainLimit: number;
  /** Share of fresh powder in the refresh mix (0..1). */
  freshPowderRatio: number;
  /**
   * Share of the loose powder lost per build (stuck to parts, sieving,
   * blasting). An estimate to tune against the shop's own powder log.
   */
  powderLossRatio: number;
  /**
   * Natural cooling: hours per millimetre of build height, and a floor.
   * Cooling follows the height of the powder bed, not the print time — a
   * full-height build needs well over a day. Shop-experience figures, to be
   * calibrated.
   */
  coolHoursPerMm: number;
  minCoolingHours: number;
  /** True for elastomers: results are judged on strain, not stress. */
  flexible: boolean;
}

export const MJF_MACHINES: MjfMachineProfile[] = [
  {
    id: "hpJetFusion5620",
    nameHe: "HP Jet Fusion 5620",
    // 5600-series build volume; no 5620-specific datasheet was found.
    buildVolumeMm: { x: 380, y: 284, z: 380 },
    layerHeightMm: 0.08,
    secondsPerLayer: 8.7,
  },
];

export const MJF_MATERIALS: MjfMaterialProfile[] = [
  {
    id: "pa12",
    nameHe: "PA12 (ניילון 12)",
    partDensityGCm3: 1.01,
    powderBulkDensityGCm3: 0.425,
    youngMpa: 1800,
    poisson: 0.39,
    strengthMpa: 45,
    breakStrain: 0.15,
    linearStrainLimit: 0.02,
    freshPowderRatio: 0.2,
    powderLossRatio: 0.05,
    coolHoursPerMm: 0.11,
    minCoolingHours: 8,
    flexible: false,
  },
  {
    id: "tpu01",
    nameHe: "TPU (Ultrasint TPU01)",
    partDensityGCm3: 1.1,
    powderBulkDensityGCm3: 0.5,
    youngMpa: 85,
    poisson: 0.45,
    strengthMpa: 7,
    breakStrain: 1.2,
    linearStrainLimit: 0.1,
    freshPowderRatio: 0.2,
    powderLossRatio: 0.05,
    coolHoursPerMm: 0.11,
    minCoolingHours: 8,
    flexible: true,
  },
];

export function getMjfMachine(id: string): MjfMachineProfile {
  return MJF_MACHINES.find((m) => m.id === id) ?? MJF_MACHINES[0];
}

export function getMjfMaterial(id: string): MjfMaterialProfile {
  return MJF_MATERIALS.find((m) => m.id === id) ?? MJF_MATERIALS[0];
}

/**
 * Design-rule thresholds for the part-preparation checks.
 *
 * Sources (docs/ROADMAP-PLAN.md §8.2): [published] = HP / material-maker
 * design guidance as recalled by the reviewing print expert, to be verified;
 * [estimate] = shop experience. Every value is editable in the UI.
 */
export interface MjfDesignRules {
  /** Below this a wall is an error. */
  minWallErrorMm: number;
  /** Below this a wall is a warning. */
  minWallWarnMm: number;
  /** Above this a solid section risks sink marks and warp. */
  thickSectionWarnMm: number;
  /** Narrowest passage powder is assumed to drain through. */
  minPowderPassageMm: number;
  /** Smallest hole that reliably stays open (warning below). */
  minHoleDiameterMm: number;
  /** Below this a hole fuses shut. [published] */
  minHoleClosedMm: number;
  /** A blind hole deeper than this many diameters is hard to clean. [estimate] */
  blindHoleDepthRatio: number;
  /** Gap below which bodies printed together fuse. [published 0.7 → was 0.5] */
  minBodyClearanceMm: number;
  /** Smallest height/depth of an embossed or debossed detail. [published] */
  minEmbossMm: number;
  /** Below this diameter a pin is fragile whatever its length. [estimate] */
  minPinDiameterMm: number;
  /** Below this diameter a LONG pin breaks in cleaning. [estimate] */
  minLongPinDiameterMm: number;
  /** Length from which a pin counts as long, mm. [estimate] */
  longPinLengthMm: number;
  /** Faces closer than this to the XY plane show layer steps, degrees. [published] */
  shallowFaceAngleDeg: number;
  /** A part whose largest dimension is below this is easily lost in cleaning, mm. [estimate] */
  tinyPartMm: number;
  /** Edges shorter than this are a mesh-quality finding, mm. */
  shortEdgeMm: number;
  /** Triangles longer than this many times their height are slivers. */
  sliverAspectRatio: number;
  /** Length/thickness ratio above which a flat part is a warp risk. */
  warpAspectRatio: number;
  /** Flat-part length below which warp is not flagged, mm. */
  warpMinLengthMm: number;
}

export const DEFAULT_DESIGN_RULES: MjfDesignRules = {
  minWallErrorMm: 0.5,
  minWallWarnMm: 1.0,
  thickSectionWarnMm: 10,
  minPowderPassageMm: 2,
  minHoleDiameterMm: 1,
  minHoleClosedMm: 0.5,
  blindHoleDepthRatio: 3,
  minBodyClearanceMm: 0.7,
  minEmbossMm: 1,
  minPinDiameterMm: 1,
  minLongPinDiameterMm: 2,
  longPinLengthMm: 10,
  shallowFaceAngleDeg: 20,
  tinyPartMm: 5,
  shortEdgeMm: 0.01,
  sliverAspectRatio: 1000,
  warpAspectRatio: 40,
  warpMinLengthMm: 150,
};

/** Per-material overrides of the defaults. TPU is stricter. [estimate] */
const MATERIAL_RULE_OVERRIDES: Record<string, Partial<MjfDesignRules>> = {
  tpu01: { minWallErrorMm: 1.0, minWallWarnMm: 1.5, minBodyClearanceMm: 1.0 },
};

/** The shipped defaults for a material (before the user's own edits). */
export function defaultDesignRulesFor(materialId: string): MjfDesignRules {
  return { ...DEFAULT_DESIGN_RULES, ...(MATERIAL_RULE_OVERRIDES[materialId] ?? {}) };
}

/** Defaults for a material with the user's stored edits applied on top. */
export function designRulesFor(materialId: string, edits?: Partial<MjfDesignRules> | null): MjfDesignRules {
  const base = defaultDesignRulesFor(materialId);
  if (!edits) return base;
  const out = { ...base };
  for (const key of Object.keys(base) as (keyof MjfDesignRules)[]) {
    const v = edits[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) out[key] = v;
  }
  return out;
}

/** Fit between parts assembled AFTER printing: total (diametral) clearance, mm. [published] */
export const ASSEMBLY_CLEARANCE_MM = 0.4;

/** Defaults for the weight-reduction operations. */
export interface MjfPrepDefaults {
  hollowWallMm: number;
  drainHoleCount: number;
  drainHoleDiameterMm: number;
  minDrainHoleDiameterMm: number;
  latticeKind: "gyroid" | "schwarzP" | "honeycomb";
  latticeCellMm: number;
  latticeWallMm: number;
  latticeShellMm: number;
  requiredSafetyFactor: number;
  dropHeightM: number;
}

export const DEFAULT_PREP: MjfPrepDefaults = {
  hollowWallMm: 2.5,
  drainHoleCount: 2,
  drainHoleDiameterMm: 5,
  minDrainHoleDiameterMm: 2,
  // Honeycomb with drain passages is the default lattice (ROADMAP-PLAN §8.2).
  latticeKind: "honeycomb",
  latticeCellMm: 10,
  latticeWallMm: 1,
  latticeShellMm: 2,
  requiredSafetyFactor: 2,
  dropHeightM: 1,
};

// Build-level nesting parameters live with the nesting engine; re-exported
// here so existing imports keep working.
export { DEFAULT_NEST_SETTINGS, type MjfNestSettings } from "../nesting/settings";

/**
 * Cost model inputs. Prices start EMPTY (null): there is no best practice
 * for somebody else's prices, and a made-up default would be read as a
 * quote. Reports always show quantities; money appears once prices exist.
 */
export interface MjfCostRates {
  powderPricePerKg: number | null;
  agentsCostPerBuild: number | null;
  machineHourRate: number | null;
  laborCostPerBuild: number | null;
  /** Markup applied on top of cost, percent. */
  marginPct: number;
  currencyHe: string;
}

export const EMPTY_COST_RATES: MjfCostRates = {
  powderPricePerKg: null,
  agentsCostPerBuild: null,
  machineHourRate: null,
  laborCostPerBuild: null,
  marginPct: 0,
  currencyHe: "₪",
};
