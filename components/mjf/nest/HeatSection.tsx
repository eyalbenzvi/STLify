"use client";

/**
 * Fused area per layer (F-07): the three warning thresholds and the opt-in
 * hard cap, and the wording of the warnings a finished build gets.
 */

import { DEFAULT_NEST_SETTINGS, type MjfNestSettings } from "@/lib/nesting/settings";
import type { HeatMetrics } from "@/lib/nesting/types";
import { NumberInput } from "../ModuleShell";
import { machine } from "./shared";

export function heatSummaryHe(settings: MjfNestSettings): string {
  return settings.heatEnforce ? `מגבלה ${settings.heatAreaWarnPct}%` : `אזהרה מעל ${settings.heatAreaWarnPct}%`;
}

export interface HeatWarning {
  kind: "area" | "jump" | "local";
  text: string;
  /** Height to show the build up to, mm. */
  zMm: number;
}

/** Where a window sits in the chamber, in the operator's words. */
function cornerHe(xy: [number, number], windowMm: number): string {
  const cx = xy[0] + windowMm / 2, cy = xy[1] + windowMm / 2;
  const third = (v: number, size: number): number => (v < size / 3 ? 0 : v > (size * 2) / 3 ? 2 : 1);
  const tx = third(cx, machine.buildVolumeMm.x), ty = third(cy, machine.buildVolumeMm.y);
  if (tx === 1 && ty === 1) return "מרכז התא";
  const yHe = ["קדמית", "", "אחורית"][ty];
  const xHe = ["שמאלית", "", "ימנית"][tx];
  if (tx === 1) return `דופן ${yHe}`;
  if (ty === 1) return `דופן ${xHe}`;
  return `פינה ${yHe}-${xHe}`;
}

/** The warnings of one build under the current thresholds (never blocking). */
export function heatWarnings(heat: HeatMetrics | undefined, settings: MjfNestSettings): HeatWarning[] {
  if (!heat) return [];
  const out: HeatWarning[] = [];
  const n0 = (v: number): string => v.toFixed(0);
  if (settings.heatAreaWarnPct < 100 && heat.peakPct > settings.heatAreaWarnPct) {
    out.push({ kind: "area", zMm: heat.peakZMm, text: `גובה ${n0(heat.peakZMm)} מ״מ: ${n0(heat.peakPct)}% מהשכבה מותך (הסף ${settings.heatAreaWarnPct}%).` });
  }
  if (heat.jumpPct > settings.heatJumpWarnPct) {
    out.push({ kind: "jump", zMm: heat.jumpZMm, text: `גובה ${n0(heat.jumpZMm)} מ״מ: השטח קופץ מ-${n0(heat.jumpFromPct)}% ל-${n0(heat.jumpToPct)}% בין שכבות סמוכות.` });
  }
  if (settings.heatLocalWarnPct < 100 && heat.localPct > settings.heatLocalWarnPct) {
    out.push({ kind: "local", zMm: heat.localZMm, text: `גובה ${n0(heat.localZMm)} מ״מ, ${cornerHe(heat.localXYMm, heat.windowMm)}: ${n0(heat.localPct)}% מהחלון מותך.` });
  }
  return out;
}

export function HeatSection({ settings, onSet }: { settings: MjfNestSettings; onSet: <K extends keyof MjfNestSettings>(key: K, value: MjfNestSettings[K]) => void }) {
  const d = DEFAULT_NEST_SETTINGS;
  const changed =
    settings.heatEnforce || settings.heatAreaWarnPct !== d.heatAreaWarnPct || settings.heatJumpWarnPct !== d.heatJumpWarnPct || settings.heatLocalWarnPct !== d.heatLocalWarnPct;
  return (
    <details className="rounded-md border border-slate-200 p-3" data-testid="nest-heat">
      <summary className="cursor-pointer text-sm font-bold text-slate-700 max-lg:py-2.5">
        עומס חום לשכבה <span className="font-normal text-slate-500">· {heatSummaryHe(settings)}</span>
        {changed && <span className="ms-2 inline-flex items-center gap-1 text-xs font-normal text-blue-700"><span className="h-1.5 w-1.5 rounded-full bg-blue-600" />שונה</span>}
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3">
          <NumberInput labelHe="אזהרה כששכבה מותכת מעל" unitHe="% משטח התא" value={settings.heatAreaWarnPct} min={5} max={100} onChange={(v) => onSet("heatAreaWarnPct", v)} hintHe="100 = בלי אזהרה. הערכה, לא נתון של HP" testId="nest-heat-area-pct" />
          <NumberInput labelHe="אזהרה על קפיצה בין שכבות סמוכות" unitHe="% משטח התא" value={settings.heatJumpWarnPct} min={1} max={50} onChange={(v) => onSet("heatJumpWarnPct", v)} hintHe="שינוי חד בשטח גורם לעיוות" testId="nest-heat-jump-pct" />
          <NumberInput labelHe={`אזהרה על ריכוז בחלון ${settings.heatLocalWindowMm} מ״מ`} unitHe="% מהחלון" value={settings.heatLocalWarnPct} min={10} max={100} onChange={(v) => onSet("heatLocalWarnPct", v)} hintHe="100 = כבוי. חלק מלא רחב מהחלון ממלא אותו לבדו, ולכן האזהרה כבויה עד שתבקשו אותה" testId="nest-heat-local-pct" />
        </div>
        <label className="flex items-start gap-2 text-sm max-lg:min-h-11 max-lg:items-center max-lg:gap-3">
          <input type="checkbox" className="mt-1 max-lg:mt-0" checked={settings.heatEnforce} data-testid="nest-heat-enforce" onChange={(e) => onSet("heatEnforce", e.target.checked)} />
          <span>
            אכוף כמגבלה: אל תשבץ מעל הסף
            <span className="block text-xs text-slate-400">הקינון יהיה פחות צפוף ואולי יפתח עוגה נוספת</span>
          </span>
        </label>
      </div>
    </details>
  );
}
