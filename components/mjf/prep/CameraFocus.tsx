"use client";

/**
 * Aims the viewer's camera at a point of the part. Lives outside MjfViewer
 * (passed through its `partChildren`), so the viewer itself knows nothing
 * about findings or tools.
 */

import { useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three";

export function CameraFocus({ point, distanceMm, focusKey }: {
  /** Target in the part's coordinates, mm. */
  point: { x: number; y: number; z: number };
  /** How far the camera ends up from the target, mm. */
  distanceMm: number;
  /** Changes whenever the camera should move again. */
  focusKey: number;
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
    if (dir.lengthSq() < 1e-9) dir.set(-0.85, -1.25, 0.8);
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
