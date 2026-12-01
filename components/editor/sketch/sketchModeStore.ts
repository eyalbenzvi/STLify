/**
 * Which sketch is open in sketch mode.
 *
 * A tiny external store rather than editor state: sketch mode is entered
 * from several places (the create panel, the properties panel, the timeline,
 * the extrude form) and those must not each need a prop drilled through the
 * editor to reach the one host that renders it.
 */

import { useSyncExternalStore } from "react";

export interface SketchSession {
  /** Changes on every open, so the workspace starts from a clean state. */
  key: number;
  /** The sketch layer being edited, or null for a new sketch. */
  layerId: string | null;
}

let session: SketchSession | null = null;
let counter = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function openSketchMode(layerId: string | null): void {
  counter += 1;
  session = { key: counter, layerId };
  emit();
}

export function closeSketchMode(): void {
  if (!session) return;
  session = null;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSketchSession(): SketchSession | null {
  return useSyncExternalStore(
    subscribe,
    () => session,
    () => null
  );
}
