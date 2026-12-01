/**
 * The build chamber as a bit grid, and the two operations nesting needs on
 * it: "does this mask collide here?" and "stamp this mask here".
 *
 * The grid is padded on every side so a part's halo may hang outside the
 * usable region (the walls already have their own margin) without any
 * bounds checks in the hot loop.
 */

import type { RowMask } from "./partMask";

export class Container {
  readonly rowWords: number;
  readonly words: Uint32Array;
  /** Padded dimensions. */
  readonly px: number;
  readonly py: number;
  readonly pz: number;

  constructor(
    /** Usable dimensions in voxels. */
    readonly nx: number,
    readonly ny: number,
    readonly nz: number,
    /** Padding voxels on every side. */
    readonly pad: number
  ) {
    this.px = nx + pad * 2;
    this.py = ny + pad * 2;
    this.pz = nz + pad * 2;
    // One spare word so the shifted high half never reads out of range.
    this.rowWords = Math.ceil(this.px / 32) + 1;
    this.words = new Uint32Array(this.rowWords * this.py * this.pz);
  }

  clear(): void {
    this.words.fill(0);
  }

  /**
   * True when `mask`, with its voxel (0,0,0) at usable-space voxel
   * (ox, oy, oz), overlaps anything stamped. Coordinates may be negative
   * down to −pad.
   */
  collides(mask: RowMask, ox: number, oy: number, oz: number): boolean {
    const x = ox + this.pad;
    const shift = x & 31;
    const wordOffset = x >>> 5;
    const inv = 32 - shift;
    const rw = mask.rowWords;
    const cw = this.rowWords;
    const words = this.words;
    const mw = mask.words;
    const rowJ = mask.rowJ;
    const rowK = mask.rowK;
    const baseJ = oy + this.pad;
    const baseK = oz + this.pad;
    const py = this.py;
    for (let r = 0, n = rowJ.length; r < n; r++) {
      const base = (baseJ + rowJ[r] + py * (baseK + rowK[r])) * cw + wordOffset;
      const m = r * rw;
      if (shift === 0) {
        for (let w = 0; w < rw; w++) {
          if (words[base + w] & mw[m + w]) return true;
        }
      } else {
        for (let w = 0; w < rw; w++) {
          const bits = mw[m + w];
          if (bits === 0) continue;
          if (words[base + w] & (bits << shift)) return true;
          if (words[base + w + 1] & (bits >>> inv)) return true;
        }
      }
    }
    return false;
  }

  stamp(mask: RowMask, ox: number, oy: number, oz: number): void {
    const x = ox + this.pad;
    const shift = x & 31;
    const wordOffset = x >>> 5;
    const inv = 32 - shift;
    const rw = mask.rowWords;
    const cw = this.rowWords;
    for (let r = 0, n = mask.rowJ.length; r < n; r++) {
      const base =
        (oy + this.pad + mask.rowJ[r] + this.py * (oz + this.pad + mask.rowK[r])) * cw + wordOffset;
      const m = r * rw;
      for (let w = 0; w < rw; w++) {
        const bits = mask.words[m + w];
        if (bits === 0) continue;
        this.words[base + w] |= bits << shift;
        if (shift !== 0) this.words[base + w + 1] |= bits >>> inv;
      }
    }
  }

  /**
   * Stamp the solid box [x0, x1) × [y0, y1) × [z0, z1), in usable-space
   * voxels. The box is clipped to the padded grid, so a zone that reaches
   * past a wall needs no care from the caller.
   */
  stampBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    const ax = Math.max(0, x0 + this.pad), bx = Math.min(this.px, x1 + this.pad);
    const ay = Math.max(0, y0 + this.pad), by = Math.min(this.py, y1 + this.pad);
    const az = Math.max(0, z0 + this.pad), bz = Math.min(this.pz, z1 + this.pad);
    if (ax >= bx || ay >= by || az >= bz) return;
    for (let k = az; k < bz; k++) {
      for (let j = ay; j < by; j++) {
        const base = (j + this.py * k) * this.rowWords;
        for (let i = ax; i < bx; i++) this.words[base + (i >>> 5)] |= 1 << (i & 31);
      }
    }
  }

  /** True when any voxel of the box [x0, x1) × [y0, y1) × [z0, z1) is set. */
  boxOccupied(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
    const ax = Math.max(0, x0 + this.pad), bx = Math.min(this.px, x1 + this.pad);
    const ay = Math.max(0, y0 + this.pad), by = Math.min(this.py, y1 + this.pad);
    const az = Math.max(0, z0 + this.pad), bz = Math.min(this.pz, z1 + this.pad);
    for (let k = az; k < bz; k++) {
      for (let j = ay; j < by; j++) {
        const base = (j + this.py * k) * this.rowWords;
        for (let i = ax; i < bx; i++) if (this.words[base + (i >>> 5)] & (1 << (i & 31))) return true;
      }
    }
    return false;
  }
}
