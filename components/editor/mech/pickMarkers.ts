/**
 * Where the active mechanical-design tool's picked points are, for the
 * viewport to mark: without a mark the user cannot see where the hole, the
 * chamfer or the rib is about to go.
 *
 * World coordinates, as the viewport reported them. A tiny external store,
 * the counterpart of ./pickBus.ts in the other direction.
 */

import { useSyncExternalStore } from "react";

export interface PickMarkers {
  points: [number, number, number][];
  /** Join the points with a line (the rib's two ends). */
  joined: boolean;
}

const EMPTY: PickMarkers = { points: [], joined: false };
let current: PickMarkers = EMPTY;
const listeners = new Set<() => void>();

export function setPickMarkers(points: [number, number, number][], joined = false): void {
  current = points.length === 0 ? EMPTY : { points, joined };
  for (const listener of [...listeners]) listener();
}

export function clearPickMarkers(): void {
  if (current !== EMPTY) setPickMarkers([]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePickMarkers(): PickMarkers {
  return useSyncExternalStore(subscribe, () => current, () => EMPTY);
}
