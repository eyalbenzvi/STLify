"use client";

/**
 * Everything the screen shows about STEP import, in one place under the drop
 * zone: the note about the one-time download, the conversion settings (part
 * preparation only), progress with a real cancel, "try again" when the
 * converter did not load, and what the last conversions produced.
 *
 * The import itself is started by the shared intake; this panel only reads
 * the STEP store, and hands files back through `onFiles` when the user asks
 * to convert again.
 */

import { useSyncExternalStore } from "react";
import { coarserChordMm, STEP_ANGLE_RANGE_DEG, STEP_CHORD_RANGE_MM, STEP_COMPONENT_MB } from "@/lib/import/step";
import { cancelStepImport, getStepState, setStepQuality, subscribeStepState, takeStepRetryFiles } from "@/lib/import/stepStore";
import { JobProgress, Notice, NumberInput, SecondaryButton } from "./ModuleShell";

export function StepImportPanel(props: {
  /** Prefix of the test ids, and which variant: the nest screen has no settings. */
  screen: "nest" | "prep";
  /** Load these files again, the way a drop would. */
  onFiles: (files: File[]) => void;
}) {
  const state = useSyncExternalStore(subscribeStepState, getStepState, getStepState);
  const id = (name: string): string => `${props.screen}-step-${name}`;
  const prep = props.screen === "prep";
  // Part preparation works on one part: only the latest conversion matters there.
  const results = prep ? state.results.slice(-1) : state.results;
  const last = results[results.length - 1];
  const settingsChanged = !!last && (last.chordMm !== state.chordMm || last.angleDeg !== state.angleDeg);

  return (
    <div className="flex flex-col gap-2" data-testid={id("panel")}>
      <p className="text-xs leading-snug text-slate-500" data-testid={id("size-note")}>
        קובצי STEP מומרים לרשת כאן, במחשב הזה. בפעם הראשונה יורד רכיב ההמרה (כ-{STEP_COMPONENT_MB}MB, פעם אחת).
      </p>

      {prep && (
        <details className="rounded-md border border-slate-200 bg-white p-2 text-sm" data-testid={id("quality")}>
          <summary className="cursor-pointer text-slate-700 max-lg:flex max-lg:min-h-11 max-lg:items-center">דיוק ההמרה מ-STEP</summary>
          <div className="mt-2 flex flex-col gap-2">
            <NumberInput
              labelHe="סטיית מיתר מרבית"
              unitHe="מ״מ"
              value={state.chordMm}
              min={STEP_CHORD_RANGE_MM.min}
              max={STEP_CHORD_RANGE_MM.max}
              step={0.005}
              hintHe="קטן יותר = עיגולים חלקים יותר וקובץ כבד יותר"
              onChange={(v) => setStepQuality({ chordMm: v })}
              testId={id("chord")}
            />
            <NumberInput
              labelHe="זווית מרבית בין משולשים"
              unitHe="°"
              value={state.angleDeg}
              min={STEP_ANGLE_RANGE_DEG.min}
              max={STEP_ANGLE_RANGE_DEG.max}
              step={1}
              onChange={(v) => setStepQuality({ angleDeg: v })}
              testId={id("angle")}
            />
          </div>
        </details>
      )}

      {state.job && <JobProgress fraction={state.job.fraction} labelHe={state.job.labelHe} onCancel={cancelStepImport} cancelLabelHe="בטל" />}

      {!state.job && state.retryFiles.length > 0 && (
        <Notice tone="warn" testId={id("unavailable")}>
          <p className="mb-2">יבוא STEP אינו זמין כרגע. שאר הקבצים נטענים כרגיל.</p>
          <SecondaryButton testId={id("retry")} onClick={() => props.onFiles(takeStepRetryFiles())}>
            נסה שוב
          </SecondaryButton>
        </Notice>
      )}

      {!state.job &&
        results.map((r, i) => (
          <div key={`${r.fileName}-${i}`} className="flex flex-col gap-1.5">
            <p className="text-xs text-slate-600" data-testid={id("summary")}>
              {r.summaryHe}
            </p>
            {r.notices.map((n, k) => (
              <Notice key={k} tone={n.tone} testId={id("notice")}>
                {n.text}
              </Notice>
            ))}
            {prep && r.heavy && (
              <SecondaryButton
                testId={id("coarser")}
                onClick={() => {
                  setStepQuality({ chordMm: coarserChordMm(r.chordMm) });
                  props.onFiles([r.file]);
                }}
              >
                המר מחדש ב-{coarserChordMm(r.chordMm)} מ״מ
              </SecondaryButton>
            )}
          </div>
        ))}

      {prep && !state.job && last && settingsChanged && (
        <Notice tone="info" testId={id("reconvert-offer")}>
          <p className="mb-2">הדיוק שונה מאז ההמרה. המרה מחדש טוענת את הקובץ מההתחלה: השינויים שעשיתם בחלק יאבדו.</p>
          <SecondaryButton testId={id("reconvert")} onClick={() => props.onFiles([last.file])}>
            המר מחדש
          </SecondaryButton>
        </Notice>
      )}
    </div>
  );
}
