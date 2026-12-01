"use client";

/**
 * What the check found: one card per finding, with its explanation, the
 * action that fixes it (where there is one) and a switch that marks the
 * affected faces on the part.
 *
 * Findings are listed in four groups with a counter each — blocking first,
 * then mesh, design rules and bodies — and a group with more than five is
 * folded after the fifth, so a long list does not bury the one that matters.
 */

import { useState } from "react";
import type { Finding } from "@/lib/mjf/checks";
import { SecondaryButton } from "../ModuleShell";
import { FINDING_GROUPS, SEVERITY_STYLE, findingGroup, findingOverlay, fixLabelHe, type FindingGroupId, type Overlay } from "./shared";

const FOLD_AFTER = 5;

export function FindingsList({ findings, busy, overlay, onApplyFix, onOverlayChange, onFocus }: {
  findings: Finding[];
  /** A calculation is running: fixes cannot be started. */
  busy: boolean;
  /** The overlay shown on the part right now. */
  overlay: Overlay;
  onApplyFix: (finding: Finding) => void;
  onOverlayChange: (overlay: Overlay) => void;
  /** Aim the camera at a point of the part, mm. */
  onFocus?: (point: { x: number; y: number; z: number }) => void;
}) {
  const [expanded, setExpanded] = useState<Partial<Record<FindingGroupId, boolean>>>({});
  /** Which occurrence of each finding the camera was last sent to. */
  const [cursor, setCursor] = useState<Record<string, number>>({});
  const groups = FINDING_GROUPS.map((g) => ({ ...g, items: findings.filter((f) => findingGroup(f) === g.id) })).filter((g) => g.items.length > 0);

  const card = (f: Finding) => {
    const actionLabel = f.fixLabelHe ?? fixLabelHe(f.fix, f.fixTargetMm);
    const style = SEVERITY_STYLE[f.severity];
    const mine = findingOverlay(f);
    const count = f.instances?.length ?? 0;
    const at = cursor[f.id] ?? -1;
    return (
      <li key={f.id + f.titleHe} data-testid={`prep-finding-${f.id}`} className="rounded-md border border-slate-200 p-3">
        <p className="flex items-center gap-2 text-sm font-bold">
          <span className={`h-2.5 w-2.5 flex-none rounded-full ${style.dot}`} aria-hidden />
          {f.titleHe}
          <span className="ms-auto text-xs font-normal text-slate-400">{style.labelHe}</span>
        </p>
        <p className="mt-1 text-sm leading-relaxed text-slate-600">{f.detailHe}</p>
        {f.fixHintHe && (
          <p className="mt-1 text-sm leading-relaxed text-slate-800" data-testid={`prep-hint-${f.id}`}>{f.fixHintHe}</p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {actionLabel && (
            <SecondaryButton onClick={() => onApplyFix(f)} disabled={busy} testId={f.fix === "repair" ? "prep-repair-open" : `prep-fix-${f.id}`}>
              {actionLabel}
            </SecondaryButton>
          )}
          {mine && (
            <SecondaryButton onClick={() => onOverlayChange(overlay === mine ? "none" : mine)} testId={`prep-show-${f.id}`}>
              {overlay === mine ? "הסתר סימון" : "הצג על החלק"}
            </SecondaryButton>
          )}
          {onFocus && count > 1 && (
            <>
              <SecondaryButton
                testId={`prep-finding-next-${f.id}`}
                onClick={() => {
                  const next = (at + 1) % count;
                  setCursor((c) => ({ ...c, [f.id]: next }));
                  if (mine && overlay !== mine) onOverlayChange(mine);
                  onFocus((f.instances as NonNullable<Finding["instances"]>)[next]);
                }}
              >
                הבא ›
              </SecondaryButton>
              {at >= 0 && (
                <span className="text-xs text-slate-500" dir="rtl">
                  {at + 1} מתוך {count}
                </span>
              )}
            </>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-3" data-testid="prep-findings">
      {groups.map((g) => {
        const open = expanded[g.id] ?? false;
        const shown = open ? g.items : g.items.slice(0, FOLD_AFTER);
        return (
          <section key={g.id} data-testid={`prep-findings-group-${g.id}`} aria-label={g.labelHe}>
            <h3 className="mb-1.5 flex items-baseline gap-2 text-sm font-bold text-slate-700">
              {g.labelHe}
              <span className="text-xs font-normal text-slate-400">{g.items.length}</span>
            </h3>
            <ul className="flex flex-col gap-2">{shown.map(card)}</ul>
            {g.items.length > FOLD_AFTER && (
              <button
                type="button"
                className="mt-1.5 text-sm text-blue-700 underline max-lg:min-h-11"
                data-testid={`prep-findings-more-${g.id}`}
                onClick={() => setExpanded((e) => ({ ...e, [g.id]: !open }))}
              >
                {open ? "הצג פחות" : `הצג עוד ${g.items.length - FOLD_AFTER}`}
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}
