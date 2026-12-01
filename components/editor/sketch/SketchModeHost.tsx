"use client";

/**
 * Mount point of sketch mode: renders nothing until a sketch is opened
 * (see ./sketchModeStore.ts), then the full-screen workspace.
 */

import { SketchWorkspace } from "./SketchWorkspace";
import { useSketchSession } from "./sketchModeStore";

export function SketchModeHost() {
  const session = useSketchSession();
  if (!session) return null;
  return <SketchWorkspace key={session.key} session={session} />;
}
