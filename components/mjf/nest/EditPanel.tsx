"use client";

/**
 * The side panel of the manual build editor (F-09), desktop only: the list
 * of parts, position fields, quarter turns, lock, remove, re-nest the rest,
 * undo, save. Everything the drag does can be done from here with the
 * keyboard: arrows move one lattice step (Shift: ten), PageUp/PageDown move
 * in Z, R/T/Y turn about X/Y/Z, L locks, Delete removes, Enter confirms the
 * position, Esc cancels the move.
 */

import { useEffect, useRef, useState, useLayoutEffect } from "react";
import { editKey } from "@/lib/nesting/editSession";
import { JobProgress, Notice, PrimaryButton, SecondaryButton } from "../ModuleShell";
import type { BuildEditor } from "./useBuildEditor";

export interface EditPanelProps {
  editor: BuildEditor;
  buildNumber: number;
  nameOf: (partId: string) => string;
  colorOf: (partId: string) => string;
  onSave: () => void;
  onExit: () => void;
}

function PositionField({ axis, value, step, disabled, onCommit }: { axis: "x" | "y" | "z"; value: number; step: number; disabled: boolean; onCommit: (mm: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = (): void => {
    if (text === null) return;
    const v = Number(text.replace(",", "."));
    setText(null);
    if (text.trim() !== "" && Number.isFinite(v)) onCommit(v);
  };
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-slate-600">{axis.toUpperCase()}</span>
      <span className="flex items-center gap-1">
        <input
          type="text"
          inputMode="decimal"
          dir="ltr"
          autoComplete="off"
          disabled={disabled}
          className="w-full min-w-0 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 disabled:bg-slate-100"
          value={text ?? String(Math.round(value * 10) / 10)}
          data-testid={`nest-edit-${axis}`}
          title={`צעד: ${step} מ״מ`}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
            // Keys typed in a field are text, not shortcuts.
            e.stopPropagation();
          }}
        />
        <span className="text-xs text-slate-500">מ״מ</span>
      </span>
    </label>
  );
}

