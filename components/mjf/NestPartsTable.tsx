"use client";

/**
 * The parts table of the nesting module.
 *
 * Laid out from what the operator actually does with it, most often first:
 *
 *  1. RECOGNISE the part — a shaded thumbnail and a file name on one line,
 *     shortened from the middle so the revision and extension survive.
 *  2. Set HOW MANY — the one field touched on every row, so it gets a
 *     stepper with a typing field that does not fight back.
 *  3. Occasionally constrain orientation, raise a priority, mark a part
 *     mandatory.
 *  4. Rarely: an order reference, "same orientation for every copy".
 *     Those live behind a per-row "more" toggle instead of taking two
 *     columns from every row.
 *
 * Units are shown only where they matter: next to the dimensions, quiet when
 * the file was millimetres, amber when the unit was guessed.
 */

import { Fragment, useMemo, useState } from "react";
import { middleEllipsis, renderThumbnail } from "@/lib/mjf/thumbnail";
import { UNIT_LABEL_HE, type LengthUnit } from "@/lib/mjf/units";
import { partColor } from "@/lib/nesting/report";
import type { OrientationMode } from "@/lib/nesting/types";
import { QuantityStepper } from "./ModuleShell";
import { ORIENTATION_OPTIONS, derive, dims, type PoolPart } from "./nestPool";

export interface NestPartsTableProps {
  pool: PoolPart[];
  onUpdate: (id: string, patch: Partial<PoolPart>) => void;
  onUnitChange: (part: PoolPart, unit: LengthUnit) => void;
  onRemove: (id: string) => void;
  onOpenInPrep: (part: PoolPart) => void;
  onSetAllQuantities: (quantity: number) => void;
  /** The row under the pointer or holding focus, for the larger preview. */
  onPreview?: (id: string) => void;
  previewId?: string | null;
}

/** Shaded preview image of a part; a neutral box until it can be drawn. */
export function PartThumb({ part, colorIndex, size }: { part: PoolPart; colorIndex: number; size: number }) {
  const display = derive(part).display;
  const url = useMemo(() => renderThumbnail(display, size, partColor(colorIndex)), [display, size, colorIndex]);
  return url ? (
    // A data URL drawn on a canvas: next/image has nothing to optimise here.
    <img src={url} width={size} height={size} alt="" className="block" draggable={false} />
  ) : (
    <span className="block rounded bg-slate-100" style={{ width: size, height: size }} />
  );
}

/**
 * A file name on one line that gives up its MIDDLE when space runs out.
 * The head shrinks with an ellipsis; the tail (revision, extension) never
 * does. Done with layout rather than character counting, so it adapts to
 * whatever width the column really has.
 */
function PartName({ name }: { name: string }) {
  const long = middleEllipsis(name, 60);
  const tailLength = Math.min(11, Math.max(0, long.length - 6));
  const head = long.slice(0, long.length - tailLength);
  const tail = long.slice(long.length - tailLength);
  return (
    <p className="flex min-w-0 justify-end font-medium text-slate-800" dir="ltr" title={name} data-testid="nest-row-name">
      <span className="min-w-0 truncate">{head}</span>
      <span className="flex-none whitespace-pre">{tail}</span>
    </p>
  );
}

function CheckPill({ part, onOpen }: { part: PoolPart; onOpen: () => void }) {
  const base = "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium";
  if (part.check === "pending") return <span className={`${base} bg-slate-100 text-slate-500`}>בבדיקה…</span>;
  if (part.check === "failed") return <span className={`${base} bg-slate-100 text-slate-500`}>לא נבדק</span>;
  if (part.check.errors > 0) {
    return (
      <button type="button" onClick={onOpen} title="פתח בהכנת חלק" className={`${base} bg-red-100 text-red-800 hover:bg-red-200`}>
        <span className="h-1.5 w-1.5 rounded-full bg-red-600" aria-hidden />
        {part.check.errors} חוסמות
      </button>
    );
  }
  if (part.check.warns > 0) {
    return (
      <button type="button" onClick={onOpen} title="פתח בהכנת חלק" className={`${base} bg-amber-100 text-amber-900 hover:bg-amber-200`}>
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden />
        {part.check.warns} הערות
      </button>
    );
  }
  return (
    <span className={`${base} bg-emerald-100 text-emerald-800`}>
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" aria-hidden />
      תקין
    </span>
  );
}

