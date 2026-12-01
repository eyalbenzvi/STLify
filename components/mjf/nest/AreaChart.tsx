"use client";

/**
 * Fused cross-section area by height, with the clip height and the fused-area
 * threshold (F-07) marked on it. Layers above the threshold are drawn in
 * orange with a striped fill, so the excess is not shown by colour alone.
 */

export function AreaChart({ area, stepMm, chamberArea, cursorMm, limitPct }: { area: Float32Array; stepMm: number; chamberArea: number; cursorMm: number | null; limitPct?: number }) {
  let max = 0, maxAt = 0;
  for (let i = 0; i < area.length; i++) {
    if (area[i] > max) {
      max = area[i];
      maxAt = i;
    }
  }
  if (max <= 0) return null;
  const w = 340, h = 70;
  const top = area.length * stepMm;
  const limit = limitPct !== undefined && limitPct < 100 ? (limitPct / 100) * chamberArea : null;
  // The threshold stays on the chart even when every layer is far below it.
  const scale = Math.max(max, limit !== null ? limit * 1.08 : 0);
  const xOf = (i: number): number => (i / Math.max(1, area.length - 1)) * w;
  const yOf = (v: number): number => h - (v / scale) * h;
  const pts = Array.from(area, (v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`);
  const cursor = cursorMm !== null ? Math.min(w, (cursorMm / top) * w) : null;
  const peakPct = (max / chamberArea) * 100;
  const over: { x: number; width: number }[] = [];
  if (limit !== null) {
    const half = w / Math.max(1, area.length - 1) / 2;
    for (let i = 0; i < area.length; i++) if (area[i] > limit) over.push({ x: Math.max(0, xOf(i) - half), width: half * 2 });
  }
  const label = `שטח מותך לפי גובה; שיא ${peakPct.toFixed(0)}% בגובה ${(maxAt * stepMm).toFixed(0)} מ״מ${limit !== null ? `; סף ${limitPct}%` : ""}`;
  return (
    <figure className="m-0" data-testid="nest-area-chart">
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label={label} style={{ direction: "ltr" }}>
        <defs>
          <pattern id="heat-stripes" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="#fed7aa" />
            <rect width="3" height="6" fill="#f97316" />
          </pattern>
          <clipPath id="heat-area">
            <polygon points={`0,${h} ${pts.join(" ")} ${w},${h}`} />
          </clipPath>
        </defs>
        <polygon points={`0,${h} ${pts.join(" ")} ${w},${h}`} fill="#bfdbfe" stroke="#2563eb" strokeWidth="1" />
        {over.length > 0 && (
          <g clipPath="url(#heat-area)" data-testid="nest-area-over">
            {over.map((o, i) => (
              <rect key={i} x={o.x} y={0} width={o.width} height={h} fill="url(#heat-stripes)" />
            ))}
          </g>
        )}
        {limit !== null && (
          <g data-testid="nest-area-limit">
            <line x1={0} x2={w} y1={yOf(limit)} y2={yOf(limit)} stroke="#ea580c" strokeWidth="1.2" strokeDasharray="5 3" />
            <text x={w - 2} y={Math.max(9, yOf(limit) - 2)} fontSize="9" textAnchor="end" fill="#c2410c">
              {limitPct}%
            </text>
          </g>
        )}
        {cursor !== null && <line x1={cursor} x2={cursor} y1={0} y2={h} stroke="#dc2626" strokeWidth="1.5" />}
      </svg>
      <figcaption className="flex justify-between gap-2 text-xs text-slate-500" dir="ltr">
        <span>0</span>
        <span dir="rtl">שטח מותך לפי גובה · שיא {peakPct.toFixed(0)}% משטח התא</span>
        <span dir="rtl">{top.toFixed(0)} מ״מ</span>
      </figcaption>
    </figure>
  );
}
