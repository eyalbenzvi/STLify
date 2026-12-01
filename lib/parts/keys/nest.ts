/** Storage keys owned by the nesting module (see ../poolStore.ts). */

export const NEST_POOL_KEY = "nest-pool-v1";
/**
 * Nesting settings, kept apart from the part list: clearing the list for a
 * new job must not wipe the shop's tuned settings.
 */
export const NEST_CONFIG_KEY = "nest-config-v2";
/** The record before zones, heat limits and calibration existed; read once, never written. */
export const NEST_CONFIG_KEY_V1 = "nest-config-v1";
/** The last nesting result, so a reload or a locked phone does not lose it. */
export const NEST_RESULT_KEY = "nest-result-v2";
/** Results saved before placements could be locked or off-axis; still readable. */
export const NEST_RESULT_KEY_V1 = "nest-result-v1";
/** Named sets of nesting settings (F-17a). */
export const NEST_TEMPLATES_KEY = "nest-templates-v1";
