"use client";

/**
 * Chamber zones (F-06): a margin per wall, forbidden boxes and one box kept
 * free for test specimens. Numbers only, on every screen size — a zone is a
 * fact about the machine, not something to be nudged by eye.
 */

import { useState } from "react";
import { wallMargins, type MjfNestSettings, type NestZone } from "@/lib/nesting/settings";
import { Notice, NumberInput, SecondaryButton } from "../ModuleShell";
import { machine } from "./shared";

const AXES = ["X", "Y", "Z"] as const;
/** Three number fields in one row: each takes a third, whatever the field's own width. */
const TRIPLE = "grid grid-cols-3 gap-2 [&_input]:w-full [&_input]:min-w-0 [&_label]:min-w-0";
const chamber = [machine.buildVolumeMm.x, machine.buildVolumeMm.y, machine.buildVolumeMm.z];

/** What is wrong with a zone, in words, or null. */
export function zoneError(zone: NestZone): string | null {
  for (let a = 0; a < 3; a++) {
    const over = zone.minMm[a] + zone.sizeMm[a] - chamber[a];
    if (over > 1e-6) return `האזור יוצא מהתא ב-${over.toFixed(0)} מ״מ בציר ${AXES[a]}.`;
  }
  return null;
}

/**
 * Litres left for nesting inside the margins and outside the zones. Zones
 * may overlap, so the union is measured exactly on the grid their faces cut
 * the usable box into.
 */
export function freeVolume(settings: MjfNestSettings): { freeL: number; totalL: number; pct: number } {
  const [x0, x1, y0, y1] = wallMargins(settings);
  const lo = [x0, y0, settings.marginBottomMm];
  const hi = [chamber[0] - x1, chamber[1] - y1, chamber[2] - settings.marginTopMm];
  const cuts = [0, 1, 2].map((a) => {
    const set = new Set<number>([lo[a], hi[a]]);
    for (const z of settings.zones) {
      for (const v of [z.minMm[a], z.minMm[a] + z.sizeMm[a]]) if (v > lo[a] && v < hi[a]) set.add(v);
    }
    return [...set].sort((p, q) => p - q);
  });
  let free = 0;
  for (let i = 0; i + 1 < cuts[0].length; i++) {
    for (let j = 0; j + 1 < cuts[1].length; j++) {
      for (let k = 0; k + 1 < cuts[2].length; k++) {
        const c = [(cuts[0][i] + cuts[0][i + 1]) / 2, (cuts[1][j] + cuts[1][j + 1]) / 2, (cuts[2][k] + cuts[2][k + 1]) / 2];
        if (settings.zones.some((z) => c.every((v, a) => v >= z.minMm[a] && v <= z.minMm[a] + z.sizeMm[a]))) continue;
        free += (cuts[0][i + 1] - cuts[0][i]) * (cuts[1][j + 1] - cuts[1][j]) * (cuts[2][k + 1] - cuts[2][k]);
      }
    }
  }
  const total = chamber[0] * chamber[1] * chamber[2];
  return { freeL: Math.max(0, free) / 1e6, totalL: total / 1e6, pct: (Math.max(0, free) / total) * 100 };
}

export function zonesSummaryHe(settings: MjfNestSettings): string {
  const n = settings.zones.length;
  if (n === 0 && !settings.marginsPerWall) return "אין אזורים";
  const parts: string[] = [];
  if (n > 0) parts.push(n === 1 ? "אזור אחד" : `${n} אזורים`);
  if (settings.marginsPerWall) parts.push("שוליים לכל דופן");
  return parts.join(", ");
}

export interface ZonesSectionProps {
  settings: MjfNestSettings;
  onSet: <K extends keyof MjfNestSettings>(key: K, value: MjfNestSettings[K]) => void;
  /** Tells the module the section is open, so the view can show the chamber. */
  onToggle?: (open: boolean) => void;
}

