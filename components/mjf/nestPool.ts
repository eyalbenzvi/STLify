/**
 * The nesting module's part pool: the row model, and the data derived from
 * a row's source mesh.
 */

import type { LabelPlacement } from "@/lib/mjf/labels";
import type { MeshData } from "@/lib/geometry/meshData";
import { displayProxy } from "@/lib/mjf/displayMesh";
import { massProperties } from "@/lib/mjf/massProperties";
import type { LengthUnit } from "@/lib/mjf/units";
import type { OrientationMode } from "@/lib/nesting/types";
import { toMillimetres } from "@/lib/parts/intake";

export interface PoolPart {
  id: string;
  name: string;
  rawMesh: MeshData;
  unit: LengthUnit;
  /** True when the unit was guessed rather than taken as millimetres. */
  unitGuessed: boolean;
  quantity: number;
  mandatory: boolean;
  priority: number;
  orientation: OrientationMode;
  sameOrientation: boolean;
  orderRef: string;
  /** Name of the kit this row belongs to (F-08); empty or absent = none. */
  kit?: string;
  /** A cosmetic face: never turned to an off-axis orientation (F-10). */
  keepOrientation?: boolean;
  /** Where each copy's identifier is engraved, set in part preparation (F-02). */
  labelField?: LabelPlacement | null;
  /** Sign-off line for a change to the customer's geometry, for the build sheet. */
  geometryApproval?: string;
  check:
    | {
        errors: number;
        warns: number;
        maxSectionMm: number;
        /** What was found, so the list can say more than a count. */
        findings?: { severity: "error" | "warn" | "info"; titleHe: string }[];
      }
    | "pending"
    | "failed";
}

export interface Derived {
  mesh: MeshData;
  /** Coarse proxy, for builds with very many copies. */
  display: MeshData;
  /** What the part looks like: for thumbnails, previews and small builds. */
  preview: MeshData;
  sizeMm: { x: number; y: number; z: number };
  volumeMm3: number;
}

export const ORIENTATION_OPTIONS: { value: OrientationMode; labelHe: string; hintHe: string }[] = [
  { value: "free", labelHe: "חופשי", hintHe: "המערכת בוחרת את הכיוון הצפוף ביותר" },
  { value: "flat", labelHe: "שוכב", hintHe: "הממד הקטן ביותר כלפי מעלה" },
  { value: "upright", labelHe: "עומד", hintHe: "הממד הגדול ביותר כלפי מעלה" },
  { value: "zOnly", labelHe: "סיבוב אופקי בלבד", hintHe: "כפי שנטען, עם סיבוב סביב הציר האנכי" },
  { value: "locked", labelHe: "נעול", hintHe: "בדיוק כפי שנטען" },
];

/** Detail of a part drawn once, or a few times: enough to look like itself. */
export const PREVIEW_TRIANGLES = 80_000;
/** Triangles a build view may put on screen over all copies of all parts. */
export const SCENE_TRIANGLES = 2_500_000;

/**
 * A mesh at about `maxTriangles`, cached in power-of-two steps so that a
 * part drawn in builds of different sizes does not grow a proxy per size.
 */
const detailCache = new WeakMap<MeshData, Map<number, MeshData>>();
export function detailOf(mesh: MeshData, maxTriangles: number): MeshData {
  if (mesh.indices.length / 3 <= maxTriangles) return mesh;
  const step = 2 ** Math.floor(Math.log2(Math.max(500, maxTriangles)));
  let byStep = detailCache.get(mesh);
  if (!byStep) detailCache.set(mesh, (byStep = new Map()));
  let out = byStep.get(step);
  if (!out) byStep.set(step, (out = displayProxy(mesh, step)));
  return out;
}

/** Display proxies of composite (cage) meshes, which exist only in a result. */
const proxyCache = new WeakMap<MeshData, MeshData>();
export function proxyOf(mesh: MeshData): MeshData {
  let proxy = proxyCache.get(mesh);
  if (!proxy) proxyCache.set(mesh, (proxy = displayProxy(mesh, 6000)));
  return proxy;
}

/**
 * Millimetre mesh, display proxy and size of a pool part. Cached per source
 * mesh and unit at module level: it is pure derived data, and recomputing a
 * 50,000-triangle conversion on every render of the table would be absurd.
 */
const derivedCache = new WeakMap<MeshData, Map<LengthUnit, Derived>>();
export function derive(p: { rawMesh: MeshData; unit: LengthUnit }): Derived {
  let byUnit = derivedCache.get(p.rawMesh);
  if (!byUnit) derivedCache.set(p.rawMesh, (byUnit = new Map()));
  let value = byUnit.get(p.unit);
  if (!value) {
    const mesh = toMillimetres(p.rawMesh, p.unit);
    const props = massProperties(mesh);
    value = { mesh, display: displayProxy(mesh, 3000), preview: displayProxy(mesh, PREVIEW_TRIANGLES), sizeMm: props.sizeMm, volumeMm3: props.volumeMm3 };
    byUnit.set(p.unit, value);
  }
  return value;
}

let idCounter = 0;
export const newId = (): string => `p${Date.now().toString(36)}${(idCounter++).toString(36)}`;

export const dims = (s: { x: number; y: number; z: number }): string =>
  `${s.x.toFixed(0)}×${s.y.toFixed(0)}×${s.z.toFixed(0)}`;
