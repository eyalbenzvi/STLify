"use client";

import { useSyncExternalStore } from "react";

const QUERY = "(min-width: 1024px)";

function subscribe(onChange: () => void): () => void {
  const list = window.matchMedia(QUERY);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

/**
 * True from 1024 px up — the width below which the product is deliberately
 * limited (docs/ROADMAP-UX.md §1.7). Controls that need a pointer and room
 * are not rendered at all on a narrow screen, so this is decided in code and
 * not only in CSS. The server render assumes a desk.
 */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => true);
}
