"use client";

/** "The result looks wrong?": the folded-away debug-file actions. */

import { SecondaryButton } from "../ModuleShell";

export function DebugPanel({ note, onCopy, onDownload }: {
  /** What the last action did, if anything. */
  note: string | null;
  onCopy: () => void;
  onDownload: () => void;
}) {
  return (
    <details className="text-xs text-slate-500" data-testid="nest-debug">
      <summary className="cursor-pointer max-lg:py-3 max-lg:text-sm">התוצאה נראית שגויה? קובץ דיבאג</summary>
      <p className="mt-1">
        מתעד בדיוק מה נכנס לקינון ומה יצא, כדי שאפשר יהיה לשחזר את הריצה. שום דבר לא נשלח אוטומטית.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <SecondaryButton onClick={onCopy} testId="nest-debug-copy">העתק נתונים (בלי גאומטריה)</SecondaryButton>
        <SecondaryButton onClick={onDownload} testId="nest-debug-download">הורד קובץ מלא (כולל החלקים)</SecondaryButton>
      </div>
      {note && <p className="mt-1 text-emerald-700" role="status">{note}</p>}
    </details>
  );
}