const selectClass =
  "w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200";

export function NestPartsTable(props: NestPartsTableProps) {
  const { pool } = props;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [bulk, setBulk] = useState(1);

  if (pool.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-base font-bold text-slate-500">עדיין אין חלקים</p>
        <p className="max-w-sm text-sm text-slate-400">
          גררו קובצי STL לאזור שבצד. כל קובץ יהפוך לשורה כאן, עם תמונה, מידות, כמות וכיוון הדפסה.
        </p>
      </div>
    );
  }

  const needle = filter.trim().toLowerCase();
  const rows = pool.map((part, index) => ({ part, index })).filter((r) => !needle || r.part.name.toLowerCase().includes(needle));
  const toggle = (id: string): void =>
    setExpanded((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-200 bg-white px-4 py-2.5">
        <h2 className="text-sm font-bold text-slate-700">חלקים להדפסה</h2>
        {pool.length > 6 && (
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="חיפוש לפי שם"
            aria-label="חיפוש חלק לפי שם"
            className="w-44 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
          />
        )}
        <div className="ms-auto flex items-center gap-2 text-sm text-slate-600">
          <span>כמות לכל החלקים</span>
          <QuantityStepper value={bulk} onChange={setBulk} min={0} max={100000} ariaLabel="כמות לכל החלקים" testId="nest-bulk-qty" />
          <button
            type="button"
            data-testid="nest-bulk-apply"
            onClick={() => props.onSetAllQuantities(bulk)}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50"
          >
            החל על הכול
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-4 pb-6 pt-3">
        <table className="w-full min-w-[820px] table-fixed border-separate border-spacing-0 text-sm" data-testid="nest-table">
          <colgroup>
            <col />
            <col className="w-[134px]" />
            <col className="w-[150px]" />
            <col className="w-[100px]" />
            <col className="w-[56px]" />
            <col className="w-[108px]" />
            <col className="w-[76px]" />
          </colgroup>
          <thead>
            <tr className="text-xs text-slate-500">
              {["חלק", "כמות", "כיוון הדפסה", "עדיפות", "חובה", "בדיקה", ""].map((h, i) => (
                <th
                  key={i}
                  scope="col"
                  className="sticky top-0 z-10 border-b border-slate-200 bg-slate-100 px-3 py-2 text-start font-medium first:rounded-ss-lg last:rounded-se-lg"
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ part: p, index: i }) => {
              const d = derive(p);
              const open = expanded.has(p.id);
              const excluded = p.quantity === 0;
              const active = props.previewId === p.id;
              const cell = `border-b border-slate-200 px-3 py-2 align-middle ${active ? "bg-blue-50/60" : "bg-white"}`;
              const hint = ORIENTATION_OPTIONS.find((o) => o.value === p.orientation)?.hintHe;
              return (
                <Fragment key={p.id}>
                  <tr
                    data-testid="nest-row"
                    className={excluded ? "opacity-60" : ""}
                    onMouseEnter={() => props.onPreview?.(p.id)}
                    onFocus={() => props.onPreview?.(p.id)}
                  >
                    <td className={cell}>
                      <div className="flex items-center gap-3">
                        <span className="flex-none overflow-hidden rounded-md border border-slate-200 bg-slate-50">
                          <PartThumb part={p} colorIndex={i} size={56} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <PartName name={p.name} />
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                            <span dir="ltr" data-testid="nest-row-dims">{dims(d.sizeMm)} mm</span>
                            <select
                              aria-label={`יחידות הקובץ של ${p.name}`}
                              title="היחידות שבהן שורטט הקובץ"
                              value={p.unit}
                              data-testid="nest-row-unit"
                              onChange={(e) => props.onUnitChange(p, e.target.value as LengthUnit)}
                              className={`rounded border px-1 py-0.5 text-xs ${
                                p.unitGuessed ? "border-amber-300 bg-amber-50 text-amber-900" : "border-transparent bg-transparent text-slate-500 hover:border-slate-300"
                              }`}
                            >
                              {(Object.keys(UNIT_LABEL_HE) as LengthUnit[]).map((u) => (
                                <option key={u} value={u}>
                                  {p.unitGuessed && u === p.unit ? `${UNIT_LABEL_HE[u]} (זוהה, בדקו)` : UNIT_LABEL_HE[u]}
                                </option>
                              ))}
                            </select>
                            {excluded && <span className="text-slate-400">כמות 0: לא ייכלל</span>}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className={cell}>
                      <QuantityStepper
                        value={p.quantity}
                        min={0}
                        max={100000}
                        ariaLabel={`כמות של ${p.name}`}
                        testId="nest-row-qty"
                        onChange={(quantity) => props.onUpdate(p.id, { quantity })}
                      />
                    </td>
                    <td className={cell}>
                      <select
                        aria-label={`כיוון הדפסה של ${p.name}`}
                        className={selectClass}
                        title={hint}
                        value={p.orientation}
                        data-testid="nest-row-orientation"
                        onChange={(e) => props.onUpdate(p.id, { orientation: e.target.value as OrientationMode })}
                      >
                        {ORIENTATION_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.labelHe}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className={cell}>
                      <select
                        aria-label={`עדיפות של ${p.name}`}
                        className={selectClass}
                        value={p.priority}
                        onChange={(e) => props.onUpdate(p.id, { priority: Number(e.target.value) })}
                      >
                        <option value={5}>דחוף</option>
                        <option value={4}>גבוהה</option>
                        <option value={3}>רגילה</option>
                        <option value={2}>נמוכה</option>
                        <option value={1}>מילוי</option>
                      </select>
                    </td>
                    <td className={`${cell} text-center`}>
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-blue-600"
                        aria-label={`חובה בעוגה הראשונה: ${p.name}`}
                        title="חייב להיכנס לעוגה הראשונה שיש בה מקום"
                        checked={p.mandatory}
                        data-testid="nest-row-mandatory"
                        onChange={(e) => props.onUpdate(p.id, { mandatory: e.target.checked })}
                      />
                    </td>
                    <td className={cell} data-testid="nest-row-check">
                      <CheckPill part={p} onOpen={() => props.onOpenInPrep(p)} />
                    </td>
                    <td className={`${cell} whitespace-nowrap text-end`}>
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={`אפשרויות נוספות: ${p.name}`}
                        title="אפשרויות נוספות"
                        data-testid="nest-row-more"
                        onClick={() => toggle(p.id)}
                        className={`rounded px-2 py-1 text-slate-500 hover:bg-slate-100 ${open ? "bg-slate-100" : ""}`}
                      >
                        {open ? "▴" : "▾"}
                      </button>
                      <button
                        type="button"
                        aria-label={`הסר את ${p.name}`}
                        title="הסר מהרשימה"
                        onClick={() => props.onRemove(p.id)}
                        className="rounded px-2 py-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={7} className="border-b border-slate-200 bg-slate-50 px-3 py-3">
                        <div className="flex flex-wrap items-end gap-x-6 gap-y-3 ps-[68px] text-sm">
                          <label className="flex flex-col gap-1">
                            <span className="text-xs text-slate-500">מספר הזמנה או לקוח (מופיע בדוח)</span>
                            <input
                              className="w-56 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
                              value={p.orderRef}
                              data-testid="nest-row-order"
                              onChange={(e) => props.onUpdate(p.id, { orderRef: e.target.value })}
                            />
                          </label>
                          <label className="flex items-center gap-2 pb-1.5">
                            <input
                              type="checkbox"
                              className="h-4 w-4 accent-blue-600"
                              checked={p.sameOrientation}
                              onChange={(e) => props.onUpdate(p.id, { sameOrientation: e.target.checked })}
                            />
                            אותו כיוון הדפסה לכל העותקים (לעקביות מידות)
                          </label>
                          <button type="button" className="pb-1.5 text-blue-700 underline" onClick={() => props.onOpenInPrep(p)}>
                            פתח במודול הכנת חלק
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="p-6 text-center text-sm text-slate-400">אין חלק ששמו מכיל ״{filter}״.</p>}
      </div>
    </div>
  );
}
