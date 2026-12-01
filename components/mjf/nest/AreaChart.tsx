"use client";

/** Fused cross-section area by height, with the clip height marked on it. */

export function AreaChart({ area, stepMm, chamberArea, cursorMm }: { area: Float32Array; stepMm: number; chamberArea: number; cursorMm: number | null }) {
  let max = 0;
  for (const v of area) if (v > max) max = v;
  if (max <= 0) return null;
  const w = 340, h = 70;
  const top = area.length * stepMm;
  const pts = Array.from(area, (v, i) => `${((i / Math.max(1, area.length - 1)) * w).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`);
  const cursor = cursorMm !== null ? Math.min(w, (cursorMm / top) * w) : null;
  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label="שטח חתך מותך לפי גובה">
        <polygon points={`0,${h} ${pts.join(" ")} ${w},${h}`} fill="#bfdbfe" stroke="#2563eb" strokeWidth="1" />
        {cursor !== null && <line x1={cursor} x2={cursor} y1={0} y2={h} stroke="#dc2626" strokeWidth="1.5" />}
      </svg>
      <figcaption className="flex justify-between gap-2 text-xs text-slate-500" dir="ltr">
        <span>0</span>
        <span dir="rtl">שטח מותך לפי גובה · שיא {((max / chamberArea) * 100).toFixed(0)}% משטח התא</span>
        <span>{top.toFixed(0)} mm</span>
      </figcaption>
    </figure>
  );
}
