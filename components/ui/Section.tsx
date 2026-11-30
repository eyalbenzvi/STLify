"use client";

/**
 * A titled, collapsible group of controls in the editor panel.
 *
 * The side panel stacks a dozen of these. Left always open they form one
 * wall of controls, most of them irrelevant at any given moment; letting
 * each one fold away — and remembering the choice — lets the panel show what
 * the person actually uses.
 *
 * The saved state is applied in an effect, after the first paint, so the
 * server render and the first client render agree (no hydration mismatch).
 * Folded content stays mounted (only hidden), so nothing inside loses state.
 */

import { useEffect, useState, type ReactNode } from "react";

interface SectionProps {
  title: string;
  children: ReactNode;
  /** Start folded until the user opens it. Default: open. */
  defaultCollapsed?: boolean;
}

const STORAGE_PREFIX = "printcraft.section.";

/** "מאפיינים — שם השכבה" and "מאפיינים — אחר" are the same section. */
function sectionKey(title: string): string {
  return title.split(" — ")[0].trim();
}

function readSaved(key: string): boolean | null {
  try {
    const value = window.localStorage.getItem(STORAGE_PREFIX + key);
    return value === null ? null : value === "open";
  } catch {
    // Storage blocked (private mode, policy): fall back to the default.
    return null;
  }
}

export function Section({ title, children, defaultCollapsed = false }: SectionProps) {
  const key = sectionKey(title);
  const [open, setOpen] = useState(!defaultCollapsed);

  useEffect(() => {
    const saved = readSaved(key);
    // Reading device-local state after mount is the point of this effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (saved !== null) setOpen(saved);
  }, [key]);

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    try {
      window.localStorage.setItem(STORAGE_PREFIX + key, next ? "open" : "closed");
    } catch {
      // Not remembered, still works for this visit.
    }
  };

  // Naming the region by its heading lets assistive tech list the editor's
  // panels for navigation instead of presenting one undifferentiated column.
  const headingId = `section-${title.replace(/\s+/g, "-")}`;
  const bodyId = `${headingId}-body`;
  return (
    <section className="border-b border-slate-200 px-4 py-3" aria-labelledby={headingId}>
      <h2 id={headingId} className="text-sm font-bold text-slate-700">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
          className="flex w-full items-center justify-between gap-2 rounded py-1 text-start hover:text-slate-900"
        >
          <span>{title}</span>
          <span aria-hidden className="text-xs text-slate-400">
            {open ? "▾" : "◂"}
          </span>
        </button>
      </h2>
      <div id={bodyId} hidden={!open} className={open ? "mt-2 flex flex-col gap-3" : undefined}>
        {children}
      </div>
    </section>
  );
}
