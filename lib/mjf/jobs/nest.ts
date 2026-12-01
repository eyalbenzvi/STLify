/**
 * Nesting jobs of the MJF worker: planning builds and editing one.
 *
 * To add a job: declare its input/output in `NestJobMap` and add a handler of
 * the same name to `nestHandlers`. Nothing else needs editing — ../jobs.ts
 * composes the groups. Long operations must call `ctx.checkpoint()`.
 */

import { getGeometryKernel } from "@/lib/geometry/kernel";
import { nestComposite } from "@/lib/nesting/kits";
import {
  checkPlacement,
  editBuild,
  editMask,
  editSessionData,
  nestBuilds,
  type BuildEdit,
  type BuildEditRequest,
  type EditSessionData,
  type PlacementCheck,
} from "@/lib/nesting/engine";
import type { PartMask } from "@/lib/nesting/partMask";
import type { MjfNestSettings } from "@/lib/nesting/settings";
import type { BuildResult, NestPart, NestResult, Placement } from "@/lib/nesting/types";
import type { MjfMachineProfile } from "../profiles";
import type { MjfJobHandlers } from "./context";

export interface NestJobMap {
  nestEdit: {
    input: {
      parts: NestPart[];
      machine: MjfMachineProfile;
      settings: MjfNestSettings;
      build: BuildResult;
      edit: BuildEditRequest;
    };
    output: BuildEdit;
  };
  /** Lattice positions and collision masks of a build, for the manual editor. */
  nestEditSession: {
    input: { parts: NestPart[]; machine: MjfMachineProfile; settings: MjfNestSettings; build: BuildResult };
    output: EditSessionData;
  };
  /** The collision mask of one part turned to `rotation`. */
  nestEditMask: {
    input: { part: NestPart; machine: MjfMachineProfile; settings: MjfNestSettings; rotation: number[] };
    output: PartMask;
  };
  /** Exact check of one moved part against the rest of its build. */
  nestEditCheck: {
    input: {
      parts: NestPart[];
      machine: MjfMachineProfile;
      settings: MjfNestSettings;
      placements: Placement[];
      moved: { partId: string; instance: number };
    };
    output: PlacementCheck;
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

export const nestHandlers: MjfJobHandlers<NestJobMap> = {
  async nestEdit(input, ctx) {
    ctx.onProgress(0.1, "מעדכן את העוגה");
    return editBuild(input.parts, input.machine, input.settings, input.build, input.edit, {
      onProgress: ctx.onProgress,
      shouldStop: () => ctx.isCancelled(),
      checkpoint: ctx.checkpoint,
    });
  },

  async nestEditSession(input, ctx) {
    ctx.onProgress(0.2, "מכין את העוגה לעריכה");
    await ctx.checkpoint();
    return editSessionData(input.parts, input.machine, input.settings, input.build);
  },

  async nestEditMask(input) {
    return editMask(input.part, input.machine, input.settings, input.rotation);
  },

  async nestEditCheck(input) {
    return checkPlacement(input.parts, input.machine, input.settings, input.placements, input.moved);
  },

  async nest(input, ctx) {
    const hooks = {
      onProgress: ctx.onProgress,
      onSnapshot: (r: NestResult) => ctx.onPartial(r),
      shouldStop: () => ctx.isStopRequested() || ctx.isCancelled(),
      checkpoint: ctx.checkpoint,
    };
    const options = input.maxBuilds ? { maxBuilds: input.maxBuilds } : {};
    const hasKits = input.parts.some((p) => p.kitId && p.quantity > 0);
    if (!input.settings.useCages && !hasKits) {
      return { ...(await nestBuilds(input.parts, input.machine, input.settings, hooks, options)), notesHe: [] };
    }
    const kernel = input.settings.useCages ? await getGeometryKernel() : null;
    return nestComposite(kernel, input.parts, input.machine, input.settings, hooks, options);
  },
};
