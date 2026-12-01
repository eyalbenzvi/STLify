/**
 * STEP import: the part that is plain logic.
 *
 * The CAD kernel itself (OpenCascade, through `occt-import-js`) is a 7.6 MB
 * WASM file that only ever runs inside the dedicated worker
 * (stepWorker.ts). Everything here is what surrounds it and needs no kernel:
 * the settings, what the file says about itself (its length unit, whether it
 * holds a solid at all), turning the kernel's answer into one welded mesh,
 * and the refusals. A STEP file never loads as a silent empty or partial
 * part: it either becomes a mesh, or the user is told what was wrong with
 * the file and what to ask the customer for.
 */

import type { MeshData } from "@/lib/geometry/meshData";

/** Every process value of the STEP import, with its default. */
export interface StepImportSettings {
  /** Largest distance between the true surface and a triangle (linear deflection), mm. */
  chordMm: number;
  /** Largest angle between neighbouring triangles on a curved face (angular deflection), degrees. */
  angleDeg: number;
  /** Above this many triangles the user is warned and offered a coarser conversion. */
  warnTriangles: number;
  /** The chord error offered when the result is too heavy, mm. */
  coarseChordMm: number;
  /** Largest file that is handed to the converter at all. */
  maxFileBytes: number;
  /** A part whose largest dimension is below this is not trusted to be in the units the file claims, mm. */
  suspectSmallMm: number;
  /** ...and neither is one above this, mm. */
  suspectLargeMm: number;
}

export const STEP_IMPORT_DEFAULTS: StepImportSettings = {
  chordMm: 0.02,
  angleDeg: 10,
  warnTriangles: 1_000_000,
  coarseChordMm: 0.05,
  maxFileBytes: 100 * 1024 * 1024,
  suspectSmallMm: 1,
  suspectLargeMm: 2000,
};

/** What the two tessellation fields accept. */
export const STEP_CHORD_RANGE_MM = { min: 0.005, max: 0.2 } as const;
export const STEP_ANGLE_RANGE_DEG = { min: 2, max: 30 } as const;

/**
 * The converter as it is downloaded: `occt-import-js` 0.0.23 (OpenCascade,
 * LGPL-2.1). Sizes are of the files in node_modules/occt-import-js/dist, which
 * scripts/copyOcctAssets.mjs copies to public/occt/ unchanged; the server
 * compresses the transfer, so less than this crosses the network.
 */
export const STEP_COMPONENT = {
  directory: "/occt/",
  script: "occt-import-js.js",
  wasm: "occt-import-js.wasm",
  wasmBytes: 7_604_031,
  scriptBytes: 96_871,
} as const;

/** "7.6" — the size shown to the user, in MB. */
export const STEP_COMPONENT_MB = ((STEP_COMPONENT.wasmBytes + STEP_COMPONENT.scriptBytes) / 1e6).toFixed(1);

export function isStepFileName(name: string): boolean {
  return /\.(step|stp)$/i.test(name);
}

export function clampStepQuality(chordMm: number, angleDeg: number): { chordMm: number; angleDeg: number } {
  const clamp = (v: number, range: { min: number; max: number }, fallback: number): number =>
    Number.isFinite(v) ? Math.min(range.max, Math.max(range.min, v)) : fallback;
  return {
    chordMm: clamp(chordMm, STEP_CHORD_RANGE_MM, STEP_IMPORT_DEFAULTS.chordMm),
    angleDeg: clamp(angleDeg, STEP_ANGLE_RANGE_DEG, STEP_IMPORT_DEFAULTS.angleDeg),
  };
}

/** The parameter object `ReadStepFile` takes. The output is always millimetres. */
export function occtParams(settings: Pick<StepImportSettings, "chordMm" | "angleDeg">): Record<string, string | number> {
  return {
    linearUnit: "millimeter",
    linearDeflectionType: "absolute_value",
    linearDeflection: settings.chordMm,
    // OpenCascade takes the angle in radians.
    angularDeflection: (settings.angleDeg * Math.PI) / 180,
  };
}

// --- Failures ----------------------------------------------------------------

