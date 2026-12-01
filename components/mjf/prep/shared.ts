/**
 * Types and small helpers shared by the part-preparation panels
 * (components/mjf/prep/*) and PrepModule.tsx.
 */

import type { ReactNode } from "react";
import type { MeshData } from "@/lib/geometry/meshData";
import type { Finding } from "@/lib/mjf/checks";
import type { LabelPlacement } from "@/lib/mjf/labels";
import type { DrainHole } from "@/lib/mjf/lighten";
import { getMjfMachine } from "@/lib/mjf/profiles";
import type { LengthUnit } from "@/lib/mjf/units";

export type StepId = "load" | "check" | "improve" | "strength" | "export";
export type Vec3 = { x: number; y: number; z: number };
/** One drain hole in the editable list. */
export type HoleSpec =
  | { id: number; kind: "auto"; hole: DrainHole; diameterMm: number }
  | { id: number; kind: "manual"; point: Vec3; normal: Vec3; diameterMm: number };

/** `mark:<finding id>` paints the triangles that finding carries. */
export type Overlay = "none" | "thin" | "thick" | "gap" | "stress" | "regions" | `mark:${string}`;

/** The overlay a finding switches on, or null when it has nothing to show. */
export function findingOverlay(f: Finding): Overlay | null {
  if (!f.overlay) return null;
  return f.overlay === "mark" ? (f.markTriangles && f.markTriangles.length > 0 ? `mark:${f.id}` : null) : f.overlay;
}
export type Message = { tone: "error" | "warn" | "info" | "ok"; text: string; action?: "drain" | "nest" };

export interface PrepSession {
  name: string;
  source: { rawMesh: MeshData; unit: LengthUnit };
  mesh: MeshData;
  history: HistoryEntry[];
  origin: { partId: string; name: string } | null;
  holeSpecs: HoleSpec[];
  drainBase: MeshData | null;
  drainDirty: boolean;
  upChoice: number;
  step: StepId;
  materialId: string;
  approval?: GeometryApproval | null;
  labelBans?: string[];
  labelField?: LabelPlacement | null;
}

/**
 * What a card shows in the viewer INSTEAD of the part while a proposal is on
 * screen. The part itself does not change until the proposal is applied.
 */
export interface ViewerPreview {
  mesh: MeshData;
  triangleColors?: Float32Array | null;
  /** One line explaining the colours. */
  legendHe?: string;
  /** react-three-fiber nodes drawn with it, in the part's coordinates. */
  extra?: ReactNode;
}

/** The pricer's sign-off on changes to the customer's geometry (gate G1b). */
export interface GeometryApproval {
  initials: string;
  reference: string;
}

export interface HistoryEntry {
  labelHe: string;
  mesh: MeshData;
  /**
   * Set when the step changed the CUSTOMER'S geometry (shrink-wrap, cut,
   * hollowing, hole closing…): what changed, with its numbers. Such a part
   * cannot go to the nesting list before the change is approved.
   */
  customerChangeHe?: string;
  /**
   * True when the change must be signed off before the part can go to the
   * nesting list (shrink-wrap, hole closing). Other recorded changes ask for
   * the sign-off without blocking.
   */
  customerChangeBlocks?: boolean;
  /** Volume, not grams: the material can change after the entry is made. */
  volumeMm3: number;
}

export const machine = getMjfMachine("hpJetFusion5620");

export const SEVERITY_STYLE: Record<Finding["severity"], { dot: string; labelHe: string }> = {
  error: { dot: "bg-red-500", labelHe: "חוסם הדפסה" },
  warn: { dot: "bg-amber-500", labelHe: "כדאי לבדוק" },
  info: { dot: "bg-slate-400", labelHe: "לידיעה" },
};

