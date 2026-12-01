/**
 * Part-preparation jobs of the MJF worker: checks, repair, reshaping,
 * lightening, drain holes and the strength estimate.
 *
 * To add a job: declare its input/output in `PrepJobMap` and add a handler of
 * the same name to `prepHandlers`. Nothing else needs editing — ../jobs.ts
 * composes the groups. Long operations must call `ctx.checkpoint()`.
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import { getGeometryKernel } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { repairMesh, type RepairStageReport } from "@/lib/geometry/repair/diagnose";
import { previewRegions, runStrengthAnalysis, type RegionPreview, type StrengthResult, type StrengthScenario } from "@/lib/strength";
import { voxelizeMesh } from "@/lib/voxel/voxelize";
import { checkPart, type HoleRef, type PartReport } from "../checks";
import { cutWithConnectors, suggestCut, type CutResult, type CutSettings } from "../cutConnect";
import {
  LabelError,
  applyLabel,
  checkLabelPlacement,
  makeLabelPlacement,
  suggestLabelFaces,
  textAreaMm2,
  type LabelCheck,
  type LabelFaceCandidate,
  type LabelPlacement,
  type LabelStyle,
} from "../labels";
import {
  drillDrainHoles,
  lightenPart,
  manualDrainHole,
  planDrainHolesDetailed,
  solveShellForVolume,
  type DrainHole,
  type DrainOutcome,
  type DrainSide,
  type LightenOutcome,
  type LightenSettings,
  type WeightTargetResult,
} from "../lighten";
import { cleanMeshQuality, type CleanResult } from "../meshQuality";
import { separateBodies, splitToFitChamber, type PiecesResult } from "../partFixes";
import { getMjfMachine, getMjfMaterial, type MjfDesignRules } from "../profiles";
import { closeHoles, diagnoseForRepair, standardRepair, type RepairDiagnosis } from "../repairWizard";
import { thickenWalls, widenGaps, type ReshapeResult } from "../reshape";
import { shrinkWrap, type ShrinkWrapResult } from "../shrinkWrap";
import { textureFace, type TextureResult, type TextureSettings } from "../texture";
import { enlargeHoles, exactOverlapMm3, unionBodies, type RuleFixResult } from "../ruleFixes";
import { MjfJobCancelled, type MjfJobHandlers } from "./context";

export interface PrepJobMap {
  check: {
    input: { mesh: MeshData; machineId: string; materialId: string; rules: MjfDesignRules };
    output: PartReport;
  };
  repair: {
    /** `allowRebuild: false` keeps the customer's surface: no voxel rebuild. */
    input: { mesh: MeshData; allowRebuild?: boolean; fillHoles?: boolean };
    output: { succeeded: boolean; mesh: MeshData | null; messageHe: string; stages: RepairStageReport[] };
  };
  /** F-04: what is wrong with the mesh, in numbers. */
  diagnose: { input: { mesh: MeshData }; output: RepairDiagnosis };
  /**
   * F-04: one stage of the repair wizard. Neither stage rebuilds the
   * surface; the mesh reached is returned even when it is not yet sound.
   */
  repairStage: {
    input: { mesh: MeshData; stage: "standard" | "holes" };
    output: { mesh: MeshData; changed: boolean; notesHe: string[]; diagnosis: RepairDiagnosis };
  };
  /** F-03: a PROPOSAL for a new surface around the mesh. Never applied here. */
  shrinkWrap: { input: { mesh: MeshData; voxelMm: number }; output: ShrinkWrapResult };
  /** F-14: a pattern raised from or sunk into one flat face, as a proposal. */
  texturePreview: {
    input: { mesh: MeshData; face: { origin: [number, number, number]; normal: [number, number, number] }; settings: TextureSettings; minWallMm: number };
    output: TextureResult;
  };
  /** F-12: where to cut so both halves fit the chamber. */
  cutSuggest: { input: { mesh: MeshData; chamberMm: { x: number; y: number; z: number } }; output: ReturnType<typeof suggestCut> };
  /** F-12: the two halves with their connectors, as a proposal. */
  cutPreview: { input: { mesh: MeshData; settings: CutSettings }; output: CutResult };
  /** F-02: faces a label of this size could go on, best first. */
  labelFaces: { input: { mesh: MeshData; chars: number; style: LabelStyle; banned: string[] }; output: LabelFaceCandidate[] };
  /**
   * F-02: a label as real geometry, for the proposal. `text` is what is
   * written; for a per-copy field it is only a sample, and the caller keeps
   * the placement instead of the mesh.
   */
  labelPreview: {
    input: { mesh: MeshData; face: { origin: [number, number, number]; normal: [number, number, number]; right: [number, number, number] }; chars: number; style: LabelStyle; text: string; minWallMm: number };
    output: { refusedHe: string | null; check: LabelCheck | null; placement: LabelPlacement | null; mesh: MeshData | null; inkAreaMm2: number; volumeChangeMm3: number };
  };
  /** F-31: weld near-coincident vertices and flip flat triangles. */
  cleanMesh: { input: { mesh: MeshData; shortEdgeMm: number; sliverAspectRatio: number }; output: CleanResult };
  /** F-32: drill small holes out to the minimum diameter. */
  enlargeHoles: { input: { mesh: MeshData; holes: HoleRef[]; targetDiameterMm: number; minWallMm: number }; output: RuleFixResult };
  /** F-33: merge overlapping bodies. */
  unionBodies: { input: { mesh: MeshData }; output: RuleFixResult };
  lighten: { input: { mesh: MeshData; settings: LightenSettings }; output: LightenOutcome };
  /** Where holes WOULD go, without changing the part. */
  reshape: {
    input: { mesh: MeshData; kind: "thicken" | "widenGap"; targetMm: number };
    output: ReshapeResult;
  };
  pieces: {
    input: { mesh: MeshData; kind: "chamber" | "bodies"; chamberMm?: { x: number; y: number; z: number } };
    output: PiecesResult;
  };
  drainPlan: {
    input: { mesh: MeshData; sides: DrainSide[]; diameterMm: number; passageMm: number };
    output: { holes: DrainHole[]; notesHe: string[] };
  };
  drain: {
    input: {
      mesh: MeshData;
      /** Planned holes, drilled exactly as given. */
      holes: DrainHole[];
      /** Clicked spots, each with the surface normal there and its diameter. */
      manual: { point: Vec3; normal: Vec3; diameterMm: number }[];
    };
    output: DrainOutcome;
  };
  weightTarget: {
    input: { mesh: MeshData; targetVolumeMm3: number; minShellMm: number };
    output: WeightTargetResult;
  };
  strength: {
    input: {
      mesh: MeshData;
      materialId: string;
      scenario: StrengthScenario;
      maxElements: number;
      requiredSafetyFactor: number;
    };
    output: StrengthResult;
  };
  /** Which faces a scenario would hold and load, without solving. */
  regions: {
    input: { mesh: MeshData; scenario: StrengthScenario; maxElements: number };
    output: RegionPreview;
  };
}

