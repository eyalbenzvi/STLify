/**
 * Design operations on a body that features are merged into: a hole placed
 * on a boss must be drilled where it was put, through boss and plate, and
 * must not be plugged by the boss or fail for "no surface there".
 */

import { beforeEach, describe, expect, it } from "vitest";
import type { DesignDocument, DesignLayer } from "@/types/design";
import { buildDocument, clearLayerSolidCache } from "@/lib/geometry/buildDocument";
import { emptyDocument } from "@/lib/geometry/documentTemplates";
import type { Modifier } from "@/lib/geometry/modifiers";
import { HOLE_WIZARD_DEFAULTS } from "@/lib/geometry/operations/mechKinds";
import { addCircle, addRectangle } from "../build";
import { makeExtrudeLayer, makeSketchLayer } from "../featureFactory";
import { emptySketch } from "../types";

beforeEach(() => clearLayerSolidCache());

const SLOT = "slot1";

function plateWithBoss(hole: Partial<typeof HOLE_WIZARD_DEFAULTS>): DesignDocument {
  const plateSketch = makeSketchLayer({ name: "סקיצה 1", materialSlotId: SLOT, sketch: addRectangle(emptySketch(), [0, 0], [60, 30]).sketch });
  const plate = makeExtrudeLayer({ name: "הוצאה 1", materialSlotId: SLOT, sketchId: plateSketch.id, mode: "add", depthMm: 10 });
  const bossSketch = makeSketchLayer({ name: "סקיצה 2", materialSlotId: SLOT, sketch: addCircle(emptySketch(), [30, 15], 8).sketch });
  const boss = makeExtrudeLayer({ name: "הוצאה 2", materialSlotId: SLOT, sketchId: bossSketch.id, mode: "add", depthMm: 20, targetId: plate.id });
  const modifier = { ...HOLE_WIZARD_DEFAULTS, ...hole, id: "mod_hole", enabled: true } as unknown as Modifier;
  const drilled = { ...plate, modifiers: [modifier] } as DesignLayer;
  return { ...emptyDocument(), baseMode: "baseless", layers: [plateSketch, drilled, bossSketch, boss] };
}

describe("operations of a body with merged features", () => {
  it("a through hole picked on top of a boss goes through boss and plate", async () => {
    // Picked on the boss's top face (z = 20), M4 through: Ø4.5.
    const document = plateWithBoss({ holeType: "through", size: "M4", px: 30, py: 15, pz: 20, nx: 0, ny: 0, nz: 1 });
    const result = await buildDocument(document);
    expect(result.issues.filter((issue) => issue.code === "modifier/failed")).toEqual([]);
    expect(result.parts).toHaveLength(1);
    const bossArea = Math.PI * 8 * 8;
    const holeArea = Math.PI * 2.25 * 2.25;
    const expected = 60 * 30 * 10 + bossArea * 10 - holeArea * 20;
    const volume = result.parts[0].stats.volumeMm3;
    // Circles are polygons: the boss a little under, the hole a little over.
    expect(Math.abs(volume - expected) / expected).toBeLessThan(0.005);
    expect(volume).toBeLessThan(60 * 30 * 10 + bossArea * 10 - holeArea * 19);
  });

  it("a hole in the plate beside the boss is not affected by the boss", async () => {
    const document = plateWithBoss({ holeType: "through", size: "M4", px: 10, py: 15, pz: 10, nx: 0, ny: 0, nz: 1 });
    const result = await buildDocument(document);
    expect(result.issues.filter((issue) => issue.code === "modifier/failed")).toEqual([]);
    const expected = 60 * 30 * 10 + Math.PI * 64 * 10 - Math.PI * 2.25 * 2.25 * 10;
    expect(Math.abs(result.parts[0].stats.volumeMm3 - expected) / expected).toBeLessThan(0.005);
  });

  it("a second build from the caches gives the same body and the same issues", async () => {
    const document = plateWithBoss({ holeType: "through", size: "M4", px: 30, py: 15, pz: 20, nx: 0, ny: 0, nz: 1 });
    const first = await buildDocument(document);
    const second = await buildDocument(document);
    expect(second.parts[0].stats.volumeMm3).toBeCloseTo(first.parts[0].stats.volumeMm3, 6);
    expect(second.issues).toEqual(first.issues);
  });

  it("a hole whose point is in mid-air fails visibly, with its own id", async () => {
    const document = plateWithBoss({ holeType: "through", size: "M4", px: 30, py: 15, pz: 50, nx: 0, ny: 0, nz: 1 });
    const result = await buildDocument(document);
    const failures = result.issues.filter((issue) => issue.code === "modifier/failed");
    expect(failures).toHaveLength(1);
    expect(failures[0].modifierId).toBe("mod_hole");
    expect(failures[0].layerId).toBe(document.layers[1].id);
  });
});
