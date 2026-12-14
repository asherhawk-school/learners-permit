import { smoothstep, clamp } from '../util/math';

/** Natural (un-flattened) terrain height. City is flat; hills in the north. */
export function naturalHeight(x: number, z: number): number {
  let h = 0;
  // North-west mountains
  const mz = smoothstep(-990, -1250, z);
  const mx = smoothstep(-80, -450, x);
  const m = mz * mx;
  if (m > 0) {
    const base = 85 * smoothstep(-1050, -1650, z) * smoothstep(-150, -1000, x) * (1 - 0.6 * smoothstep(-1350, -1650, x));
    const vari = 16 * Math.sin(x / 140 + 0.6) * Math.cos(z / 170 - 0.3) + 9 * Math.sin((x + z) / 85) + 5 * Math.cos((x - 2 * z) / 60);
    h += m * Math.max(0, base + vari * smoothstep(0, 30, base + 10));
  }
  // North-east rolling hills (Route 7)
  const ez = smoothstep(-990, -1180, z);
  if (ez > 0 && x > -100) {
    const bump = 24 * Math.exp(-((x - 650) ** 2 + (z + 1330) ** 2) / (2 * 220 * 220));
    const roll = 6 * (Math.sin(x / 110) * Math.cos(z / 130) + 0.6 * Math.sin((x - z) / 75));
    h += ez * smoothstep(-100, 150, x) * (bump + Math.max(0, roll + 4));
  }
  // Map border hills so the world feels enclosed
  const edge = Math.max(Math.abs(x), Math.abs(z));
  h += 40 * smoothstep(1700, 1900, edge);
  return h;
}

/** Final terrain heights on a regular grid (after flattening around roads). */
export class TerrainGrid {
  readonly n: number;
  readonly h: Float32Array;
  constructor(public min: number, public max: number, public cell: number) {
    this.n = Math.round((max - min) / cell) + 1;
    this.h = new Float32Array(this.n * this.n);
    for (let iz = 0; iz < this.n; iz++)
      for (let ix = 0; ix < this.n; ix++)
        this.h[iz * this.n + ix] = naturalHeight(min + ix * cell, min + iz * cell);
  }
  idx(ix: number, iz: number) { return iz * this.n + ix; }
  vx(ix: number) { return this.min + ix * this.cell; }
  heightAt(x: number, z: number): number {
    const fx = clamp((x - this.min) / this.cell, 0, this.n - 1.001);
    const fz = clamp((z - this.min) / this.cell, 0, this.n - 1.001);
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const tx = fx - ix, tz = fz - iz;
    const n = this.n, h = this.h;
    const h00 = h[iz * n + ix], h10 = h[iz * n + ix + 1], h01 = h[(iz + 1) * n + ix], h11 = h[(iz + 1) * n + ix + 1];
    // match the triangle split used by the mesh (diagonal 00-11)
    if (tx >= tz) return h00 + (h10 - h00) * tx + (h11 - h10) * tz;
    return h00 + (h11 - h01) * tx + (h01 - h00) * tz;
  }
}
