/**
 * Hands a click on a body in the viewport to whichever mechanical-design
 * tool is waiting for it.
 *
 * The viewport reports a pick through one callback of the editor shell. The
 * tools live in their own panel, so the shell forwards picks made with the
 * "opPick" tool here (one line there), and the active tool subscribes.
 */

export interface MechPick {
  point: { x: number; y: number; z: number };
  normal: { x: number; y: number; z: number };
  primaryLayerId: string;
}

type Listener = (pick: MechPick) => void;

const listeners = new Set<Listener>();

export function publishMechPick(pick: MechPick): void {
  for (const listener of [...listeners]) listener(pick);
}

export function subscribeMechPick(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
