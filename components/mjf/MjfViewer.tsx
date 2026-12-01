"use client";

/**
 * 3D view shared by the MJF modules.
 *
 * Deliberately not the editor's SceneView: that component is built around
 * the layer document, gizmos and picking. This one draws either a single
 * part with a per-triangle colour overlay, or thousands of instanced parts
 * inside the build chamber, and nothing else. The chamber outline is always
 * drawn so the scale of what is on screen is never a guess.
 *
 * Model space is Z-up, like the exported files.
 */

import { Canvas, useThree } from "@react-three/fiber";
import { GizmoHelper, GizmoViewport, OrbitControls } from "@react-three/drei";
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import * as THREE from "three";
import type { MeshData } from "@/lib/geometry/meshData";

export interface ViewerInstances {
  key: string;
  mesh: MeshData;
  color: string;
  /** Column-major 4×4 matrices, 16 numbers per instance. */
  matrices: Float32Array;
}

/** A cylinder drawn through the part, e.g. a planned drain hole. */
export interface ViewerMarker {
  /** Start point in the PART's coordinates, mm. */
  fromMm: { x: number; y: number; z: number };
  /** Unit direction of the axis. */
  direction: { x: number; y: number; z: number };
  lengthMm: number;
  diameterMm: number;
}

export interface MjfViewerProps {
  chamberMm: { x: number; y: number; z: number };
  /** One part, centred on the chamber floor for display. */
  part?: { mesh: MeshData; triangleColors?: Float32Array | null } | null;
  instances?: ViewerInstances[];
  /** Hide everything above this height, mm. */
  clipHeightMm?: number | null;
  /** Markers drawn over the single part (always visible, even inside it). */
  markers?: ViewerMarker[];
  /**
   * Called when the single part is clicked (not dragged), with the point and
   * outward normal in the part's coordinates. Turns the cursor into a crosshair.
   */
  onPick?: (point: { x: number; y: number; z: number }, normal: { x: number; y: number; z: number }) => void;
  /**
   * Draw an X/Y/Z triad in the corner. Screens that name sides by axis
   * ("−X", "from below") are guesswork without it.
   */
  showAxes?: boolean;
  /** What the camera frames. */
  frame: "part" | "chamber";
  /** Changes whenever the camera should re-frame. */
  frameKey: string;
  /**
   * Extension points, so tools (measurement, zone boxes, drag gizmos) live in
   * their own files and this viewer is not edited for each of them.
   *
   * `children`: react-three-fiber nodes added to the scene, in CHAMBER
   * coordinates (mm, Z up, origin at the chamber's minimum corner).
   */
  children?: ReactNode;
  /**
   * react-three-fiber nodes drawn with the single part, in the PART's own
   * coordinates (the same space as `markers` and `onPick`). Ignored when no
   * part is shown.
   */
  partChildren?: ReactNode;
  /**
   * DOM content layered above the canvas. The layer ignores the pointer, so
   * orbiting still works; an element that needs clicks sets
   * `pointer-events: auto` on itself.
   */
  overlay?: ReactNode;
}

/** Non-indexed geometry so every triangle can carry its own colour. */
function coloredGeometry(mesh: MeshData, triangleColors: Float32Array | null | undefined): THREE.BufferGeometry {
  const idx = mesh.indices;
  const p = mesh.positions;
  const positions = new Float32Array(idx.length * 3);
  for (let i = 0; i < idx.length; i++) {
    positions[i * 3] = p[idx[i] * 3];
    positions[i * 3 + 1] = p[idx[i] * 3 + 1];
    positions[i * 3 + 2] = p[idx[i] * 3 + 2];
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  if (triangleColors && triangleColors.length === idx.length) {
    const colors = new Float32Array(idx.length * 3);
    for (let t = 0; t < idx.length / 3; t++) {
      for (let v = 0; v < 3; v++) {
        colors[(t * 3 + v) * 3] = triangleColors[t * 3];
        colors[(t * 3 + v) * 3 + 1] = triangleColors[t * 3 + 1];
        colors[(t * 3 + v) * 3 + 2] = triangleColors[t * 3 + 2];
      }
    }
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  }
  g.computeVertexNormals();
  return g;
}

function indexedGeometry(mesh: MeshData): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  // Flat shading reads better than averaged normals on clustered proxies.
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  g.dispose();
  return flat;
}

