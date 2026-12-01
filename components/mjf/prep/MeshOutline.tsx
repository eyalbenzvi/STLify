"use client";

/** The sharp edges of a mesh as dark lines — the original drawn over a proposal. */

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { MeshData } from "@/lib/geometry/meshData";

export function MeshOutline({ mesh, color = "#0f172a", angleDeg = 25 }: { mesh: MeshData; color?: string; angleDeg?: number }) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    const edges = new THREE.EdgesGeometry(g, angleDeg);
    g.dispose();
    return edges;
  }, [mesh, angleDeg]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <lineSegments geometry={geometry} renderOrder={5}>
      <lineBasicMaterial color={color} depthTest={false} transparent opacity={0.7} />
    </lineSegments>
  );
}
