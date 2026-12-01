/**
 * What every geometry job handler receives, and the shape of a job group.
 *
 * Lives apart from the composed registry (./registry.ts) so the group files
 * (./groups/*) can type their handlers without importing the registry.
 */

/** Progress callback shape shared by both execution paths. */
export type ProgressReporter = (fraction: number, labelHe: string) => void;

export interface JobContext {
  onProgress: ProgressReporter;
  /** Throws if the job has been cancelled; call between expensive stages. */
  throwIfCancelled: () => void;
}

/** Raised when a job is cancelled; callers treat it as "no result", not an error. */
export class JobCancelledError extends Error {
  constructor() {
    super("job cancelled");
    this.name = "JobCancelledError";
  }
}

/** The handlers of one job group, one per name in its map. */
export type GeometryJobHandlers<M> = {
  [K in keyof M]: M[K] extends { payload: infer P; result: infer R } ? (payload: P, context: JobContext) => Promise<R> : never;
};