function InstancedPart({ group, plane }: { group: ViewerInstances; plane: THREE.Plane | null }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(() => indexedGeometry(group.mesh), [group.mesh]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const count = group.matrices.length / 16;
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const m = new THREE.Matrix4();
    for (let i = 0; i < count; i++) {
      m.fromArray(group.matrices, i * 16);
      mesh.setMatrixAt(i, m);
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [group.matrices, count]);
  return (
    <instancedMesh ref={ref} args={[geometry, undefined, Math.max(1, count)]} frustumCulled={false}>
      <meshStandardMaterial
        color={group.color}
        roughness={0.75}
        metalness={0.05}
        side={THREE.DoubleSide}
        clippingPlanes={plane ? [plane] : []}
      />
    </instancedMesh>
  );
}

function Marker({ marker }: { marker: ViewerMarker }) {
  const { position, quaternion } = useMemo(() => {
    const dir = new THREE.Vector3(marker.direction.x, marker.direction.y, marker.direction.z).normalize();
    return {
      position: new THREE.Vector3(marker.fromMm.x, marker.fromMm.y, marker.fromMm.z).addScaledVector(dir, marker.lengthMm / 2),
      // three's cylinder runs along +Y.
      quaternion: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir),
    };
  }, [marker]);
  return (
    <mesh position={position} quaternion={quaternion} renderOrder={10}>
      <cylinderGeometry args={[marker.diameterMm / 2, marker.diameterMm / 2, marker.lengthMm, 24]} />
      {/* Drawn over everything: a hole inside the part must still be seen. */}
      <meshBasicMaterial color="#dc2626" depthTest={false} transparent opacity={0.85} />
    </mesh>
  );
}

