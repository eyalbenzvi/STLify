/**
 * Build export: everything the operator needs to load a nested build into
 * the printer's software (docs/MJF-PLAN.md §5.7).
 *
 * Whether HP SmartStream 3D Build Manager and Materialise Magics keep the
 * positions of an imported 3MF could not be verified — there is no access
 * to either. So three independent carriers of the same placement are always
 * produced together:
 *
 *  1. 3MF with one mesh per unique part and a placed build item per copy —
 *     small, and the native format on the HP side.
 *  2. 3MF with every copy written out at its final coordinates, for
 *     software that ignores build transforms.
 *  3. A ZIP of already-positioned STL files plus a CSV of every transform,
 *     which works anywhere and allows a manual rebuild.
 *
 * (1) and (2) are read back by this app's own 3MF importer in the tests, so
 * at least the files are self-consistent with the specification.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataToBinaryStl } from "@/lib/export/stlData";
import { createZip, type ZipEntry } from "@/lib/export/zip";
import type { BuildResult, NestPart, Placement } from "./types";

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`;

const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/\.?0+$/, "");
}

/** Apply a placement to a part's mesh: final build coordinates. */
export function placeMesh(mesh: MeshData, placement: Placement): MeshData {
  const m = placement.rotation;
  const t = placement.translationMm;
  const src = mesh.positions;
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    out[i] = m[0] * x + m[1] * y + m[2] * z + t[0];
    out[i + 1] = m[3] * x + m[4] * y + m[5] * z + t[1];
    out[i + 2] = m[6] * x + m[7] * y + m[8] * z + t[2];
  }
  return { positions: out, indices: mesh.indices };
}

/**
 * A placement as the 3MF 12-number transform. 3MF multiplies ROW vectors
 * (p' = p · M), so the 3×3 block is the transpose of our column-vector
 * rotation, followed by the translation.
 */
export function placementToThreeMfTransform(p: Placement): string {
  const m = p.rotation;
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8], ...p.translationMm].map(fmt).join(" ");
}

function meshXml(mesh: MeshData, chunks: string[]): void {
  chunks.push("   <mesh>", "    <vertices>");
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    chunks.push(`     <vertex x="${fmt(p[i])}" y="${fmt(p[i + 1])}" z="${fmt(p[i + 2])}"/>`);
  }
  chunks.push("    </vertices>", "    <triangles>");
  const t = mesh.indices;
  for (let i = 0; i < t.length; i += 3) {
    chunks.push(`     <triangle v1="${t[i]}" v2="${t[i + 1]}" v3="${t[i + 2]}"/>`);
  }
  chunks.push("    </triangles>", "   </mesh>");
}

export interface ExportNames {
  /** Stable label of a placed copy, e.g. "bracket #3". */
  label: (p: Placement) => string;
}

function defaultLabel(parts: Map<string, NestPart>): (p: Placement) => string {
  return (p) => `${parts.get(p.partId)?.name ?? p.partId} #${p.instance + 1}`;
}

/**
 * Changes the mesh of ONE placed copy as it is written out, e.g. to engrave
 * a serial number. Receives the mesh already at its final build coordinates
 * and returns the mesh to write (it must not mutate its argument).
 *
 * Only the carriers that write each copy separately can honour it: the flat
 * 3MF and the STL files. The instanced 3MF shares one mesh between all
 * copies of a part and is written unchanged.
 */
export type PerInstanceMesh = (part: NestPart, placement: Placement, mesh: MeshData) => MeshData;

/** A positioned copy, after the optional per-copy hook. */
function positionedCopy(part: NestPart, placement: Placement, perInstanceMesh: PerInstanceMesh | undefined): MeshData {
  const placed = placeMesh(part.mesh, placement);
  return perInstanceMesh ? perInstanceMesh(part, placement, placed) : placed;
}

/** Model XML of a build. `instanced` shares one mesh between copies. */
export function buildNestModelXml(
  build: BuildResult,
  parts: NestPart[],
  instanced: boolean,
  title: string,
  hooks: { perInstanceMesh?: PerInstanceMesh } = {}
): string {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const label = defaultLabel(byId);
  const chunks: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<model unit="millimeter" xml:lang="und" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    ` <metadata name="Title">${xmlEscape(title)}</metadata>`,
    ' <metadata name="Application">PrintCraft STL Studio</metadata>',
    " <resources>",
  ];
  const items: string[] = [];
  if (instanced) {
    const used = [...new Set(build.placements.map((p) => p.partId))].sort();
    const objectId = new Map(used.map((id, i) => [id, i + 1]));
    for (const id of used) {
      const part = byId.get(id);
      if (!part) continue;
      chunks.push(`  <object id="${objectId.get(id)}" type="model" name="${xmlEscape(part.name)}">`);
      meshXml(part.mesh, chunks);
      chunks.push("  </object>");
    }
    for (const p of build.placements) {
      items.push(`  <item objectid="${objectId.get(p.partId)}" transform="${placementToThreeMfTransform(p)}"/>`);
    }
  } else {
    build.placements.forEach((p, i) => {
      const part = byId.get(p.partId);
      if (!part) return;
      chunks.push(`  <object id="${i + 1}" type="model" name="${xmlEscape(label(p))}">`);
      meshXml(positionedCopy(part, p, hooks.perInstanceMesh), chunks);
      chunks.push("  </object>");
      items.push(`  <item objectid="${i + 1}"/>`);
    });
  }
  chunks.push(" </resources>", " <build>", ...items, " </build>", "</model>");
  return chunks.join("\n");
}

