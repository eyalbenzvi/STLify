/**
 * The MJF modules' heavy operations, addressable by name so they can run in
 * a Web Worker (or in-process, where there is none — tests, SSR).
 *
 * Kept separate from the editor's job registry (lib/geometry/jobs): the MJF
 * modules are their own surface with their own lifecycle, and a long nesting
 * run must not queue behind — or block — an editor rebuild.
 */

// This file only COMPOSES the per-area job groups. Add a job in its area's
// file — jobs/prep.ts, jobs/nest.ts or jobs/import.ts — not here.

import { MjfJobCancelled, type MjfJobContext } from "./jobs/context";
import { importHandlers, type ImportJobMap } from "./jobs/import";
import { nestHandlers, type NestJobMap } from "./jobs/nest";
import { prepHandlers, type PrepJobMap } from "./jobs/prep";

export { MjfJobCancelled, type MjfJobContext, type MjfJobGroup, type MjfJobHandlers } from "./jobs/context";
export type { ImportJobMap, NestJobMap, PrepJobMap };

export type MjfJobMap = PrepJobMap & NestJobMap & ImportJobMap;

export type MjfJobName = keyof MjfJobMap;

type Handler<N extends MjfJobName> = (
  input: MjfJobMap[N]["input"],
  ctx: MjfJobContext
) => Promise<MjfJobMap[N]["output"]>;

const handlers: { [N in MjfJobName]: Handler<N> } = {
  ...prepHandlers,
  ...nestHandlers,
  ...importHandlers,
};

export async function executeMjfJob<N extends MjfJobName>(
  name: N,
  input: MjfJobMap[N]["input"],
  ctx: MjfJobContext
): Promise<MjfJobMap[N]["output"]> {
  const result = await handlers[name](input, ctx);
  if (ctx.isCancelled()) throw new MjfJobCancelled();
  return result;
}
