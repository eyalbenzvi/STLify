/**
 * Stiffening rib (F-23): a straight wall of given thickness and height,
 * standing on a FLAT face between two picked points.
 *
 * The rib is sunk 1 mm into the body before the union, so the two always
 * share volume rather than a face (a union across coincident faces is where
 * mesh booleans leave slivers). An end within 2 mm of a wall is carried on
 * and sunk into that wall the same way. It is refused when its base does not rest on
 * material, or when the result is not one connected body.
 *
 * Not done: a root fillet (the plan allows skipping it when risky — a blend
 * on a mesh kernel is exactly that).
 */

import type { GeometryKernel, Solid } from "../kernel";
import {
  add,
  angleDeg,
  classifyPlanarPoint,
  countBodies,
  cross,
  dot,
  fmt,
  isInside,
  length,
  MECH_SETTINGS,
  MechRefusal,
  mul,
  normalize,
  resolvePick,
  sub,
  type MechSettings,
  type V3,
} from "./mechCommon";

export interface RibSpec {
  /** The two picked points, in the layer's local frame. */
  a: V3;
  b: V3;
  /** Normal of the face they were picked on. */
  normal: V3;
  thicknessMm: number;
  heightMm: number;
}

export interface RibOutcome {
  solid: Solid;
  lengthMm: number;
  volumeBeforeMm3: number;
  volumeAfterMm3: number;
  /** Whether each end was sunk into a wall it runs into. */
  endsEmbedded: [boolean, boolean];
}

const WHAT = "הצלע לא נוספה.";

/** Add one rib. CONSUMES `solid`, accepted or refused. */
export function addRib(kernel: GeometryKernel, solid: Solid, spec: RibSpec, settings: MechSettings = MECH_SETTINGS): RibOutcome {
  try {
    return addRibInner(kernel, solid, spec, settings);
  } catch (err) {
    solid.dispose();
    throw err;
  }
}

function addRibInner(kernel: GeometryKernel, solid: Solid, spec: RibSpec, settings: MechSettings): RibOutcome {
  const { thicknessMm: thickness, heightMm: height } = spec;
  if (thickness < settings.minWallMm) {
    throw new MechRefusal(
      WHAT,
      `עובי ${fmt(thickness)} מ״מ מתחת לדופן המינימלית (${fmt(settings.minWallMm)}).`,
      [{ labelHe: `קבע ${fmt(settings.minWallMm)} מ״מ`, patch: { thicknessMm: settings.minWallMm } }],
      "rib/thin"
    );
  }
  if (!(height > 0)) throw new MechRefusal(WHAT, "גובה הצלע חייב להיות גדול מאפס.", [], "rib/height");

  // 1. Both points must still be on the body, on ONE flat face.
  const hitA = resolvePick(solid, spec.a, spec.normal, "צלע", settings);
  const hitB = resolvePick(solid, spec.b, spec.normal, "צלע", settings);
  const span = sub(hitB.point, hitA.point);
  const notOneFace = () =>
    new MechRefusal(WHAT, "שתי הנקודות אינן על אותה פאה ישרה.", [{ labelHe: "בחר שתי נקודות מחדש" }], "rib/not-one-face");
  if (
    Math.abs(dot(span, hitA.normal)) > settings.planarDistanceMm ||
    angleDeg(hitA.normal, hitB.normal) > settings.planarToleranceDeg
  ) {
    throw notOneFace();
  }
  const ribLength = length(span);
  if (ribLength < thickness) {
    throw new MechRefusal(
      WHAT,
      `שתי הנקודות קרובות מדי (${fmt(ribLength)} מ״מ): הצלע צריכה להיות ארוכה מעוביה (${fmt(thickness)} מ״מ).`,
      [{ labelHe: "בחר שתי נקודות מחדש" }],
      "rib/short"
    );
  }
  for (let i = 1; i < 12; i++) {
    if (classifyPlanarPoint(solid, add(hitA.point, mul(span, i / 12)), hitA, settings) !== "flat") throw notOneFace();
  }

  // 2. The rib's own frame: X along it, Z out of the face.
  const ez = hitA.normal;
  const ex = normalize(span);
  const ey = cross(ez, ex);
  const embed = settings.ribEmbedMm;

  // An end that stops at (or just short of) a wall is carried on into it:
  // how far the wall is, seen from the end at three heights.
  const reachWall = (end: V3, sign: number): number | null => {
    const distances: number[] = [];
    for (const fraction of [0.25, 0.5, 0.75]) {
      const from = add(add(end, mul(ez, height * fraction)), mul(ex, -sign * 1e-3));
      const to = add(from, mul(ex, sign * settings.ribEndSnapMm));
      if (isInside(solid, from)) {
        distances.push(0);
        continue;
      }
      const hit = solid.rayCast(from, to).find((candidate) => dot(candidate.normal, ex) * sign < 0);
      if (hit) distances.push(hit.distance);
    }
    return distances.length >= 2 ? Math.max(...distances) + embed : null;
  };
  const reachA = reachWall(hitA.point, -1);
  const reachB = reachWall(hitB.point, 1);
  const embedA = reachA !== null;
  const embedB = reachB !== null;
  const x0 = -(reachA ?? 0);
  const x1 = ribLength + (reachB ?? 0);
  const place = (box: Solid): Solid =>
    box.transform([ex.x, ex.y, ex.z, 0, ey.x, ey.y, ey.z, 0, ez.x, ez.y, ez.z, 0, hitA.point.x, hitA.point.y, hitA.point.z, 1]);

  // 3. The base must rest on material over its whole footprint.
  const footprint = place(kernel.box(ribLength, thickness, embed, false).translate(0, -thickness / 2, -embed));
  const footprintVolume = footprint.volumeMm3();
  const resting = footprint.intersect(solid.duplicate());
  const supported = resting.volumeMm3() / footprintVolume;
  resting.dispose();
  if (supported < 0.98) {
    throw new MechRefusal(
      WHAT,
      `הצלע אינה נשענת על חומר לכל רוחבה: רק ${fmt(supported * 100, 0)}% מבסיסה על הפאה. הרחיקו אותה משפת הפאה או הקטינו את העובי.`,
      [{ labelHe: "בחר שתי נקודות מחדש" }],
      "rib/no-material"
    );
  }

  // 4. Union, and it must stay one body.
  const bodiesBefore = countBodies(solid.toMeshData());
  const volumeBefore = solid.volumeMm3();
  const rib = place(kernel.box(x1 - x0, thickness, height + embed, false).translate(x0, -thickness / 2, -embed));
  const result = solid.union(rib);
  if (result.status() !== "NoError" || result.isEmpty()) {
    result.dispose();
    throw new MechRefusal(WHAT, "האיחוד עם הגוף נכשל.", [], "rib/failed");
  }
  const volumeAfter = result.volumeMm3();
  if (!(volumeAfter > volumeBefore + 1e-6)) {
    result.dispose();
    throw new MechRefusal(WHAT, "הצלע כולה בתוך הגוף, ולכן לא תשנה דבר.", [], "rib/no-effect");
  }
  const bodiesAfter = countBodies(result.toMeshData());
  if (bodiesAfter !== bodiesBefore) {
    result.dispose();
    throw new MechRefusal(WHAT, "הצלע לא התחברה לגוף: התוצאה אינה גוף אחד רציף.", [], "rib/disconnected");
  }
  return { solid: result, lengthMm: ribLength, volumeBeforeMm3: volumeBefore, volumeAfterMm3: volumeAfter, endsEmbedded: [embedA, embedB] };
}
