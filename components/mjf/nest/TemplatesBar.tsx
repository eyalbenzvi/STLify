"use client";

/**
 * Settings templates (F-17a): a named set of nesting settings kept on this
 * device. Picking one applies it at once; the current settings can be saved
 * under a new name or written back into the template they came from.
 */

import { useState } from "react";
import { SecondaryButton } from "../ModuleShell";

export interface NestTemplate {
  name: string;
  /** The settings as stored; sanitised when applied. */
  settings: unknown;
}

export interface TemplatesBarProps {
  templates: NestTemplate[];
  /** Name of the template the settings came from, or null for the defaults. */
  active: string | null;
  /** The settings no longer match the active template. */
  modified: boolean;
  onPick: (name: string | null) => void;
  /** Save the current settings under `name`. Resolves to an error text, or null. */
  onSave: (name: string, overwrite: boolean) => Promise<string | null>;
  onDelete: (name: string) => void;
}

const fieldClass =
  "rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 max-lg:min-h-11";

export function TemplatesBar({ templates, active, modified, onPick, onSave, onDelete }: TemplatesBarProps) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const save = async (target: string, overwrite: boolean): Promise<void> => {
    const clean = target.trim();
    if (!clean) return;
    if (!overwrite && templates.some((t) => t.name === clean)) {
      setNote({ tone: "error", text: "כבר יש תבנית בשם הזה. בחרו שם אחר או עדכנו אותה." });
      return;
    }
    const error = await onSave(clean, overwrite);
    if (error) setNote({ tone: "error", text: error });
    else {
      setNote({ tone: "ok", text: `התבנית '${clean}' נשמרה במכשיר הזה.` });
      setNaming(false);
      setName("");
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-md border border-slate-200 p-3" data-testid="nest-templates">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-600">תבנית הגדרות</span>
        <select
          className={fieldClass}
          value={active ?? ""}
          data-testid="nest-template-select"
          onChange={(e) => {
            setNote(null);
            setConfirmDelete(false);
            onPick(e.target.value || null);
          }}
        >
          <option value="">ברירת המחדל{active === null && modified ? " (שונה)" : ""}</option>
          {templates.map((t) => (
            <option key={t.name} value={t.name}>
              {t.name}
              {t.name === active && modified ? " (שונה)" : ""}
            </option>
          ))}
        </select>
      </label>
      {templates.length === 0 && !naming && <p className="text-xs text-slate-400">שמרו סט הגדרות בשם כדי לחזור אליו.</p>}
      {naming ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            <span className="text-slate-600">שם התבנית</span>
            <input
              className={fieldClass}
              value={name}
              maxLength={40}
              data-testid="nest-template-name"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void save(name, false);
              }}
            />
          </label>
          <SecondaryButton onClick={() => void save(name, false)} disabled={!name.trim()} testId="nest-template-save-confirm">
            שמור
          </SecondaryButton>
          <SecondaryButton
            onClick={() => {
              setNaming(false);
              setNote(null);
            }}
          >
            ביטול
          </SecondaryButton>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <SecondaryButton
            onClick={() => {
              setNaming(true);
              setNote(null);
            }}
            testId="nest-template-save"
          >
            שמור כתבנית
          </SecondaryButton>
          {active !== null && modified && (
            <SecondaryButton onClick={() => void save(active, true)} testId="nest-template-update">
              עדכן את &#39;{active}&#39;
            </SecondaryButton>
          )}
          {active !== null &&
            (confirmDelete ? (
              <span className="flex flex-wrap items-center gap-2 text-sm">
                <span>למחוק את התבנית &#39;{active}&#39;?</span>
                <button
                  type="button"
                  className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-red-700 max-lg:min-h-11"
                  data-testid="nest-template-delete-confirm"
                  onClick={() => {
                    onDelete(active);
                    setConfirmDelete(false);
                    setNote(null);
                  }}
                >
                  כן, מחק
                </button>
                <SecondaryButton onClick={() => setConfirmDelete(false)}>ביטול</SecondaryButton>
              </span>
            ) : (
              <button type="button" className="text-sm text-slate-500 underline max-lg:min-h-11" data-testid="nest-template-delete" onClick={() => setConfirmDelete(true)}>
                מחק
              </button>
            ))}
        </div>
      )}
      {note && (
        <p className={`text-xs ${note.tone === "ok" ? "text-emerald-700" : "text-red-700"}`} role="status" data-testid="nest-template-note">
          {note.text}
        </p>
      )}
    </div>
  );
}
