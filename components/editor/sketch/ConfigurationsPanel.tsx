"use client";

/**
 * "תצורות" (F-28), inside the "פרמטרים" section: named sets of parameter
 * values, switching between them, and sending every one of them to the
 * nesting list as a row of its own.
 *
 * Laid out as one card per configuration with a field per parameter, so the
 * same markup serves a phone and a desktop.
 */

import { useState } from "react";
import type { DesignConfiguration, DesignDocument } from "@/types/design";
import { buildDocumentViaJob } from "@/lib/geometry/jobs/buildDocumentClient";
import { NEST_POOL_KEY, storeGet, storeSet } from "@/lib/parts/poolStore";
import type { PoolPart } from "@/components/mjf/nestPool";
import { useEditor } from "@/components/editor/store";
import { addConfiguration, applyConfiguration, exportConfigurations } from "@/lib/sketch/configurations";
import { formatNumber } from "@/lib/sketch/types";
import { Notice, primaryButton, smallButton } from "./ui";

interface SendState {
  tone: "ok" | "warn" | "error";
  lines: string[];
  offerNest: boolean;
}

export function ConfigurationsPanel() {
  const { document: doc, dispatch } = useEditor();
  const [newName, setNewName] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [sent, setSent] = useState<SendState | null>(null);
  const [messageHe, setMessageHe] = useState<string | null>(null);

  const parameters = doc.parameters ?? [];
  const configurations = doc.configurations ?? [];
  const apply = (next: DesignDocument, labelHe: string) => dispatch({ type: "document/apply", document: next, labelHe });

  const updateConfiguration = (id: string, patch: Partial<DesignConfiguration>, labelHe: string) => {
    const next: DesignDocument = {
      ...doc,
      configurations: configurations.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    };
    // Editing the active configuration changes the model with it.
    if (patch.values && doc.activeConfigurationId === id) {
      const applied = applyConfiguration(next, id);
      setMessageHe(applied.failuresHe[0] ?? null);
      apply(applied.document, labelHe);
    } else {
      apply(next, labelHe);
    }
  };

  const activate = (configuration: DesignConfiguration) => {
    const applied = applyConfiguration(doc, configuration.id);
    setMessageHe(
      applied.failuresHe.length > 0 ? `התצורה '${configuration.name}' הופעלה חלקית. ${applied.failuresHe.join(" ")}` : null
    );
    apply(applied.document, `הפעלת התצורה ${configuration.name}`);
  };

  const sendAll = async () => {
    setSent(null);
    try {
      const baseName = doc.layers.find((l) => l.type !== "csketch")?.name ?? "part";
      const exported = await exportConfigurations(
        doc,
        baseName,
        async (document) => (await buildDocumentViaJob(document, { forceInProcess: true })).result,
        (index, total) => setProgress(`בונה תצורה ${index} מתוך ${total}`)
      );
      if (exported.rows.length === 0) {
        setSent({ tone: "error", lines: ["התצורות לא נשלחו.", ...exported.skippedHe, "רשימת הקינון נשארה כפי שהייתה."], offerNest: false });
        return;
      }
      const saved = await storeGet<{ pool: PoolPart[] }>(NEST_POOL_KEY);
      const ok = await storeSet(NEST_POOL_KEY, { ...(saved ?? {}), pool: [...(saved?.pool ?? []), ...exported.rows] });
      if (!ok) {
        setSent({ tone: "error", lines: ["התצורות לא נשלחו: לא ניתן לשמור ברשימת הקינון (האחסון המקומי חסום)."], offerNest: false });
        return;
      }
      const total = configurations.length;
      const count = exported.rows.length;
      setSent({
        tone: exported.skippedHe.length > 0 ? "warn" : "ok",
        lines: [
          count === total
            ? `${count} תצורות נוספו לרשימת הקינון כ־${count} שורות: ${exported.sent.join(", ")}.`
            : `${count} מתוך ${total} נשלחו: ${exported.sent.join(", ")}.`,
          ...exported.skippedHe,
        ],
        offerNest: true,
      });
    } finally {
      setProgress(null);
    }
  };

  return (
    <details data-testid="editor-configs" className="rounded-md border border-slate-200 p-2">
      <summary className="cursor-pointer text-xs font-bold text-slate-600">
        תצורות{configurations.length > 0 ? ` · ${configurations.length}` : ""}
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        {parameters.length === 0 ? (
          <p data-testid="editor-configs-empty" className="text-[11px] leading-snug text-slate-400">
            הגדירו משתנה אחד לפחות כדי ליצור תצורות.
          </p>
        ) : (
          <>
            {configurations.length === 0 && (
              <p data-testid="editor-configs-empty" className="text-[11px] leading-snug text-slate-400">
                אין תצורות. תצורה היא סט ערכים למשתנים, למשל שלוש מידות של אותו חלק.
              </p>
            )}
            {messageHe && (
              <Notice tone="warn" testId="editor-configs-message">
                {messageHe}
              </Notice>
            )}
            {configurations.map((configuration, index) => {
              const active = doc.activeConfigurationId === configuration.id;
              return (
                <div
                  key={configuration.id}
                  data-testid={`editor-config-${index}`}
                  data-active={active}
                  className={`flex flex-col gap-1.5 rounded-md border p-2 ${active ? "border-blue-400 bg-blue-50" : "border-slate-200"}`}
                >
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      aria-label={`שם התצורה ${index + 1}`}
                      data-testid={`editor-config-name-${index}`}
                      className="min-w-0 flex-1 rounded border border-slate-300 px-1.5 py-1 text-sm"
                      value={configuration.name}
                      maxLength={60}
                      onChange={(e) => updateConfiguration(configuration.id, { name: e.target.value }, "שינוי שם תצורה")}
                    />
                    <span className="text-[11px] text-slate-500">{active ? "פעילה" : ""}</span>
                  </div>
                  {parameters.map((parameter, p) => (
                    <label key={parameter.name} className="flex items-center justify-between gap-2 text-xs text-slate-600">
                      <span>{parameter.name}</span>
                      <input
                        type="number"
                        dir="ltr"
                        step="any"
                        aria-label={`${parameter.name} בתצורה ${configuration.name}`}
                        data-testid={`editor-config-cell-${p}-${index}`}
                        className="w-24 rounded-md border border-slate-300 px-2 py-1 text-end text-sm"
                        value={configuration.values[parameter.name] ?? parameter.value}
                        onChange={(e) => {
                          const value = Number(e.target.value);
                          if (e.target.value.trim() === "" || !Number.isFinite(value)) return;
                          updateConfiguration(
                            configuration.id,
                            { values: { ...configuration.values, [parameter.name]: value } },
                            "שינוי ערך בתצורה"
                          );
                        }}
                      />
                    </label>
                  ))}
                  {confirmDeleteId === configuration.id ? (
                    <div className="flex items-center gap-2 text-xs text-slate-700">
                      <span>למחוק את התצורה &apos;{configuration.name}&apos;?</span>
                      <button
                        type="button"
                        data-testid={`editor-config-delete-confirm-${index}`}
                        className="rounded-md bg-red-600 px-2 py-1 text-xs text-white"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          apply(
                            {
                              ...doc,
                              configurations: configurations.filter((c) => c.id !== configuration.id),
                              activeConfigurationId: active ? null : doc.activeConfigurationId,
                            },
                            "מחיקת תצורה"
                          );
                        }}
                      >
                        כן, מחק
                      </button>
                      <button type="button" className={smallButton} onClick={() => setConfirmDeleteId(null)}>
                        ביטול
                      </button>
                    </div>
                  ) : (
                    <div className="flex gap-1">
                      <button
                        type="button"
                        data-testid={`editor-config-activate-${index}`}
                        disabled={active}
                        className={smallButton}
                        onClick={() => activate(configuration)}
                      >
                        הפעל
                      </button>
                      <button
                        type="button"
                        data-testid={`editor-config-delete-${index}`}
                        className={smallButton}
                        onClick={() => setConfirmDeleteId(configuration.id)}
                      >
                        מחק
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                apply(addConfiguration(doc, newName || `תצורה ${configurations.length + 1}`), "הוספת תצורה");
                setNewName("");
              }}
            >
              <input
                type="text"
                aria-label="שם התצורה החדשה"
                data-testid="editor-config-new-name"
                placeholder={`תצורה ${configurations.length + 1}`}
                maxLength={60}
                className="min-w-0 flex-1 rounded border border-slate-300 px-1.5 py-1 text-sm"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <button type="submit" data-testid="editor-config-add" className={smallButton} title="משכפלת את הערכים הנוכחיים של המשתנים">
                ＋ תצורה
              </button>
            </form>
            {configurations.length > 0 && (
              <button
                type="button"
                data-testid="editor-configs-to-nest"
                disabled={progress !== null}
                className={`${primaryButton} self-start`}
                onClick={() => void sendAll()}
              >
                שלח את כל התצורות לקינון
              </button>
            )}
            {progress && (
              <p role="status" data-testid="editor-configs-progress" className="text-xs text-slate-500">
                {progress}
              </p>
            )}
            {sent && (
              <Notice tone={sent.tone} testId={sent.tone === "error" ? "editor-configs-refused" : "editor-configs-sent"}>
                {sent.lines.map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
                {sent.offerNest && (
                  <a data-testid="editor-configs-open-nest" href="/mjf-nest" className={`${smallButton} mt-1.5 inline-block`}>
                    פתח את הקינון
                  </a>
                )}
              </Notice>
            )}
            <p className="text-[11px] leading-snug text-slate-400">
              הפעלת תצורה כותבת את ערכיה למשתנים ({parameters.map((p) => `${p.name} = ${formatNumber(p.value)}`).join(", ")} כעת).
            </p>
          </>
        )}
      </div>
    </details>
  );
}