/** Binary STL bytes of a mesh. */
async function stlBytes(mesh: MeshData): Promise<Uint8Array> {
  return new Uint8Array(await meshDataToBinaryStl(mesh).arrayBuffer());
}

/** One row per placed copy: enough to rebuild the build by hand. */
export function placementsCsv(build: BuildResult, parts: NestPart[]): string {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const header = [
    "build", "index", "part", "copy", "order_ref",
    "min_x_mm", "min_y_mm", "min_z_mm", "size_x_mm", "size_y_mm", "size_z_mm",
    "t_x_mm", "t_y_mm", "t_z_mm",
    "r00", "r01", "r02", "r10", "r11", "r12", "r20", "r21", "r22",
  ];
  const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;
  const rows = build.placements.map((p, i) => {
    const part = byId.get(p.partId);
    const b = p.boundsMm;
    return [
      build.index + 1, i + 1, quote(part?.name ?? p.partId), p.instance + 1, quote(part?.orderRef ?? ""),
      ...b.min.map(fmt), ...b.max.map((v, a) => fmt(v - b.min[a])),
      ...p.translationMm.map(fmt), ...p.rotation,
    ].join(",");
  });
  // BOM so Excel opens Hebrew part names correctly.
  return "﻿" + [header.join(","), ...rows].join("\r\n") + "\r\n";
}

function safeName(name: string): string {
  return name.replace(/\.(stl|step|stp|3mf|obj)$/i, "").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 60) || "part";
}

export interface BuildPackageOptions {
  title: string;
  /** File-name stem for everything in the package, e.g. "261130-PA12-01". */
  filePrefix?: string;
  /** Which carriers to include. */
  instanced3mf: boolean;
  flat3mf: boolean;
  stlZip: boolean;
  /** Printable HTML report, already rendered. */
  reportHtml?: string;
  /** Applied to every positioned copy (flat 3MF, STL files). Default: none. */
  perInstanceMesh?: PerInstanceMesh;
}

/**
 * Package one build as a ZIP of all requested carriers.
 * The combined archive is assembled in memory; see docs/MJF-PLAN.md §7.1 for
 * the size at which that stops being reasonable.
 */
export async function buildNestPackage(
  build: BuildResult,
  parts: NestPart[],
  options: BuildPackageOptions
): Promise<Blob> {
  const encoder = new TextEncoder();
  const byId = new Map(parts.map((p) => [p.id, p]));
  const prefix = options.filePrefix ?? `build-${String(build.index + 1).padStart(2, "0")}`;
  const entries: ZipEntry[] = [];

  const threeMf = async (instanced: boolean): Promise<Uint8Array> => {
    const blob = createZip([
      { name: "[Content_Types].xml", data: encoder.encode(CONTENT_TYPES) },
      { name: "_rels/.rels", data: encoder.encode(RELS) },
      { name: "3D/3dmodel.model", data: encoder.encode(buildNestModelXml(build, parts, instanced, options.title, { perInstanceMesh: options.perInstanceMesh })) },
    ]);
    return new Uint8Array(await blob.arrayBuffer());
  };

  if (options.instanced3mf) entries.push({ name: `${prefix}.3mf`, data: await threeMf(true) });
  if (options.flat3mf) entries.push({ name: `${prefix}-flat.3mf`, data: await threeMf(false) });
  if (options.stlZip) {
    for (let i = 0; i < build.placements.length; i++) {
      const p = build.placements[i];
      const part = byId.get(p.partId);
      if (!part) continue;
      const name = `${String(i + 1).padStart(4, "0")}_${safeName(part.name)}_${p.instance + 1}.stl`;
      entries.push({ name: `${prefix}-stl/${name}`, data: await stlBytes(positionedCopy(part, p, options.perInstanceMesh)) });
    }
  }
  entries.push({ name: `${prefix}-placements.csv`, data: encoder.encode(placementsCsv(build, parts)) });
  if (options.reportHtml) entries.push({ name: `${prefix}-report.html`, data: encoder.encode(options.reportHtml) });
  entries.push({ name: "README.txt", data: encoder.encode(README) });
  return createZip(entries);
}

/** A build as a single 3MF blob (for direct download). */
export async function buildNestThreeMfBlob(
  build: BuildResult,
  parts: NestPart[],
  instanced: boolean,
  title: string,
  hooks: { perInstanceMesh?: PerInstanceMesh } = {}
): Promise<Blob> {
  const encoder = new TextEncoder();
  const blob = createZip([
    { name: "[Content_Types].xml", data: encoder.encode(CONTENT_TYPES) },
    { name: "_rels/.rels", data: encoder.encode(RELS) },
    { name: "3D/3dmodel.model", data: encoder.encode(buildNestModelXml(build, parts, instanced, title, hooks)) },
  ]);
  return new Blob([blob], { type: "model/3mf" });
}

const README = `PrintCraft STL Studio - MJF build package

build-NN.3mf            All parts in position. One mesh per unique part,
                        placed by build transforms. Try this first in
                        HP SmartStream 3D Build Manager or Magics.
build-NN-flat.3mf       Same build with every copy written at its final
                        coordinates. Use it if the first file loads with the
                        parts piled at the origin.
build-NN-stl/           One STL per copy, already in position. Import them
                        all WITHOUT auto-placement.
build-NN-placements.csv Position and rotation of every copy (mm). Rotation is
                        a row-major 3x3 matrix applied before the translation.
build-NN-report.html    Build sheet and unpacking map. Open in a browser;
                        print to PDF if needed.

Coordinates are millimetres, Z up, origin at the chamber's minimum corner.
Whether your build software keeps imported positions has NOT been verified
by the authors of this tool. Check the first build against the report.
`;
