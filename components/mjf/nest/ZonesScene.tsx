"use client";

/**
 * The chamber's margins and zones drawn in the 3D view (F-06), passed to
 * MjfViewer as `children` — chamber coordinates, millimetres, Z up.
 */

import { useMemo } from "react";
import * as THREE from "three";
import { wallMargins, type MjfNestSettings } from "@/lib/nesting/settings";
import { machine } from "./shared";

/** A small repeating pattern, so colour is not the only cue: hatch or dots. */
function patternTexture(kind: "hatch" | "dots", color: string): THREE.Texture {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d");
  if (g) {
    g.clearRect(0, 0, size, size);
    g.fillStyle = color;
    g.globalAlpha = 0.18;
    g.fillRect(0, 0, size, size);
    g.globalAlpha = 0.9;
    if (kind === "hatch") {
      g.strokeStyle = color;
      g.lineWidth = 3;
      for (const o of [-size, 0, size]) {
        g.beginPath();
        g.moveTo(o, size);
        g.lineTo(o + size, 0);
        g.stroke();
      }
    } else {
      for (const [x, y] of [[8, 8], [24, 24]]) {
        g.beginPath();
        g.arc(x, y, 3, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(4, 4);
  return texture;
}

function ZoneBox({ min, size, kind }: { min: [number, number, number]; size: [number, number, number]; kind: "forbidden" | "samples" }) {
  const color = kind === "samples" ? "#2563eb" : "#dc2626";
  const texture = useMemo(() => patternTexture(kind === "samples" ? "dots" : "hatch", color), [kind, color]);
  const edges = useMemo(() => new THREE.EdgesGeometry(new THREE.BoxGeometry(size[0], size[1], size[2])), [size]);
  const centre: [number, number, number] = [min[0] + size[0] / 2, min[1] + size[1] / 2, min[2] + size[2] / 2];
  return (
    <group position={centre}>
      <mesh renderOrder={2}>
        <boxGeometry args={size} />
        <meshBasicMaterial map={texture} transparent opacity={0.75} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
      <lineSegments geometry={edges}>
        <lineBasicMaterial color={color} />
      </lineSegments>
    </group>
  );
}

/** Margins as grey sheets, zones as patterned boxes. */
export function ZonesScene({ settings }: { settings: MjfNestSettings }) {
  const v = machine.buildVolumeMm;
  const [x0, x1, y0, y1] = wallMargins(settings);
  const sheets: { key: string; position: [number, number, number]; size: [number, number, number] }[] = [];
  if (x0 > 0) sheets.push({ key: "x0", position: [x0, v.y / 2, v.z / 2], size: [0.4, v.y, v.z] });
  if (x1 > 0) sheets.push({ key: "x1", position: [v.x - x1, v.y / 2, v.z / 2], size: [0.4, v.y, v.z] });
  if (y0 > 0) sheets.push({ key: "y0", position: [v.x / 2, y0, v.z / 2], size: [v.x, 0.4, v.z] });
  if (y1 > 0) sheets.push({ key: "y1", position: [v.x / 2, v.y - y1, v.z / 2], size: [v.x, 0.4, v.z] });
  return (
    <group>
      {sheets.map((s) => (
        <mesh key={s.key} position={s.position} renderOrder={1}>
          <boxGeometry args={s.size} />
          <meshBasicMaterial color="#64748b" transparent opacity={0.1} depthWrite={false} />
        </mesh>
      ))}
      {settings.zones.map((z) => (
        <ZoneBox key={`${z.id}|${z.minMm.join(",")}|${z.sizeMm.join(",")}`} min={z.minMm} size={z.sizeMm} kind={z.kind} />
      ))}
    </group>
  );
}

/** The legend and the show/hide switch, layered over the view. */
export function ZonesOverlay({ shown, onToggle }: { shown: boolean; onToggle: (shown: boolean) => void }) {
  return (
    <div className="absolute bottom-2 start-2 flex max-w-[90%] flex-col gap-1 rounded-md bg-white/90 px-2 py-1.5 text-xs text-slate-700 shadow-sm" style={{ pointerEvents: "auto" }}>
      <label className="flex items-center gap-1.5 max-lg:min-h-10 max-lg:gap-2.5">
        <input type="checkbox" checked={shown} data-testid="nest-zones-toggle" onChange={(e) => onToggle(e.target.checked)} />
        הצג אזורים
      </label>
      {shown && <span data-testid="nest-zones-legend">אדום מקווקו: אסור · כחול מנוקד: שמור לדגימות · אפור: שוליים</span>}
    </div>
  );
}

/** A dashed purple frame around every kit block (F-08). */
export function KitsScene({ placements }: { placements: { partId: string; instance: number; boundsMm: { min: [number, number, number]; max: [number, number, number] } }[] }) {
  const frames = useMemo(
    () =>
      placements.map((pl) => {
        const size = [0, 1, 2].map((a) => pl.boundsMm.max[a] - pl.boundsMm.min[a] + 2);
        const line = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.BoxGeometry(size[0], size[1], size[2])),
          new THREE.LineDashedMaterial({ color: "#7c3aed", dashSize: 6, gapSize: 4 })
        );
        line.computeLineDistances();
        line.position.set((pl.boundsMm.min[0] + pl.boundsMm.max[0]) / 2, (pl.boundsMm.min[1] + pl.boundsMm.max[1]) / 2, (pl.boundsMm.min[2] + pl.boundsMm.max[2]) / 2);
        return { key: `${pl.partId}#${pl.instance}`, line };
      }),
    [placements]
  );
  return (
    <group>
      {frames.map((f) => (
        <primitive key={f.key} object={f.line} />
      ))}
    </group>
  );
}
