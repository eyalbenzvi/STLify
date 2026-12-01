/**
 * Configurations (F-28): N configurations → N nesting rows, each built with
 * its own parameter values.
 */

import { beforeEach, describe, expect, it } from "vitest";
import type { DesignDocument } from "@/types/design";
import { buildDocument, clearLayerSolidCache } from "@/lib/geometry/buildDocument";
import { emptyDocument } from "@/lib/geometry/documentTemplates";
import { meshDataBounds, meshDataVolume } from "@/lib/geometry/meshData";
import { addRectangle } from "../build";
import { makeConstraint } from "../constraints";
import { addConfiguration, applyConfiguration, exportConfigurations } from "../configurations";
import { dimensionBindingPath } from "../dimensionEdit";
import { makeExtrudeLayer, makeSketchLayer } from "../featureFactory";
import { addConstraint } from "../solver";
import { ORIGIN_POINT_ID, emptySketch } from "../types";

beforeEach(() => clearLayerSolidCache());

/** A plate "length" × 20, "thickness" deep, both driven by parameters. */
function family(): DesignDocument {
  const rect = addRectangle(emptySketch(), [0, 0], [40, 20]);
  let sketch = rect.sketch;
  const add = (kind: "coincident" | "distance", refs: string[], value?: number) => {
    const made = makeConstraint(sketch, kind, refs, value);
    if (!made.ok) throw new Error(made.messageHe);
    const added = addConstraint(sketch, made.constraint);
    if (!added.ok) throw new Error(added.messageHe);
    sketch = added.sketch;
    return made.constraint.id;
  };
  add("coincident", [rect.pointIds[0], ORIGIN_POINT_ID]);
  const widthId = add("distance", [rect.lineIds[0]], 40);
  add("distance", [rect.lineIds[1]], 20);
  const sketchLayer = makeSketchLayer({ name: "סקיצה 1", materialSlotId: "slot1", sketch, bindings: { [dimensionBindingPath(widthId)]: "length" } });
  const extrude = makeExtrudeLayer({ name: "הוצאה 1", materialSlotId: "slot1", sketchId: sketchLayer.id, mode: "add", depthMm: 5, bindings: { depthMm: "thickness" } });
  return {
    ...emptyDocument(),
    baseMode: "baseless",
    layers: [sketchLayer, extrude],
    parameters: [
      { name: "length", value: 40, expression: "", noteHe: "" },
      { name: "thickness", value: 5, expression: "", noteHe: "" },
    ],
  };
}

function withConfigurations(): DesignDocument {
  let document = addConfiguration(family(), "S");
  for (const [name, length, thickness] of [["M", 60, 6], ["L", 90, 8]] as const) {
    document = addConfiguration(document, name);
    const last = document.configurations![document.configurations!.length - 1];
    last.values = { length, thickness };
  }
  return document;
}

describe("configurations", () => {
  it("a new configuration captures the current values and becomes active", () => {
    const document = addConfiguration(family(), "S");
    expect(document.configurations).toHaveLength(1);
    expect(document.configurations![0].values).toEqual({ length: 40, thickness: 5 });
    expect(document.activeConfigurationId).toBe(document.configurations![0].id);
  });

  it("activating a configuration rebuilds the body with its values", async () => {
    const document = withConfigurations();
    const large = applyConfiguration(document, document.configurations![2].id);
    expect(large.failuresHe).toEqual([]);
    const result = await buildDocument(large.document);
    expect(result.parts[0].stats.dimensionsMm.x).toBeCloseTo(90, 5);
    expect(result.parts[0].stats.dimensionsMm.z).toBeCloseTo(8, 5);
    expect(result.parts[0].stats.volumeMm3).toBeCloseTo(90 * 20 * 8, 3);
  });

  it("N configurations become N nesting rows, each with its own geometry", async () => {
    const document = withConfigurations();
    const progress: string[] = [];
    const exported = await exportConfigurations(document, "bracket", (d) => buildDocument(d), (i, n) => progress.push(`${i}/${n}`));
    expect(exported.sent).toEqual(["bracket-S.stl", "bracket-M.stl", "bracket-L.stl"]);
    expect(exported.skippedHe).toEqual([]);
    expect(progress).toEqual(["1/3", "2/3", "3/3"]);
    expect(exported.rows).toHaveLength(3);
    const expected = [
      [40, 5],
      [60, 6],
      [90, 8],
    ];
    exported.rows.forEach((row, i) => {
      expect(row).toMatchObject({ unit: "mm", quantity: 1, orientation: "free", check: "pending" });
      const bounds = meshDataBounds(row.rawMesh);
      expect(bounds.max.x - bounds.min.x).toBeCloseTo(expected[i][0], 4);
      expect(meshDataVolume(row.rawMesh)).toBeCloseTo(expected[i][0] * 20 * expected[i][1], 2);
    });
    expect(new Set(exported.rows.map((r) => r.id)).size).toBe(3);
  });

  it("a configuration that does not build is left out and named", async () => {
    const document = withConfigurations();
    document.configurations![1].values = { length: 60, thickness: 5000 }; // beyond the extrude range
    const exported = await exportConfigurations(document, "bracket", (d) => buildDocument(d));
    expect(exported.sent).toEqual(["bracket-S.stl", "bracket-L.stl"]);
    expect(exported.skippedHe).toHaveLength(1);
    expect(exported.skippedHe[0]).toContain("'M' לא נבנתה");
    expect(exported.skippedHe[0]).toContain("הוצאה 1");
  });
});
