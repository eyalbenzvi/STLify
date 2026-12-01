/**
 * Types and constants shared by the nesting module's panels
 * (components/mjf/nest/*) and NestModule.tsx.
 */

import { getMjfMachine } from "@/lib/mjf/profiles";
import type { MjfNestSettings } from "@/lib/nesting/settings";
import type { NestResult } from "@/lib/nesting/types";

export type StepId = "parts" | "settings" | "run" | "result" | "export";
export type Message = { tone: "error" | "warn" | "info"; text: string };
/** Which build software the export is for. */
export type ExportTarget = "buildManager" | "magics" | "all" | "custom";
/** How much of the list one run plans. */
export type PlanScope = "all" | "next";
export type Carriers = { instanced3mf: boolean; flat3mf: boolean; stlZip: boolean };

export const machine = getMjfMachine("hpJetFusion5620");
export const chamberLitres = (machine.buildVolumeMm.x * machine.buildVolumeMm.y * machine.buildVolumeMm.z) / 1e6;

export const TARGETS: { id: ExportTarget; labelHe: string; hintHe: string; carriers: Carriers }[] = [
  { id: "buildManager", labelHe: "HP SmartStream 3D Build Manager", hintHe: "קובץ 3MF אחד עם כל החלקים במקומם", carriers: { instanced3mf: true, flat3mf: false, stlZip: false } },
  { id: "magics", labelHe: "Materialise Magics", hintHe: "3MF עם מיקומים, ו-3MF נוסף עם כל חלק כתוב במקומו", carriers: { instanced3mf: true, flat3mf: true, stlZip: false } },
  { id: "all", labelHe: "לא בטוח, או בדיקה ראשונה", hintHe: "כל הפורמטים, כולל STL נפרד לכל עותק", carriers: { instanced3mf: true, flat3mf: true, stlZip: true } },
];

/** Default job name: date and material, e.g. "261130-PA12". */
export function defaultJobName(materialId: string): string {
  const d = new Date();
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(d.getFullYear() % 100)}${two(d.getMonth() + 1)}${two(d.getDate())}-${materialId.toUpperCase()}`;
}

/** What is remembered about the last run. */
export interface RunMeta {
  settings: MjfNestSettings;
  maxBuilds?: number;
  materialId: string;
}
export interface SavedRun {
  result: NestResult;
  /** True when this is a snapshot of a run that never finished. */
  interrupted: boolean;
  run: RunMeta | null;
  jobName?: string;
  exported?: number[];
}
