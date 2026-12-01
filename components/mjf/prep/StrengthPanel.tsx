"use client";

/**
 * The "strength" step of part preparation: the load scenario, the two
 * actions (show regions, compute) and the result with its caveats.
 *
 * The inputs are owned by the module (they outlive this panel and build the
 * scenario there); the panel reports every change as a patch.
 */

import type { ReactNode } from "react";
import type { MjfMaterialProfile } from "@/lib/mjf/profiles";
import {
  BOX_SIDES,
  BOX_SIDE_LABELS_HE,
  SCENARIO_PRESETS,
  oppositeSide,
  type BoxSide,
  type RegionPreview,
  type StrengthResult,
} from "@/lib/strength";
import { Notice, NumberInput, PrimaryButton, SecondaryButton } from "../ModuleShell";
import type { Overlay } from "./shared";

/** Everything the operator chooses before a strength run. */
export interface StrengthInputs {
  presetId: string;
  /** Size of the load, in the preset's own unit. */
  magnitude: number;
  fixedSide: BoxSide;
  loadSide: BoxSide;
  gravitySide: BoxSide;
  /** Mass the part carries in a drop, grams. */
  extraMass: number;
  /** Element budget of the solver. */
  quality: number;
}

export interface StrengthPanelProps {
  inputs: StrengthInputs;
  /** An input changed. The result on screen no longer answers it. */
  onInputsChange: (patch: Partial<StrengthInputs>) => void;
  /** Progress and message of the module, already rendered. */
  status: ReactNode;
  busy: boolean;
  hasMesh: boolean;
  onAnalyze: () => void;
  onShowRegions: () => void;
  regions: RegionPreview | null;
  strength: StrengthResult | null;
  material: MjfMaterialProfile;
  overlay: Overlay;
  onOverlayChange: (overlay: Overlay) => void;
  /** Raise the accuracy to the finest setting and ask for a new run. */
  onRecomputeFine: () => void;
  /** What follows the panel (the way on to the export). */
  footer: ReactNode;
}

