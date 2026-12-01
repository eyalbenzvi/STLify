"use client";

/**
 * Additions to the export step: order completeness (F-34) and the per-copy
 * identifiers (the nesting half of F-02).
 */

import { useState } from "react";
import { MAX_COPY_IDS, type OrderLine } from "@/lib/nesting/orders";
import { Notice, NumberInput } from "../ModuleShell";

/** Which orders are complete in the planned builds. Never blocks the export. */
export function OrdersCard({ lines, onToResult }: { lines: OrderLine[]; onToResult: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  if (lines.length === 0) return null;
  const incomplete = lines.filter((l) => l.missing > 0);
  return (
    <section className="flex flex-col gap-2 rounded-md border border-slate-200 p-3 text-sm" data-testid="nest-orders">
      <h3 className="font-bold text-slate-700">שלמות הזמנות</h3>
      {incomplete.length === 0 ? (
        <Notice tone="ok" testId="nest-orders-complete">
          {lines.length === 1 ? "ההזמנה מלאה בעוגות האלה." : `כל ${lines.length} ההזמנות מלאות בעוגות האלה.`}
        </Notice>
      ) : (
        <Notice tone="warn" testId="nest-orders-incomplete">
          {incomplete
            .slice(0, 3)
            .map((l) => `הזמנה ${l.orderRef} אינה מלאה: חסרים ${l.parts.filter((p) => p.missing > 0).map((p) => `${p.missing} עותקים של '${p.name}'`).join(", ")}.`)
            .join(" ")}
          {incomplete.length > 3 ? ` ועוד ${incomplete.length - 3} הזמנות.` : ""} הם נשארו בתור לעוגה הבאה. האזהרה אינה חוסמת ייצוא.{" "}
          <button type="button" className="font-bold underline max-lg:min-h-11" data-testid="nest-orders-to-result" onClick={onToResult}>
            חזור לתוצאה
          </button>
        </Notice>
      )}
      <ul className="flex flex-col gap-1">
        <li className="hidden grid-cols-[1fr_auto_auto_auto_auto] gap-x-3 px-2 text-xs text-slate-500 lg:grid">
          <span>הזמנה</span><span>התבקשו</span><span>שובצו</span><span>עוגות</span><span>מצב</span>
        </li>
        {lines.map((l, i) => (
          <li key={l.orderRef} className="rounded border border-slate-200">
            <button
              type="button"
              aria-expanded={open === l.orderRef}
              data-testid={`nest-order-row-${i}`}
              onClick={() => setOpen(open === l.orderRef ? null : l.orderRef)}
              className="grid w-full grid-cols-[1fr_auto] items-center gap-x-3 gap-y-0.5 px-2 py-1.5 text-start hover:bg-slate-50 max-lg:min-h-11 lg:grid-cols-[1fr_auto_auto_auto_auto]"
            >
              <span className="min-w-0 truncate font-bold">{l.orderRef}</span>
              <span className="hidden lg:inline">{l.requested}</span>
              <span className="hidden lg:inline">{l.placed}</span>
              <span className="hidden lg:inline">{l.builds.join(", ") || "—"}</span>
              <span className={l.missing === 0 ? "text-emerald-700" : "text-amber-700"}>{l.missing === 0 ? "✓ מלאה" : `▲ חסרים ${l.missing}`}</span>
              <span className="col-span-2 text-xs text-slate-500 lg:hidden">
                {l.placed} מתוך {l.requested} · {l.builds.length > 0 ? `עוגות ${l.builds.join(", ")}` : "לא שובץ"}
              </span>
            </button>
            {open === l.orderRef && (
              <ul className="border-t border-slate-200 px-2 py-1.5 text-xs text-slate-600">
                {l.parts.map((p) => (
                  <li key={p.partId}>
                    <span dir="ltr">{p.name}</span>: {p.placed} מתוך {p.requested}
                    {p.missing > 0 ? ` · חסרים ${p.missing}${p.reasonHe ? ` (${p.reasonHe})` : ""}` : ""}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export interface LabelSettings {
  enabled: boolean;
  pattern: string;
  start: number;
}

/** Unique identifier per exported copy, listed in the build sheet. */
export function LabelsCard({ labels, onChange, sampleHe, copies, notesHe }: { labels: LabelSettings; onChange: (labels: LabelSettings) => void; sampleHe: string; copies: number; notesHe: string[] }) {
  return (
    <details className="rounded-md border border-slate-200 p-3" data-testid="nest-labels">
      <summary className="cursor-pointer text-sm font-bold text-slate-700 max-lg:py-2.5">
        מזהים לעותקים <span className="font-normal text-slate-500">· {labels.enabled ? "פעיל" : "כבוי"}</span>
      </summary>
      <div className="mt-3 flex flex-col gap-3 text-sm">
        <label className="flex items-center gap-2 max-lg:min-h-11 max-lg:gap-3">
          <input type="checkbox" checked={labels.enabled} data-testid="nest-labels-enable" onChange={(e) => onChange({ ...labels, enabled: e.target.checked })} />
          תן מזהה שונה לכל עותק
        </label>
        <p className="text-xs text-slate-500">
          המזהים נרשמים בדף העוגה, בטבלה שקושרת מזהה, חלק, הזמנה, עוגה ומיקום. הטבעת המזהה על החלק עצמו תתאפשר לחלקים שהוכן בהם אזור תווית בהכנת חלק.
        </p>
        {labels.enabled && (
          <>
            <label className="flex flex-col gap-1">
              <span className="text-slate-600">מבנה המזהה</span>
              <input
                className="rounded-md border border-slate-300 px-2 py-1.5 text-sm max-lg:min-h-11"
                dir="ltr"
                value={labels.pattern}
                maxLength={40}
                data-testid="nest-labels-pattern"
                onChange={(e) => onChange({ ...labels, pattern: e.target.value.replace(/[^A-Za-z0-9{}-]/g, "") })}
              />
              <span className="text-xs text-slate-400">
                <span dir="ltr">{"{ORDER}"}</span> הזמנה · <span dir="ltr">{"{N}"}</span> מספר רץ · <span dir="ltr">{"{BUILD}"}</span> מספר עוגה. אותיות לטיניות, ספרות ומקף בלבד.
              </span>
            </label>
            <NumberInput labelHe="מספר רץ מתחיל ב-" value={labels.start} min={1} max={99999} onChange={(v) => onChange({ ...labels, start: Math.max(1, Math.round(v)) })} testId="nest-labels-start" />
            <p className="text-slate-600" data-testid="nest-labels-sample">
              <span dir="ltr">{sampleHe}</span>
            </p>
            {notesHe.map((n) => (
              <Notice key={n} tone="warn">
                {n}
              </Notice>
            ))}
            {copies > MAX_COPY_IDS && (
              <Notice tone="warn" testId="nest-labels-too-many">
                יותר מדי עותקים לסימון בבת אחת ({copies.toLocaleString("en-US")}; המרב {MAX_COPY_IDS}). ייצאו עוגה אחת בכל פעם.
              </Notice>
            )}
          </>
        )}
      </div>
    </details>
  );
}
