/**
 * File intake shared by both MJF modules: read an STL or convert a STEP file,
 * settle its units, convert to millimetres.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { isStepFileName, STEP_IMPORT_DEFAULTS, StepImportError, type StepConversion, type StepImportSettings } from "@/lib/import/step";
import { importStepFile } from "@/lib/import/stepStore";
import { parseStl, StlImportError } from "@/lib/import/stl";
import { massProperties } from "@/lib/mjf/massProperties";
import { detectUnits, scaleMesh, UNIT_SCALE, type LengthUnit, type UnitGuess } from "@/lib/mjf/units";

export interface LoadedPart {
  name: string;
  /** Mesh exactly as stored in the file (file units). For STEP: already millimetres. */
  rawMesh: MeshData;
  guess: UnitGuess;
  /** Present when the part came from a STEP file: how it was converted. */
  step?: StepConversion;
}

/** Parse STL bytes. Throws StlImportError with a Hebrew message. */
export function loadStlBuffer(name: string, buffer: ArrayBuffer): LoadedPart {
  const { mesh } = parseStl(buffer);
  return { name, rawMesh: mesh, guess: detectUnits(mesh) };
}

export async function loadStlFile(file: File): Promise<LoadedPart> {
  return loadStlBuffer(file.name, await file.arrayBuffer());
}

/** The file types the two MJF screens load as parts. */
export const PART_FILE_ACCEPT = ".stl,.step,.stp,model/stl,model/step";

export function isPartFileName(name: string): boolean {
  return /\.stl$/i.test(name) || isStepFileName(name);
}

/** Converts one STEP file; the default runs the dedicated worker. */
export type StepConverter = (file: File) => Promise<StepConversion>;

/**
 * The unit answer for a converted STEP file. The kernel has already scaled
 * it to millimetres from the unit the file declares, so there is nothing to
 * ask, unless the result is implausibly small or large: then the file's
 * claim is not trusted and the question is put after all.
 */
export function stepUnitGuess(conversion: StepConversion, settings: StepImportSettings = STEP_IMPORT_DEFAULTS): UnitGuess {
  const largestMm = detectUnits(conversion.mesh).largestMm;
  const suspect = largestMm < settings.suspectSmallMm || largestMm > settings.suspectLargeMm;
  const shown = largestMm < 10 ? largestMm.toFixed(2) : largestMm.toFixed(0);
  return {
    largestMm,
    suggested: "mm",
    scaleToMm: 1,
    confident: !suspect,
    questionHe: suspect ? `המידות שנקראו מקובץ ה-STEP חשודות (${shown} מ״מ בממד הגדול). ודאו אותן מול הלקוח.` : null,
  };
}

/**
 * Load one part file of either kind. STL is parsed here, on the main thread;
 * STEP goes to its converter. Rejects with StlImportError or StepImportError,
 * both carrying a Hebrew message (see importErrorTextHe).
 */
export async function loadPartFile(file: File, convertStep: StepConverter = importStepFile): Promise<LoadedPart> {
  if (!isStepFileName(file.name)) return loadStlFile(file);
  const step = await convertStep(file);
  return { name: file.name, rawMesh: step.mesh, guess: stepUnitGuess(step), step };
}

/**
 * The text to show for a failed load. STEP messages already name the file;
 * with `prefixName` the others get the name in front (lists of many files).
 */
export function importErrorTextHe(err: unknown, fileName: string, prefixName = false): string {
  if (err instanceof StepImportError) return err.messageHe;
  const text =
    err instanceof StlImportError
      ? err.message
      : isStepFileName(fileName)
        ? "הקובץ לא הומר. ודאו שזה קובץ STEP תקין, או שלחו STL."
        : "הקובץ לא נקרא. ודאו שזה קובץ STL תקין.";
  return prefixName ? `${fileName}: ${text}` : text;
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
 * with or without the .stl / .step / .stp extension, case-insensitively.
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
  return name.trim().toLowerCase().replace(/\.(stl|step|stp)$/, "");
}
