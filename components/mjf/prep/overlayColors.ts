/** Per-triangle colours of the part for the overlay that is switched on. */

import type { PartReport } from "@/lib/mjf/checks";
import { DEFAULT_DESIGN_RULES, type MjfDesignRules } from "@/lib/mjf/profiles";
import type { RegionPreview, StrengthResult } from "@/lib/strength";
import type { Overlay } from "./shared";

/** Per-triangle RGB for the active overlay. */
export function overlayColors(
  overlay: Overlay,
  report: PartReport | null,
  strength: StrengthResult | null,
  regions: Pick<RegionPreview, "fixedTriangles" | "loadTriangles"> | null,
  limitMpa: number,
  rules: MjfDesignRules = DEFAULT_DESIGN_RULES
): Float32Array | null {
  const base = [0.62, 0.66, 0.72];
  const paint = (n: number, pick: (t: number) => [number, number, number] | null): Float32Array => {
    const out = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) {
      const c = pick(t) ?? base;
      out[t * 3] = c[0];
      out[t * 3 + 1] = c[1];
      out[t * 3 + 2] = c[2];
    }
    return out;
  };
  if (overlay === "thin" && report) {
    const w = report.wallThickness;
    return paint(w.length, (t) =>
      w[t] < rules.minWallErrorMm ? [0.86, 0.15, 0.15] : w[t] < rules.minWallWarnMm ? [0.96, 0.62, 0.04] : null
    );
  }
  if (overlay === "thick" && report) {
    const s = report.sectionThickness;
    const limit = rules.thickSectionWarnMm;
    return paint(s.length, (t) => {
      if (s[t] <= limit) return null;
      const k = Math.min(1, (s[t] - limit) / limit);
      return [0.96, 0.62 - 0.45 * k, 0.04];
    });
  }
  if (overlay === "gap" && report) {
    const g = report.gapWidth;
    return paint(g.length, (t) => (g[t] < rules.minBodyClearanceMm ? [0.96, 0.62, 0.04] : null));
  }
  if (overlay.startsWith("mark:") && report) {
    const finding = report.findings.find((f) => `mark:${f.id}` === overlay);
    if (!finding?.markTriangles) return null;
    const marked = new Uint8Array(report.triangleCount);
    for (const t of finding.markTriangles) if (t < marked.length) marked[t] = 1;
    // Red for what is wrong; orange for what is only a note.
    const tone: [number, number, number] = finding.severity === "info" ? [0.96, 0.62, 0.04] : [0.86, 0.15, 0.15];
    return paint(report.triangleCount, (t) => (marked[t] ? tone : null));
  }
  if (overlay === "regions" && regions) {
    // Blue = held, magenta = loaded: neither is a status colour.
    return paint(regions.fixedTriangles.length, (t) =>
      regions.fixedTriangles[t] ? [0.15, 0.39, 0.92] : regions.loadTriangles[t] ? [0.75, 0.15, 0.83] : null
    );
  }
  if (overlay === "stress" && strength) {
    const s = strength.triangleStressMpa;
    return paint(s.length, (t) => {
      if (!Number.isFinite(s[t])) return null;
      // Blue (unloaded) through green and yellow to red (at the limit).
      const k = Math.min(1, Math.max(0, s[t] / limitMpa));
      if (k < 0.33) return [0.15, 0.35 + k * 1.5, 0.9 - k * 1.5];
      if (k < 0.66) return [0.15 + (k - 0.33) * 2.5, 0.85, 0.4 - (k - 0.33) * 1.0];
      return [0.97, 0.85 - (k - 0.66) * 2.2, 0.08];
    });
  }
  return null;
}