/** Button label for a finding's fix, or null when there is no tool for it yet. */
export function fixLabelHe(fix: Finding["fix"], targetMm?: number): string | null {
  if (fix === "repair") return "פתח אשף תיקון";
  if (fix === "cleanMesh") return "נקה את הרשת";
  if (fix === "enlargeHoles") return targetMm ? `הגדל ל-${targetMm} מ״מ` : "הגדל את החורים";
  if (fix === "reorient") return "סובב את החלק";
  if (fix === "unionBodies") return "אחד את הגופים";
  if (fix === "thicken") return targetMm ? `עבה את הדפנות הדקות ל-${targetMm} מ״מ` : "עבה את הדפנות הדקות";
  if (fix === "widenGap") return targetMm ? `הרחב את המרווחים ל-${targetMm} מ״מ` : "הרחב את המרווחים";
  if (fix === "rotateToFit") return "סובב לכיוון שנכנס לתא";
  if (fix === "split") return "חתוך לחלקים שנכנסים לתא";
  if (fix === "separate") return "הפרד לחלקים נפרדים";
  if (fix === "hollow" || fix === "lattice") return "עבור לריקון";
  if (fix === "drain") return "עבור לניקוז";
  return null;
}

export const g1 = (v: number): string => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
export const grams = (volumeMm3: number, density: number): number => (volumeMm3 / 1000) * density;

export type FindingGroupId = "blocking" | "mesh" | "rules" | "bodies";

export const FINDING_GROUPS: { id: FindingGroupId; labelHe: string }[] = [
  { id: "blocking", labelHe: "חוסמים הדפסה" },
  { id: "mesh", labelHe: "רשת" },
  { id: "rules", labelHe: "כללי תכן" },
  { id: "bodies", labelHe: "גופים" },
];

const MESH_IDS = new Set(["meshOpen", "meshNonManifold", "meshLeaky", "degenerate-tris", "short-edges", "sliver-faces"]);
const BODY_IDS = new Set(["multiBody", "bodyClearance", "bodies-overlap"]);

/** Which group a finding is listed under. Anything that blocks printing comes first. */
export function findingGroup(f: Finding): FindingGroupId {
  if (f.severity === "error") return "blocking";
  if (MESH_IDS.has(f.id)) return "mesh";
  if (BODY_IDS.has(f.id)) return "bodies";
  return "rules";
}

/**
 * The line that travels with a part to the nesting list (gate G1b): what was
 * changed in the customer's geometry, and who approved it. Changes that do
 * not block nesting are recorded too, and an unsigned record says so —
 * silence would read as "nothing was changed".
 */
export function customerChangeRecordHe(changes: string[], approval: GeometryApproval | null): string | undefined {
  if (changes.length === 0) return undefined;
  const signed = !!approval && approval.initials.trim().length >= 2 && approval.reference.trim().length >= 2;
  return `שונה: ${changes.join("; ")}. ${signed && approval ? `אושר ע״י ${approval.initials.trim()}, אסמכתה ${approval.reference.trim()}` : "לא נרשם אישור מול הלקוח"}`;
}

/**
 * What an operation made worse, as one sentence: findings that block
 * printing now and did not before. `expected` are the ones the operation's
 * own note already speaks about (hollowing seals powder in until drained).
 */
export function newBlockersHe(
  before: { findings: { id: string; severity: Finding["severity"]; titleHe: string }[] } | null,
  after: { findings: { id: string; severity: Finding["severity"]; titleHe: string }[] } | null,
  expected: string[] = []
): string | null {
  if (!before || !after) return null;
  const had = new Set(before.findings.filter((f) => f.severity === "error").map((f) => f.id));
  const added = after.findings.filter((f) => f.severity === "error" && !had.has(f.id) && !expected.includes(f.id));
  if (added.length === 0) return null;
  const names = added.map((f) => `״${f.titleHe}״`).join(", ");
  return `שימו לב: אחרי הפעולה ${added.length === 1 ? "נוספה בעיה שחוסמת הדפסה" : "נוספו בעיות שחוסמות הדפסה"}: ${names}. בדקו ${added.length === 1 ? "אותה" : "אותן"} בשלב ״בדיקה״, או בטלו את הפעולה האחרונה.`;
}