export const prepHandlers: MjfJobHandlers<PrepJobMap> = {
  async check(input, ctx) {
    // The kernel gives the exact overlap of two bodies; without it the
    // check still runs and counts the overlap on voxels.
    const kernel = await getGeometryKernel().catch(() => null);
    return checkPart(input.mesh, getMjfMachine(input.machineId), getMjfMaterial(input.materialId), input.rules, {
      onProgress: ctx.onProgress,
      exactOverlap: kernel ? (a, b) => exactOverlapMm3(kernel, a, b) : undefined,
    });
  },

  async diagnose(input, ctx) {
    ctx.onProgress(0.2, "מאבחן את הרשת");
    return diagnoseForRepair(input.mesh, await getGeometryKernel().catch(() => null));
  },

  async repairStage(input, ctx) {
    ctx.onProgress(0.2, input.stage === "standard" ? "מתקן את הרשת" : "סוגר חורים");
    const result = input.stage === "standard" ? standardRepair(input.mesh) : closeHoles(input.mesh);
    await ctx.checkpoint();
    ctx.onProgress(0.7, "מאבחן את התוצאה");
    const diagnosis = diagnoseForRepair(result.mesh, await getGeometryKernel().catch(() => null));
    return { mesh: result.mesh, changed: result.changed, notesHe: result.notesHe, diagnosis };
  },

  async shrinkWrap(input, ctx) {
    ctx.onProgress(0.02, "טוען את ליבת הגאומטריה");
    const kernel = await getGeometryKernel();
    return shrinkWrap(kernel, input.mesh, {
      voxelMm: input.voxelMm,
      onProgress: ctx.onProgress,
      checkpoint: async () => {
        await ctx.checkpoint();
        if (ctx.isCancelled()) throw new MjfJobCancelled();
      },
    });
  },

  async texturePreview(input, ctx) {
    ctx.onProgress(0.3, "בונה את הדוגמה");
    return textureFace(input.mesh, new MeshBvh(input.mesh), input.face, input.settings, input.minWallMm);
  },

  async cutSuggest(input, ctx) {
    ctx.onProgress(0.3, "מחפש מקום לחיתוך");
    return suggestCut(input.mesh, input.chamberMm);
  },

  async cutPreview(input, ctx) {
    ctx.onProgress(0.1, "טוען את ליבת הגאומטריה");
    const kernel = await getGeometryKernel();
    ctx.onProgress(0.4, "חותך ובונה חיבורים");
    return cutWithConnectors(kernel, input.mesh, input.settings);
  },

  async labelFaces(input, ctx) {
    ctx.onProgress(0.3, "מחפש פאות מתאימות");
    return suggestLabelFaces(input.mesh, new MeshBvh(input.mesh), input.chars, input.style, input.banned);
  },

  async labelPreview(input, ctx) {
    ctx.onProgress(0.2, "בונה את התווית");
    const kernel = await getGeometryKernel();
    const none = (refusedHe: string, check: LabelCheck | null = null) => ({ refusedHe, check, placement: null, mesh: null, inkAreaMm2: 0, volumeChangeMm3: 0 });
    const check = checkLabelPlacement(new MeshBvh(input.mesh), { ...input.face, chars: input.chars, style: input.style }, input.minWallMm);
    if (check.refusedHe) return none(check.refusedHe, check);
    try {
      const placement = makeLabelPlacement(kernel, input.face, input.chars, input.style);
      const mesh = applyLabel(input.mesh, placement, input.text);
      // The label must leave the part as sound as it found it.
      const before = diagnoseForRepair(input.mesh, kernel), after = diagnoseForRepair(mesh, kernel);
      if (before.sound && !after.sound) return none("התווית יוצרת רשת פגומה בפאה הזאת (מתאר הפאה מורכב מדי). בחרו פאה אחרת.", check);
      // A part that was not sound to begin with (it cuts through itself)
      // must still not come out open or non-manifold because of the label.
      if (after.openEdges > before.openEdges || after.nonManifoldEdges > before.nonManifoldEdges || after.flippedEdges > before.flippedEdges) {
        return none("התווית פותחת את הרשת בפאה הזאת: הרשת של החלק פגומה (חותכת את עצמה), ואי אפשר לחרוט בה בבטחה. תקנו את הרשת באשף התיקון, או בחרו פאה אחרת.", check);
      }
      const ink = textAreaMm2(placement, input.text);
      return { refusedHe: null, check, placement, mesh, inkAreaMm2: ink, volumeChangeMm3: (input.style.mode === "deboss" ? -1 : 1) * ink * input.style.depthMm };
    } catch (err) {
      if (err instanceof LabelError) return none(err.message, check);
      throw err;
    }
  },

  async cleanMesh(input, ctx) {
    ctx.onProgress(0.3, "מנקה את הרשת");
    return cleanMeshQuality(input.mesh, input.shortEdgeMm, input.sliverAspectRatio);
  },

  async enlargeHoles(input, ctx) {
    ctx.onProgress(0.1, "טוען את ליבת הגאומטריה");
    const kernel = await getGeometryKernel();
    ctx.onProgress(0.4, "מגדיל חורים");
    return enlargeHoles(kernel, input.mesh, input.holes, input.targetDiameterMm, input.minWallMm);
  },

  async unionBodies(input, ctx) {
    ctx.onProgress(0.1, "טוען את ליבת הגאומטריה");
    const kernel = await getGeometryKernel();
    ctx.onProgress(0.4, "מאחד גופים");
    return unionBodies(kernel, input.mesh);
  },

  async repair(input, ctx) {
    ctx.onProgress(0.1, "מתקן את הרשת");
    const report = await repairMesh(input.mesh, {
      allowVoxelRemesh: input.allowRebuild !== false,
      fillHoles: input.fillHoles !== false,
    });
    return { succeeded: report.succeeded, mesh: report.mesh, messageHe: report.messageHe, stages: report.stages };
  },

  async reshape(input, ctx) {
    ctx.onProgress(0.2, input.kind === "thicken" ? "מעבה דפנות דקות" : "מרחיב מרווחים צרים");
    return input.kind === "thicken" ? thickenWalls(input.mesh, input.targetMm) : widenGaps(input.mesh, input.targetMm);
  },

  async pieces(input, ctx) {
    ctx.onProgress(0.1, "טוען את ליבת הגאומטריה");
    const kernel = await getGeometryKernel();
    ctx.onProgress(0.4, input.kind === "chamber" ? "חותך את החלק" : "מפריד את הגופים");
    return input.kind === "chamber" && input.chamberMm
      ? splitToFitChamber(kernel, input.mesh, input.chamberMm)
      : separateBodies(kernel, input.mesh);
  },

  async lighten(input, ctx) {
    ctx.onProgress(0.1, "טוען את ליבת הגאומטריה");
    const kernel = await getGeometryKernel();
    ctx.onProgress(0.3, input.settings.lattice ? "בונה שריג פנימי" : "מרוקן את החלק");
    return lightenPart(kernel, input.mesh, input.settings);
  },

  async drainPlan(input, ctx) {
    ctx.onProgress(0.2, "מאתר חללים סגורים");
    const plan = planAuto(input.mesh, input.sides, input.diameterMm, input.passageMm);
    return { holes: plan.holes, notesHe: plan.notesHe };
  },

  async drain(input, ctx) {
    ctx.onProgress(0.1, "מכין את הקידוח");
    const kernel = await getGeometryKernel();
    const holes = [...input.holes];
    if (input.manual.length > 0) {
      const bvh = new MeshBvh(input.mesh);
      for (const m of input.manual) holes.push(manualDrainHole(bvh, m.point, m.normal, m.diameterMm));
    }
    if (holes.length === 0) {
      return { mesh: input.mesh, holes: [], remainingTrappedMm3: 0, warningsHe: ["אין חורים לקדוח."] };
    }
    ctx.onProgress(0.5, "קודח חורי ניקוז");
    const size = meshSize(input.mesh);
    return drillDrainHoles(kernel, input.mesh, holes, Math.max(0.4, Math.cbrt((size.x * size.y * size.z) / 1_500_000)));
  },

  async weightTarget(input, ctx) {
    ctx.onProgress(0.2, "מחפש עובי דופן מתאים");
    return solveShellForVolume(input.mesh, input.targetVolumeMm3, input.minShellMm);
  },

  async strength(input, ctx) {
    return runStrengthAnalysis(input.mesh, getMjfMaterial(input.materialId), input.scenario, {
      maxElements: input.maxElements,
      requiredSafetyFactor: input.requiredSafetyFactor,
      onProgress: (f: number) => ctx.onProgress(0.1 + f * 0.9, "פותר את מודל החוזק"),
      shouldCancel: ctx.isCancelled,
    });
  },

  async regions(input, ctx) {
    ctx.onProgress(0.3, "מאתר את אזורי הקיבוע והעומס");
    return previewRegions(input.mesh, input.scenario, { maxElements: input.maxElements });
  },
};

