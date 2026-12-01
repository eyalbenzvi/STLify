/**
 * The parametric timeline: what a layer is built from, and in which order.
 *
 * `document.layers` order IS the timeline. A layer may name the layers it is
 * built from (`inputs`) and a body it is merged into (`mergeInto`). There
 * are no persistent face ids in a triangle mesh, so a feature can only refer
 * to things that survive a rebuild by identity: another layer, a datum
 * plane, the origin, or an entity of a sketch (docs/ROADMAP-PLAN.md §8.3).
 *
 * This module is pure data logic (no kernel, no React) and is imported by
 * the document build, by the layer kinds and by the timeline panel.
 */

import type { DesignDocument, DesignLayer } from "@/types/design";

/** A reference a feature could not resolve, or a profile it cannot use. */
export class FeatureError extends Error {
  constructor(readonly messageHe: string) {
    super(messageHe);
    this.name = "FeatureError";
  }
}

/** An input layer as handed to a kind's `build`: resolved, with its content hash. */
export interface ResolvedInput {
  id: string;
  /** Null when the id does not name a layer of the document any more. */
  layer: DesignLayer | null;
  hash: string;
}

/**
 * The build attaches a layer's resolved inputs under this key on the copy it
 * hands to the kind's `build` (never on the stored document).
 */
export const RESOLVED_INPUTS_KEY = "__inputs";

export function resolvedInputsOf(layer: object): ResolvedInput[] {
  const value = (layer as Record<string, unknown>)[RESOLVED_INPUTS_KEY];
  return Array.isArray(value) ? (value as ResolvedInput[]) : [];
}

/** Everything a layer depends on: its inputs and the body it merges into. */
export function dependenciesOf(layer: DesignLayer): string[] {
  const ids = [...(layer.inputs ?? [])];
  if (layer.mergeInto && !ids.includes(layer.mergeInto.layerId)) ids.push(layer.mergeInto.layerId);
  return ids;
}

/** True for a layer that takes part in the parametric timeline. */
export function isFeatureLayer(layer: DesignLayer): boolean {
  return dependenciesOf(layer).length > 0;
}

export interface TimelineOrder {
  /** Every layer, dependencies before dependents, otherwise in document order. */
  order: DesignLayer[];
  /** Layers on a dependency cycle (they cannot be ordered and must fail). */
  cyclicIds: Set<string>;
}

/** Stable topological order of the layers by their dependencies. */
export function timelineOrder(layers: readonly DesignLayer[]): TimelineOrder {
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const state = new Map<string, "visiting" | "done">();
  const order: DesignLayer[] = [];
  const cyclicIds = new Set<string>();
  const visit = (layer: DesignLayer, trail: string[]): void => {
    const current = state.get(layer.id);
    if (current === "done") return;
    if (current === "visiting") {
      for (const id of trail.slice(trail.indexOf(layer.id))) cyclicIds.add(id);
      return;
    }
    state.set(layer.id, "visiting");
    for (const dependencyId of dependenciesOf(layer)) {
      const dependency = byId.get(dependencyId);
      if (dependency) visit(dependency, [...trail, layer.id]);
    }
    state.set(layer.id, "done");
    order.push(layer);
  };
  for (const layer of layers) visit(layer, []);
  return { order, cyclicIds };
}

/** Ids of the layers after the "build up to here" marker. */
export function rolledBackIds(document: DesignDocument): Set<string> {
  const out = new Set<string>();
  const end = document.timelineEndLayerId;
  if (!end) return out;
  const index = document.layers.findIndex((layer) => layer.id === end);
  if (index < 0) return out;
  for (let i = index + 1; i < document.layers.length; i++) out.add(document.layers[i].id);
  return out;
}

/** Layers that depend, directly or through others, on the given layer. */
export function dependentsOf(layers: readonly DesignLayer[], layerId: string): DesignLayer[] {
  const found = new Set<string>([layerId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const layer of layers) {
      if (found.has(layer.id)) continue;
      if (dependenciesOf(layer).some((id) => found.has(id))) {
        found.add(layer.id);
        grew = true;
      }
    }
  }
  return layers.filter((layer) => layer.id !== layerId && found.has(layer.id));
}

/** Issue codes the build uses to report the timeline's state per layer. */
export const TIMELINE_FAILED_CODE = "timeline/failed";
export const TIMELINE_NOT_BUILT_CODE = "timeline/not-built";

export type TimelineStatus = "ok" | "failed" | "notBuilt" | "suppressed";

export const TIMELINE_STATUS_HE: Record<TimelineStatus, string> = {
  ok: "תקין",
  failed: "נכשל",
  notBuilt: "לא נבנה",
  suppressed: "מושבת",
};
