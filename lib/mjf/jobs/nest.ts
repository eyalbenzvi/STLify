/**
 * Nesting jobs of the MJF worker: planning builds and editing one.
 *
 * To add a job: declare its input/output in `NestJobMap` and add a handler of
 * the same name to `nestHandlers`. Nothing else needs editing — ../jobs.ts
 * composes the groups. Long operations must call `ctx.checkpoint()`.
 */

import { getGeometryKernel } from "@/lib/geometry/kernel";
import { nestWithCages } from "@/lib/nesting/cages";
import { editBuild, nestBuilds, type BuildEdit } from "@/lib/nesting/engine";
import type { MjfNestSettings } from "@/lib/nesting/settings";
import type { BuildResult, NestPart, NestResult } from "@/lib/nesting/types";
import type { MjfMachineProfile } from "../profiles";
import type { MjfJobHandlers } from "./context";

export interface NestJobMap {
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
