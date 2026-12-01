"use client";

/**
 * What the check found: one card per finding, with its explanation, the
 * action that fixes it (where there is one) and a switch that marks the
 * affected faces on the part.
 */

import type { Finding } from "@/lib/mjf/checks";
import { SecondaryButton } from "../ModuleShell";
import { SEVERITY_STYLE, fixLabelHe, type Overlay } from "./shared";

export function FindingsList({ findings, busy, overlay, onApplyFix, onOverlayChange }: {
  findings: Finding[];
  /** A calculation is running: fixes cannot be started. */
  busy: boolean;
  /** The overlay shown on the part right now. */
  overlay: Overlay;
  onApplyFix: (finding: Finding) => void;
  onOverlayChange: (overlay: Overlay) => void;
}) {
  return (
    <ul className="flex flex-col gap-2" data-testid="prep-findings">
      {findings.map((f, i) => {
        const actionLabel = fixLabelHe(f.fix, f.fixTargetMm);
        const style = SEVERITY_STYLE[f.severity];
        return (
          <li key={i} data-testid={`prep-finding-${f.id}`} className="rounded-md border border-slate-200 p-3">
            <p className="flex items-center gap-2 text-sm font-bold">
              <span className={`h-2.5 w-2.5 flex-none rounded-full ${style.dot}`} aria-hidden />
              {f.titleHe}
              <span className="ms-auto text-xs font-normal text-slate-400">{style.labelHe}</span>
            </p>
            <p className="mt-1 text-sm leading-relaxed text-slate-600">{f.detailHe}</p>
            {f.fixHintHe && (
              <p className="mt-1 text-sm leading-relaxed text-slate-800" data-testid={`prep-hint-${f.id}`}>{f.fixHintHe}</p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              {actionLabel && (
                <SecondaryButton onClick={() => onApplyFix(f)} disabled={busy} testId={`prep-fix-${f.id}`}>
                  {actionLabel}
                </SecondaryButton>
              )}
              {f.overlay && (
                <SecondaryButton onClick={() => onOverlayChange(overlay === f.overlay ? "none" : (f.overlay as Overlay))} testId={`prep-show-${f.id}`}>
                  {overlay === f.overlay ? "הסתר סימון" : "הצג על החלק"}
                </SecondaryButton>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
