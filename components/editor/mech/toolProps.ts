import type { Dispatch } from "react";
import type { DesignDocument } from "@/types/design";
import type { UseGeometryJobs } from "@/hooks/useGeometryJobs";
import type { EditorAction } from "../store";
import type { MechTarget } from "./useMechFeature";

/** What the panel hands to each mechanical-design tool. */
export interface MechToolProps {
  target: MechTarget;
  document: DesignDocument;
  dispatch: Dispatch<EditorAction>;
  jobs: UseGeometryJobs;
  /** True while the viewport is in "click a face" mode. */
  pickArmed: boolean;
  /** False below 1024 px: no multi-click picking there. */
  isDesktop: boolean;
}
