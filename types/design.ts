/**
 * V3 domain model: layer-based design documents (schema v4 adds the
 * parametric timeline fields, all optional).
 *
 * Every linear value is in millimetres; every angle is in degrees.
 * Documents are plain JSON-serializable values (no class instances, no
 * typed arrays) so undo/redo snapshots and the portable design file can
 * share the exact same representation. Heavy mesh payloads live in the
 * session mesh store (lib/geometry/meshStore.ts) and are referenced from
 * layers by `meshId`.
 */

import type { FontId, TextAlign } from "@/lib/geometry/types";
import type { Modifier } from "@/lib/geometry/modifiers";
import type { ParameterDefinition } from "@/lib/geometry/expression";
import type { CalibrationSettings } from "@/lib/geometry/calibration";
import type { PrinterProfile } from "@/types/profiles";

// Re-exported so UI code can import the domain model from one place.
export type { Modifier } from "@/lib/geometry/modifiers";
export type { ParameterDefinition } from "@/lib/geometry/expression";
export type { CalibrationSettings } from "@/lib/geometry/calibration";

/** Schema version written into portable design files. */
export const DESIGN_SCHEMA_VERSION = 4;

// ---------------------------------------------------------------------------
// Transforms
// ---------------------------------------------------------------------------

/**
 * Full TRS transform. Matrix composition matches three.js:
 * M = T · R(euler XYZ, degrees) · S, i.e. scale first, then rotate, then move.
 */
