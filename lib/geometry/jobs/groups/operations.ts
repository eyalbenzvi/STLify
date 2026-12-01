/**
 * Geometry jobs of the editor operations added by the roadmap (WP-E2):
 * one entry in the map and one handler of the same name per operation.
 *
 * Payloads and results must survive structured clone (plain JSON plus
 * MeshData); call `ctx.throwIfCancelled()` between expensive stages.
 */

import type { DesignDocument, SketchEntity } from "@/types/design";
import { buildDocument } from "../../buildDocument";
import { getGeometryKernel, type GeometryKernel, type Solid } from "../../kernel";
import type { MeshData } from "../../meshData";
import { storeMesh } from "../../meshStore";
import { applyModifiers, type Modifier } from "../../modifiers";
import { shellSolid, type ShellOpening } from "../../operations/fillet";
import { MechRefusal, type MechFix } from "../../operations/mechCommon";
import { pathFromSketch, profileFromSketch, secondProfileInFirstPlane, singleOutline } from "../../operations/sketchToSweep";
import { loftSolid, sweepSolid, type Pt, type SweepSegment } from "../../operations/sweepLoft";
import { findModifierKind } from "../../registry/modifierKinds";
import type { GeometryJobHandlers } from "../context";

/** A candidate modifier: its kind plus flat numeric / string parameters. */
export type MechCandidate = { kind: string } & Record<string, number | string>;

export interface MechRefusalInfo {
  whatHe: string;
  whyHe: string;
  fixes: MechFix[];
  code: string;
  /** Which candidate was refused (0-based). */
  index: number;
}

/** What the candidate operations would do to the body, or why not. */
export type MechCheckResult =
  | {
      ok: true;
      volumeBeforeMm3: number;
      volumeAfterMm3: number;
      /** Overall size (x, y, z) of the body before and after, mm. */
      sizeBeforeMm: [number, number, number];
      sizeAfterMm: [number, number, number];
      trianglesAfter: number;
      warningsHe: string[];
      /** What was measured on the result, for the "done" line. */
      notesHe: string[];
      /** Indices of the candidates that can be applied. */
      applied: number[];
      /** Candidates that were refused while others went through. */
      skipped: MechRefusalInfo[];
    }
  | ({ ok: false } & MechRefusalInfo);

export interface OperationsGeometryJobMap {
  /**
   * The "show proposal" step of a mechanical-design tool: apply the candidate
   * modifiers, in order, to the layer's body and report the outcome, without
   * touching the document. A refused candidate is skipped and reported, as
   * the modifier stack does. The body is `mesh` when the layer is a part of
   * its own; otherwise it is built from `document` (which then holds just
   * that layer).
   */
  mechCheck: {
    payload: {
      mesh: MeshData | null;
      document: DesignDocument | null;
      meshes: { id: string; mesh: MeshData }[];
      layerId: string;
      candidates: MechCandidate[];
    };
    result: MechCheckResult;
  };
  /**
   * Sweep or loft from sketches: builds the body once to prove it can be
   * built, and returns the outlines the new layer will hold.
   */
  sketchSolid: {
    payload:
      | { kind: "sweep"; profile: SketchEntity[]; path: SketchEntity[] }
      /** `relative`: column-major matrix from sketch B's frame to sketch A's. */
      | { kind: "loft"; a: SketchEntity[]; b: SketchEntity[]; relative: number[] };
    result: SketchSolidResult;
  };
}

/** The geometry a new sweep or loft layer stores. */
export type SketchSolidData =
  | { type: "sweep"; profile: Pt[][]; pathStart: Pt; pathSegments: SweepSegment[] }
  | { type: "loft"; profileA: Pt[]; profileB: Pt[]; heightMm: number };

export type SketchSolidResult =
  | { ok: true; data: SketchSolidData; volumeMm3: number; lengthMm: number }
  | ({ ok: false } & MechRefusalInfo);

function refusalInfo(err: unknown, index: number): MechRefusalInfo {
  if (err instanceof MechRefusal) {
    return { whatHe: err.whatHe, whyHe: err.whyHe, fixes: err.fixes, code: err.code, index };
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
    whatHe: split > 0 ? messageHe.slice(0, split + 1) : "הפעולה לא בוצעה.",
    whyHe: split > 0 ? messageHe.slice(split + 2) : messageHe,
    fixes: Array.isArray(suggestions) ? suggestions.map((labelHe) => ({ labelHe: String(labelHe) })) : [],
    code: "error",
    index,
  };
}