export function EditPanel({ editor, buildNumber, nameOf, colorOf, onSave, onExit }: EditPanelProps) {
  const { frame, records, selected, pending } = editor;
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const record = records.find((r) => editKey(r) === selected) ?? null;
  const busy = editor.busy !== null;

  useEffect(() => {
    root.current?.focus();
  }, []);
  // The shortcuts are heard by this panel. A button that was pressed and
  // then disabled or removed (rotate, "yes, remove") and a click in the view
  // leave the focus on nothing; it comes back here.
  const selectedCount = records.length;
  useLayoutEffect(() => {
    if (busy) return;
    const active = document.activeElement as (HTMLElement & { disabled?: boolean }) | null;
    if (!active || active === document.body || active.disabled || !active.isConnected) root.current?.focus();
  }, [busy, selected, selectedCount, confirmRemove]);
  // A typed position is a decision: it is checked and kept (or refused) at
  // once, without a second Enter. The live check arrives one render after
  // the field's commit, so the confirmation waits for it here.
  const pendingFromField = useRef(false);
  const { confirm } = editor;
  useEffect(() => {
    if (!pending || !pendingFromField.current) return;
    pendingFromField.current = false;
    void confirm();
  }, [pending, confirm]);

  if (!frame) return null;
  const at = record ? (pending && pending.key === selected ? pending : record) : null;
  const toMm = (axis: 0 | 1 | 2, voxels: number): number => frame.originMm[axis] + voxels * frame.h;
  const toVoxel = (axis: 0 | 1 | 2, value: number): number => Math.round((value - frame.originMm[axis]) / frame.h);
  const setAxis = (axis: 0 | 1 | 2, value: number): void => {
    if (!record) return;
    const next = [record.ox, record.oy, record.oz];
    next[axis] = toVoxel(axis, value);
    editor.tryMove(next[0], next[1], next[2]);
  };
  const commitAxis = (axis: 0 | 1 | 2, value: number): void => {
    pendingFromField.current = true;
    setAxis(axis, value);
  };

  const onKey = (e: React.KeyboardEvent): void => {
    if (busy) return;
    const big = e.shiftKey ? 10 : 1;
    const act = (fn: () => void): void => {
      e.preventDefault();
      fn();
    };
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") return act(() => (e.shiftKey ? editor.redo() : editor.undo()));
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") return act(editor.redo);
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!record) return;
    switch (e.key) {
      case "ArrowRight": return act(() => editor.nudge(big, 0, 0));
      case "ArrowLeft": return act(() => editor.nudge(-big, 0, 0));
      case "ArrowUp": return act(() => editor.nudge(0, big, 0));
      case "ArrowDown": return act(() => editor.nudge(0, -big, 0));
      case "PageUp": return act(() => editor.nudge(0, 0, big));
      case "PageDown": return act(() => editor.nudge(0, 0, -big));
      case "Enter": return act(() => void editor.confirm());
      case "Escape": return act(editor.cancelMove);
      case "Delete": return act(() => setConfirmRemove(true));
      case "r": case "R": return act(() => void editor.rotate("x"));
      case "t": case "T": return act(() => void editor.rotate("y"));
      case "y": case "Y": return act(() => void editor.rotate("z"));
      case "l": case "L": return act(() => editor.toggleLock());
      default:
    }
  };

  const lockedCount = records.filter((r) => r.locked).length;
  return (
    <div ref={root} tabIndex={-1} className="flex flex-col gap-3 outline-none" data-testid="nest-edit-panel" onKeyDown={onKey}>
      <h2 className="text-base font-bold text-slate-800">עריכת עוגה {buildNumber} · טיוטה</h2>
      {editor.busy && <JobProgress fraction={0.5} labelHe={editor.busy} />}
      {editor.note && (
        <Notice tone={editor.note.tone} testId="nest-edit-note">
          {editor.note.text}
        </Notice>
      )}
      <p className="sr-only" aria-live="polite" data-testid="nest-edit-live">
        {editor.status}
      </p>

      <div>
        <h3 className="mb-1 text-sm font-bold text-slate-700">חלקים בעוגה ({records.length})</h3>
        <ul className="flex max-h-56 flex-col gap-0.5 overflow-y-auto rounded-md border border-slate-200 p-1 text-sm" data-testid="nest-edit-list">
          {records.map((r) => {
            const key = editKey(r);
            return (
              <li key={key}>
                <button
                  type="button"
                  aria-pressed={key === selected}
                  data-testid={`nest-edit-item-${key}`}
                  onClick={() => {
                    editor.select(key);
                    setConfirmRemove(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded px-2 py-1 text-start hover:bg-slate-100 ${key === selected ? "bg-blue-50 ring-1 ring-blue-400" : ""}`}
                >
                  <span className="h-3 w-3 flex-none rounded-sm" style={{ background: colorOf(r.partId) }} />
                  <span className="min-w-0 flex-1 truncate" dir="auto">
                    {nameOf(r.partId)} #{r.instance + 1}
                  </span>
                  {r.locked && <span className="flex-none text-xs text-slate-600">🔒 נעול</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {record && at ? (
        <div className="flex flex-col gap-3 rounded-md border border-slate-200 p-3" data-testid="nest-edit-selected">
          <p className="truncate text-sm font-bold" dir="auto">
            {nameOf(record.partId)} #{record.instance + 1}
          </p>
          <div className="grid grid-cols-3 gap-2">
            <PositionField axis="x" value={toMm(0, at.ox)} step={frame.h} disabled={busy || record.locked} onCommit={(v) => commitAxis(0, v)} />
            <PositionField axis="y" value={toMm(1, at.oy)} step={frame.h} disabled={busy || record.locked} onCommit={(v) => commitAxis(1, v)} />
            <PositionField axis="z" value={toMm(2, at.oz)} step={frame.h} disabled={busy || record.locked} onCommit={(v) => commitAxis(2, v)} />
          </div>
          <p className="text-xs text-slate-400">מיקום הפינה השמאלית-קדמית-תחתונה של החלק. צעד: {frame.h} מ״מ (רזולוציית הקינון).</p>
          {pending && pending.key === selected && (
            <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="nest-edit-pending">
              <span className={pending.check.ok ? "font-bold text-green-700" : "font-bold text-red-700"}>{pending.check.ok ? "✓ תקין" : "✕ לא תקין"}</span>
              <SecondaryButton onClick={() => void editor.confirm()} disabled={busy} testId="nest-edit-confirm">
                אשר מיקום (Enter)
              </SecondaryButton>
              <SecondaryButton onClick={editor.cancelMove} testId="nest-edit-cancel-move">
                בטל הזזה (Esc)
              </SecondaryButton>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {(["x", "y", "z"] as const).map((axis) => (
              <SecondaryButton key={axis} onClick={() => void editor.rotate(axis)} disabled={busy || record.locked} testId={`nest-edit-rot-${axis}`}>
                סובב 90° סביב {axis.toUpperCase()}
              </SecondaryButton>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={record.locked} disabled={busy} data-testid="nest-edit-lock" onChange={() => editor.toggleLock()} />
            נעל במקום
            <span className="text-xs text-slate-400">חלק נעול לא זז בקינון חוזר ולא בתיקון מרווחים</span>
          </label>
          {confirmRemove ? (
            <div className="flex items-center gap-2 text-sm">
              <span>להסיר מהעוגה?</span>
              <button
                type="button"
                className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-red-700"
                data-testid="nest-edit-remove-confirm"
                onClick={() => {
                  editor.remove(editKey(record));
                  setConfirmRemove(false);
                }}
              >
                כן, הסר
              </button>
              <SecondaryButton onClick={() => setConfirmRemove(false)}>ביטול</SecondaryButton>
            </div>
          ) : (
            <SecondaryButton onClick={() => setConfirmRemove(true)} disabled={busy} testId="nest-edit-remove">
              הסר מהעוגה (חוזר לתור)
            </SecondaryButton>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-500">בחרו חלק מהרשימה או לחצו עליו בתצוגה. גרירה מזיזה אותו על הרצפה; Alt+גרירה מזיזה בגובה.</p>
      )}

      <div className="flex flex-wrap gap-2">
        <SecondaryButton onClick={() => editor.lockAll(true)} disabled={busy} testId="nest-edit-lock-all">
          נעל את כל המוצגים
        </SecondaryButton>
        <SecondaryButton onClick={() => editor.lockAll(false)} disabled={busy || lockedCount === 0} testId="nest-edit-unlock-all">
          שחרר הכול
        </SecondaryButton>
        <SecondaryButton onClick={() => void editor.renest()} disabled={busy || lockedCount === records.length} testId="nest-edit-renest">
          קנן מחדש את הלא-נעולים
        </SecondaryButton>
      </div>
      <div className="flex gap-3 text-sm">
        <button type="button" className="text-blue-700 underline disabled:text-slate-300 disabled:no-underline" disabled={!editor.canUndo || busy} data-testid="nest-edit-undo" onClick={editor.undo}>
          בטל צעד (Ctrl+Z)
        </button>
        <button type="button" className="text-blue-700 underline disabled:text-slate-300 disabled:no-underline" disabled={!editor.canRedo || busy} data-testid="nest-edit-redo" onClick={editor.redo}>
          בצע שוב
        </button>
      </div>
      <p className="text-xs text-slate-500" data-testid="nest-edit-legend">
        כחול: נבחר · ירוק ✓: מיקום תקין · אדום ✕: קרוב מדי או מחוץ לתא · מנעול: נעול
      </p>
      <p className="text-xs text-slate-400">מקלדת: חיצים מזיזים צעד אחד (Shift: עשרה) · PageUp/PageDown בגובה · R/T/Y סיבוב סביב X/Y/Z · L נעילה · Delete הסרה · Enter אישור · Esc ביטול.</p>

      <PrimaryButton onClick={onSave} disabled={busy || !editor.dirty} testId="nest-edit-save">
        שמור שינויים
      </PrimaryButton>
      {confirmExit ? (
        <div className="flex items-center gap-2 text-sm">
          <span>לצאת ולוותר על השינויים?</span>
          <button type="button" className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-red-700" data-testid="nest-edit-cancel-confirm" onClick={onExit}>
            כן, צא
          </button>
          <SecondaryButton onClick={() => setConfirmExit(false)}>ביטול</SecondaryButton>
        </div>
      ) : (
        <SecondaryButton onClick={() => (editor.dirty ? setConfirmExit(true) : onExit())} disabled={busy} testId="nest-edit-cancel">
          צא בלי לשמור
        </SecondaryButton>
      )}
    </div>
  );
}