export interface Transform3D {
  x: number;
  y: number;
  z: number;
  rotationX: number;
  rotationY: number;
  rotationZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

/** One of the three world axes. */
export type Axis = "x" | "y" | "z";

export function identityTransform(): Transform3D {
  return {
    x: 0,
    y: 0,
    z: 0,
    rotationX: 0,
    rotationY: 0,
    rotationZ: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
  };
}

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

export type BuiltinLayerType =
  | "base"
  | "text"
  | "svg"
  | "imageRelief"
  | "importedMesh"
  | "primitive"
  | "sketch"
  | "hole";

/**
 * Layer types added through the layer-kind registry
 * (lib/geometry/registry/layerKinds.ts). Empty here on purpose: a new kind
 * adds itself from its own file by declaration merging, so this file is not
 * edited for it.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ExtensionLayerMap {}

/** A layer of any registered extension kind (`never` while there are none). */
export type ExtensionLayer = ExtensionLayerMap[keyof ExtensionLayerMap];

export type LayerType = BuiltinLayerType | keyof ExtensionLayerMap;

/**
 * How a shape layer participates in the printable result while in
 * "withBase" mode. In "baseless" mode every non-hole layer is standalone.
 * "inlay" = flush insert: the base gets a clearance pocket and the layer
 * becomes a separate printable part (multi-colour inlays).
 */
export type CombineMode = "raised" | "engraved" | "inlay" | "standalone";

/** Optional bevel for extruded (text/SVG/silhouette) layers. */
export interface BevelSettings {
  enabled: boolean;
  /** Bevel inset/height in mm. */
  sizeMm: number;
  /** Number of offset steps used to approximate the chamfer (2–8). */
  segments: number;
}

export interface LayerCommon {
  /** Stable unique id (never re-used within a document). */
  id: string;
  /**
   * Parent layer id, or null for a top-level layer. A child's transform is
   * relative to its parent, so moving a group moves everything under it.
   * Cycles are rejected by validation and broken defensively at build time.
   */
  parentId?: string | null;
  /**
   * Local-space point the layer rotates and scales around. Defaults to the
   * layer's own origin. Without this, rotating a lid always spun it around
   * the world origin rather than its hinge.
   */
  pivot?: { x: number; y: number; z: number };
  /**
   * Re-editable operations applied to this layer's body on every rebuild.
   * See lib/geometry/modifiers.ts.
   */
  modifiers?: Modifier[];
  /**
   * Expressions bound to this layer's numeric fields, keyed by field name
   * (e.g. `{ extrudeMm: "wall * 2" }`). An empty or invalid expression
   * leaves the stored literal in place.
   */
  bindings?: Record<string, string>;
  /**
   * Schema v4. Ids of the layers this one is BUILT FROM (an extrusion's
   * sketch). The order of `document.layers` is the timeline; the build
   * resolves these in dependency order and folds their content into this
   * layer's cache key, so an upstream change rebuilds exactly what depends
   * on it. A reference that no longer resolves makes the layer fail visibly
   * (see lib/sketch/timeline.ts) — it is never re-attached to something else.
   */
  inputs?: string[];
  /**
   * Schema v4. This layer's body is not a part of its own: it is added to,
   * or cut from, the body of another layer when the document is assembled.
   */
  mergeInto?: { layerId: string; mode: "add" | "cut" };
  type: LayerType;
  /** User-facing layer name (free text, usually Hebrew). */
  name: string;
  visible: boolean;
  locked: boolean;
  /** Id of the material slot used for preview + multi-part export colors. */
  materialSlotId: string;
  /**
   * Regions of this layer's body painted with a material other than the
   * layer's own. See lib/geometry/painting.ts — the regions are separated
   * into their own printable parts at export.
   */
  facePaint?: FacePaint[];
  transform: Transform3D;
  /** Preview-only opacity (1 = opaque). Never affects exported geometry. */
  previewOpacity: number;
}

/** The single base plate (only meaningful in "withBase" mode). */
export interface BaseLayer extends LayerCommon {
  type: "base";
  shape: "rectangle" | "roundedRectangle" | "circle";
  /** Plate size along X (for circles: the diameter). */
  widthMm: number;
  heightMm: number;
  thicknessMm: number;
  cornerRadiusMm: number;
  /** Raised border ring on the top face (coasters, medals, plaques). */
  rimEnabled: boolean;
  rimWidthMm: number;
  rimHeightMm: number;
}

export interface TextLayer extends LayerCommon {
  type: "text";
  content: string;
  fontId: FontId;
  sizeMm: number;
  bold: boolean;
  align: TextAlign;
  lineSpacing: number;
  /** Extra spacing between glyphs, in mm (0 = font default). */
  letterSpacingMm: number;
  /** Bidi handling: "auto" = simplified bidi reorder, "ltr" = keep order. */
  direction: "auto" | "ltr";
  /** Arc radius for curved (medal-style) text, mm. 0 = straight. */
  curveRadiusMm: number;
  /** Mirror horizontally — required for stamps. */
  mirrored: boolean;
  /** Extrusion depth (raised height / engrave depth / standalone thickness). */
  extrudeMm: number;
  combine: CombineMode;
  bevel: BevelSettings;
}

/**
 * Closed 2D contours in mm, stored inline (JSON-safe). Winding follows the
 * NonZero fill rule: opposite-winding contours are holes.
 */
export type StoredContour = [number, number][];

export interface SvgLayer extends LayerCommon {
  type: "svg";
  /** Original file name, for display. */
  sourceName: string;
  /** Contours in mm, already scaled/centred at import time. */
  contours: StoredContour[];
  extrudeMm: number;
  combine: CombineMode;
  bevel: BevelSettings;
}

export type ImageReliefMode = "silhouette" | "relief";

/**
 * A layer generated from a raster image. Silhouette mode stores threshold
 * contours (extruded live like SVG); relief mode stores the generated closed
 * solid in the mesh store plus the settings used to build it.
 */
export interface ImageReliefLayer extends LayerCommon {
  type: "imageRelief";
  sourceName: string;
  mode: ImageReliefMode;
  /** Silhouette contours (empty in relief mode). */
  contours: StoredContour[];
  /** Mesh-store id of the generated relief solid (null in silhouette mode). */
  meshId: string | null;
  /** Generation settings, kept for display + regeneration via the dialog. */
  settings: {
    targetWidthMm: number;
    /** Silhouette: luminance threshold 0..1. */
    threshold: number;
    invert: boolean;
    /** Relief: total height above the minimum thickness. */
    reliefHeightMm: number;
    /** Closed-body floor thickness (relief) / extrusion depth (silhouette). */
    minThicknessMm: number;
    /** Grid resolution used along the image's larger axis. */
    resolution: number;
    /** Smoothing passes applied to the height field. */
    smoothingLevel: number;
  };
  extrudeMm: number;
  combine: CombineMode;
  bevel: BevelSettings;
}

/** Provenance of an imported/computed mesh layer. */
export interface MeshProvenance {
  kind:
    /**
     * Any imported mesh FILE — STL, OBJ, or a body out of a 3MF build. The
     * name predates the other two formats and stays because it is what the
     * design file's sanitizer stores: every kind except the print aids below
     * collapses to this one on save, so a new name would not survive a round
     * trip. `fileName` is where the actual format lives.
     */
    | "stlImport"
    | "booleanResult"
    | "cutResult"
    | "splitPart"
    | "hollowResult"
    | "thickenResult"
    | "smoothResult"
    | "simplifyResult"
    | "connectorResult"
    | "imageRelief"
    /**
     * Print-aid geometry. These kinds change EXPORT semantics: 3MF marks
     * them so the slicer treats them as removable aids, not as the model.
     */
    | "supportResult"
    | "brimResult"
    | "raftResult";
  /** Original file name for an imported mesh file. */
  fileName?: string;
  /** Hebrew description of the producing operation. */
  descriptionHe?: string;
  /** Ids of the source layers for derived results. */
  sourceLayerIds?: string[];
}

/**
 * Per-face material assignment.
 *
 * Material was a per-LAYER property, so a two-colour print meant splitting
 * the body into two layers by hand. Painting regions records the material per
 * triangle instead, and the export pipeline separates the painted regions
 * into their own parts.
 */
export interface FacePaint {
  materialSlotId: string;
  /** Triangle indices into the layer's BUILT body (localMesh order). */
  triangles: number[];
  /**
   * Triangle count of the body the region was picked on. Indices only mean
   * anything for that mesh, so paint recorded against a different one is
   * discarded rather than applied to unrelated faces.
   */
  meshTriangleCount: number;
  /**
   * How deep the painted region reaches into the body when it is separated
   * for a multi-material print (mm).
   */
  depthMm: number;
  /**
   * SPATIAL anchors of the painted region: 7 numbers per painted triangle —
   * centroid (x,y,z), outward normal (nx,ny,nz) and circumradius-ish size r,
   * all in the layer's LOCAL frame at paint time. When the body is rebuilt
   * into a different triangulation, the paint is re-projected onto the new
   * mesh by anchor proximity instead of being discarded (painting.ts,
   * reanchorPaints). Optional: paint saved before V6 has no anchors and
   * keeps the old discard-with-warning behaviour.
   */
  anchors?: number[];
}

export interface ImportedMeshLayer extends LayerCommon {
  type: "importedMesh";
  /** Id of the mesh payload in the session mesh store. */
  meshId: string;
  provenance: MeshProvenance;
  /**
   * Mesh-store id of the untouched original (kept until the user explicitly
   * replaces it via a destructive operation with "replace" semantics).
   */
  originalMeshId: string | null;
  combine: CombineMode;
}

// ---------------------------------------------------------------------------
// Primitive solids
// ---------------------------------------------------------------------------

export type PrimitiveKind =
  | "box"
  | "cylinder"
  | "sphere"
  | "cone"
  | "torus"
  | "wedge"
  | "tube";

/** Display name per primitive kind — the create menu and the layer name. */
export const PRIMITIVE_NAMES_HE: Record<PrimitiveKind, string> = {
  box: "תיבה",
  cylinder: "גליל",
  sphere: "כדור",
  cone: "חרוט",
  torus: "טבעת",
  wedge: "טריז",
  tube: "צינור",
};

/**
 * A parametric primitive solid. Every kind is built from the same parameter
 * set so the properties panel and the design-file validator stay simple; each
 * kind documents which fields it reads and ignores the rest.
 *
 * All primitives are built centred on the local XY origin with z ∈ [0, height]
 * (spheres and tori are centred on z = 0 and then dropped to sit on z = 0),
 * matching the convention every other layer builder follows.
 */
export interface PrimitiveLayer extends LayerCommon {
  type: "primitive";
  kind: PrimitiveKind;
  /** box, wedge: size along X. */
  widthMm: number;
  /** box, wedge: size along Y. */
  depthMm: number;
  /** box, wedge, cylinder, cone, tube: size along Z. */
  heightMm: number;
  /** cylinder/tube outer, sphere, cone bottom, torus major. */
  radiusMm: number;
  /** cone top, tube inner, torus minor. Ignored by the other kinds. */
  radius2Mm: number;
  /** Facets around the axis for curved kinds. */
  segments: number;
  combine: CombineMode;
}

// ---------------------------------------------------------------------------
// Sketches
// ---------------------------------------------------------------------------

/**
 * A 2D sketch entity, in millimetres, in the sketch layer's local XY plane.
 * Entities are resolved together with the NonZero fill rule, so overlapping
 * shapes merge and an opposite-wound shape cuts a hole — the same rule the
 * kernel already applies to font glyphs and SVG artwork.
 */
export type SketchEntity =
  | {
      kind: "polyline";
      points: [number, number][];
      /** Open polylines are stroked to `strokeWidthMm`; closed ones are filled. */
      closed: boolean;
      strokeWidthMm: number;
    }
  | {
      kind: "rectangle";
      x: number;
      y: number;
      widthMm: number;
      heightMm: number;
      cornerRadiusMm: number;
      rotationDeg: number;
    }
  | { kind: "circle"; x: number; y: number; radiusMm: number }
  | {
      kind: "ellipse";
      x: number;
      y: number;
      radiusXMm: number;
      radiusYMm: number;
      rotationDeg: number;
    }
  | {
      kind: "polygon";
      x: number;
      y: number;
      radiusMm: number;
      sides: number;
      rotationDeg: number;
    }
  | {
      /** A quadratic Bezier chain: [start, control, end, control, end, ...]. */
      kind: "bezier";
      points: [number, number][];
      closed: boolean;
      strokeWidthMm: number;
    };

/** A drawn 2D profile, extruded exactly like an imported SVG. */
export interface SketchLayer extends LayerCommon {
  type: "sketch";
  entities: SketchEntity[];
  extrudeMm: number;
  combine: CombineMode;
  bevel: BevelSettings;
}

/** A cylindrical cut. Direction is the layer's local +Z axis. */
export interface HoleLayer extends LayerCommon {
  type: "hole";
  diameterMm: number;
  /** "through" ignores depthMm and cuts the full body. */
  depthMode: "through" | "blind";
  depthMm: number;
}

export type DesignLayer =
  | BaseLayer
  | TextLayer
  | SvgLayer
  | ImageReliefLayer
  | ImportedMeshLayer
  | PrimitiveLayer
  | SketchLayer
  | HoleLayer
  | ExtensionLayer;

/** The layers the editor's own switches handle, without extension kinds. */
export type BuiltinLayer = Exclude<DesignLayer, ExtensionLayer>;

/** Layers that produce a printable body of their own. */
export type ShapeLayer = Exclude<DesignLayer, HoleLayer>;

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

export type BaseMode = "withBase" | "baseless";

export interface MaterialSlot {
  id: string;
  nameHe: string;
  colorHex: string;
}

/**
 * The id every document's first material slot carries. Also the last-resort
 * value when a layer names a slot that no longer exists — a design file
 * written by an older version, or a slot the user deleted.
 */
export const FALLBACK_MATERIAL_SLOT_ID = "slot1";

export interface DesignDocument {
  schemaVersion: typeof DESIGN_SCHEMA_VERSION;
  /** Design mode: with a base plate (V2 behaviour) or independent objects. */
  baseMode: BaseMode;
  layers: DesignLayer[];
  materialSlots: MaterialSlot[];
  printerProfileId: string;
  printabilityProfileId: string;
  /** Non-null when the user customised the printability thresholds. */
  customPrintability: CustomPrintabilityOverrides | null;
  usageProfileId: string | null;
  /** Template that seeded the document (display only). */
  templateId: string | null;
  /**
   * Named parameters driving expression-bound layer fields. Turns one
   * document into a product family.
   */
  parameters?: ParameterDefinition[];
  /**
   * Measured printer behaviour: one calibrated clearance plus the hole and
   * first-layer corrections. Every fit in the document derives from this, so
   * calibrating once fixes connectors, inlays, enclosures and threads
   * together.
   */
  calibration?: CalibrationSettings;
  /**
   * User-defined printers, stored in the document so a design carries the
   * machine it was made for. Looked up before the built-in profiles.
   */
  customPrinters?: PrinterProfile[];
  /**
   * Schema v4. Named sets of parameter values ("S / M / L" of one part).
   * Activating one writes its values into `parameters`.
   */
  configurations?: DesignConfiguration[];
  /** Schema v4. Id of the configuration the parameters currently hold. */
  activeConfigurationId?: string | null;
  /**
   * Schema v4. "Build up to here": layers after this one in `layers` are
   * left out of the build. Null or absent builds everything.
   */
  timelineEndLayerId?: string | null;
}

/** A named set of values for the document's parameters. */
export interface DesignConfiguration {
  id: string;
  name: string;
  /** Parameter name -> literal value. A parameter not listed keeps its own. */
  values: Record<string, number>;
}

/** User-editable overrides on top of a printability profile. */
export interface CustomPrintabilityOverrides {
  minWallMm?: number;
  minUnsupportedWallMm?: number;
  minFeatureMm?: number;
  minHoleDiameterMm?: number;
  clearanceMm?: number;
  maxOverhangDeg?: number;
  nozzleDiameterMm?: number;
  layerHeightMm?: number;
}

// ---------------------------------------------------------------------------
// Operations (parameter records — the geometry work happens in lib/geometry)
// ---------------------------------------------------------------------------

export type BooleanOperationKind = "union" | "difference" | "intersection";

export interface BooleanOperation {
  kind: BooleanOperationKind;
  /** Layer ids in operand order (first = target for difference). */
  layerIds: string[];
  /** What happens to the source layers after a successful operation. */
  sources: "keep" | "hide" | "replace";
}

export type CutPlaneOrientation = "xy" | "xz" | "yz" | "custom";

export interface CutPlaneDefinition {
  orientation: CutPlaneOrientation;
  /** Signed offset from the origin along the plane normal, in mm. */
  offsetMm: number;
  /** Custom-plane rotation (applied to the base orientation), degrees. */
  rotationX: number;
  rotationY: number;
}

export type ConnectorType = "pin" | "key" | "dovetail" | "magnetPocket";

export interface ConnectorDefinition {
  type: ConnectorType;
  /** Pin/pocket diameter or key/dovetail width, mm. */
  sizeMm: number;
  depthMm: number;
  count: number;
  spacingMm: number;
  /** Radial clearance added to the female side, mm. */
  clearanceMm: number;
  edgeMarginMm: number;
}

export interface HollowSettings {
  wallThicknessMm: number;
  /** Keep a solid floor of this thickness (0 = hollow all the way down). */
  preserveBaseMm: number;
}

export interface DrainHoleDefinition {
  diameterMm: number;
  /** Hole entry point in world mm. */
  position: { x: number; y: number; z: number };
  /** Drill direction (unit-ish vector, world space). */
  direction: { x: number; y: number; z: number };
  depthMm: number;
}

export type SmoothingStrength = "light" | "standard" | "strong";

export interface SmoothSettings {
  strength: SmoothingStrength;
  iterations: number;
  preserveFeatures: boolean;
}

export interface SimplifySettings {
  preset: "draft" | "standard" | "aggressive" | "custom";
  /** Simplification tolerance in mm (edge-collapse epsilon). */
  toleranceMm: number;
}

// ---------------------------------------------------------------------------
// Measurements (editor-only, never exported into geometry)
// ---------------------------------------------------------------------------

export type MeasurementKind =
  | "distance"
  | "distanceX"
  | "distanceY"
  | "distanceZ"
  /** Dihedral angle between the faces under two picked points. */
  | "angle"
  /** Radius of the circle through three picked points. */
  | "radius"
  /** Material thickness measured inward from one picked point. */
  | "thickness";

export interface Measurement {
  id: string;
  kind: MeasurementKind;
  a: { x: number; y: number; z: number };
  b: { x: number; y: number; z: number };
  /** Third pick, used by "radius" only. */
  c?: { x: number; y: number; z: number };
  /** Computed value: mm for lengths, degrees for "angle". */
  valueMm: number;
}

// ---------------------------------------------------------------------------
// Validation / analysis results
// ---------------------------------------------------------------------------

export type IssueSeverity = "ok" | "warning" | "critical";

export interface ModelIssue {
  code: string;
  severity: IssueSeverity;
  titleHe: string;
  detailHe: string;
  /** Suggested corrective action, Hebrew. */
  actionHe?: string;
  /** World-space location to highlight, when known. */
  location?: { x: number; y: number; z: number };
  /** The layer the issue is about, when it is about one (timeline status). */
  layerId?: string;
  /** The modifier of that layer the issue is about (code "modifier/failed"). */
  modifierId?: string;
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export interface EditorHistoryState {
  past: HistoryEntry[];
  present: HistoryEntry;
  future: HistoryEntry[];
}

export interface HistoryEntry {
  document: DesignDocument;
  /** Hebrew label of the change that produced this state. */
  labelHe: string;
}

// ---------------------------------------------------------------------------
// Portable design file
// ---------------------------------------------------------------------------

/** A mesh payload serialized into the portable file. */
export interface PortableMesh {
  id: string;
  /** Base64-encoded little-endian Float32 xyz triples. */
  positions: string;
  /** Base64-encoded little-endian Uint32 triangle indices. */
  indices: string;
}

export interface PortableDesignFile {
  format: "formadesign";
  schemaVersion: number;
  createdAt: string;
  appVersion: string;
  document: DesignDocument;
  meshes: PortableMesh[];
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export interface ProductTemplate {
  id: string;
  nameHe: string;
  icon: string;
  /** Builds a fresh document (fresh layer ids) for this template. */
  createDocument: () => DesignDocument;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let idCounter = 0;

/** Generate a stable unique id (session-scoped, collision-safe for imports). */
export function newId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}${Math.floor(
    Math.random() * 46656
  ).toString(36)}`;
}

export function isShapeLayer(layer: DesignLayer): layer is ShapeLayer {
  return layer.type !== "hole";
}

/** The slot a newly created layer is assigned to: the document's first. */
export function primaryMaterialSlotId(document: DesignDocument): string {
  return document.materialSlots[0]?.id ?? FALLBACK_MATERIAL_SLOT_ID;
}

/** Layers that are live 2D-contour extrusions (support bevel + combine). */
export function isContourLayer(
  layer: DesignLayer
): layer is TextLayer | SvgLayer | ImageReliefLayer | SketchLayer {
  return (
    layer.type === "text" ||
    layer.type === "svg" ||
    layer.type === "sketch" ||
    (layer.type === "imageRelief" && layer.mode === "silhouette")
  );
}

/** Default parameters for a freshly created primitive of each kind. */
export function defaultPrimitive(kind: PrimitiveKind): Omit<
  PrimitiveLayer,
  keyof LayerCommon | "type"
> {
  const base = {
    kind,
    widthMm: 20,
    depthMm: 20,
    heightMm: 20,
    radiusMm: 10,
    radius2Mm: 5,
    segments: 64,
    combine: "standalone" as CombineMode,
  };
  switch (kind) {
    case "sphere":
      return { ...base, segments: 48 };
    case "torus":
      return { ...base, radiusMm: 15, radius2Mm: 4, segments: 48 };
    case "cone":
      return { ...base, radius2Mm: 0 };
    case "tube":
      return { ...base, radiusMm: 10, radius2Mm: 7 };
    default:
      return base;
  }
}

export function defaultBevel(): BevelSettings {
  return { enabled: false, sizeMm: 0.6, segments: 4 };
}
