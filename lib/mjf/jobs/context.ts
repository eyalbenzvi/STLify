/**
 * What every MJF job handler receives, and the shape of a per-area job group.
 *
 * Lives apart from the composed registry (../jobs.ts) so the per-area files
 * (prep, nest, import) can type their handlers without importing each other.
 */

export class MjfJobCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "MjfJobCancelled";
  }
}

export interface MjfJobContext {
  onProgress: (fraction: number, labelHe: string) => void;
  /** Intermediate result (nesting snapshots). */
  onPartial: (value: unknown) => void;
  /** Hard cancel: abandon the job. */
  isCancelled: () => boolean;
  /** Soft stop: finish with the best result so far. */
  isStopRequested: () => boolean;
  /**
   * Yield so the worker can receive cancel/stop messages. Cancellation is
   * cooperative only: a long new operation must call this regularly.
   */
  checkpoint: () => Promise<void>;
}

/** A job group's type map: name -> input and output. */
export type MjfJobGroup = Record<string, { input: unknown; output: unknown }>;

/** The handlers of one job group, one per name in its map. */
export type MjfJobHandlers<M> = {
  [N in keyof M]: M[N] extends { input: infer I; output: infer O } ? (input: I, ctx: MjfJobContext) => Promise<O> : never;
};
