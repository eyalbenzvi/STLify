/**
 * Shared types of the build-nesting engine (docs/MJF-PLAN.md §5).
 *
 * Coordinates: millimetres, Z up, origin at the chamber's min corner. A
 * placement is "rotate the part's mesh by `rotation`, then translate by
 * `translationMm`" — the same convention the 3MF build transform uses, so
 * the export is a direct copy rather than a second derivation.
 */

import type { MeshData } from "@/lib/geometry/meshData";

/** How a part may be turned in the build. */
export type OrientationMode =
  /** Any of the 24 axis-aligned orientations. */
  | "free"
  /** Exactly as loaded. */
  | "locked"
  /** As loaded, plus rotation about the vertical axis. */
  | "zOnly"
  /** Lying down: smallest dimension vertical. */
  | "flat"
  /** Standing up: largest dimension vertical. */
  | "upright";

export interface NestPart {
  id: string;
  name: string;
  mesh: MeshData;
  quantity: number;
  /** Must be in the first build that can hold it. */
  mandatory: boolean;
  /** 1 (low) .. 5 (high). */
  priority: number;
  /** ISO date; earlier dates go first within a priority. */
  dueDate?: string;
  orientation: OrientationMode;
  /** Every copy uses the orientation of the first one placed. */
  sameOrientation?: boolean;
  /** Thickest solid section, mm — decides the "massive part" spacing. */
  maxThicknessMm?: number;
  /** True solid volume, mm³. Computed from the mesh when omitted. */
  volumeMm3?: number;
  /** Free-text order / customer reference carried into the reports. */
  orderRef?: string;
  /**
   * Treat the part's whole envelope as occupied, whatever the build-level
   * setting says. Sinter cages need this: the space between their bars is
   * not free space.
   */
  solidEnvelope?: boolean;
}

/** A sinter cage built around small parts, nested as one unit. */
export interface CageInfo {
  /** Id of the composite part that stands for the cage in the builds. */
  cageId: string;
  name: string;
  /** What is inside, by original part id. */
  contents: { partId: string; count: number }[];
  /** Outer size, mm. */
  sizeMm: { x: number; y: number; z: number };
  /** Size of the openings between the bars, mm. */
  openingMm: number;
}

export interface Placement {
  partId: string;
  /** 0-based copy number of this part. */
  instance: number;
  /** Index into the 24 orientations. */
  orientationIndex: number;
  /** Row-major 3×3 rotation. */
  rotation: number[];
  translationMm: [number, number, number];
  /** World-space bounds of the placed part, mm. */
  boundsMm: { min: [number, number, number]; max: [number, number, number] };
}

export interface BuildResult {
  index: number;
  placements: Placement[];
  /** Sum of true part volumes, mm³. */
  fusedVolumeMm3: number;
  /** Fused volume / addressable chamber volume, percent (HP's definition). */
  densityPct: number;
  /** Fused volume / (chamber area × used height), percent. */
  densityOfUsedHeightPct: number;
  /** Height of the powder bed actually needed, mm (includes bottom margin). */
  heightMm: number;
  /** Estimated fused cross-section per collision-grid layer, mm². */
  layerAreaMm2: Float32Array;
  /** Height of one entry of `layerAreaMm2`, mm. */
  layerStepMm: number;
  /**
   * Why parts were left over for a later build: the density cap stopped
   * more from being added, or there was genuinely no room. Null when this
   * build took everything that remained.
   */
  closedBy: "density" | "space" | null;
  /** Pairs found closer than the minimum spacing by the exact check. */
  spacingViolations: SpacingViolation[];
  /**
   * Parts that cannot be pulled straight out of a neighbour along any axis:
   * linked like chain rings, or sealed inside another part's cavity. They
   * print fine and then cannot be separated.
   */
  interlocked: { part: { partId: string; instance: number }; heldBy: { partId: string; instance: number } }[];
}

export interface SpacingViolation {
  a: { partId: string; instance: number };
  b: { partId: string; instance: number };
  distanceMm: number;
}

export type UnplacedReason = "tooLarge" | "noSpace" | "density" | "orientation" | "filler" | "nextBuild";

export interface UnplacedPart {
  partId: string;
  count: number;
  reason: UnplacedReason;
  reasonHe: string;
}

export interface NestResult {
  builds: BuildResult[];
  unplaced: UnplacedPart[];
  /** Instances requested / placed, across all builds. */
  requested: number;
  placed: number;
  /** Search passes completed (first solution counts as one). */
  iterations: number;
  elapsedMs: number;
  /** Sinter cages created for this run (empty when caging is off). */
  cages?: CageInfo[];
  /**
   * The parts the builds actually refer to. Present when cages were made:
   * it then holds the composite cage parts in place of their contents, and
   * is what the exporters need.
   */
  nestedParts?: NestPart[];
}

export interface NestHooks {
  /** Fraction 0..1 and a Hebrew label. */
  onProgress?: (fraction: number, labelHe: string) => void;
  /** Called with every improved result, so the UI can show it live. */
  onSnapshot?: (result: NestResult) => void;
  /** Return true to stop and keep the best result so far. */
  shouldStop?: () => boolean;
  /** Await point so a worker can receive messages mid-run. */
  checkpoint?: () => Promise<void>;
  /** Clock, injectable for tests. */
  now?: () => number;
}
