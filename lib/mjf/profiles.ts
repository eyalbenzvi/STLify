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

/** Design-rule thresholds for the part-preparation checks. */
export interface MjfDesignRules {
  /** Below this a wall is an error. */
  minWallErrorMm: number;
  /** Below this a wall is a warning. */
  minWallWarnMm: number;
  /** Above this a solid section risks sink marks and warp. */
  thickSectionWarnMm: number;
  /** Narrowest passage powder is assumed to drain through. */
  minPowderPassageMm: number;
  /** Smallest hole that reliably stays open. */
  minHoleDiameterMm: number;
  /** Gap below which separate bodies may fuse together. */
  minBodyClearanceMm: number;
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
  minBodyClearanceMm: 0.5,
  warpAspectRatio: 40,
  warpMinLengthMm: 150,
};

/** Defaults for the weight-reduction operations. */
export interface MjfPrepDefaults {
  hollowWallMm: number;
  drainHoleCount: number;
  drainHoleDiameterMm: number;
  minDrainHoleDiameterMm: number;
  latticeKind: "gyroid" | "schwarzP";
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
  latticeKind: "gyroid",
  latticeCellMm: 10,
  latticeWallMm: 1,
  latticeShellMm: 2,
  requiredSafetyFactor: 2,
  dropHeightM: 1,
};

/** Build-level nesting parameters. */
export interface MjfNestSettings {
  /** Minimum gap between any two parts, mm. */
  spacingMm: number;
  /** Gap used instead for massive parts, mm. */
  massiveSpacingMm: number;
  /** A part is "massive" when its thickest section exceeds this, mm. */
  massiveThicknessMm: number;
  /** Margins from the chamber walls / floor / top, mm. */
  marginSideMm: number;
  marginBottomMm: number;
  marginTopMm: number;
  /**
   * Stop adding parts once fused volume / chamber volume reaches this.
   * 100 means no cap: a build is filled until nothing more fits.
   */
  maxDensityPct: number;
  /** Density above which the report warns about part quality. */
  warnDensityPct: number;
  /** Optional cap on build height, mm (0 = use the whole chamber). */
  maxBuildHeightMm: number;
  /** Collision-grid resolution, mm. Smaller = denser builds, slower. */
  voxelMm: number;
  /** Spacing of candidate positions in X/Y, mm (found spots are then tightened). */
  searchStepMm: number;
  /** Orientations tried per freely-orientable part: 6, 12 or 24. */
  orientationSamples: number;
  /** Seconds the improvement search may run after the first solution. */
  timeBudgetSec: number;
  /** Parts whose largest dimension is below this go into a sinter cage. */
  cageMaxPartMm: number;
  /** Whether small parts are caged at all. */
  useCages: boolean;
  /** Largest inner edge of one cage, mm. */
  cageInnerMm: number;
  /** Thickness of the cage bars, mm. */
  cageBarMm: number;
  /** Allow a part inside another part's concavity. */
  allowNestingInside: boolean;
  /** Seed for the deterministic search. */
  seed: number;
}

export const DEFAULT_NEST_SETTINGS: MjfNestSettings = {
  spacingMm: 5,
  massiveSpacingMm: 10,
  massiveThicknessMm: 10,
  marginSideMm: 5,
  marginBottomMm: 5,
  marginTopMm: 5,
  // No cap by default: the brief is to fill each build as far as it goes.
  // The report still warns above `warnDensityPct`.
  maxDensityPct: 100,
  warnDensityPct: 20,
  maxBuildHeightMm: 0,
  voxelMm: 2,
  searchStepMm: 6,
  orientationSamples: 12,
  timeBudgetSec: 60,
  cageMaxPartMm: 15,
  useCages: false,
  cageInnerMm: 60,
  cageBarMm: 1.5,
  allowNestingInside: true,
  seed: 1,
};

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