export type StepFailureKind =
  /** The converter itself did not load (offline on first use, blocked, out of memory). */
  | "component"
  /** Not a STEP file the kernel can parse. */
  | "unreadable"
  /** Parsed, but nothing in it became geometry. */
  | "empty"
  /** Surfaces without a closed body. */
  | "surfaceOnly"
  /** The file is over the size limit. */
  | "tooLarge"
  /** The worker died mid-conversion (in practice: memory). */
  | "crashed"
  | "cancelled";

/** Import failure with a Hebrew message that names the file and says what to do. */
export class StepImportError extends Error {
  constructor(
    readonly kind: StepFailureKind,
    readonly messageHe: string
  ) {
    super(messageHe);
    this.name = "StepImportError";
  }
}

const mb = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(0);

/** The message for each failure. `detail` is the kernel's own reason, when it gave one. */
export function stepFailure(kind: StepFailureKind, fileName: string, detail?: string, settings: StepImportSettings = STEP_IMPORT_DEFAULTS): StepImportError {
  // U+200E keeps a Latin file name from reordering the Hebrew around it.
  const name = `‎${fileName}‎`;
  const reason = detail ? ` (דיווח הממיר: ${detail})` : "";
  const text: Record<StepFailureKind, string> = {
    component: "רכיב ה-STEP לא נטען (אין חיבור, או שהדפדפן חסם אותו). קובצי STL עובדים כרגיל.",
    unreadable: `${name} לא נקרא כ-STEP תקין${reason}. ייצאו אותו מחדש מתוכנת התכן כ-AP214 או AP242, או שלחו STL.`,
    empty: `ב-${name} לא נמצאה גאומטריה להמרה: הקובץ נקרא, אבל אין בו גוף. ודאו שהייצוא כולל את הגוף עצמו (Solid) ולא רק שרטוט או הרכבה ריקה, או שלחו STL.`,
    surfaceOnly: `ב-${name} יש משטחים בלבד, בלי גוף סגור. אי אפשר להדפיס משטח. ייצאו את החלק מתוכנת התכן כגוף מוצק (Solid), או שלחו STL.`,
    tooLarge: `${name} גדול מדי להמרה בדפדפן (מעל ${mb(settings.maxFileBytes)}MB). בקשו קובץ של החלק הבודד, או STL.`,
    crashed: `ההמרה של ${name} נעצרה באמצע, כנראה מחוסר זיכרון. הגדילו את סטיית המיתר (למשל ${settings.coarseChordMm} מ״מ) ונסו שוב, או שלחו STL.`,
    cancelled: `ההמרה של ${name} בוטלה. דבר לא נטען.`,
  };
  return new StepImportError(kind, text[kind]);
}

// --- What the file says about itself -----------------------------------------

export type StepFileUnit = "mm" | "cm" | "m" | "inch" | "foot" | "other";

export const STEP_UNIT_LABEL_HE: Record<StepFileUnit, string> = {
  mm: "מילימטרים",
  cm: "סנטימטרים",
  m: "מטרים",
  inch: "אינצ׳ים",
  foot: "רגל",
  other: "יחידה אחרת",
};

export interface StepFileFacts {
  /** The length unit the file declares; null when it declares none (then STEP means millimetres). */
  unit: StepFileUnit | null;
  /** True when the file holds at least one solid body, not only surfaces or curves. */
  hasSolid: boolean;
}

const SI_PREFIX: Record<string, StepFileUnit> = { MILLI: "mm", CENTI: "cm" };

function unitOfStatement(statement: string): StepFileUnit | null {
  if (!/LENGTH_UNIT\(\)/.test(statement)) return null;
  const conversion = /CONVERSION_BASED_UNIT\('([^']*)'/.exec(statement);
  if (conversion) {
    const label = conversion[1].toUpperCase();
    if (label.startsWith("INCH")) return "inch";
    if (label.startsWith("FOOT") || label.startsWith("FEET")) return "foot";
    if (label.startsWith("MILLIMET")) return "mm";
    if (label.startsWith("CENTIMET")) return "cm";
    if (label.startsWith("MET")) return "m";
    return "other";
  }
  const si = /SI_UNIT\((\$|\.([A-Z]+)\.),\.METRE\.\)/.exec(statement);
  if (!si) return null;
  if (si[1] === "$") return "m";
  return SI_PREFIX[si[2]] ?? "other";
}

