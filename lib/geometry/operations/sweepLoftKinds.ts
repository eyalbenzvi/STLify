/**
 * Layer kinds of the sweep and the loft (WP-E2), registered in
 * ../registry/areas/operations.ts.
 *
 * A layer kind is built from its OWN data (the registry hands `build` the
 * layer, not the document), so a sweep or loft layer holds a snapshot of the
 * outlines it was made from, taken when it was created. Editing the source
 * sketches afterwards does not change it; it is made again from the tool.
 *
 * IMPORT RULE (../registry/define.ts): types only from the document modules.
 */

import type { CombineMode, LayerCommon } from "@/types/design";
import { defineLayerKind } from "../registry/define";
import { loftSolid, sweepSolid, type Pt, type SweepSegment } from "./sweepLoft";

export interface SweepLayer extends Omit<LayerCommon, "type"> {
  type: "sweep";
  /** Closed profile contours; x = in-plane normal of the path, y = up. */
  profile: Pt[][];
  pathStart: Pt;
  pathSegments: SweepSegment[];
  combine: CombineMode;
}

export interface LoftLayer extends Omit<LayerCommon, "type"> {
  type: "loft";
  /** First profile, in the layer's XY plane. */
  profileA: Pt[];
  /** Second profile, in the plane z = heightMm. */
  profileB: Pt[];
  heightMm: number;
  combine: CombineMode;
}

declare module "@/types/design" {
  interface ExtensionLayerMap {
    sweep: SweepLayer;
    loft: LoftLayer;
  }
}

const MAX_POINTS = 4000;
const LIMIT = 100_000;

function point(value: unknown): Pt | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const [x, y] = value as unknown[];
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.abs(x) > LIMIT || Math.abs(y) > LIMIT) return null;
  return [x, y];
}

function points(value: unknown): Pt[] {
  if (!Array.isArray(value)) return [];
  const out: Pt[] = [];
  for (const raw of value.slice(0, MAX_POINTS)) {
    const p = point(raw);
    if (p) out.push(p);
  }
  return out;
}

function segments(value: unknown): SweepSegment[] {
  if (!Array.isArray(value)) return [];
  const out: SweepSegment[] = [];
  for (const raw of value.slice(0, 500)) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    const to = point(record.to);
    if (!to) continue;
    if (record.kind === "arc") {
      const center = point(record.center);
      if (center) out.push({ kind: "arc", to, center, ccw: record.ccw !== false });
    } else {
      out.push({ kind: "line", to });
    }
  }
  return out;
}

export const sweepLayerKind = defineLayerKind<SweepLayer>({
  type: "sweep",
  nameHe: "גוף לאורך מסלול",
  icon: "↝",
  sanitize: (raw, common, helpers) => {
    const profile = (Array.isArray(raw.profile) ? raw.profile.slice(0, 32) : []).map(points).filter((c) => c.length >= 3);
    const pathStart = point(raw.pathStart);
    const pathSegments = segments(raw.pathSegments);
    if (profile.length === 0 || !pathStart || pathSegments.length === 0) {
      helpers.warningsHe.push("שכבת ״לאורך מסלול״ בלי פרופיל או בלי מסלול דולגה");
      return null;
    }
    return { ...common, type: "sweep", profile, pathStart, pathSegments, combine: helpers.combine };
  },
  build: (kernel, layer) => sweepSolid(kernel, layer.profile, { start: layer.pathStart, segments: layer.pathSegments }).solid,
});

export const loftLayerKind = defineLayerKind<LoftLayer>({
  type: "loft",
  nameHe: "מעבר בין פרופילים",
  icon: "⏃",
  sanitize: (raw, common, helpers) => {
    const profileA = points(raw.profileA);
    const profileB = points(raw.profileB);
    const heightMm = helpers.number(raw.heightMm, 0);
    if (profileA.length < 3 || profileB.length < 3 || Math.abs(heightMm) < 0.1 || Math.abs(heightMm) > LIMIT) {
      helpers.warningsHe.push("שכבת ״מעבר בין פרופילים״ לא תקינה דולגה");
      return null;
    }
    return { ...common, type: "loft", profileA, profileB, heightMm, combine: helpers.combine };
  },
  build: (kernel, layer) => loftSolid(kernel, layer.profileA, layer.profileB, layer.heightMm).solid,
});
