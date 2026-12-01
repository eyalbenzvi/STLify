"use client";

/**
 * Mass properties (F-30): centre of gravity, area, bounding box, volume and
 * mass. A hollow part with powder sealed inside weighs more than its model
 * and balances elsewhere, so the figures here include the trapped powder and
 * say so.
 */

import type { PartReport } from "@/lib/mjf/checks";
import { massWithTrappedPowder } from "@/lib/mjf/massProperties";
import type { MjfMaterialProfile } from "@/lib/mjf/profiles";
import { Notice } from "../ModuleShell";

export function MassPanel({ report, material, showCog, onShowCogChange }: {
  report: PartReport;
  material: MjfMaterialProfile;
  showCog: boolean;
  onShowCogChange: (show: boolean) => void;
}) {
  const open = report.findings.some((f) => f.id === "meshOpen");
  const sealed = report.trappedPowderGrams > 0 ? report.cavities : [];
  const m = massWithTrappedPowder(report.mass, material.partDensityGCm3, material.powderBulkDensityGCm3, sealed);
  const lo = report.mass.boundsMm.min;
  const cog = { x: m.centerMm.x - lo[0], y: m.centerMm.y - lo[1], z: m.centerMm.z - lo[2] };
  const inertia = report.mass.inertiaUnitDensity.map((i) => (i * material.partDensityGCm3) / 1000);
  const rows: [string, string][] = [
    ["מרכז כובד X · Y · Z (מפינת התיבה החוסמת)", `${cog.x.toFixed(2)} · ${cog.y.toFixed(2)} · ${cog.z.toFixed(2)} mm`],
    ["תיבה חוסמת", `${report.mass.sizeMm.x.toFixed(1)} × ${report.mass.sizeMm.y.toFixed(1)} × ${report.mass.sizeMm.z.toFixed(1)} mm`],
    ["שטח פנים", `${report.mass.surfaceAreaMm2.toFixed(0)} mm²`],
    ["נפח", `${(report.mass.volumeMm3 / 1000).toFixed(1)} cm³`],
    ["מסה", `${m.totalGrams.toFixed(1)} g${m.powderGrams > 0 ? ` (${m.fusedGrams.toFixed(1)} + ${m.powderGrams.toFixed(1)})` : ""}`],
    ["מומנטי אינרציה סביב X · Y · Z דרך מרכז הכובד", `${inertia.map((i) => i.toExponential(2)).join(" · ")} g·mm²`],
  ];
  const text = rows.map(([k, v]) => `${k}: ${v}`).join("\n");
  return (
    <details className="rounded-md border border-slate-200 p-3 text-sm" data-testid="prep-mass">
      <summary className="cursor-pointer max-lg:py-2.5 font-bold text-slate-700">תכונות מסה</summary>
      {open ? (
        <p className="mt-2 text-slate-600" data-testid="prep-mass-open">אי אפשר לחשב מסה לרשת פתוחה. תקנו את החלק קודם.</p>
      ) : (
        <>
          {m.powderGrams > 0 && (
            <div className="mt-2">
              <Notice tone="warn" testId="prep-mass-powder">
                בחלק יש חלל סגור עם אבקה (<span dir="ltr">+{m.powderGrams.toFixed(1)} g</span>). המסה ומרכז הכובד מחושבים כולל האבקה: החלק האמיתי כבד מהמודל. אחרי הוספת חורי ניקוז הם ישתנו.
              </Notice>
            </div>
          )}
          <dl className="mt-2 grid grid-cols-1 gap-y-1">
            {rows.map(([k, v], i) => (
              <div key={k} className="flex flex-wrap justify-between gap-x-3">
                <dt className="text-slate-500">{k}</dt>
                <dd dir="ltr" data-testid={`prep-mass-row-${i}`}>{v}</dd>
              </div>
            ))}
          </dl>
          <label className="mt-2 flex items-center gap-2 max-lg:min-h-10">
            <input type="checkbox" checked={showCog} onChange={(e) => onShowCogChange(e.target.checked)} data-testid="prep-mass-show-cog" />
            <span>הצג מרכז כובד על החלק</span>
          </label>
          <button type="button" className="mt-1 text-blue-700 underline max-lg:min-h-11" data-testid="prep-mass-copy" onClick={() => void navigator.clipboard?.writeText(text).catch(() => undefined)}>
            העתק הכול
          </button>
        </>
      )}
    </details>
  );
}

/** Where the centre of gravity is drawn, in the part's coordinates. */
export function centreOfGravity(report: PartReport, material: MjfMaterialProfile): { x: number; y: number; z: number } {
  return massWithTrappedPowder(report.mass, material.partDensityGCm3, material.powderBulkDensityGCm3, report.trappedPowderGrams > 0 ? report.cavities : []).centerMm;
}
