/**
 * Geometry jobs of the editor operations added by the roadmap (WP-E2):
 * one entry in the map and one handler of the same name per operation.
 * Empty for now.
 *
 *   export interface OperationsGeometryJobMap {
 *     draft: { payload: { mesh: MeshData; angleDeg: number }; result: { mesh: MeshData } };
 *   }
 *   export const operationsJobHandlers: GeometryJobHandlers<OperationsGeometryJobMap> = {
 *     draft: async ({ mesh, angleDeg }, ctx) => { ... },
 *   };
 *
 * Payloads and results must survive structured clone (plain JSON plus
 * MeshData); call `ctx.throwIfCancelled()` between expensive stages.
 */

import type { GeometryJobHandlers } from "../context";

// A type alias while empty (an empty interface is a lint error); turn it into
// an interface with the first job.
export type OperationsGeometryJobMap = Record<never, never>;

export const operationsJobHandlers: GeometryJobHandlers<OperationsGeometryJobMap> = {};