type Vec3 = { x: number; y: number; z: number };

/** Automatic holes for a mesh: sealed cavities first, narrow-necked ones if none. */
function planAuto(mesh: MeshData, sides: DrainSide[], diameterMm: number, passageMm: number): { holes: DrainHole[]; notesHe: string[]; voxelMm: number } {
  const size = meshSize(mesh);
  const voxelMm = Math.max(0.4, Math.cbrt((size.x * size.y * size.z) / 1_500_000));
  if (sides.length === 0) return { holes: [], notesHe: [], voxelMm };
  const { grid } = voxelizeMesh(mesh, voxelMm, { padVoxels: 2 });
  let plan = planDrainHolesDetailed(grid, sides, diameterMm, 0);
  if (plan.holes.length === 0 && plan.notesHe.length === 0 && passageMm > 0) plan = planDrainHolesDetailed(grid, sides, diameterMm, passageMm);
  return { ...plan, voxelMm };
}

function meshSize(mesh: MeshData): { x: number; y: number; z: number } {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = mesh.positions[i + a];
      if (v < lo[a]) lo[a] = v;
      if (v > hi[a]) hi[a] = v;
    }
  }
  return { x: Math.max(1, hi[0] - lo[0]), y: Math.max(1, hi[1] - lo[1]), z: Math.max(1, hi[2] - lo[2]) };
}
