"use client";

/**
 * The manual editor's part of the 3D view (F-09), passed to MjfViewer as
 * `children`: pick boxes over the parts, the selection outline, and the
 * drag itself. Dragging moves a part in the XY plane; with Alt held it
 * moves along Z. Positions snap to the nesting lattice.
 */

import { Html } from "@react-three/drei";
import { useThree, type ThreeEvent } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { editKey } from "@/lib/nesting/editSession";
import type { EditRecord, NestFrame } from "@/lib/nesting/engine";
import type { PendingMove } from "./useBuildEditor";

export interface EditSceneProps {
  frame: NestFrame;
  records: EditRecord[];
  selected: string | null;
  pending: PendingMove | null;
  busy: boolean;
  onSelect: (key: string) => void;
  onTryMove: (ox: number, oy: number, oz: number) => void;
  onDrop: () => void;
}

interface Drag {
  key: string;
  /** Lattice position when the drag began. */
  from: [number, number, number];
  /** Where the pointer first hit the drag plane, mm. */
  anchor: THREE.Vector3;
  vertical: boolean;
  plane: THREE.Plane;
  moved: boolean;
}

function boxOf(frame: NestFrame, r: { ox: number; oy: number; oz: number }, extent: { x: number; y: number; z: number }) {
  const min: [number, number, number] = [frame.originMm[0] + r.ox * frame.h, frame.originMm[1] + r.oy * frame.h, frame.originMm[2] + r.oz * frame.h];
  const size: [number, number, number] = [Math.max(extent.x, 0.5), Math.max(extent.y, 0.5), Math.max(extent.z, 0.5)];
  const centre: [number, number, number] = [min[0] + size[0] / 2, min[1] + size[1] / 2, min[2] + size[2] / 2];
  return { size, centre };
}

function Outline({ size, color, dashed }: { size: [number, number, number]; color: string; dashed?: boolean }) {
  const line = useMemo(() => {
    const geometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(size[0] + 1, size[1] + 1, size[2] + 1));
    const material = dashed
      ? new THREE.LineDashedMaterial({ color, dashSize: 4, gapSize: 3, depthTest: false })
      : new THREE.LineBasicMaterial({ color, depthTest: false });
    const segments = new THREE.LineSegments(geometry, material);
    segments.computeLineDistances();
    segments.renderOrder = 5;
    return segments;
  }, [size, color, dashed]);
  return <primitive object={line} />;
}

export function EditScene({ frame, records, selected, pending, busy, onSelect, onTryMove, onDrop }: EditSceneProps) {
  const drag = useRef<Drag | null>(null);
  const getState = useThree((s) => s.get);
  const camera = useThree((s) => s.camera);

  const setOrbit = (enabled: boolean): void => {
    const controls = getState().controls as { enabled: boolean } | null;
    if (controls) controls.enabled = enabled;
  };

  const down = (e: ThreeEvent<PointerEvent>, r: EditRecord): void => {
    if (e.button !== 0 || busy) return;
    e.stopPropagation();
    const key = editKey(r);
    onSelect(key);
    if (r.locked) return;
    const vertical = e.altKey;
    // XY drag: the horizontal plane through the grabbed point. Z drag: the
    // vertical plane through it that faces the camera.
    const normal = vertical ? new THREE.Vector3(camera.position.x - e.point.x, camera.position.y - e.point.y, 0).normalize() : new THREE.Vector3(0, 0, 1);
    if (normal.lengthSq() < 0.5) normal.set(1, 0, 0);
    drag.current = {
      key,
      from: [r.ox, r.oy, r.oz],
      anchor: e.point.clone(),
      vertical,
      plane: new THREE.Plane().setFromNormalAndCoplanarPoint(normal, e.point),
      moved: false,
    };
    (e.target as Element).setPointerCapture(e.pointerId);
    setOrbit(false);
  };

  const move = (e: ThreeEvent<PointerEvent>): void => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    const hit = new THREE.Vector3();
    if (!e.ray.intersectPlane(d.plane, hit)) return;
    const step = (v: number): number => Math.round(v / frame.h);
    const next: [number, number, number] = d.vertical
      ? [d.from[0], d.from[1], d.from[2] + step(hit.z - d.anchor.z)]
      : [d.from[0] + step(hit.x - d.anchor.x), d.from[1] + step(hit.y - d.anchor.y), d.from[2]];
    if (!d.moved && next[0] === d.from[0] && next[1] === d.from[1] && next[2] === d.from[2]) return;
    d.moved = true;
    onTryMove(next[0], next[1], next[2]);
  };

  const up = (e: ThreeEvent<PointerEvent>): void => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    drag.current = null;
    (e.target as Element).releasePointerCapture(e.pointerId);
    setOrbit(true);
    if (d.moved) onDrop();
  };

  const chosen = records.find((r) => editKey(r) === selected) ?? null;
  const shown = chosen
    ? pending && pending.key === selected
      ? boxOf(frame, pending, (pending.mask ?? chosen.mask).extentMm)
      : boxOf(frame, chosen, chosen.mask.extentMm)
    : null;
  const state = pending && pending.key === selected ? (pending.check.ok ? "ok" : "bad") : "idle";

  return (
    <group>
      {records.map((r) => {
        const key = editKey(r);
        const live = pending && pending.key === key ? pending : r;
        const { size, centre } = boxOf(frame, live, (pending && pending.key === key ? (pending.mask ?? r.mask) : r.mask).extentMm);
        return (
          <mesh
            key={key}
            position={centre}
            onPointerDown={(e) => down(e, r)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          >
            <boxGeometry args={size} />
            <meshBasicMaterial transparent opacity={0} depthWrite={false} />
          </mesh>
        );
      })}
      {shown && chosen && (
        <group position={shown.centre}>
          <Outline size={shown.size} color={state === "ok" ? "#16a34a" : state === "bad" ? "#dc2626" : "#2563eb"} dashed={state === "bad"} />
          {/* The label's box is pinned to the anchor's left edge: in a
              right-to-left page an unpinned box starts at the anchor and grows
              leftwards, so "centre" would leave it beside the part. */}
          <Html center zIndexRange={[20, 0]} style={{ pointerEvents: "none", left: 0, top: 0 }}>
            <span
              dir="rtl"
              data-testid="nest-edit-handle"
              data-state={state}
              className={`whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-bold text-white shadow ${state === "ok" ? "bg-green-600" : state === "bad" ? "bg-red-600" : "bg-blue-600"}`}
            >
              {state === "ok" ? "✓ תקין" : state === "bad" ? `✕ ${badText(pending as PendingMove, chosen.spacingMm)}` : chosen.locked ? "🔒 נעול" : "נבחר"}
            </span>
          </Html>
        </group>
      )}
    </group>
  );
}

function badText(pending: PendingMove, spacingMm: number): string {
  if (pending.check.reason === "bounds") return "מחוץ לתא";
  if (pending.check.reason === "zone") return "אזור אסור";
  return `${(Math.round((pending.check.nearest?.gapMm ?? 0) * 10) / 10).toString()} מ״מ, נדרש ${spacingMm}`;
}
