/**
 * File-import jobs of the MJF worker. Empty for now: the placeholder for
 * STEP import (docs/ROADMAP-PLAN.md, WP-S).
 *
 * To add a job: declare its input/output in `ImportJobMap` and add a handler
 * of the same name to `importHandlers`, e.g.
 *
 *   export interface ImportJobMap {
 *     importStep: { input: { bytes: Uint8Array }; output: { mesh: MeshData } };
 *   }
 *   export const importHandlers: MjfJobHandlers<ImportJobMap> = {
 *     async importStep(input, ctx) { ... },
 *   };
 */

import type { MjfJobHandlers } from "./context";

// A type alias while empty (an empty interface is a lint error); turn it into
// an interface with the first job.
export type ImportJobMap = Record<never, never>;

export const importHandlers: MjfJobHandlers<ImportJobMap> = {};
