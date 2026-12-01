/**
 * Residual scale factors (F-11a).
 *
 * HP's print profile already compensates for shrinkage. What is entered here
 * is only the small deviation a shop measures on its own printed parts, per
 * material: default 1.000, and clamped to a narrow range so that a factor
 * copied from other software (a full shrink compensation) cannot be applied
 * on top of the profile's own.
 *
 * The factors act along the MACHINE axes, on each part about the centre of
 * its own bounding box, and only in the exported files. Because parts grow
 * where they stand, the spacing and the chamber bounds are checked again on
 * the scaled geometry before anything is written.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import type { MjfMachineProfile } from "@/lib/mjf/profiles";
import { rotateMesh } from "./orientations";
import type { MjfNestSettings } from "./settings";
import type { BuildResult, NestPart, Placement, SpacingViolation } from "./types";
import { findSpacingViolations, makeVerifyShape, type VerifyItem, type VerifyShape } from "./verify";

export type ScaleFactors = [number, number, number];
export const UNIT_SCALE: ScaleFactors = [1, 1, 1];

/** Largest allowed deviation from 1.000 for a material (an estimate, editable here). */
export function scaleLimit(materialId: string): number {
  return /tpu/i.test(materialId) ? 0.015 : 0.005;
}

export function isUnitScale(f: ScaleFactors | undefined | null): boolean {
  return !f || f.every((v) => Math.abs(v - 1) < 5e-7);
}

/** Factors rounded to three decimals and clamped to the material's range. */
export function clampScale(f: ScaleFactors, materialId: string): ScaleFactors {
  const limit = scaleLimit(materialId);
  return f.map((v) => {
    const safe = Number.isFinite(v) ? v : 1;
    return Math.round(Math.min(1 + limit, Math.max(1 - limit, safe)) * 1000) / 1000;
  }) as ScaleFactors;
}

export interface ScaleSuggestion {
  factors: ScaleFactors;
  /** Axes (0..2) whose measurement gives a factor outside the allowed range. */
  outOfRange: number[];
  /** The raw factor per axis, before any judgement; null where nothing was entered. */
  raw: (number | null)[];
}

/**
 * Calibration helper: nominal and measured size of a specimen printed with
 * factor 1.000 give the factor that would have made it right, nominal /
 * measured. An axis with no (or a non-positive) entry keeps 1.000. A factor
 * outside the range is NOT clamped into it: a deviation that large is not
 * residual shrinkage, and the caller refuses the suggestion.
 */
export function suggestScale(nominalMm: (number | null)[], measuredMm: (number | null)[], materialId: string): ScaleSuggestion {
  const limit = scaleLimit(materialId);
  const raw: (number | null)[] = [];
  const outOfRange: number[] = [];
  const factors: ScaleFactors = [1, 1, 1];
  for (let a = 0; a < 3; a++) {
    const n = nominalMm[a], m = measuredMm[a];
    if (n === null || m === null || !(n > 0) || !(m > 0)) {
      raw.push(null);
      continue;
    }
    const f = n / m;
    raw.push(f);
    if (Math.abs(f - 1) > limit + 5e-7) outOfRange.push(a);
    else factors[a] = Math.round(f * 1000) / 1000;
  }
  return { factors, outOfRange, raw };
}

/**
 * A placement with the scale folded into its transform: the 3×3 becomes
 * S·R and the translation moves so that the part's box keeps its centre.
 * Every exporter applies "matrix, then translation", so the instanced 3MF,
 * the flat 3MF, the STL files and the CSV all carry the scale unchanged.
 */
export function scalePlacement(p: Placement, f: ScaleFactors): Placement {
  const r = p.rotation;
  const rotation = [r[0] * f[0], r[1] * f[0], r[2] * f[0], r[3] * f[1], r[4] * f[1], r[5] * f[1], r[6] * f[2], r[7] * f[2], r[8] * f[2]];
  const c = [0, 1, 2].map((a) => (p.boundsMm.min[a] + p.boundsMm.max[a]) / 2);
  const at = (v: number, a: number): number => c[a] + f[a] * (v - c[a]);
  return {
    ...p,
    rotation,
    translationMm: [at(p.translationMm[0], 0), at(p.translationMm[1], 1), at(p.translationMm[2], 2)],
    boundsMm: {
      min: [at(p.boundsMm.min[0], 0), at(p.boundsMm.min[1], 1), at(p.boundsMm.min[2], 2)],
      max: [at(p.boundsMm.max[0], 0), at(p.boundsMm.max[1], 1), at(p.boundsMm.max[2], 2)],
    },
  };
}

/** The build as it will be written: every placement scaled about its own centre. */
export function scaleBuild(build: BuildResult, f: ScaleFactors): BuildResult {
  if (isUnitScale(f)) return build;
  return { ...build, placements: build.placements.map((p) => scalePlacement(p, f)) };
}

export interface ScaleCheck {
  ok: boolean;
  violations: SpacingViolation[];
  /** Copies reaching outside the chamber after scaling. */
  outOfChamber: { partId: string; instance: number }[];
  /** Copies reaching into a zone after scaling (by bounding box). */
  inZone: { partId: string; instance: number; zoneId: string }[];
}

/**
 * Check a SCALED build (the output of `scaleBuild`) on its real geometry:
 * mesh distances between neighbours, the chamber walls, the zones.
 * `spacingOf` gives a part's required spacing (massive parts need more).
 */
export function checkScaledBuild(
  scaled: BuildResult,
  parts: NestPart[],
  machine: MjfMachineProfile,
  settings: MjfNestSettings,
  spacingOf: (part: NestPart) => number = () => settings.spacingMm
): ScaleCheck {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const shapes = new Map<string, VerifyShape>();
  const items: VerifyItem[] = [];
  const outOfChamber: ScaleCheck["outOfChamber"] = [];
  const inZone: ScaleCheck["inZone"] = [];
  const v = machine.buildVolumeMm;
  const size = [v.x, v.y, v.z];
  for (const pl of scaled.placements) {
    const part = byId.get(pl.partId);
    if (!part) continue;
    const key = `${pl.partId}|${pl.rotation.map((n) => n.toFixed(6)).join(",")}`;
    let shape = shapes.get(key);
    if (!shape) {
      const spacing = spacingOf(part);
      const mesh: MeshData = rotateMesh(part.mesh, pl.rotation);
      shapes.set(key, (shape = makeVerifyShape(mesh, Math.max(1, spacing / 2))));
    }
    items.push({ placement: pl, shape, spacingMm: spacingOf(part) });
    const ref = { partId: pl.partId, instance: pl.instance };
    if ([0, 1, 2].some((a) => pl.boundsMm.min[a] < -1e-6 || pl.boundsMm.max[a] > size[a] + 1e-6)) outOfChamber.push(ref);
    for (const z of settings.zones ?? []) {
      if ([0, 1, 2].every((a) => pl.boundsMm.max[a] > z.minMm[a] + 1e-6 && pl.boundsMm.min[a] < z.minMm[a] + z.sizeMm[a] - 1e-6)) inZone.push({ ...ref, zoneId: z.id });
    }
  }
  const violations = findSpacingViolations(items);
  return { ok: violations.length === 0 && outOfChamber.length === 0 && inZone.length === 0, violations, outOfChamber, inZone };
}
