/**
 * Sweep / loft from sketches, and the layer kinds that hold the result.
 */

import { describe, expect, it } from "vitest";
import type { SketchEntity } from "@/types/design";
import { identityTransform } from "@/types/design";
import { buildDocument } from "../../buildDocument";
import { emptyDocument } from "../../documentTemplates";
import { executeJob } from "../../jobs/registry";
import { getGeometryKernel } from "../../kernel";
import { findLayerKind } from "../../registry/layerKinds";
import { findModifierKind } from "../../registry/modifierKinds";
import { MechRefusal } from "../mechCommon";
import { pathFromSketch, secondProfileInFirstPlane } from "../sketchToSweep";
import { sweepSolid } from "../sweepLoft";

const ctx = { onProgress: () => undefined, throwIfCancelled: () => undefined };
const circle = (r: number): SketchEntity => ({ kind: "circle", x: 0, y: 0, radiusMm: r });
const roundedRect: SketchEntity = { kind: "rectangle", x: 0, y: 0, widthMm: 60, heightMm: 40, cornerRadiusMm: 8, rotationDeg: 0 };
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

describe("sketch -> sweep path", () => {
  it("a rounded rectangle is four lines and four arcs, swept to area x perimeter", async () => {
    const kernel = await getGeometryKernel();
    const path = pathFromSketch([roundedRect]);
    expect(path.segments.filter((segment) => segment.kind === "arc")).toHaveLength(4);
    expect(path.segments.filter((segment) => segment.kind === "line")).toHaveLength(4);
    const outcome = sweepSolid(kernel, [[[-2, -2], [2, -2], [2, 2], [-2, 2]]], path);
    const perimeter = 2 * (60 - 16) + 2 * (40 - 16) + 2 * Math.PI * 8;
    expect(outcome.pathLengthMm).toBeCloseTo(perimeter, 6);
    expect(Math.abs(outcome.volumeMm3 - 16 * perimeter) / (16 * perimeter)).toBeLessThan(0.01);
    expect(outcome.closed).toBe(true);
    outcome.solid.dispose();
  });

  it("refuses a sketch with several shapes as a path", () => {
    expect(() => pathFromSketch([circle(5), circle(8)])).toThrow(MechRefusal);
  });

  it("reports the angle between loft planes that are not parallel", () => {
    const tilt = (4 * Math.PI) / 180;
    const tilted = [1, 0, 0, 0, 0, Math.cos(tilt), Math.sin(tilt), 0, 0, -Math.sin(tilt), Math.cos(tilt), 0, 0, 0, 20, 1];
    expect(() => secondProfileInFirstPlane([[0, 0], [1, 0], [0, 1]], tilted)).toThrow("שני הפרופילים אינם על מישורים מקבילים (4.0°).");
    const lifted = [...IDENTITY];
    lifted[12] = 5;
    lifted[14] = 20;
    const moved = secondProfileInFirstPlane([[0, 0], [1, 0], [0, 1]], lifted);
    expect(moved.heightMm).toBeCloseTo(20, 9);
    expect(moved.outline[0]).toEqual([5, 0]);
  });
});

describe("sketchSolid job and the layer kinds", () => {
  it("sweep: the job returns layer data that the kind sanitizes and builds in a document", async () => {
    const result = await executeJob("sketchSolid", { kind: "sweep", profile: [circle(3)], path: [roundedRect] }, ctx);
    if (!result.ok) throw new Error(result.whyHe);
    const kind = findLayerKind("sweep");
    if (!kind) throw new Error("sweep kind not registered");
    const common = {
      id: "sweep1",
      name: "sweep",
      visible: true,
      locked: false,
      materialSlotId: "slot1",
      transform: identityTransform(),
      previewOpacity: 1,
    };
    const warningsHe: string[] = [];
    // Through JSON, as a design file would carry it.
    const layer = kind.sanitize(JSON.parse(JSON.stringify(result.data)), common as never, {
      number: (value, fallback) => (typeof value === "number" && Number.isFinite(value) ? value : fallback),
      string: (value, fallback) => (typeof value === "string" ? value : fallback),
      combine: "standalone",
      meshIdMap: new Map(),
      warningsHe,
    });
    expect(layer).not.toBeNull();
    const document = { ...emptyDocument(), layers: [layer as never] };
    const built = await buildDocument(document, { useLayerCache: false });
    expect(built.status).toBe("ok");
    expect(Math.abs(built.parts[0].stats.volumeMm3 - result.volumeMm3) / result.volumeMm3).toBeLessThan(1e-3);
    expect(built.parts[0].stats.dimensionsMm.z).toBeCloseTo(6, 1);
    // Garbage is dropped with a message, not built.
    expect(kind.sanitize({ type: "sweep", profile: "x" }, common as never, { number: () => 0, string: () => "", combine: "standalone", meshIdMap: new Map(), warningsHe })).toBeNull();
    expect(warningsHe).toHaveLength(1);
  });

  it("sweep: a profile wider than the path's corners is refused by the job", async () => {
    const result = await executeJob("sketchSolid", { kind: "sweep", profile: [circle(10)], path: [roundedRect] }, ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.whyHe).toContain("במסלול יש קשת ברדיוס 8.0 מ״מ, והפרופיל ברוחב 20.0 מ״מ");
  });

  it("loft: two circle sketches 20 mm apart give the frustum", async () => {
    const lifted = [...IDENTITY];
    lifted[14] = 20;
    const result = await executeJob("sketchSolid", { kind: "loft", a: [circle(10)], b: [circle(5)], relative: lifted }, ctx);
    if (!result.ok) throw new Error(result.whyHe);
    const expected = (Math.PI * 20 * (100 + 50 + 25)) / 3;
    expect(Math.abs(result.volumeMm3 - expected) / expected).toBeLessThan(0.01);
    const kernel = await getGeometryKernel();
    const solid = await findLayerKind("loft")?.build(kernel, { ...result.data, id: "l", name: "l" } as never, { effectiveCombine: "standalone" });
    expect(solid?.volumeMm3()).toBeCloseTo(result.volumeMm3, 3);
    solid?.dispose();
  });

  it("registers the three mechanical modifier kinds", () => {
    for (const kind of ["holeWizard", "edgeChamfer", "rib"]) expect(findModifierKind(kind)).toBeDefined();
  });
});