function SinglePart({
  part,
  plane,
  onPick,
}: {
  part: NonNullable<MjfViewerProps["part"]>;
  plane: THREE.Plane | null;
  onPick?: MjfViewerProps["onPick"];
}) {
  const geometry = useMemo(() => coloredGeometry(part.mesh, part.triangleColors), [part.mesh, part.triangleColors]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const hasColors = !!geometry.getAttribute("color");
  return (
    <mesh
      geometry={geometry}
      onClick={
        onPick
          ? (e) => {
              // A drag that orbits the camera also ends in a click event.
              if (e.delta > 4 || !e.face) return;
              e.stopPropagation();
              const local = e.object.worldToLocal(e.point.clone());
              onPick({ x: local.x, y: local.y, z: local.z }, { x: e.face.normal.x, y: e.face.normal.y, z: e.face.normal.z });
            }
          : undefined
      }
    >
      {/* Keyed on purpose: switching vertex colours on needs a new shader
          program, which three.js only builds for a new material. */}
      <meshStandardMaterial
        key={hasColors ? "overlay" : "plain"}
        color={hasColors ? "#ffffff" : "#94a3b8"}
        vertexColors={hasColors}
        roughness={0.7}
        metalness={0.05}
        side={THREE.DoubleSide}
        clippingPlanes={plane ? [plane] : []}
      />
    </mesh>
  );
}

function ChamberOutline({ size, floor }: { size: { x: number; y: number; z: number }; floor: boolean }) {
  const geometry = useMemo(() => {
    const box = new THREE.BoxGeometry(size.x, size.y, size.z);
    box.translate(size.x / 2, size.y / 2, size.z / 2);
    const edges = new THREE.EdgesGeometry(box);
    box.dispose();
    return edges;
  }, [size.x, size.y, size.z]);
  // The chamber floor as a grid of lines, never a surface: a filled floor
  // hides the bottom of the build from exactly the angle one looks from to
  // check what sits on it.
  const grid = useMemo(() => {
    const step = 50;
    const pts: number[] = [];
    for (let x = step; x < size.x; x += step) pts.push(x, 0, 0, x, size.y, 0);
    for (let y = step; y < size.y; y += step) pts.push(0, y, 0, size.x, y, 0);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return g;
  }, [size.x, size.y]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => grid.dispose(), [grid]);
  return (
    <>
      <lineSegments geometry={geometry}>
        <lineBasicMaterial color="#64748b" />
      </lineSegments>
      {floor && (
        <lineSegments geometry={grid}>
          <lineBasicMaterial color="#cbd5e1" />
        </lineSegments>
      )}
    </>
  );
}

function Framing({ center, radius, frameKey }: { center: THREE.Vector3; radius: number; frameKey: string }) {
  // Read the live state inside the effect: the camera is three.js's own
  // mutable object, not React state.
  const get = useThree((s) => s.get);
  const controls = useThree((s) => s.controls);
  useEffect(() => {
    const { camera, invalidate } = get();
    const cam = camera as THREE.PerspectiveCamera;
    const dist = (radius / Math.sin((cam.fov * Math.PI) / 360)) * 1.15;
    const dir = new THREE.Vector3(-0.85, -1.25, 0.8).normalize();
    cam.position.copy(center).addScaledVector(dir, dist);
    cam.near = Math.max(0.1, dist / 500);
    cam.far = dist * 20;
    cam.up.set(0, 0, 1);
    cam.lookAt(center);
    cam.updateProjectionMatrix();
    const oc = controls as unknown as { target: THREE.Vector3; update: () => void } | null;
    if (oc) {
      oc.target.copy(center);
      oc.update();
    }
    invalidate();
    // Re-frame only when the caller says the subject changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameKey, controls]);
  return null;
}

function ClippingSwitch({ enabled }: { enabled: boolean }) {
  const get = useThree((s) => s.get);
  useEffect(() => {
    const { gl, invalidate } = get();
    gl.localClippingEnabled = enabled;
    invalidate();
  }, [get, enabled]);
  return null;
}

export function MjfViewer(props: MjfViewerProps) {
  const { chamberMm, part, instances, clipHeightMm, frame, markers, onPick } = props;
  const plane = useMemo(
    () => (clipHeightMm != null ? new THREE.Plane(new THREE.Vector3(0, 0, -1), clipHeightMm) : null),
    [clipHeightMm]
  );

  // A single part is shown standing on the middle of the chamber floor.
  const partOffset = useMemo(() => {
    if (!part) return new THREE.Vector3();
    const p = part.mesh.positions;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        if (p[i + a] < lo[a]) lo[a] = p[i + a];
        if (p[i + a] > hi[a]) hi[a] = p[i + a];
      }
    }
    if (!Number.isFinite(lo[0])) return new THREE.Vector3();
    return new THREE.Vector3(chamberMm.x / 2 - (lo[0] + hi[0]) / 2, chamberMm.y / 2 - (lo[1] + hi[1]) / 2, -lo[2]);
  }, [part, chamberMm.x, chamberMm.y]);

  const { center, radius } = useMemo(() => {
    if (frame === "part" && part) {
      const p = part.mesh.positions;
      const box = new THREE.Box3();
      const v = new THREE.Vector3();
      for (let i = 0; i < p.length; i += 3) box.expandByPoint(v.set(p[i], p[i + 1], p[i + 2]));
      if (!box.isEmpty()) {
        const c = box.getCenter(new THREE.Vector3()).add(partOffset);
        return { center: c, radius: Math.max(5, box.getSize(new THREE.Vector3()).length() / 2) };
      }
    }
    const c = new THREE.Vector3(chamberMm.x / 2, chamberMm.y / 2, chamberMm.z / 2);
    return { center: c, radius: Math.hypot(chamberMm.x, chamberMm.y, chamberMm.z) / 2 };
  }, [frame, part, partOffset, chamberMm.x, chamberMm.y, chamberMm.z]);

  const canvas = (
    <Canvas
      frameloop="demand"
      dpr={[1, 2]}
      camera={{ fov: 38, up: [0, 0, 1], position: [-400, -600, 500], near: 1, far: 20000 }}
      gl={{ antialias: true, preserveDrawingBuffer: true }}
      data-testid="mjf-viewer"
      style={{ cursor: onPick ? "crosshair" : undefined }}
    >
      <color attach="background" args={["#f1f5f9"]} />
      <ambientLight intensity={0.75} />
      <directionalLight position={[-300, -500, 900]} intensity={1.6} />
      <directionalLight position={[500, 400, 300]} intensity={0.6} />
      {/* From underneath, so a build viewed from below is not a silhouette. */}
      <directionalLight position={[200, 300, -800]} intensity={0.9} />
      <ClippingSwitch enabled={plane !== null} />
      <ChamberOutline size={chamberMm} floor={!part} />
      {part && (
        <group position={partOffset}>
          <SinglePart part={part} plane={null} onPick={onPick} />
          {markers?.map((m, i) => <Marker key={i} marker={m} />)}
          {props.partChildren}
        </group>
      )}
      {instances?.map((g) => <InstancedPart key={g.key} group={g} plane={plane} />)}
      {props.children}
      <OrbitControls makeDefault enableDamping={false} />
      {props.showAxes && (
        <GizmoHelper alignment="top-left" margin={[64, 64]}>
          <GizmoViewport axisColors={["#dc2626", "#16a34a", "#2563eb"]} labelColor="#ffffff" />
        </GizmoHelper>
      )}
      <Framing center={center} radius={radius} frameKey={props.frameKey} />
    </Canvas>
  );
  // Without an overlay the canvas is returned bare, exactly as before.
  if (props.overlay == null) return canvas;
  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      {canvas}
      <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }} data-testid="mjf-viewer-overlay">
        {props.overlay}
      </div>
    </div>
  );
}
