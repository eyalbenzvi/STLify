/**
 * Schema v4: old (v3) designs still open; the new optional fields survive a
 * save/load round trip with their references intact; nested binding paths;
 * share links that are too long say why.
 */

import { describe, expect, it } from "vitest";
import { DESIGN_SCHEMA_VERSION, type DesignDocument } from "@/types/design";
import { readBindingPath, writeBindingPath } from "@/lib/geometry/bindingPaths";
import { buildDocument } from "@/lib/geometry/buildDocument";
import { emptyDocument } from "@/lib/geometry/documentTemplates";
import { DesignFileError, importDesignFile, serializeDesignFile } from "@/lib/serialization/designFile";
import { SHARE_MAX_URL_LENGTH, decodeShareHash, encodeShareHashExplained } from "@/lib/serialization/shareLink";
import { addCircle, addRectangle } from "../build";
import { addConfiguration } from "../configurations";
import { makeExtrudeLayer, makeSketchLayer } from "../featureFactory";
import { isConstraintSketchLayer } from "../sketchLayer";
import { TIMELINE_FAILED_CODE } from "../timeline";
import { emptySketch } from "../types";

/** A design file exactly as schema v3 wrote it. */
const V3_FIXTURE = {
  format: "formadesign",
  schemaVersion: 3,
  createdAt: "2026-01-10T08:00:00.000Z",
  appVersion: "3.0.0",
  document: {
    schemaVersion: 3,
    baseMode: "baseless",
    layers: [
      {
        id: "layer_old_1",
        type: "primitive",
        name: "תיבה",
        visible: true,
        locked: false,
        materialSlotId: "slot1",
        transform: { x: 0, y: 0, z: 0, rotationX: 0, rotationY: 0, rotationZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
        previewOpacity: 1,
        kind: "box",
        widthMm: 30,
        depthMm: 20,
        heightMm: 10,
        radiusMm: 10,
        radius2Mm: 5,
        segments: 64,
        combine: "standalone",
        bindings: { heightMm: "h * 2" },
      },
      {
        id: "layer_old_2",
        type: "sketch",
        name: "סקיצה ישנה",
        visible: true,
        locked: false,
        materialSlotId: "slot1",
        transform: { x: 50, y: 0, z: 0, rotationX: 0, rotationY: 0, rotationZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
        previewOpacity: 1,
        entities: [{ kind: "circle", x: 0, y: 0, radiusMm: 5 }],
        extrudeMm: 3,
        combine: "standalone",
        bevel: { enabled: false, sizeMm: 0.6, segments: 4 },
      },
    ],
    materialSlots: [{ id: "slot1", nameHe: "צבע 1", colorHex: "#2f6feb" }],
    printerProfileId: "genericFdm220",
    printabilityProfileId: "fdmPla",
    customPrintability: null,
    usageProfileId: null,
    templateId: null,
    parameters: [{ name: "h", value: 6, expression: "", noteHe: "" }],
  },
  meshes: [],
};

function plateDocument(): DesignDocument {
  const rect = addRectangle(emptySketch(), [0, 0], [40, 20]);
  const sketch = makeSketchLayer({ name: "סקיצה 1", materialSlotId: "slot1", sketch: addCircle(rect.sketch, [10, 10], 4).sketch, plane: "xz", planeOffsetMm: 2 });
  const body = makeExtrudeLayer({ name: "הוצאה 1", materialSlotId: "slot1", sketchId: sketch.id, mode: "add", depthMm: 10 });
  const holeSketch = makeSketchLayer({ name: "סקיצה 2", materialSlotId: "slot1", sketch: addCircle(emptySketch(), [30, 10], 3).sketch, plane: "xz", planeOffsetMm: 2 });
  const cut = makeExtrudeLayer({ name: "חיסור 1", materialSlotId: "slot1", sketchId: holeSketch.id, targetId: body.id, mode: "cut", depthMm: 5, throughAll: true });
  let document: DesignDocument = {
    ...emptyDocument(),
    baseMode: "baseless",
    layers: [sketch, body, holeSketch, cut],
    parameters: [{ name: "w", value: 40, expression: "", noteHe: "" }],
    timelineEndLayerId: body.id,
  };
  document = addConfiguration(document, "S");
  return document;
}

describe("schema v4", () => {
  it("is the current schema", () => {
    expect(DESIGN_SCHEMA_VERSION).toBe(4);
    expect(JSON.parse(serializeDesignFile(emptyDocument())).schemaVersion).toBe(4);
  });

  it("a v3 design still opens, unchanged, and builds as before", async () => {
    const { document, warningsHe } = importDesignFile(JSON.stringify(V3_FIXTURE));
    expect(warningsHe).toEqual([]);
    expect(document.schemaVersion).toBe(4);
    expect(document.layers.map((l) => l.type)).toEqual(["primitive", "sketch"]);
    // None of the v4 fields is invented for an old file.
    for (const layer of document.layers) {
      expect(layer.inputs).toBeUndefined();
      expect(layer.mergeInto).toBeUndefined();
    }
    expect(document.configurations).toBeUndefined();
    expect(document.timelineEndLayerId).toBeUndefined();
    const result = await buildDocument(document);
    expect(result.status).toBe("ok");
    const box = result.parts.find((p) => p.nameHe === "תיבה")!;
    expect(box.stats.dimensionsMm.z).toBeCloseTo(12, 6); // the v3 top-level binding still applies
    expect(result.parts).toHaveLength(2);
  });

  it("older and newer schemas are refused in words", () => {
    expect(() => importDesignFile(JSON.stringify({ ...V3_FIXTURE, schemaVersion: 2 }))).toThrow(DesignFileError);
    expect(() => importDesignFile(JSON.stringify({ ...V3_FIXTURE, schemaVersion: 5 }))).toThrow(/חדשה יותר/);
  });

  it("a v4 design round-trips: sketch, features and their references on fresh ids", async () => {
    const original = plateDocument();
    const { document, warningsHe } = importDesignFile(serializeDesignFile(original));
    expect(warningsHe).toEqual([]);
    const [sketch, body, holeSketch, cut] = document.layers;
    expect(sketch.id).not.toBe(original.layers[0].id);
    expect(isConstraintSketchLayer(sketch) && sketch.plane).toBe("xz");
    expect(isConstraintSketchLayer(sketch) && sketch.sketch).toEqual((original.layers[0] as { sketch: unknown }).sketch);
    expect(body.inputs).toEqual([sketch.id]);
    expect(cut.inputs).toEqual([holeSketch.id]);
    expect(cut.mergeInto).toEqual({ layerId: body.id, mode: "cut" });
    expect(document.timelineEndLayerId).toBe(body.id);
    expect(document.configurations).toEqual(original.configurations);
    expect(document.activeConfigurationId).toBe(original.activeConfigurationId);

    const full = await buildDocument({ ...document, timelineEndLayerId: null });
    const reference = await buildDocument({ ...original, timelineEndLayerId: null }, { useLayerCache: false });
    expect(full.parts[0].stats.volumeMm3).toBeCloseTo(reference.parts[0].stats.volumeMm3, 6);
  });

  it("a reference to a layer missing from the file stays dangling and fails visibly", async () => {
    const original = plateDocument();
    const file = JSON.parse(serializeDesignFile({ ...original, timelineEndLayerId: null }));
    file.document.layers = file.document.layers.filter((l: { name: string }) => l.name !== "סקיצה 2");
    const { document } = importDesignFile(JSON.stringify(file));
    const cut = document.layers.find((l) => l.name === "חיסור 1")!;
    expect(cut.inputs?.[0]).toMatch(/^missing_/);
    const result = await buildDocument(document);
    expect(result.issues.find((i) => i.code === TIMELINE_FAILED_CODE)?.layerId).toBe(cut.id);
  });

  it("hostile v4 fields are cut down, not trusted", () => {
    const file = JSON.parse(serializeDesignFile(plateDocument()));
    file.document.layers[1].inputs = [...Array.from({ length: 500 }, (_, i) => `x${i}`), 42, null];
    file.document.layers[1].mergeInto = { layerId: 7, mode: "explode" };
    file.document.configurations = [{ id: "a", name: "A", values: { w: "big", __proto__: 1, ok: 2 } }, "junk"];
    const { document } = importDesignFile(JSON.stringify(file));
    expect(document.layers[1].inputs!.length).toBeLessThanOrEqual(16);
    expect(document.layers[1].mergeInto).toBeUndefined();
    expect(document.configurations).toEqual([{ id: "a", name: "A", values: { ok: 2 } }]);
  });
});

describe("nested binding paths", () => {
  const layer = {
    depthMm: 5,
    modifiers: [
      { id: "mod_a", radiusMm: 1 },
      { id: "mod_b", radiusMm: 2 },
    ],
    sketch: { constraints: [{ id: "c1", value: 40 }] },
  };

  it("reads top-level fields, array elements by index or id, and sketch dimensions", () => {
    expect(readBindingPath(layer, "depthMm")).toBe(5);
    expect(readBindingPath(layer, "modifiers.1.radiusMm")).toBe(2);
    expect(readBindingPath(layer, "modifiers.mod_a.radiusMm")).toBe(1);
    expect(readBindingPath(layer, "sketch.constraints.c1.value")).toBe(40);
    expect(readBindingPath(layer, "modifiers.9.radiusMm")).toBeUndefined();
    expect(readBindingPath(layer, "__proto__.polluted")).toBeUndefined();
    expect(readBindingPath(layer, "constructor.name")).toBeUndefined();
  });

  it("writes a copy and leaves the original (and untouched branches) alone", () => {
    const next = writeBindingPath(layer, "modifiers.mod_b.radiusMm", 7);
    expect(next.modifiers[1].radiusMm).toBe(7);
    expect(layer.modifiers[1].radiusMm).toBe(2);
    expect(next.modifiers[0]).toBe(layer.modifiers[0]);
    expect(next.sketch).toBe(layer.sketch);
    // A path that is not a number is not created.
    expect(writeBindingPath(layer, "sketch.constraints.c9.value", 1)).toBe(layer);
    expect(writeBindingPath(layer, "modifiers", 1)).toBe(layer);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("share links over the cap", () => {
  it("a small sketch design fits and comes back intact", async () => {
    const result = await encodeShareHashExplained(plateDocument());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { document } = await decodeShareHash(result.hash);
    expect(document.layers.map((l) => l.type)).toEqual(["csketch", "extrudeFeature", "csketch", "extrudeFeature"]);
  });

  it("a large sketch explains why there is no link", async () => {
    let sketch = emptySketch();
    // Incompressible-ish coordinates: many circles at irregular positions.
    for (let i = 0; i < 900; i++) {
      sketch = addCircle(sketch, [Math.sin(i * 12.9898) * 437.5453, Math.cos(i * 78.233) * 291.1731], 1 + ((i * 0.6180339) % 1) * 7).sketch;
    }
    const layer = makeSketchLayer({ name: "סקיצה גדולה", materialSlotId: "slot1", sketch });
    const result = await encodeShareHashExplained({ ...emptyDocument(), baseMode: "baseless", layers: [layer] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.length).toBeGreaterThan(SHARE_MAX_URL_LENGTH);
    expect(result.reasonHe).toContain("הסקיצה גדולה מדי לקישור שיתוף (מעל 8,000 תווים)");
    expect(result.reasonHe).toContain("שמרו כקובץ עיצוב ושלחו אותו.");
  });
});
