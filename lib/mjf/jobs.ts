/**
 * The MJF modules' heavy operations, addressable by name so they can run in
 * a Web Worker (or in-process, where there is none — tests, SSR).
 *
 * Kept separate from the editor's job registry (lib/geometry/jobs): the MJF
 * modules are their own surface with their own lifecycle, and a long nesting
 * run must not queue behind — or block — an editor rebuild.
 */

import { getGeometryKernel } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { repairMesh, type RepairStageReport } from "@/lib/geometry/repair/diagnose";
import { nestWithCages } from "@/lib/nesting/cages";
import { nestBuilds } from "@/lib/nesting/engine";
import type { NestPart, NestResult } from "@/lib/nesting/types";
import { runStrengthAnalysis, type StrengthResult, type StrengthScenario } from "@/lib/strength";
import { voxelizeMesh } from "@/lib/voxel/voxelize";
import { checkPart, type PartReport } from "./checks";
import {
  drillDrainHoles,
  lightenPart,
  planDrainHoles,
  solveShellForVolume,
  type DrainOutcome,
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
  drain: {
    input: { mesh: MeshData; holesPerCavity: number; diameterMm: number };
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
  nest: {
    input: { parts: NestPart[]; machine: MjfMachineProfile; settings: MjfNestSettings };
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

  async lighten(input, ctx) {
    ctx.onProgress(0.1, "טוען את ליבת הגאומטריה");
    const kernel = await getGeometryKernel();
    ctx.onProgress(0.3, input.settings.lattice ? "בונה שריג פנימי" : "מרוקן את החלק");
    return lightenPart(kernel, input.mesh, input.settings);
  },

  async drain(input, ctx) {
    ctx.onProgress(0.1, "מאתר חללים סגורים");
    const kernel = await getGeometryKernel();
    const size = meshSize(input.mesh);
    const voxelMm = Math.max(0.4, Math.cbrt((size.x * size.y * size.z) / 1_500_000));
    const { grid } = voxelizeMesh(input.mesh, voxelMm, { padVoxels: 2 });
    const holes = planDrainHoles(grid, input.holesPerCavity, input.diameterMm);
    if (holes.length === 0) {
      return { mesh: input.mesh, holes: [], remainingTrappedMm3: 0, warningsHe: ["לא נמצאו חללים סגורים, ולכן לא נקדחו חורים."] };
    }
    ctx.onProgress(0.5, "קודח חורי ניקוז");
    return drillDrainHoles(kernel, input.mesh, holes, voxelMm);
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

  async nest(input, ctx) {
    const hooks = {
      onProgress: ctx.onProgress,
      onSnapshot: (r: NestResult) => ctx.onPartial(r),
      shouldStop: () => ctx.isStopRequested() || ctx.isCancelled(),
      checkpoint: ctx.checkpoint,
    };
    if (!input.settings.useCages) {
      return { ...(await nestBuilds(input.parts, input.machine, input.settings, hooks)), notesHe: [] };
    }
    return nestWithCages(await getGeometryKernel(), input.parts, input.machine, input.settings, hooks);
  },
};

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