export function StrengthPanel(props: StrengthPanelProps) {
  const { inputs, onInputsChange, status, busy, hasMesh, onAnalyze, onShowRegions, regions, strength, material, overlay, onOverlayChange, onRecomputeFine, footer } = props;
  const { presetId, magnitude, fixedSide, loadSide, gravitySide, extraMass, quality } = inputs;
  const preset = SCENARIO_PRESETS.find((p) => p.id === presetId) ?? SCENARIO_PRESETS[0];
  const kind = preset.kind;
  const needsLoadSide = kind !== "gravity" && kind !== "drop";
  const tone = !strength
    ? ""
    : strength.comparativeOnly
      ? "border-slate-200 bg-slate-50"
      : strength.reliability === "invalid"
        ? "border-amber-300 bg-amber-50"
        : !strength.passes
          ? "border-red-200 bg-red-50"
          : strength.reliability === "limited"
            ? "border-amber-200 bg-amber-50"
            : "border-emerald-200 bg-emerald-50";
  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-600">תרחיש</span>
        <select
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          value={presetId}
          data-testid="prep-scenario"
          onChange={(e) => {
            const next = SCENARIO_PRESETS.find((p) => p.id === e.target.value) ?? SCENARIO_PRESETS[0];
            onInputsChange({ presetId: next.id, magnitude: next.defaultMagnitude });
          }}
        >
          {SCENARIO_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>{p.nameHe}</option>
          ))}
        </select>
        <span className="text-xs text-slate-500">{preset.descriptionHe}</span>
      </label>
      <NumberInput labelHe={preset.magnitudeLabelHe} unitHe={preset.unitHe} value={magnitude} min={0} step={preset.defaultMagnitude >= 10 ? 10 : 0.1} onChange={(v) => onInputsChange({ magnitude: v })} testId="prep-magnitude" />
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">{kind === "drop" ? "הצד שפוגע ברצפה" : "הצד המקובע"}</span>
          <select
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            value={fixedSide}
            data-testid="prep-fixed-side"
            onChange={(e) => {
              const side = e.target.value as BoxSide;
              onInputsChange({ fixedSide: side, loadSide: oppositeSide(side) });
            }}
          >
            {BOX_SIDES.map((s) => (
              <option key={s} value={s}>{BOX_SIDE_LABELS_HE[s]}</option>
            ))}
          </select>
        </label>
        {needsLoadSide && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-600">הצד שעליו פועל העומס</span>
            <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" value={loadSide} onChange={(e) => onInputsChange({ loadSide: e.target.value as BoxSide })}>
              {BOX_SIDES.filter((s) => s !== fixedSide).map((s) => (
                <option key={s} value={s}>{BOX_SIDE_LABELS_HE[s]}</option>
              ))}
            </select>
          </label>
        )}
        {kind === "gravity" && (
          // Gravity has a direction of its own; it used to be taken, unseen,
          // as "away from the fixture", which is the mildest case there is.
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-600">כיוון הכובד (לאן החלק נמשך)</span>
            <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" value={gravitySide} data-testid="prep-gravity-side" onChange={(e) => onInputsChange({ gravitySide: e.target.value as BoxSide })}>
              {BOX_SIDES.map((s) => (
                <option key={s} value={s}>{BOX_SIDE_LABELS_HE[s]}</option>
              ))}
            </select>
          </label>
        )}
        {kind === "drop" && (
          <NumberInput labelHe="מסה נוספת שהחלק נושא" unitHe="גרם" value={extraMass} min={0} max={100000} step={10} onChange={(v) => onInputsChange({ extraMass: v })} hintHe="תכולה של בית או מארז" />
        )}
      </div>
      <p className="text-xs text-slate-500">הצירים מסומנים בפינת התצוגה. ״הצג אזורים״ צובע את מה שיוחזק ואת מה שיועמס, לפני החישוב.</p>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-600">דיוק החישוב</span>
        <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" value={quality} data-testid="prep-quality" onChange={(e) => onInputsChange({ quality: Number(e.target.value) })}>
          <option value={25000}>מהיר</option>
          <option value={60000}>רגיל</option>
          <option value={150000}>מדויק (איטי)</option>
        </select>
      </label>
      {status}
      <div className="flex gap-2">
        <div className="flex-1">
          <PrimaryButton onClick={onAnalyze} disabled={busy || !hasMesh} testId="prep-analyze">
            חשב
          </PrimaryButton>
        </div>
        <SecondaryButton onClick={onShowRegions} disabled={busy || !hasMesh} testId="prep-show-regions">
          הצג אזורים
        </SecondaryButton>
      </div>
      {regions && !strength && !busy && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm" data-testid="prep-regions">
          <dt className="text-slate-500">שטח מקובע (כחול)</dt><dd>{regions.fixedAreaMm2.toFixed(0)} ממ״ר</dd>
          {regions.loadAreaMm2 > 0 && (
            <>
              <dt className="text-slate-500">שטח עמוס (סגול)</dt><dd>{regions.loadAreaMm2.toFixed(0)} ממ״ר</dd>
            </>
          )}
        </dl>
      )}
      {regions && !strength && !busy && regions.warningsHe.map((w, i) => <Notice key={i} tone="warn">{w}</Notice>)}
      {strength && !busy && (
        <>
          <div data-testid="prep-strength-verdict" data-reliability={strength.reliability} className={`rounded-lg border p-3 ${tone}`}>
            <p className="text-sm font-bold leading-relaxed">{strength.summaryHe}</p>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            {!strength.comparativeOnly && strength.reliability !== "invalid" && (
              <>
                <dt className="text-slate-500">מקדם ביטחון</dt>
                <dd data-testid="prep-safety-factor">{Number.isFinite(strength.safetyFactor) ? strength.safetyFactor.toFixed(1) : "גבוה מאוד"}</dd>
              </>
            )}
            <dt className="text-slate-500">מאמץ מרבי</dt>
            <dd>{strength.maxVonMisesMpa.toFixed(1)} MPa · מותר {strength.allowableMpa.toFixed(1)}</dd>
            <dt className="text-slate-500">תזוזה מרבית</dt>
            <dd>{strength.maxDisplacementMm.toFixed(2)} מ״מ</dd>
            <dt className="text-slate-500">מעוות מרבי</dt>
            <dd>{(strength.maxStrain * 100).toFixed(2)}%</dd>
            <dt className="text-slate-500">שטח מקובע / עמוס</dt>
            <dd>{strength.fixedAreaMm2.toFixed(0)} / {strength.loadAreaMm2.toFixed(0)} ממ״ר</dd>
            <dt className="text-slate-500">רזולוציה</dt>
            <dd>{strength.voxelMm.toFixed(2)} מ״מ · {strength.elementCount.toLocaleString("en-US")} אלמנטים</dd>
            <dt className="text-slate-500">נתוני החומר בחישוב</dt>
            <dd>מודול {material.youngMpa.toLocaleString("en-US")} MPa · חוזק {material.strengthMpa} MPa</dd>
          </dl>
          {strength.warningsHe.map((w, i) => (
            <Notice key={i} tone="warn">{w}</Notice>
          ))}
          {strength.reliability !== "ok" && quality < 150000 && !strength.comparativeOnly && (
            <SecondaryButton
              testId="prep-recompute-fine"
              onClick={onRecomputeFine}
            >
              העלה את הדיוק וחשב שוב
            </SecondaryButton>
          )}
          <Notice tone="info">
            {strength.notesHe.join(" ")} החישוב ליניארי, לעומס רגעי בטמפרטורת החדר ובחומר יבש. זו הערכה הנדסית, לא אישור תכן: התעייפות, זחילה, קריסה, חום ולחות אינם נבדקים.
          </Notice>
          <div className="flex flex-wrap gap-2">
            <SecondaryButton onClick={() => onOverlayChange(overlay === "stress" ? "none" : "stress")}>
              {overlay === "stress" ? "הסתר מפת מאמצים" : "הצג מפת מאמצים"}
            </SecondaryButton>
            <SecondaryButton onClick={() => onOverlayChange(overlay === "regions" ? "stress" : "regions")} testId="prep-toggle-regions">
              {overlay === "regions" ? "חזרה למפת המאמצים" : "הצג אזורי קיבוע ועומס"}
            </SecondaryButton>
          </div>
        </>
      )}
      {footer}
    </div>
  );
}
