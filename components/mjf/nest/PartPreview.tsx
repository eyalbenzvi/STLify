"use client";

/**
 * One part of the list shown large. A 56 px thumbnail identifies a part, it
 * does not let you inspect one: on a desk the part under the pointer gets a
 * card beside the table; on a phone, where there is no pointer to hover with
 * and no room to keep it open, a sheet opened from the part's picture.
 */

import { SecondaryButton } from "../ModuleShell";
import { PartThumb } from "../NestPartsTable";
import { derive, dims, type PoolPart } from "../nestPool";

interface PartPreviewProps {
  part: PoolPart;
  /** The part's place in the list, which decides its colour. */
  colorIndex: number;
  /** Density of the fused material, g/cm³, for the weight per unit. */
  partDensityGCm3: number;
}

export function PartPreviewCard({ part, colorIndex, partDensityGCm3 }: PartPreviewProps) {
  const d = derive(part);
  return (
      <section className="rounded-lg border border-slate-200 p-3 max-lg:hidden" data-testid="nest-preview" aria-label="תצוגה מקדימה של החלק">
        <div className="flex justify-center rounded-md bg-slate-50">
          <PartThumb part={part} colorIndex={colorIndex} size={200} />
        </div>
        <p className="mt-2 break-all text-start text-sm font-bold text-slate-800" dir="auto">
          {part.name}
        </p>
        <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-sm">
          <dt className="text-slate-500">מידות</dt>
          <dd dir="ltr" className="text-end">{dims(d.sizeMm)} mm</dd>
          <dt className="text-slate-500">נפח</dt>
          <dd>{(d.volumeMm3 / 1000).toFixed(1)} סמ״ק</dd>
          <dt className="text-slate-500">משקל ליחידה</dt>
          <dd>{((d.volumeMm3 / 1000) * partDensityGCm3).toFixed(1)} ג׳</dd>
        </dl>
        <p className="mt-1 text-xs text-slate-400">העבירו את העכבר על שורה בטבלה כדי לראות חלק אחר.</p>
      </section>
  );
}

export function PartPreviewSheet({ part, colorIndex, partDensityGCm3, onClose, onOpenInPrep }: PartPreviewProps & {
  onClose: () => void;
  onOpenInPrep: () => void;
}) {
  const d = derive(part);
  return (
      <div
        className="fixed inset-0 z-40 flex items-end bg-slate-900/50 lg:hidden"
        role="dialog"
        aria-modal="true"
        aria-label="תצוגה מוגדלת של החלק"
        data-testid="nest-preview-sheet"
        onClick={onClose}
      >
        <div className="max-h-[88dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-start gap-3">
            <p className="min-w-0 flex-1 break-all text-start text-base font-bold text-slate-800" dir="auto">
              {part.name}
            </p>
            <button
              type="button"
              aria-label="סגור"
              data-testid="nest-preview-sheet-close"
              onClick={onClose}
              className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-slate-100 text-lg text-slate-600"
            >
              ✕
            </button>
          </div>
          <div className="mt-2 flex justify-center rounded-lg bg-slate-50">
            <PartThumb part={part} colorIndex={colorIndex} size={280} />
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
            <dt className="text-slate-500">מידות</dt>
            <dd dir="ltr" className="text-end">{dims(d.sizeMm)} mm</dd>
            <dt className="text-slate-500">נפח</dt>
            <dd>{(d.volumeMm3 / 1000).toFixed(1)} סמ״ק</dd>
            <dt className="text-slate-500">משקל ליחידה</dt>
            <dd>{((d.volumeMm3 / 1000) * partDensityGCm3).toFixed(1)} ג׳</dd>
            <dt className="text-slate-500">כמות</dt>
            <dd>{part.quantity}</dd>
          </dl>
          <div className="mt-4 flex gap-2">
            <SecondaryButton onClick={onOpenInPrep} testId="nest-preview-sheet-prep">פתח בהכנת חלק</SecondaryButton>
            <span className="flex-1" />
            <SecondaryButton onClick={onClose}>סגור</SecondaryButton>
          </div>
        </div>
      </div>
  );
}
