/**
 * Build-level nesting parameters and their defaults.
 *
 * Like every MJF profile value these are PARAMETERS the UI exposes and
 * stores, not constants (see lib/mjf/profiles.ts, which re-exports them for
 * existing imports). New nest-only settings belong here.
 */

/** A box of the chamber that nothing may be placed in (F-06). */
export interface NestZone {
  id: string;
  name: string;
  /** "samples" is the one box kept empty for test specimens. */
  kind: "forbidden" | "samples";
  /** Min corner, mm, measured from the chamber's left-front-bottom corner. */
  minMm: [number, number, number];
  sizeMm: [number, number, number];
}

/** When the extra (off-axis) orientations of F-10 are tried. */
export type DiagonalMode = "blocked" | "slender" | "never";
/**
 * How a part with no orientation instruction is turned.
 * "quality": for the print — long dimensions in the XY plane, where the
 * machine is most accurate, and flat parts leaning a little so that their
 * large faces do not lie exactly in the layer plane.
 * "density": whatever packs best (the behaviour before this setting existed).
 */
export type AutoOrientation = "quality" | "density";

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

  // --- F-06: chamber zones ---
  /** Use the four per-wall margins instead of `marginSideMm`. */
  marginsPerWall: boolean;
  marginXMinMm: number;
  marginXMaxMm: number;
  marginYMinMm: number;
  marginYMaxMm: number;
  /** Forbidden boxes and (at most one) box reserved for samples. */
  zones: NestZone[];

  // --- F-07: fused area per layer (estimates, not HP figures) ---
  /** Warn when a layer fuses more than this share of the bed, percent. */
  heatAreaWarnPct: number;
  /** Warn when the fused share jumps by more than this between adjacent layers, percent of the bed. */
  heatJumpWarnPct: number;
  /** Warn when a window of `heatLocalWindowMm` is fused beyond this, percent of the window. */
  heatLocalWarnPct: number;
  /** Edge of the local-concentration window, mm. */
  heatLocalWindowMm: number;
  /** Enforce `heatAreaWarnPct` as a hard cap while placing. */
  heatEnforce: boolean;

  // --- Automatic orientation of parts with no instruction ---
  autoOrientation: AutoOrientation;
  /** Lean of a flat part out of the XY plane, degrees (quality mode). */
  tiltDeg: number;
  /** A part is "flat" when smallest / middle dimension is at most this. */
  flatRatio: number;

  // --- F-10: extra orientations ---
  diagonalMode: DiagonalMode;
  /** Longest / middle dimension from which a part counts as slender. */
  slenderRatio: number;

  // --- F-05: sinter cages ---
  /** Gap between a caged part and the cage, mm. */
  cageGapMm: number;
  /** Barred partitions between the parts of a cage. */
  cageDividers: boolean;
  /** Opening between bars set by hand, mm (0 = derived from the parts). */
  cageOpeningManualMm: number;
  /** Smallest opening that can still be cleaned, mm. */
  cageMinOpeningMm: number;
  /** The opening stays this much below the smallest part's middle dimension, mm. */
  cageOpeningClearanceMm: number;

  // --- F-11a ---
  /**
   * Residual scale the export will apply (X, Y, Z). Set by the caller from
   * the material's calibration for the run, so the search can leave room for
   * the growth. Not part of a settings template.
   */
  exportScale?: [number, number, number];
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
  cageBarMm: 1.2,
  allowNestingInside: true,
  seed: 1,
  marginsPerWall: false,
  marginXMinMm: 5,
  marginXMaxMm: 5,
  marginYMinMm: 5,
  marginYMaxMm: 5,
  zones: [],
  heatAreaWarnPct: 30,
  heatJumpWarnPct: 10,
  // Off unless asked for: one solid part wider than the window fills it
  // alone (measured 94–99% on the sample parts, in builds 1% full).
  heatLocalWarnPct: 100,
  heatLocalWindowMm: 50,
  heatEnforce: false,
  autoOrientation: "quality",
  tiltDeg: 15,
  flatRatio: 0.5,
  diagonalMode: "blocked",
  slenderRatio: 4,
  cageGapMm: 2,
  cageDividers: false,
  cageOpeningManualMm: 0,
  cageMinOpeningMm: 3,
  cageOpeningClearanceMm: 1,
};

/** Settings that only move a warning threshold: a finished result stays valid. */
export const WARNING_ONLY_SETTINGS: ReadonlySet<keyof MjfNestSettings> = new Set<keyof MjfNestSettings>([
  "warnDensityPct",
  "heatJumpWarnPct",
  "heatLocalWarnPct",
  "timeBudgetSec",
]);

const num = (v: unknown, fallback: number, min: number, max: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

function sanitizeZone(raw: unknown, index: number): NestZone | null {
  if (!raw || typeof raw !== "object") return null;
  const z = raw as Partial<NestZone>;
  const triple = (v: unknown, fallback: number, min: number): [number, number, number] => {
    const a = Array.isArray(v) ? v : [];
    return [num(a[0], fallback, min, 2000), num(a[1], fallback, min, 2000), num(a[2], fallback, min, 2000)];
  };
  return {
    id: typeof z.id === "string" && z.id ? z.id : `zone-${index + 1}`,
    name: typeof z.name === "string" ? z.name.slice(0, 40) : `אזור ${index + 1}`,
    kind: z.kind === "samples" ? "samples" : "forbidden",
    minMm: triple(z.minMm, 0, 0),
    sizeMm: triple(z.sizeMm, 50, 1),
  };
}

/**
 * Settings read from storage, a template or an old debug file: every missing
 * or malformed field falls back to its default, so records written before a
 * setting existed keep loading.
 */
export function sanitizeNestSettings(raw: unknown): MjfNestSettings {
  const d = DEFAULT_NEST_SETTINGS;
  if (!raw || typeof raw !== "object") return { ...d, zones: [] };
  const r = raw as Record<string, unknown>;
  const out: Record<string, unknown> = { ...d };
  for (const key of Object.keys(d) as (keyof MjfNestSettings)[]) {
    const dv = d[key];
    const v = r[key];
    if (typeof dv === "number") out[key] = typeof v === "number" && Number.isFinite(v) ? v : dv;
    else if (typeof dv === "boolean") out[key] = typeof v === "boolean" ? v : dv;
  }
  out.diagonalMode = r.diagonalMode === "slender" || r.diagonalMode === "never" ? r.diagonalMode : "blocked";
  out.autoOrientation = r.autoOrientation === "density" ? "density" : "quality";
  out.tiltDeg = Math.min(45, Math.max(0, out.tiltDeg as number));
  out.flatRatio = Math.min(1, Math.max(0.05, out.flatRatio as number));
  const zones = (Array.isArray(r.zones) ? r.zones : []).map(sanitizeZone).filter((z): z is NestZone => z !== null);
  // At most one samples box.
  let seenSamples = false;
  out.zones = zones.filter((z) => (z.kind !== "samples" ? true : seenSamples ? false : (seenSamples = true)));
  return out as unknown as MjfNestSettings;
}

/** The four wall margins in effect: [xMin, xMax, yMin, yMax], mm. */
export function wallMargins(s: MjfNestSettings): [number, number, number, number] {
  return s.marginsPerWall
    ? [s.marginXMinMm, s.marginXMaxMm, s.marginYMinMm, s.marginYMaxMm]
    : [s.marginSideMm, s.marginSideMm, s.marginSideMm, s.marginSideMm];
}
