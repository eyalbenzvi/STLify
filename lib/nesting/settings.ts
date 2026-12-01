/**
 * Build-level nesting parameters and their defaults.
 *
 * Like every MJF profile value these are PARAMETERS the UI exposes and
 * stores, not constants (see lib/mjf/profiles.ts, which re-exports them for
 * existing imports). New nest-only settings belong here.
 */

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
