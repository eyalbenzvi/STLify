/**
 * Configurations (F-28): named sets of parameter values — three sizes of
 * one bracket — and sending all of them to the nesting list.
 *
 * Pure document logic here; the panel is
 * components/editor/sketch/ConfigurationsPanel.tsx.
 */

import { newId, type DesignConfiguration, type DesignDocument } from "@/types/design";
import { resolveParameters } from "@/lib/geometry/expression";
import type { MeshData } from "@/lib/geometry/meshData";
import type { PoolPart } from "@/components/mjf/nestPool";
import { resolveDocumentSketches } from "./dimensionEdit";
import { TIMELINE_FAILED_CODE } from "./timeline";

/** The current resolved value of every parameter. */
export function currentValues(document: DesignDocument): Record<string, number> {
  const resolved = resolveParameters(document.parameters ?? []).values;
  const out: Record<string, number> = {};
  for (const parameter of document.parameters ?? []) out[parameter.name] = resolved.get(parameter.name) ?? parameter.value;
  return out;
}

/** A new configuration holding the values the document has right now. */
export function addConfiguration(document: DesignDocument, name: string): DesignDocument {
  const configuration: DesignConfiguration = { id: newId("config"), name: name.trim() || "תצורה", values: currentValues(document) };
  return {
    ...document,
    configurations: [...(document.configurations ?? []), configuration],
    activeConfigurationId: configuration.id,
  };
}

export interface ApplyConfigurationResult {
  document: DesignDocument;
  /** Sketch dimensions that could not be solved with these values. */
  failuresHe: string[];
}

/**
 * Write a configuration's values into the parameters and re-solve the
 * sketches that depend on them. A parameter the configuration sets becomes a
 * plain value (its own expression, if any, is replaced).
 */
export function applyConfiguration(document: DesignDocument, configurationId: string): ApplyConfigurationResult {
  const configuration = document.configurations?.find((c) => c.id === configurationId);
  if (!configuration) return { document, failuresHe: [] };
  const parameters = (document.parameters ?? []).map((parameter) =>
    Object.prototype.hasOwnProperty.call(configuration.values, parameter.name)
      ? { ...parameter, value: configuration.values[parameter.name], expression: "" }
      : parameter
  );
  const resolved = resolveDocumentSketches({ ...document, parameters, activeConfigurationId: configurationId });
  return { document: resolved.document, failuresHe: resolved.failuresHe };
}

/** One mesh out of several (indices offset; nothing is welded). */
export function concatMeshes(meshes: readonly MeshData[]): MeshData {
  const positions = new Float32Array(meshes.reduce((sum, m) => sum + m.positions.length, 0));
  const indices = new Uint32Array(meshes.reduce((sum, m) => sum + m.indices.length, 0));
  let p = 0;
  let i = 0;
  for (const mesh of meshes) {
    positions.set(mesh.positions, p);
    const offset = p / 3;
    for (let k = 0; k < mesh.indices.length; k++) indices[i + k] = mesh.indices[k] + offset;
    p += mesh.positions.length;
    i += mesh.indices.length;
  }
  return { positions, indices };
}

/** File-name-safe form of a configuration name. */
function slug(name: string): string {
  return name.trim().replace(/[\\/:*?"<>|\s]+/g, "-") || "config";
}

export interface ConfigurationBuild {
  status: "ok" | "error" | "empty";
  parts: { worldMesh: MeshData }[];
  issues: { code: string; titleHe: string; detailHe: string }[];
}

export interface ConfigurationExport {
  rows: PoolPart[];
  /** Names of the rows written, in order. */
  sent: string[];
  /** Hebrew reason per configuration that was NOT sent. */
  skippedHe: string[];
}

/**
 * Build every configuration and turn each into one nesting-list row. A
 * configuration that does not build cleanly is left out and reported — a
 * half-built part must not reach a production list.
 */
export async function exportConfigurations(
  document: DesignDocument,
  baseName: string,
  build: (document: DesignDocument) => Promise<ConfigurationBuild>,
  onProgress?: (index: number, total: number) => void
): Promise<ConfigurationExport> {
  const configurations = document.configurations ?? [];
  const out: ConfigurationExport = { rows: [], sent: [], skippedHe: [] };
  for (let index = 0; index < configurations.length; index++) {
    const configuration = configurations[index];
    onProgress?.(index + 1, configurations.length);
    const applied = applyConfiguration(document, configuration.id);
    if (applied.failuresHe.length > 0) {
      out.skippedHe.push(`'${configuration.name}' לא נבנתה: ${applied.failuresHe[0]}`);
      continue;
    }
    const result = await build(applied.document);
    const failure = result.issues.find((issue) => issue.code === TIMELINE_FAILED_CODE);
    if (failure || result.status !== "ok" || result.parts.length === 0) {
      const reason = failure
        ? `${failure.titleHe}: ${failure.detailHe}`
        : result.parts.length === 0
          ? "אין בה גוף."
          : (result.issues[0]?.titleHe ?? "הבנייה נכשלה.");
      out.skippedHe.push(`'${configuration.name}' לא נבנתה: ${reason}`);
      continue;
    }
    const name = `${slug(baseName)}-${slug(configuration.name)}.stl`;
    out.rows.push({
      id: `p${Date.now().toString(36)}${index.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`,
      name,
      rawMesh: concatMeshes(result.parts.map((part) => part.worldMesh)),
      unit: "mm",
      unitGuessed: false,
      quantity: 1,
      mandatory: false,
      priority: 3,
      orientation: "free",
      sameOrientation: false,
      orderRef: "",
      check: "pending",
    });
    out.sent.push(name);
  }
  return out;
}
