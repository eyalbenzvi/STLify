"use client";

/**
 * Desktop or phone, as a value. The layout itself is CSS, but a control that
 * needs dragging or picking must not be in the DOM on a phone at all: in its
 * place stands one line saying it is available on a computer.
 */

import { useSyncExternalStore } from "react";

const QUERY = "(min-width: 1024px)";

function subscribe(onChange: () => void): () => void {
  const list = window.matchMedia(QUERY);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

/** True at 1024 px and wider. Rendered as desktop on the server. */
export function useDesktop(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => true);
}

/** "Available on a computer: <what exactly>" — never a disabled button, never silence. */
export function DesktopOnlyLine({ whatHe, testId }: { whatHe: string; testId: string }) {
  return (
    <p className="flex items-center gap-1.5 text-xs text-slate-500" data-testid={testId}>
      <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 flex-none" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="3" y="4" width="18" height="12" rx="1.5" />
        <path d="M8 20h8M12 16v4" />
      </svg>
      <span>זמין במחשב: {whatHe}</span>
    </p>
  );
}
