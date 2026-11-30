/**
 * MJF quantities and cost.
 *
 * An MJF build costs roughly the same whether it is full or nearly empty:
 * the machine runs for the height of the build, the whole bed is powder, and
 * a fixed share of that powder is refreshed. So a part's cost is its share
 * of a build, not its print time — which is why the editor's FDM estimate
 * (analysis/estimate.ts) cannot be reused here.
 *
 * Quantities (grams, hours) are always computed. Money is computed only for
 * the rates the user has filled in; a missing rate leaves the total null
 * rather than quietly counting it as zero.
 */

import type { MjfCostRates, MjfMachineProfile, MjfMaterialProfile } from "./profiles";

export interface BuildQuantities {
  /** Powder bed height, mm. */
  heightMm: number;
  printHours: number;
  /** Natural cooling before unpacking, hours. */
  coolingHours: number;
  /** Fused material, g. */
  fusedGrams: number;
  /** Loose powder filling the rest of the bed, g. */
  loosePowderGrams: number;
  /** Everything the build unit must hold: fused + loose, g. */
  loadedPowderGrams: number;
  /** Fresh powder the build consumes in steady state, g. */
  freshPowderGrams: number;
  /**
   * Used powder left over beyond what the next mix can absorb, g. Non-zero
   * for sparse builds: they fuse less than the refresh ratio adds.
   */
  surplusUsedPowderGrams: number;
}

/**
 * Quantities of one build.
 *
 * Fresh powder: the refresh ratio is the fresh share of the WHOLE mix that
 * is loaded, and the fused parts are drawn from that mix. So a build needs
 * `ratio × (fused + loose)` fresh powder — unless it fuses (and loses) more
 * than that, in which case what was consumed has to be replaced. The earlier
 * formula added the ratio on top of the fused mass and overstated the powder
 * line of every quote by half or more at ordinary densities.
 */
export function buildQuantities(
  fusedVolumeMm3: number,
  heightMm: number,
  machine: MjfMachineProfile,
  material: MjfMaterialProfile
): BuildQuantities {
  const height = Math.max(0, heightMm);
  const layers = Math.ceil(height / machine.layerHeightMm);
  const printHours = (layers * machine.secondsPerLayer) / 3600;
  const bedVolume = machine.buildVolumeMm.x * machine.buildVolumeMm.y * height;
  const fusedGrams = (fusedVolumeMm3 / 1000) * material.partDensityGCm3;
  const loosePowderGrams = (Math.max(0, bedVolume - fusedVolumeMm3) / 1000) * material.powderBulkDensityGCm3;
  const loaded = fusedGrams + loosePowderGrams;
  const byMix = material.freshPowderRatio * loaded;
  const consumed = fusedGrams + loosePowderGrams * material.powderLossRatio;
  return {
    heightMm,
    printHours,
    coolingHours: height > 0 ? Math.max(material.minCoolingHours, height * material.coolHoursPerMm) : 0,
    fusedGrams,
    loosePowderGrams,
    loadedPowderGrams: loaded,
    freshPowderGrams: Math.max(byMix, consumed),
    surplusUsedPowderGrams: Math.max(0, byMix - consumed),
  };
}

export interface CostBreakdown {
  powder: number | null;
  agents: number | null;
  machine: number | null;
  labor: number | null;
  /** Sum of the above; null while any used rate is missing. */
  cost: number | null;
  /** Cost plus margin. */
  price: number | null;
  /** Hebrew names of the rates still empty. */
  missingHe: string[];
}

export function buildCost(q: BuildQuantities, rates: MjfCostRates): CostBreakdown {
  const missingHe: string[] = [];
  const need = (value: number | null, nameHe: string): number | null => {
    if (value === null || !Number.isFinite(value)) {
      missingHe.push(nameHe);
      return null;
    }
    return value;
  };
  const powderRate = need(rates.powderPricePerKg, "מחיר אבקה לק״ג");
  const agents = need(rates.agentsCostPerBuild, "עלות חומרי הזרקה לעוגה");
  const hourRate = need(rates.machineHourRate, "תעריף שעת מכונה");
  const labor = need(rates.laborCostPerBuild, "עלות עבודה לעוגה");
  const powder = powderRate === null ? null : (q.freshPowderGrams / 1000) * powderRate;
  const machine = hourRate === null ? null : q.printHours * hourRate;
  const cost =
    powder === null || agents === null || machine === null || labor === null
      ? null
      : powder + agents + machine + labor;
  return {
    powder,
    agents,
    machine,
    labor,
    cost,
    price: cost === null ? null : cost * (1 + rates.marginPct / 100),
    missingHe,
  };
}

/**
 * A part's share of a build, 0..1.
 *
 * Half by fused volume (the material it consumes), half by bounding-box
 * volume (the room it denies to other parts). A dense small part and a
 * sparse bulky one both pay for what they actually cost the build.
 */
export function partShare(
  part: { volumeMm3: number; boxVolumeMm3: number },
  totals: { volumeMm3: number; boxVolumeMm3: number }
): number {
  const byVolume = totals.volumeMm3 > 0 ? part.volumeMm3 / totals.volumeMm3 : 0;
  const byBox = totals.boxVolumeMm3 > 0 ? part.boxVolumeMm3 / totals.boxVolumeMm3 : 0;
  return (byVolume + byBox) / 2;
}

/**
 * Stand-alone estimate for ONE part outside any real build: its share of a
 * reference build packed at `referenceDensityPct`. Clearly an estimate — the
 * true figure depends on what it is nested with.
 */
export function standalonePartEstimate(
  part: { volumeMm3: number; boxVolumeMm3: number },
  machine: MjfMachineProfile,
  material: MjfMaterialProfile,
  rates: MjfCostRates,
  referenceDensityPct: number
): { shareOfBuild: number; fusedGrams: number; cost: CostBreakdown } {
  const chamber = machine.buildVolumeMm.x * machine.buildVolumeMm.y * machine.buildVolumeMm.z;
  const fusedInBuild = chamber * (referenceDensityPct / 100);
  const full = buildQuantities(fusedInBuild, machine.buildVolumeMm.z, machine, material);
  // In a reference build boxes are assumed to tile about a third of the bed.
  const share = Math.min(1, partShare(part, { volumeMm3: fusedInBuild, boxVolumeMm3: chamber * 0.35 }));
  const whole = buildCost(full, rates);
  const scale = (v: number | null): number | null => (v === null ? null : v * share);
  return {
    shareOfBuild: share,
    fusedGrams: (part.volumeMm3 / 1000) * material.partDensityGCm3,
    cost: {
      powder: scale(whole.powder),
      agents: scale(whole.agents),
      machine: scale(whole.machine),
      labor: scale(whole.labor),
      cost: scale(whole.cost),
      price: scale(whole.price),
      missingHe: whole.missingHe,
    },
  };
}
