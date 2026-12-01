/**
 * Geometry jobs of the editor operations added by the roadmap (WP-E2):
 * one entry in the map and one handler of the same name per operation.
 *
 * Payloads and results must survive structured clone (plain JSON plus
 * MeshData); call `ctx.throwIfCancelled()` between expensive stages.
 */

import type { DesignDocument } from "@/types/design";
import { buildDocument } from "../../buildDocument";
import { getGeometryKernel, type Solid } from "../../kernel";
import type { MeshData } from "../../meshData";
import { storeMesh } from "../../meshStore";
import { shellSolid, type ShellOpening } from "../../operations/fillet";
import { MechRefusal, type MechFix } from "../../operations/mechCommon";
import { findModifierKind } from "../../registry/modifierKinds";
import type { GeometryJobHandlers } from "../context";

/** A candidate modifier: its kind plus flat numeric / string parameters. */
export type MechCandidate = { kind: string } & Record<string, number | string>;

/** What a mechanical-design operation would do to the body, or why not. */
export type MechCheckResult =
  | {
      ok: true;
      volumeBeforeMm3: number;
      volumeAfterMm3: number;
      trianglesAfter: number;
      warningsHe: string[];
      /** What was measured on the result, for the "done" line. */
      notesHe: string[];
    }
  | { ok: false; whatHe: string; whyHe: string; fixes: MechFix[]; code: string };

export interface OperationsGeometryJobMap {
  /**
   * The "show proposal" step of a mechanical-design tool: apply ONE candidate
   * modifier to the layer's body and report the outcome, without touching the
   * document. The body is `mesh` when the layer is a part of its own;
   * otherwise it is built from `document` (which then holds just that layer).
   */
  mechCheck: {
    payload: {
      mesh: MeshData | null;
      document: DesignDocument | null;
      meshes: { id: string; mesh: MeshData }[];
      layerId: string;
      candidate: MechCandidate;
    };
    result: MechCheckResult;
  };
}

function refusalResult(err: unknown): MechCheckResult {
  if (err instanceof MechRefusal) {
    return { ok: false, whatHe: err.whatHe, whyHe: err.whyHe, fixes: err.fixes, code: err.code };
  }
  const messageHe =
    typeof (err as { messageHe?: unknown })?.messageHe === "string"
      ? (err as { messageHe: string }).messageHe
      : err instanceof Error
        ? err.message
        : String(err);
  // "X was not made. Because…" -> what / why.
  const split = messageHe.indexOf(". ");
  const suggestions = (err as { suggestionsHe?: unknown })?.suggestionsHe;
  return {
    ok: false,
    whatHe: split > 0 ? messageHe.slice(0, split + 1) : "הפעולה לא בוצעה.",
    whyHe: split > 0 ? messageHe.slice(split + 2) : messageHe,
    fixes: Array.isArray(suggestions) ? suggestions.map((labelHe) => ({ labelHe: String(labelHe) })) : [],
    code: "error",
  };
}

/** Apply one candidate modifier to a body. CONSUMES `solid`. */
export async function checkMechCandidate(solid: Solid, candidate: MechCandidate): Promise<MechCheckResult> {
  const kernel = await getGeometryKernel();
  const volumeBefore = solid.volumeMm3();
  const warningsHe: string[] = [];
  const notesHe: string[] = [];
  let result: Solid;
  try {
    if (candidate.kind === "shell") {
      // The built-in shell modifier, with what it measured on the result.
      const outcome = shellSolid(kernel, solid, {
        wallThicknessMm: Number(candidate.wallThicknessMm),
        opening: String(candidate.opening) as ShellOpening,
      });
      warningsHe.push(...outcome.warningsHe);
      notesHe.push(
        `דופן נמדדת: ${outcome.minWallMm.toFixed(1)}–${outcome.maxWallMm.toFixed(1)} מ״מ.`,
        outcome.sealedVoids === 0 ? "אין חלל סגור." : "נשאר חלל סגור."
      );
      result = outcome.solid;
    } else {
      const definition = findModifierKind(candidate.kind);
      if (!definition) {
        solid.dispose();
        return refusalResult(new Error(`סוג פעולה לא מוכר: ${candidate.kind}`));
      }
      // Missing fields take the kind's defaults, as they do when a file is loaded.
      result = definition.apply(kernel, solid, { ...definition.createDefault(), ...candidate }, warningsHe, {});
    }
  } catch (err) {
    solid.dispose();
    return refusalResult(err);
  }
  if (result.status() !== "NoError" || result.isEmpty()) {
    result.dispose();
    return refusalResult(new Error("התוצאה אינה גוף תקין."));
  }
  const out: MechCheckResult = {
    ok: true,
    volumeBeforeMm3: volumeBefore,
    volumeAfterMm3: result.volumeMm3(),
    trianglesAfter: result.numTriangles(),
    warningsHe,
    notesHe,
  };
  result.dispose();
  return out;
}

export const operationsJobHandlers: GeometryJobHandlers<OperationsGeometryJobMap> = {
  mechCheck: async ({ mesh, document, meshes, layerId, candidate }, ctx) => {
    ctx.onProgress(0.1, "מכין את הגוף");
    const kernel = await getGeometryKernel();
    let body = mesh;
    if (!body && document) {
      for (const seed of meshes) storeMesh(seed.mesh, seed.id);
      // Without the layer cache: a one-layer document must not evict the
      // cached bodies of the real one.
      const built = await buildDocument(document, { useLayerCache: false, throwIfCancelled: ctx.throwIfCancelled });
      body = built.parts.find((part) => part.primaryLayerId === layerId)?.localMesh ?? null;
    }
    if (!body) return refusalResult(new Error("לשכבה שנבחרה אין גוף לעבוד עליו."));
    ctx.throwIfCancelled();
    const { solid, status } = kernel.fromMeshData(body);
    if (status !== "NoError" || solid.isEmpty()) {
      solid.dispose();
      return refusalResult(new Error(`הרשת אינה תקינה (${status}). הפעילו ״תיקון רשת״ תחילה.`));
    }
    ctx.onProgress(0.4, "מחשב את ההצעה");
    const result = await checkMechCandidate(solid, candidate);
    ctx.onProgress(1, "הושלם");
    return result;
  },
};