/** Apply one candidate. CONSUMES `solid`; throws when it is refused. */
function applyCandidate(
  kernel: GeometryKernel,
  solid: Solid,
  candidate: MechCandidate,
  warningsHe: string[],
  notesHe: string[]
): Solid {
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
    return outcome.solid;
  }
  const definition = findModifierKind(candidate.kind);
  if (definition) {
    // Missing fields take the kind's defaults, as they do when a file is loaded.
    return definition.apply(kernel, solid, { ...definition.createDefault(), ...candidate }, warningsHe, {});
  }
  // Any other built-in modifier: through the stack, as the build applies it.
  const applied = applyModifiers(kernel, solid, [{ ...candidate, id: "check", enabled: true } as unknown as Modifier]);
  if (applied.errorsHe.length > 0) {
    applied.solid.dispose();
    throw new Error(applied.errorsHe[0].replace(/^[^:]*: /, ""));
  }
  warningsHe.push(...applied.warningsHe);
  return applied.solid;
}

/** Apply the candidates to a body, in order. CONSUMES `solid`. */
export async function checkMechCandidates(solid: Solid, candidates: MechCandidate[]): Promise<MechCheckResult> {
  const kernel = await getGeometryKernel();
  const volumeBefore = solid.volumeMm3();
  const sizeOf = (body: Solid): [number, number, number] => {
    const box = body.boundingBox();
    return [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
  };
  const sizeBefore = sizeOf(solid);
  const warningsHe: string[] = [];
  const notesHe: string[] = [];
  const applied: number[] = [];
  const skipped: MechRefusalInfo[] = [];
  let current = solid;
  for (let index = 0; index < candidates.length; index++) {
    // Every operation consumes its input: keep a copy to continue from.
    const fallback = current.duplicate();
    try {
      const next = applyCandidate(kernel, current, candidates[index], warningsHe, notesHe);
      if (next.status() !== "NoError" || next.isEmpty()) {
        next.dispose();
        throw new Error("התוצאה אינה גוף תקין.");
      }
      fallback.dispose();
      current = next;
      applied.push(index);
    } catch (err) {
      current.dispose();
      current = fallback;
      skipped.push(refusalInfo(err, index));
    }
  }
  if (applied.length === 0) {
    current.dispose();
    return { ok: false, ...(skipped[0] ?? refusalInfo(new Error("לא נבחרה פעולה."), 0)) };
  }
  const out: MechCheckResult = {
    ok: true,
    volumeBeforeMm3: volumeBefore,
    volumeAfterMm3: current.volumeMm3(),
    sizeBeforeMm: sizeBefore,
    sizeAfterMm: sizeOf(current),
    trianglesAfter: current.numTriangles(),
    warningsHe,
    notesHe,
    applied,
    skipped,
  };
  current.dispose();
  return out;
}

export const operationsJobHandlers: GeometryJobHandlers<OperationsGeometryJobMap> = {
  mechCheck: async ({ mesh, document, meshes, layerId, candidates }, ctx) => {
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
    if (!body) return { ok: false, ...refusalInfo(new Error("לשכבה שנבחרה אין גוף לעבוד עליו."), 0) };
    ctx.throwIfCancelled();
    const { solid, status } = kernel.fromMeshData(body);
    if (status !== "NoError" || solid.isEmpty()) {
      solid.dispose();
      return { ok: false, ...refusalInfo(new Error(`הרשת אינה תקינה (${status}). הפעילו ״תיקון רשת״ תחילה.`), 0) };
    }
    ctx.onProgress(0.4, "מחשב את ההצעה");
    const result = await checkMechCandidates(solid, candidates);
    ctx.onProgress(1, "הושלם");
    return result;
  },

  sketchSolid: async (payload, ctx) => {
    ctx.onProgress(0.1, "קורא את הסקיצות");
    const kernel = await getGeometryKernel();
    try {
      if (payload.kind === "sweep") {
        const profile = profileFromSketch(kernel, payload.profile, "הפרופיל") as Pt[][];
        const path = pathFromSketch(payload.path);
        ctx.throwIfCancelled();
        ctx.onProgress(0.4, "בונה את הגוף לאורך המסלול");
        const outcome = sweepSolid(kernel, profile, path);
        outcome.solid.dispose();
        ctx.onProgress(1, "הושלם");
        return {
          ok: true,
          data: { type: "sweep", profile, pathStart: path.start, pathSegments: path.segments },
          volumeMm3: outcome.volumeMm3,
          lengthMm: outcome.pathLengthMm,
        };
      }
      const profileA = singleOutline(kernel, payload.a, "הפרופיל הראשון");
      const second = secondProfileInFirstPlane(singleOutline(kernel, payload.b, "הפרופיל השני"), payload.relative);
      ctx.throwIfCancelled();
      ctx.onProgress(0.4, "בונה את המעבר");
      const outcome = loftSolid(kernel, profileA, second.outline, second.heightMm);
      outcome.solid.dispose();
      ctx.onProgress(1, "הושלם");
      return {
        ok: true,
        data: { type: "loft", profileA, profileB: second.outline, heightMm: second.heightMm },
        volumeMm3: outcome.volumeMm3,
        lengthMm: Math.abs(second.heightMm),
      };
    } catch (err) {
      return { ok: false, ...refusalInfo(err, 0) };
    }
  },
};
