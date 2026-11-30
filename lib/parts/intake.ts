/**
 * File intake shared by both MJF modules: read an STL, guess its units,
 * convert to millimetres.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { parseStl } from "@/lib/import/stl";
import { massProperties } from "@/lib/mjf/massProperties";
import { detectUnits, scaleMesh, UNIT_SCALE, type LengthUnit, type UnitGuess } from "@/lib/mjf/units";

export interface LoadedPart {
  name: string;
  /** Mesh exactly as stored in the file (file units). */
  rawMesh: MeshData;
  guess: UnitGuess;
}

/** Parse STL bytes. Throws StlImportError with a Hebrew message. */
export function loadStlBuffer(name: string, buffer: ArrayBuffer): LoadedPart {
  const { mesh } = parseStl(buffer);
  return { name, rawMesh: mesh, guess: detectUnits(mesh) };
}

export async function loadStlFile(file: File): Promise<LoadedPart> {
  return loadStlBuffer(file.name, await file.arrayBuffer());
}

/** The mesh in millimetres, standing on z = 0 with its corner at the origin. */
export function toMillimetres(rawMesh: MeshData, unit: LengthUnit): MeshData {
  const scaled = unit === "mm" ? rawMesh : scaleMesh(rawMesh, UNIT_SCALE[unit]);
  const b = massProperties(scaled).boundsMm;
  const positions = new Float32Array(scaled.positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = scaled.positions[i] - b.min[0];
    positions[i + 1] = scaled.positions[i + 1] - b.min[1];
    positions[i + 2] = scaled.positions[i + 2] - b.min[2];
  }
  return { positions, indices: scaled.indices };
}

export interface QuantityRow {
  name: string;
  quantity: number;
  priority?: number;
  mandatory?: boolean;
  orderRef?: string;
}

/**
 * Parse a quantities list: `name,quantity[,priority[,mandatory[,order]]]`,
 * comma or semicolon separated, optional header row. Names match file names
 * with or without the .stl extension, case-insensitively.
 */
export function parseQuantityCsv(text: string): QuantityRow[] {
  const rows: QuantityRow[] = [];
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"(.*)"$/, "$1"));
    const quantity = Number(cells[1]);
    if (!cells[0] || !Number.isFinite(quantity)) continue; // header or junk
    const row: QuantityRow = { name: cells[0], quantity: Math.max(0, Math.floor(quantity)) };
    const priority = Number(cells[2]);
    if (cells[2] && Number.isFinite(priority)) row.priority = Math.min(5, Math.max(1, Math.round(priority)));
    if (cells[3]) row.mandatory = /^(1|true|yes|כן|חובה)$/i.test(cells[3]);
    if (cells[4]) row.orderRef = cells[4];
    rows.push(row);
  }
  return rows;
}

export function normalizePartName(name: string): string {
  return name.trim().toLowerCase().replace(/\.stl$/, "");
}
