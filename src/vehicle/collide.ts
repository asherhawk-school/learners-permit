import type { World, Obstacle } from '../world/world';

export interface OBB { x: number; z: number; h: number; hl: number; hw: number; }
export interface Contact { nx: number; nz: number; depth: number; tag: string; ref?: unknown; }

/** SAT test between two oriented boxes; normal points from B toward A. */
export function obbVsObb(A: OBB, B: OBB): Contact | null {
  const ax = [Math.cos(A.h), Math.sin(A.h)], ar = [-ax[1], ax[0]];
  const bx = [Math.cos(B.h), Math.sin(B.h)], br = [-bx[1], bx[0]];
  const dx = A.x - B.x, dz = A.z - B.z;
  let best = Infinity, nx = 0, nz = 0;
  for (const axis of [ax, ar, bx, br]) {
    const ra = A.hl * Math.abs(ax[0] * axis[0] + ax[1] * axis[1]) + A.hw * Math.abs(ar[0] * axis[0] + ar[1] * axis[1]);
    const rb = B.hl * Math.abs(bx[0] * axis[0] + bx[1] * axis[1]) + B.hw * Math.abs(br[0] * axis[0] + br[1] * axis[1]);
    const d = dx * axis[0] + dz * axis[1];
    const o = ra + rb - Math.abs(d);
    if (o <= 0) return null;
    if (o < best) { best = o; const s = d >= 0 ? 1 : -1; nx = axis[0] * s; nz = axis[1] * s; }
  }
  return { nx, nz, depth: best, tag: '' };
}

/** Oriented box vs circle; normal points from the circle toward the box. */
export function obbVsCircle(A: OBB, cx: number, cz: number, r: number): Contact | null {
  const c = Math.cos(A.h), s = Math.sin(A.h);
  const dx = cx - A.x, dz = cz - A.z;
  const lx = dx * c + dz * s, lz = -dx * s + dz * c;
  const qx = Math.max(-A.hl, Math.min(A.hl, lx)), qz = Math.max(-A.hw, Math.min(A.hw, lz));
  const ex = lx - qx, ez = lz - qz;
  const d2 = ex * ex + ez * ez;
  if (d2 > r * r) return null;
  if (d2 > 1e-6) {
    const d = Math.sqrt(d2);
    // world-space normal from circle to box
    const wx = -(ex * c - ez * s) / d, wz = -(ex * s + ez * c) / d;
    return { nx: wx, nz: wz, depth: r - d, tag: '' };
  }
  // centre inside box: push along the shallowest local axis
  const px = A.hl - Math.abs(lx), pz = A.hw - Math.abs(lz);
  if (px < pz) { const sx = lx > 0 ? -1 : 1; return { nx: sx * c, nz: sx * s, depth: px + r, tag: '' }; }
  const sz = lz > 0 ? -1 : 1;
  return { nx: -sz * s, nz: sz * c, depth: pz + r, tag: '' };
}

/** Oriented box vs thick segment (barrier). */
export function obbVsSeg(A: OBB, ax: number, az: number, bx: number, bz: number, r: number): Contact | null {
  // sample box outline points; find deepest penetration into the capsule
  const c = Math.cos(A.h), s = Math.sin(A.h);
  let best: Contact | null = null;
  const abx = bx - ax, abz = bz - az, l2 = abx * abx + abz * abz || 1;
  for (const [u, v] of SAMPLES) {
    const lx = u * A.hl, lz = v * A.hw;
    const px = A.x + lx * c - lz * s, pz = A.z + lx * s + lz * c;
    const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / l2));
    const qx = ax + abx * t, qz = az + abz * t;
    const ex = px - qx, ez = pz - qz;
    const d = Math.hypot(ex, ez);
    if (d >= r) continue;
    // push the box away from the segment, toward the side its centre is on
    const side = (abx * (A.z - az) - abz * (A.x - ax)) >= 0 ? 1 : -1;
    const l = Math.sqrt(l2);
    const nx = (-abz / l) * side, nz = (abx / l) * side;
    const depth = r - d * Math.sign(ex * nx + ez * nz || 1);
    if (!best || depth > best.depth) best = { nx, nz, depth: Math.min(depth, 1.2), tag: '' };
  }
  return best;
}
const SAMPLES: [number, number][] = [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1], [0.5, 1], [0.5, -1], [-0.5, 1], [-0.5, -1]];

const seen = new Set<Obstacle>();
export function collideStatic(w: World, A: OBB, y: number, out: Contact[]) {
  seen.clear();
  const r = A.hl + 1;
  w.obstacleGrid.queryBox(A.x - r, A.z - r, A.x + r, A.z + r, seen);
  for (const o of seen) {
    if (y + 1.2 < o.y0 || y > o.y1) continue;
    let ct: Contact | null = null;
    if (o.kind === 'box') ct = obbVsObb(A, { x: o.p.x, z: o.p.z, h: o.rot, hl: o.hw, hw: o.hd });
    else if (o.kind === 'circle') ct = obbVsCircle(A, o.p.x, o.p.z, o.r);
    else ct = obbVsSeg(A, o.a!.x, o.a!.z, o.b!.x, o.b!.z, o.r + 0.1);
    if (ct) { ct.tag = o.tag; ct.ref = o; out.push(ct); }
  }
}