export function ZonesSection({ settings, onSet, onToggle }: ZonesSectionProps) {
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const zones = settings.zones;
  const hasSamples = zones.some((z) => z.kind === "samples");
  const patch = (id: string, change: Partial<NestZone>): void =>
    onSet("zones", zones.map((z) => (z.id === id ? { ...z, ...change } : z)));
  const triple = (v: [number, number, number], a: number, value: number): [number, number, number] => {
    const out = v.slice() as [number, number, number];
    out[a] = value;
    return out;
  };
  const add = (kind: NestZone["kind"]): void => {
    const n = zones.filter((z) => z.kind === "forbidden").length + 1;
    onSet("zones", [
      ...zones,
      {
        id: `zone-${Date.now().toString(36)}`,
        name: kind === "samples" ? "דגימות" : `אזור ${n}`,
        kind,
        minMm: [0, 0, 0],
        sizeMm: [50, 50, 50],
      },
    ]);
  };
  const free = freeVolume(settings);
  const changed = zones.length > 0 || settings.marginsPerWall;

  return (
    <details className="rounded-md border border-slate-200 p-3" data-testid="nest-zones" onToggle={(e) => onToggle?.((e.target as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer text-sm font-bold text-slate-700 max-lg:py-2.5">
        אזורי התא <span className="font-normal text-slate-500">· {zonesSummaryHe(settings)}</span>
        {changed && <span className="ms-2 inline-flex items-center gap-1 text-xs font-normal text-blue-700"><span className="h-1.5 w-1.5 rounded-full bg-blue-600" />שונה</span>}
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        <label className="flex items-center gap-2 text-sm max-lg:min-h-11 max-lg:gap-3">
          <input type="checkbox" checked={settings.marginsPerWall} data-testid="nest-margins-per-wall" onChange={(e) => onSet("marginsPerWall", e.target.checked)} />
          שוליים שונים לכל דופן
        </label>
        {settings.marginsPerWall ? (
          <div className="grid grid-cols-2 gap-3">
            <NumberInput labelHe="דופן שמאל (X−)" unitHe="מ״מ" value={settings.marginXMinMm} min={0} max={50} onChange={(v) => onSet("marginXMinMm", v)} testId="nest-margin-xmin" />
            <NumberInput labelHe="דופן ימין (X+)" unitHe="מ״מ" value={settings.marginXMaxMm} min={0} max={50} onChange={(v) => onSet("marginXMaxMm", v)} testId="nest-margin-xmax" />
            <NumberInput labelHe="דופן קדמית (Y−)" unitHe="מ״מ" value={settings.marginYMinMm} min={0} max={50} onChange={(v) => onSet("marginYMinMm", v)} testId="nest-margin-ymin" />
            <NumberInput labelHe="דופן אחורית (Y+)" unitHe="מ״מ" value={settings.marginYMaxMm} min={0} max={50} onChange={(v) => onSet("marginYMaxMm", v)} testId="nest-margin-ymax" />
          </div>
        ) : (
          <p className="text-xs text-slate-400">כשכבוי, ארבע הדפנות לפי ״שוליים מהדפנות״.</p>
        )}

        {zones.length === 0 && <p className="text-sm text-slate-500">אין אזורים. כל התא שבתוך השוליים זמין.</p>}
        {zones.map((z, i) => {
          const error = zoneError(z);
          return (
            <fieldset key={z.id} className={`flex flex-col gap-2 rounded-md border p-3 ${z.kind === "samples" ? "border-blue-200 bg-blue-50/40" : "border-red-200 bg-red-50/40"}`} data-testid={`nest-zone-${i}`}>
              <legend className="px-1 text-xs font-bold text-slate-700">
                {z.kind === "samples" ? "שמור לדגימות" : "אזור אסור"}: {z.name}
              </legend>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-600">שם</span>
                <input
                  className="rounded-md border border-slate-300 px-2 py-1.5 text-sm max-lg:min-h-11"
                  value={z.name}
                  maxLength={40}
                  data-testid={`nest-zone-name-${i}`}
                  onChange={(e) => patch(z.id, { name: e.target.value })}
                />
              </label>
              <p className="text-xs text-slate-500">מיקום הפינה (מ״מ), נמדד מהפינה השמאלית-קדמית-תחתונה</p>
              <div className={TRIPLE}>
                {AXES.map((axis, a) => (
                  <NumberInput key={axis} labelHe={axis} value={z.minMm[a]} min={0} max={chamber[a]} onChange={(v) => patch(z.id, { minMm: triple(z.minMm, a, v) })} testId={`nest-zone-${axis.toLowerCase()}-${i}`} />
                ))}
              </div>
              <p className="text-xs text-slate-500">גודל (מ״מ)</p>
              <div className={TRIPLE}>
                {AXES.map((axis, a) => (
                  <NumberInput key={axis} labelHe={axis} value={z.sizeMm[a]} min={1} max={chamber[a]} onChange={(v) => patch(z.id, { sizeMm: triple(z.sizeMm, a, v) })} testId={`nest-zone-s${axis.toLowerCase()}-${i}`} />
                ))}
              </div>
              {error && (
                <p className="text-xs text-red-700" role="alert" data-testid={`nest-zone-error-${i}`}>
                  {error}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <SecondaryButton onClick={() => patch(z.id, { minMm: triple(z.minMm, 2, 0), sizeMm: triple(z.sizeMm, 2, chamber[2]) })} testId={`nest-zone-full-height-${i}`}>
                  כל הגובה
                </SecondaryButton>
                <SecondaryButton
                  onClick={() => patch(z.id, { minMm: [0, chamber[1] - z.sizeMm[1], 0], sizeMm: [chamber[0], Math.min(z.sizeMm[1], chamber[1]), chamber[2]] })}
                  testId={`nest-zone-strip-${i}`}
                >
                  רצועה לאורך הדופן האחורית
                </SecondaryButton>
                {confirmRemove === z.id ? (
                  <>
                    <button
                      type="button"
                      className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-red-700 max-lg:min-h-11"
                      data-testid={`nest-zone-remove-confirm-${i}`}
                      onClick={() => {
                        onSet("zones", zones.filter((q) => q.id !== z.id));
                        setConfirmRemove(null);
                      }}
                    >
                      כן, הסר
                    </button>
                    <SecondaryButton onClick={() => setConfirmRemove(null)}>ביטול</SecondaryButton>
                  </>
                ) : (
                  <button type="button" className="text-sm text-slate-500 underline max-lg:min-h-11" data-testid={`nest-zone-remove-${i}`} onClick={() => setConfirmRemove(z.id)}>
                    ✕ הסר אזור
                  </button>
                )}
              </div>
            </fieldset>
          );
        })}
        <div className="flex flex-wrap gap-2">
          <SecondaryButton onClick={() => add("forbidden")} testId="nest-zone-add">
            ＋ אזור אסור
          </SecondaryButton>
          <SecondaryButton onClick={() => add("samples")} disabled={hasSamples} testId="nest-zone-add-samples">
            ＋ אזור שמור לדגימות
          </SecondaryButton>
        </div>
        {hasSamples && <p className="text-xs text-slate-400">אזור דגימות אחד לכל היותר. הוא נשאר ריק עבור דגימות בדיקה.</p>}
        <p className="text-sm text-slate-600" data-testid="nest-zones-summary">
          נפח זמין לקינון: <span dir="ltr">{free.freeL.toFixed(1)}</span> ליטר מתוך <span dir="ltr">{free.totalL.toFixed(1)}</span> (<span dir="ltr">{free.pct.toFixed(0)}%</span>)
        </p>
        {free.pct < 50 && (
          <Notice tone="warn" testId="nest-zones-small">
            האזורים והשוליים משאירים {free.pct.toFixed(0)}% מהתא. ייתכן שתידרש עוגה נוספת.
          </Notice>
        )}
      </div>
    </details>
  );
}
