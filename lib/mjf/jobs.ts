/**
 * The MJF modules' heavy operations, addressable by name so they can run in
 * a Web Worker (or in-process, where there is none — tests, SSR).
 *
 * Kept separate from the editor's job registry (lib/geometry/jobs): the MJF
 * modules are their own surface with their own lifecycle, and a long nesting
 * run must not queue behind — or block — an editor rebuild.
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import { getGeometryKernel } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { repairMesh, type RepairStageReport } from "@/lib/geometry/repair/diagnose";
import { nestWithCages } from "@/lib/nesting/cages";
import { editBuild, nestBuilds, type BuildEdit } from "@/lib/nesting/engine";
import { separateBodies, splitToFitChamber, type PiecesResult } from "./partFixes";
import { thickenWalls, widenGaps, type ReshapeResult } from "./reshape";
import type { BuildResult, NestPart, NestResult } from "@/lib/nesting/types";
import { previewRegions, runStrengthAnalysis, type RegionPreview, type StrengthResult, type StrengthScenario } from "@/lib/strength";
import { voxelizeMesh } from "@/lib/voxel/voxelize";
import { checkPart, type PartReport } from "./checks";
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
} from "./lighten";
import {
  getMjfMachine,
  getMjfMaterial,
  type MjfDesignRules,
  type MjfMachineProfile,
  type MjfNestSettings,
} from "./profiles";

export interface MjfJobMap {
  check: {
    input: { mesh: MeshData; machineId: string; materialId: string; rules: MjfDesignRules };
    output: PartReport;
  };
  repair: {
    input: { mesh: MeshData };
    output: { succeeded: boolean; mesh: MeshData | null; messageHe: string; stages: RepairStageReport[] };
  };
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
  nestEdit: {
    input: {
      parts: NestPart[];
      machine: MjfMachineProfile;
      settings: MjfNestSettings;
      build: BuildResult;
      edit: { mode: "remove"; remove: { partId: string; instance: number }[] } | { mode: "rearrange" };
    };
    output: BuildEdit;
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
  nest: {
    input: {
      parts: NestPart[];
      machine: MjfMachineProfile;
      settings: MjfNestSettings;
      /** Plan at most this many builds (1 = only the next one). */
      maxBuilds?: number;
    };
    output: NestResult & { notesHe: string[] };
  };
}

export type MjfJobName = keyof MjfJobMap;

export class MjfJobCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "MjfJobCancelled";
  }
}

export interface MjfJobContext {
  onProgress: (fraction: number, labelHe: string) => void;
  /** Intermediate result (nesting snapshots). */
  onPartial: (value: unknown) => void;
  /** Hard cancel: abandon the job. */
  isCancelled: () => boolean;
  /** Soft stop: finish with the best result so far. */
  isStopRequested: () => boolean;
  /** Yield so the worker can receive cancel/stop messages. */
  checkpoint: () => Promise<void>;
}

type Handler<N extends MjfJobName> = (
  input: MjfJobMap[N]["input"],
  ctx: MjfJobContext
) => Promise<MjfJobMap[N]["output"]>;

const handlers: { [N in MjfJobName]: Handler<N> } = {
  async check(input, ctx) {
    return checkPart(input.mesh, getMjfMachine(input.machineId), getMjfMaterial(input.materialId), input.rules, {
      onProgress: ctx.onProgress,
    });
  },

  async repair(input, ctx) {
    ctx.onProgress(0.1, "מתקן את הרשת");
    const report = await repairMesh(input.mesh);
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

  async nestEdit(input, ctx) {
    ctx.onProgress(0.1, "מעדכן את העוגה");
    return editBuild(input.parts, input.machine, input.settings, input.build, input.edit, {
      onProgress: ctx.onProgress,
      shouldStop: () => ctx.isCancelled(),
    });
  },

  async nest(input, ctx) {
    const hooks = {
      onProgress: ctx.onProgress,
      onSnapshot: (r: NestResult) => ctx.onPartial(r),
      shouldStop: () => ctx.isStopRequested() || ctx.isCancelled(),
      checkpoint: ctx.checkpoint,
    };
    const options = input.maxBuilds ? { maxBuilds: input.maxBuilds } : {};
    if (!input.settings.useCages) {
      return { ...(await nestBuilds(input.parts, input.machine, input.settings, hooks, options)), notesHe: [] };
    }
    return nestWithCages(await getGeometryKernel(), input.parts, input.machine, input.settings, hooks, options);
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

export async function executeMjfJob<N extends MjfJobName>(
  name: N,
  input: MjfJobMap[N]["input"],
  ctx: MjfJobContext
): Promise<MjfJobMap[N]["output"]> {
  const result = await handlers[name](input, ctx);
  if (ctx.isCancelled()) throw new MjfJobCancelled();
  return result;
}
