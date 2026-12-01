/**
 * The geometry job registry: heavy operations addressable by name.
 *
 * README's standing limitation was that geometry runs on the main thread, so
 * a hollow or a lattice freezes the tab. Moving work off-thread needs one
 * thing first: operations that can be *named and parameterised* rather than
 * called directly, because a worker can only receive a message, not a
 * closure.
 *
 * Every job takes a plain JSON payload plus transferable `MeshData` and
 * returns the same, so the identical code runs in a worker or in-process.
 * `runGeometryJob` picks whichever is available (see ./client.ts).
 *
 * This file only COMPOSES the job groups under ./groups. To add a job, edit
 * the group file of the area that owns it; to add a whole new area, create
 * a group file (a job map plus its handlers) and add it to the two
 * compositions below.
 */

import type { JobContext } from "./context";
import { coreJobHandlers, type CoreGeometryJobMap } from "./groups/core";
import { operationsJobHandlers, type OperationsGeometryJobMap } from "./groups/operations";

export { JobCancelledError, type GeometryJobHandlers, type JobContext, type ProgressReporter } from "./context";
export type { BuildDocumentJobResult, DocOpJobResult, WirePrintablePart } from "./groups/core";

export type GeometryJobMap = CoreGeometryJobMap & OperationsGeometryJobMap;

export type GeometryJobName = keyof GeometryJobMap;

type JobHandler<K extends GeometryJobName> = (
  payload: GeometryJobMap[K]["payload"],
  context: JobContext
) => Promise<GeometryJobMap[K]["result"]>;

type Handlers = { [K in GeometryJobName]: JobHandler<K> };

export const JOB_HANDLERS: Handlers = {
  ...coreJobHandlers,
  ...operationsJobHandlers,
};

/** Run a job in the current thread. Used by the worker AND as the fallback. */
export async function executeJob<K extends GeometryJobName>(
  name: K,
  payload: GeometryJobMap[K]["payload"],
  context: JobContext
): Promise<GeometryJobMap[K]["result"]> {
  const handler = JOB_HANDLERS[name] as JobHandler<K>;
  if (!handler) throw new Error(`Unknown geometry job: ${name}`);
  return handler(payload, context);
}

/**
 * Transferable buffers inside a job payload or result.
 *
 * Passing these to postMessage moves the memory instead of copying it, which
 * matters for meshes measured in tens of megabytes.
 */
export function collectTransferables(value: unknown): ArrayBuffer[] {
  const buffers: ArrayBuffer[] = [];
  const seen = new Set<unknown>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);
    if (ArrayBuffer.isView(node)) {
      const buffer = node.buffer;
      if (buffer instanceof ArrayBuffer && !buffers.includes(buffer)) buffers.push(buffer);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const item of Object.values(node)) walk(item);
  };
  walk(value);
  return buffers;
}
