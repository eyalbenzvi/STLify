"use client";

/**
 * The lower half of every mechanical-design tool card: "show proposal",
 * the proposal itself (before / after) with "apply" and "discard", the
 * refusal, and the result.
 */

import { useEffect, useRef, type ReactNode } from "react";
import { Notice } from "@/components/mjf/ModuleShell";
import { BeforeAfterTable, cm3, MechButton, RefusalNotice } from "./fields";
import type { MechAccepted, MechFeature } from "./useMechFeature";

function sizeMm(size: readonly number[] | undefined): string {
  return size ? `${size.map((value) => value.toFixed(1)).join(" × ")} מ״מ` : "—";
}

export function ProposalCard(props: {
  /** Test-id prefix, e.g. "editor-hole". */
  prefix: string;
  feature: MechFeature;
  /** Why "show proposal" is not available yet, or null when it is. */
  blockedHe: string | null;
  onPreview: () => void;
  onApply: () => void;
  onFix?: (patch: Record<string, number | string>) => void;
  /** Extra rows of the before / after table. */
  extraRows?: (result: MechAccepted) => { labelHe: string; before: string; after: string }[];
  /** Names one of several candidates in a message, e.g. "בקצה" -> "בקצה 3". */
  itemNounHe?: string;
  /** Test id of the first fix button of a refusal (default: derived). */
  fixTestId?: string;
  /** Shown under the result, e.g. "add another one". */
  afterDone?: ReactNode;
}) {
  const { prefix, feature } = props;
  const { phase } = feature;
  const named = <T extends { whatHe: string; index?: number }>(refusal: T): T =>
    props.itemNounHe && refusal.index !== undefined
      ? { ...refusal, whatHe: refusal.whatHe.replace(/\.$/, ` ${props.itemNounHe} ${refusal.index + 1}.`) }
      : refusal;
  const doneRef = useRef<HTMLDivElement>(null);
  const done = phase.kind === "done";
  // Move focus to the result so a screen reader announces it.
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  return (
    <div className="flex flex-col gap-2">
      {phase.kind === "setup" && phase.changed && (
        <p className="text-xs text-slate-500" data-testid={`${prefix}-changed`}>
          ההגדרות השתנו. הציגו הצעה מחדש.
        </p>
      )}
      {phase.kind === "refused" && (
        <RefusalNotice testId={`${prefix}-refused`} fixTestId={props.fixTestId} refusal={named(phase.refusal)} onFix={props.onFix} />
      )}
      {phase.kind === "proposal" &&
        phase.result.skipped.map((skipped) => (
          <RefusalNotice
            key={skipped.index}
            testId={`${prefix}-skipped-${skipped.index}`}
            fixTestId={props.fixTestId}
            refusal={named(skipped)}
            onFix={props.onFix}
          />
        ))}
      {phase.kind === "proposal" && (
        <div className="flex flex-col gap-2 rounded-md border border-blue-200 bg-blue-50/60 p-2" data-testid={`${prefix}-proposal`}>
          <BeforeAfterTable
            testId={`${prefix}-before-after`}
            rows={[
              { labelHe: "נפח", before: cm3(phase.result.volumeBeforeMm3), after: cm3(phase.result.volumeAfterMm3) },
              ...(props.extraRows?.(phase.result) ?? []),
              // The outside size: an operation that makes the part shorter or
              // lets something stick out of it must show that before "apply".
              { labelHe: "מידות חיצוניות", before: sizeMm(phase.result.sizeBeforeMm), after: sizeMm(phase.result.sizeAfterMm) },
            ]}
          />
          {phase.result.warningsHe.map((warningHe) => (
            <Notice key={warningHe} tone="warn">
              {warningHe}
            </Notice>
          ))}
        </div>
      )}
      {phase.kind === "done" && (
        <div ref={doneRef} tabIndex={-1} className="outline-none">
          <Notice tone="ok" testId={`${prefix}-done`}>
            {phase.messageHe}
          </Notice>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {phase.kind === "proposal" ? (
          <>
            <MechButton testId={`${prefix}-apply`} primary onClick={props.onApply}>
              החל
            </MechButton>
            <MechButton testId={`${prefix}-discard`} onClick={feature.discard}>
              בטל הצעה
            </MechButton>
          </>
        ) : (
          <MechButton
            testId={`${prefix}-preview`}
            disabled={props.blockedHe !== null || phase.kind === "working"}
            title={props.blockedHe ?? undefined}
            onClick={props.onPreview}
          >
            {phase.kind === "working" ? "מחשב…" : "הצג הצעה"}
          </MechButton>
        )}
        {props.blockedHe && phase.kind !== "proposal" && (
          <span className="text-xs text-slate-500" data-testid={`${prefix}-blocked`}>
            {props.blockedHe}
          </span>
        )}
      </div>
      {phase.kind === "done" && props.afterDone}
    </div>
  );
}
