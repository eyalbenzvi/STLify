"use client";

/**
 * The three states every mechanical-design tool goes through in its own card:
 * settings -> proposal (what would change, or why it is refused) -> done.
 *
 * "Show proposal" runs the candidate modifier on the layer's body in the
 * geometry worker and reports the outcome; nothing in the document changes.
 * "Apply" then appends the modifier to the layer's stack as one undoable
 * step, and the normal rebuild produces the body.
 */

import { useCallback, useState, type Dispatch } from "react";
import * as THREE from "three";
import type { DesignDocument, DesignLayer } from "@/types/design";
import { newId } from "@/types/design";
import type { BuiltPart } from "@/hooks/useDocumentBuilder";
import type { UseGeometryJobs } from "@/hooks/useGeometryJobs";
import type { MechCandidate, MechCheckResult } from "@/lib/geometry/jobs/groups/operations";
import { collectUnsyncedMeshes, documentMeshIds } from "@/lib/geometry/jobs/meshSync";
import type { Modifier } from "@/lib/geometry/modifiers";
import { dependenciesOf, dependentsOf } from "@/lib/sketch/timeline";
import type { EditorAction } from "../store";
import type { RefusalView } from "./fields";
import type { MechPick } from "./pickBus";

export interface MechTarget {
  layer: DesignLayer;
  part: BuiltPart;
}

export type MechAccepted = Extract<MechCheckResult, { ok: true }>;

export type MechPhase =
  | { kind: "setup"; changed: boolean }
  | { kind: "working" }
  | { kind: "proposal"; candidates: MechCandidate[]; result: MechAccepted }
  | { kind: "refused"; refusal: RefusalView & { index?: number } }
  | { kind: "done"; messageHe: string };

export interface MechFeature {
  phase: MechPhase;
  /** Run the candidate(s) on the body and show the proposal or the refusal. */
  preview: (candidate: MechCandidate | MechCandidate[]) => Promise<void>;
  /** Append the previewed modifiers that were accepted to the layer. */
  apply: (labelHe: string, doneHe: (result: MechAccepted) => string) => void;
  /** Back to the settings, e.g. after "discard proposal". */
  discard: () => void;
  /** A field changed: a shown proposal no longer describes the settings. */
  markChanged: () => void;
}

/** A viewport pick (world) in the part's local frame, where modifiers act. */
export function pickToLocal(part: BuiltPart, pick: MechPick): { point: THREE.Vector3; normal: THREE.Vector3 } {
  const inverse = part.worldMatrix.clone().invert();
  const point = new THREE.Vector3(pick.point.x, pick.point.y, pick.point.z).applyMatrix4(inverse);
  // Normals transform by the inverse transpose; going world -> local that is
  // the transpose of the world matrix.
  const normal = new THREE.Vector3(pick.normal.x, pick.normal.y, pick.normal.z)
    .transformDirection(part.worldMatrix.clone().transpose())
    .normalize();
  return { point, normal };
}

const round = (value: number): number => Math.round(value * 1e5) / 1e5;

/** The six stored numbers of a pick. */
export function pickFields(part: BuiltPart, pick: MechPick, prefix = ""): Record<string, number> {
  const { point, normal } = pickToLocal(part, pick);
  return {
    [`${prefix}px`]: round(point.x),
    [`${prefix}py`]: round(point.y),
    [`${prefix}pz`]: round(point.z),
    [`${prefix}nx`]: round(normal.x),
    [`${prefix}ny`]: round(normal.y),
    [`${prefix}nz`]: round(normal.z),
  };
}

export function useMechFeature(context: {
  target: MechTarget;
  document: DesignDocument;
  dispatch: Dispatch<EditorAction>;
  jobs: UseGeometryJobs;
}): MechFeature {
  const { target, document, dispatch, jobs } = context;
  const [phase, setPhase] = useState<MechPhase>({ kind: "setup", changed: false });

  const preview = useCallback(
    async (candidate: MechCandidate | MechCandidate[]) => {
      const candidates = Array.isArray(candidate) ? candidate : [candidate];
      setPhase({ kind: "working" });
      try {
        const { layer, part } = target;
        // A part made of this layer alone IS the body the modifier will see.
        // A part merged from several layers is not: build the layer by itself.
        // So is a body with features merged into it (a plate with a boss):
        // its operations are applied after the merges, to what is shown.
        const mergedIntoLayer = new Set(dependentsOf(document.layers, layer.id).filter((entry) => entry.mergeInto).map((entry) => entry.id));
        const own = part.layerIds.every((id) => id === layer.id || mergedIntoLayer.has(id));
        // Otherwise the layer is built by itself, with what it is built from.
        const needed = new Set<string>([layer.id]);
        const collect = (entry: DesignLayer) => {
          for (const id of dependenciesOf(entry)) {
            if (needed.has(id)) continue;
            needed.add(id);
            const dependency = document.layers.find((candidateLayer) => candidateLayer.id === id);
            if (dependency) collect(dependency);
          }
        };
        collect(layer);
        const alone = document.layers
          .filter((entry) => needed.has(entry.id))
          .map((entry) => (entry.id === layer.id ? ({ ...entry, parentId: null } as DesignLayer) : entry));
        const sync = own ? { meshes: [], transferables: [] } : collectUnsyncedMeshes(documentMeshIds(alone));
        const result = await jobs.run(
          "mechCheck",
          {
            mesh: own ? part.localMesh : null,
            document: own ? null : { ...document, layers: alone, timelineEndLayerId: null },
            meshes: sync.meshes,
            layerId: layer.id,
            candidates,
          },
          "מחשב הצעה",
          // The part's mesh is live in the viewport: clone it, never transfer.
          { transferables: sync.transferables }
        );
        if (!result) {
          setPhase({ kind: "setup", changed: false });
        } else if (result.ok) {
          setPhase({ kind: "proposal", candidates: result.applied.map((index) => candidates[index]), result });
        } else {
          setPhase({ kind: "refused", refusal: result });
        }
      } catch (err) {
        setPhase({
          kind: "refused",
          refusal: { whatHe: "הפעולה לא בוצעה.", whyHe: err instanceof Error ? err.message : String(err), fixes: [] },
        });
      }
    },
    [target, document, jobs]
  );

  const apply = useCallback(
    (labelHe: string, doneHe: (result: MechAccepted) => string) => {
      if (phase.kind !== "proposal") return;
      const added = phase.candidates.map((candidate) => ({ ...candidate, id: newId("mod"), enabled: true }) as unknown as Modifier);
      const modifiers = [...(target.layer.modifiers ?? []), ...added];
      dispatch({ type: "layer/update", layerId: target.layer.id, patch: { modifiers } as Partial<DesignLayer>, labelHe });
      setPhase({ kind: "done", messageHe: doneHe(phase.result) });
    },
    [phase, target, dispatch]
  );

  const discard = useCallback(() => setPhase({ kind: "setup", changed: false }), []);
  const markChanged = useCallback(
    () => setPhase((current) => (current.kind === "setup" && !current.changed ? current : { kind: "setup", changed: current.kind !== "setup" })),
    []
  );

  return { phase, preview, apply, discard, markChanged };
}
