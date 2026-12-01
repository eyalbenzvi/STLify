"use client";

/**
 * Aims the viewer's camera at a point of the part. Lives outside MjfViewer
 * (passed through its `partChildren`), so the viewer itself knows nothing
 * about findings or tools.
 */

import { useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three";

export function CameraFocus({ point, distanceMm, focusKey, from }: {
  /** Target in the part's coordinates, mm. */
  point: { x: number; y: number; z: number };
  /** How far the camera ends up from the target, mm. */
  distanceMm: number;
  /** Changes whenever the camera should move again. */
  focusKey: number;
  /** Look at the point from this side (part coordinates); default keeps the current view direction. */
  from?: { x: number; y: number; z: number };
}) {
  const anchor = useRef<THREE.Group>(null);
  const get = useThree((s) => s.get);
  useEffect(() => {
    const node = anchor.current;
    if (!node) return;
    const { camera, controls, invalidate } = get();
    const target = node.getWorldPosition(new THREE.Vector3());
    const oc = controls as unknown as { target: THREE.Vector3; update: () => void } | null;
    // Keep the viewing direction; only the target and the distance change.
    const dir = camera.position.clone().sub(oc ? oc.target : target);
    // A little off the face's normal, so the depth of a relief can be seen.
    if (from) dir.set(from.x, from.y, from.z).normalize().add(new THREE.Vector3(0.25, -0.2, 0.3)).normalize();
    if (dir.lengthSq() < 1e-9) dir.set(-0.85, -1.25, 0.8);
    if (Math.abs(dir.clone().normalize().z) > 0.98) camera.up.set(0, 1, 0);
    else camera.up.set(0, 0, 1);
    camera.position.copy(target).addScaledVector(dir.normalize(), distanceMm);
    camera.lookAt(target);
    if (oc) {
      oc.target.copy(target);
      oc.update();
    }
    invalidate();
    // Moves only when the caller asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);
  return <group ref={anchor} position={[point.x, point.y, point.z]} />;
}