/**
 * Read the declared length unit and whether there is a solid, from the STEP
 * text. The kernel converts to millimetres on its own; this is what lets the
 * app say which unit it converted from, and tell "surfaces only" apart from a
 * solid whose mesh merely came out open.
 */
export function readStepFacts(text: string): StepFileFacts {
  // Statements may be wrapped and spaced freely; whitespace carries no meaning outside strings.
  const compact = text.replace(/\s+/g, "");
  const hasSolid = /[=(](MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|FACETED_BREP)\(/.test(compact);

  const units = new Map<string, StepFileUnit>();
  for (const m of compact.matchAll(/#(\d+)=([^;]*LENGTH_UNIT\(\)[^;]*);/g)) {
    const unit = unitOfStatement(m[2]);
    if (unit) units.set(m[1], unit);
  }
  let unit: StepFileUnit | null = null;
  // The unit in force is the one a representation context assigns. A file in
  // inches also defines millimetres (the inch is defined through it), so the
  // mere presence of a unit proves nothing.
  for (const m of compact.matchAll(/GLOBAL_UNIT_ASSIGNED_CONTEXT\(\(([^)]*)\)\)/g)) {
    for (const ref of m[1].split(",")) {
      const found = units.get(ref.replace("#", ""));
      if (found) {
        unit = found;
        break;
      }
    }
    if (unit) break;
  }
  if (!unit && units.size === 1) unit = [...units.values()][0];
  return { unit, hasSolid };
}

// --- From the kernel's answer to one mesh ------------------------------------

/** The slice of `occt-import-js`'s result that is used here. */
export interface OcctMesh {
  name?: string;
  attributes: { position: { array: ArrayLike<number> } };
  index: { array: ArrayLike<number> };
}
export interface OcctResult {
  success: boolean;
  meshes?: OcctMesh[];
}

export interface StepNotice {
  tone: "info" | "warn";
  text: string;
}

/** A converted STEP file: one mesh in millimetres, and what is worth telling the user. */
export interface StepConversion {
  mesh: MeshData;
  triangleCount: number;
  /** Separate bodies in the mesh (connected pieces). */
  bodyCount: number;
  /** Triangle edges that do not have exactly two triangles; 0 for a closed part. */
  openEdgeCount: number;
  /** The unit the file was written in (already converted: the mesh is millimetres). */
  fileUnit: StepFileUnit;
  /** False when the file declared no unit and millimetres were assumed. */
  unitDeclared: boolean;
  chordMm: number;
  angleDeg: number;
  /** True when the result is heavy enough that a coarser conversion is offered. */
  heavy: boolean;
  notices: StepNotice[];
}

/** Coordinates within 1e-4 mm are one vertex (the same quantum the STL reader uses). */
const WELD_QUANTUM_INV = 10_000;

const millions = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} מיליון` : n.toLocaleString("en-US"));

/**
 * Weld the kernel's meshes into one part, check it, and describe it.
 * Throws StepImportError instead of returning anything empty or surface-only.
 */
export function buildStepConversion(
  result: OcctResult,
  facts: StepFileFacts,
  fileName: string,
  settings: StepImportSettings = STEP_IMPORT_DEFAULTS,
  detail?: string
): StepConversion {
  if (!result.success) throw stepFailure("unreadable", fileName, detail, settings);

  const indexByKey = new Map<string, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (const part of result.meshes ?? []) {
    const p = part.attributes.position.array;
    const tri = part.index.array;
    const remap = new Uint32Array(p.length / 3);
    for (let v = 0; v < remap.length; v++) {
      const x = p[v * 3];
      const y = p[v * 3 + 1];
      const z = p[v * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw stepFailure("unreadable", fileName, "non-finite coordinates", settings);
      const key = `${Math.round(x * WELD_QUANTUM_INV)},${Math.round(y * WELD_QUANTUM_INV)},${Math.round(z * WELD_QUANTUM_INV)}`;
      let index = indexByKey.get(key);
      if (index === undefined) {
        index = positions.length / 3;
        positions.push(x, y, z);
        indexByKey.set(key, index);
      }
      remap[v] = index;
    }
    for (let t = 0; t + 2 < tri.length; t += 3) {
      const a = remap[tri[t]];
      const b = remap[tri[t + 1]];
      const c = remap[tri[t + 2]];
      // Welding can collapse a sliver; a zero-area triangle is not geometry.
      if (a !== b && b !== c && a !== c) indices.push(a, b, c);
    }
  }
  const triangleCount = indices.length / 3;
  if (triangleCount === 0) throw stepFailure(facts.hasSolid ? "unreadable" : "empty", fileName, facts.hasSolid ? (detail ?? "no face could be meshed") : undefined, settings);

  // Open edges, and connected pieces (union-find over shared vertices).
  const vertexCount = positions.length / 3;
  const edgeUse = new Map<number, number>();
  const parent = new Uint32Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) parent[v] = v;
  const find = (v: number): number => {
    while (parent[v] !== v) {
      parent[v] = parent[parent[v]];
      v = parent[v];
    }
    return v;
  };
  for (let t = 0; t < indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = indices[t + e];
      const b = indices[t + ((e + 1) % 3)];
      const key = a < b ? a * vertexCount + b : b * vertexCount + a;
      edgeUse.set(key, (edgeUse.get(key) ?? 0) + 1);
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    }
  }
  let openEdgeCount = 0;
  for (const uses of edgeUse.values()) if (uses !== 2) openEdgeCount++;
  const roots = new Set<number>();
  for (let t = 0; t < indices.length; t += 3) roots.add(find(indices[t]));
  const bodyCount = roots.size;

  // No solid in the file and the mesh is open: surfaces. (A closed shell
  // written as a surface model prints like any solid, so it is let through.)
  if (!facts.hasSolid && openEdgeCount > 0) throw stepFailure("surfaceOnly", fileName, undefined, settings);

  const name = `‎${fileName}‎`;
  const notices: StepNotice[] = [];
  if (bodyCount > 1) {
    notices.push({ tone: "info", text: `ב-${name} יש ${bodyCount} גופים. הם נטענו כחלק אחד; כדי להפריד אותם, פתחו את החלק בהכנת חלק.` });
  }
  if (openEdgeCount > 0) {
    notices.push({
      tone: "warn",
      text: `ההמרה של ${name} לא יצאה סגורה: ${openEdgeCount.toLocaleString("en-US")} קצוות פתוחים ברשת. ייתכן שפאה בקובץ פגומה. בדקו את החלק לפני הדפסה, או בקשו ייצוא חדש.`,
    });
  }
  if (facts.unit === null) {
    notices.push({ tone: "warn", text: `ב-${name} לא רשומות יחידות אורך; הונחו מילימטרים. ודאו את המידות.` });
  } else if (facts.unit === "other") {
    notices.push({ tone: "warn", text: `ב-${name} רשומה יחידת אורך לא מוכרת. ודאו את המידות לפני שממשיכים.` });
  }
  const heavy = triangleCount > settings.warnTriangles;
  if (heavy) {
    notices.push({
      tone: "warn",
      text: `ההמרה של ${name} יצרה ${millions(triangleCount)} משולשים. אם העבודה איטית, הגדילו את סטיית המיתר ל-${coarserChordMm(settings.chordMm, settings)} מ״מ וטענו שוב.`,
    });
  }

  return {
    mesh: { positions: new Float32Array(positions), indices: new Uint32Array(indices) },
    triangleCount,
    bodyCount,
    openEdgeCount,
    fileUnit: facts.unit ?? "mm",
    unitDeclared: facts.unit !== null,
    chordMm: settings.chordMm,
    angleDeg: settings.angleDeg,
    heavy,
    notices,
  };
}

/** The chord error the "convert coarser" offer uses for a result made at `chordMm`. */
export function coarserChordMm(chordMm: number, settings: StepImportSettings = STEP_IMPORT_DEFAULTS): number {
  const next = Math.max(settings.coarseChordMm, chordMm * 2.5);
  return Math.round(Math.min(STEP_CHORD_RANGE_MM.max, next) * 1000) / 1000;
}

/** One line that says what was loaded and how: shown next to the part. */
export function stepSummaryHe(fileName: string, c: StepConversion): string {
  const unit = c.unitDeclared ? `יחידות הקובץ: ${STEP_UNIT_LABEL_HE[c.fileUnit]}` : "בלי יחידות בקובץ";
  return `‎${fileName}‎ · STEP · ${c.chordMm} מ״מ / ${c.angleDeg}° · ${unit} · ${c.triangleCount.toLocaleString("en-US")} משולשים`;
}
