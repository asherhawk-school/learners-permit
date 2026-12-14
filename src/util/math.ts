// Small 2D math + polyline toolkit. World plane is X-Z (Three.js Y is up).
// Heading h: forward = (cos h, sin h). Increasing h turns right (clockwise seen from above, north = -z).

export interface V2 { x: number; z: number; }

export const V = (x: number, z: number): V2 => ({ x, z });
export const add = (a: V2, b: V2): V2 => V(a.x + b.x, a.z + b.z);
export const sub = (a: V2, b: V2): V2 => V(a.x - b.x, a.z - b.z);
export const scale = (a: V2, k: number): V2 => V(a.x * k, a.z * k);
export const dot = (a: V2, b: V2) => a.x * b.x + a.z * b.z;
export const cross = (a: V2, b: V2) => a.x * b.z - a.z * b.x;
export const len = (a: V2) => Math.hypot(a.x, a.z);
export const dist = (a: V2, b: V2) => Math.hypot(a.x - b.x, a.z - b.z);
export const dist2 = (a: V2, b: V2) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
export const norm = (a: V2): V2 => { const l = Math.hypot(a.x, a.z) || 1; return V(a.x / l, a.z / l); };
export const rightN = (d: V2): V2 => V(-d.z, d.x);
export const leftN = (d: V2): V2 => V(d.z, -d.x);
export const lerpV = (a: V2, b: V2, t: number): V2 => V(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
export const addScaled = (a: V2, d: V2, k: number): V2 => V(a.x + d.x * k, a.z + d.z * k);

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
export const wrapAngle = (a: number) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
export const angleOf = (d: V2) => Math.atan2(d.z, d.x);
export const dirOf = (h: number): V2 => V(Math.cos(h), Math.sin(h));
export const approach = (cur: number, target: number, rate: number) =>
  cur < target ? Math.min(target, cur + rate) : Math.max(target, cur - rate);

export const MPH = 2.236936; // m/s -> mph
export const toMph = (ms: number) => ms * MPH;
export const fromMph = (mph: number) => mph / MPH;
export const FT = 0.3048;

// Deterministic RNG
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2(x: number, z: number) {
  let h = Math.imul(Math.floor(x) | 0, 374761393) ^ Math.imul(Math.floor(z) | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// ---------- polylines ----------

export function cumLengths(pts: V2[]): number[] {
  const c = [0];
  for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + dist(pts[i - 1], pts[i]));
  return c;
}

export function resample(pts: V2[], step: number): V2[] {
  if (pts.length < 2) return pts.slice();
  const cum = cumLengths(pts);
  const L = cum[cum.length - 1];
  const n = Math.max(1, Math.round(L / step));
  const out: V2[] = [];
  let j = 0;
  for (let k = 0; k <= n; k++) {
    const s = (L * k) / n;
    while (j < pts.length - 2 && cum[j + 1] < s) j++;
    const segL = cum[j + 1] - cum[j] || 1;
    out.push(lerpV(pts[j], pts[j + 1], (s - cum[j]) / segL));
  }
  return out;
}

/** Centripetal Catmull-Rom through control points (keeps endpoints, never loops). */
export function smoothPath(ctrl: V2[], step = 2): V2[] {
  if (ctrl.length < 3) return resample(ctrl, step);
  const P = [addScaled(ctrl[0], sub(ctrl[0], ctrl[1]), 1), ...ctrl, addScaled(ctrl[ctrl.length - 1], sub(ctrl[ctrl.length - 1], ctrl[ctrl.length - 2]), 1)];
  const out: V2[] = [];
  const kn = (a: V2, b: V2) => Math.max(1e-4, Math.sqrt(dist(a, b)));
  for (let i = 1; i < P.length - 2; i++) {
    const p0 = P[i - 1], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2];
    const t0 = 0, t1 = t0 + kn(p0, p1), t2 = t1 + kn(p1, p2), t3 = t2 + kn(p2, p3);
    const n = Math.max(2, Math.ceil(dist(p1, p2) / (step * 0.5)));
    for (let k = 0; k < n; k++) {
      const t = t1 + ((t2 - t1) * k) / n;
      const A1 = lerpV(p0, p1, (t - t0) / (t1 - t0)), A2 = lerpV(p1, p2, (t - t1) / (t2 - t1)), A3 = lerpV(p2, p3, (t - t2) / (t3 - t2));
      const B1 = lerpV(A1, A2, (t - t0) / (t2 - t0)), B2 = lerpV(A2, A3, (t - t1) / (t3 - t1));
      out.push(lerpV(B1, B2, (t - t1) / (t2 - t1)));
    }
  }
  out.push(ctrl[ctrl.length - 1]);
  return resample(out, step);
}

export function bezier(p0: V2, p1: V2, p2: V2, p3: V2, n: number): V2[] {
  const out: V2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    out.push(V(a * p0.x + b * p1.x + c * p2.x + d * p3.x, a * p0.z + b * p1.z + c * p2.z + d * p3.z));
  }
  return out;
}

export function quadBezier(a: V2, q: V2, b: V2, n: number): V2[] {
  const out: V2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push(V(u * u * a.x + 2 * u * t * q.x + t * t * b.x, u * u * a.z + 2 * u * t * q.z + t * t * b.z));
  }
  return out;
}

/** Hermite-style curve from (a, heading ha) to (b, heading hb). */
export function curveBetween(a: V2, ha: number, b: V2, hb: number, step = 2, k = 0.38): V2[] {
  const d = dist(a, b);
  const p1 = addScaled(a, dirOf(ha), d * k);
  const p2 = addScaled(b, dirOf(hb), -d * k);
  return resample(bezier(a, p1, p2, b, Math.max(8, Math.ceil(d / 1.5))), step);
}

export function arcPts(c: V2, r: number, a0: number, a1: number, step = 2): V2[] {
  const n = Math.max(4, Math.ceil((Math.abs(a1 - a0) * r) / step));
  const out: V2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push(V(c.x + Math.cos(a) * r, c.z + Math.sin(a) * r));
  }
  return out;
}

/** Per-vertex direction (unit) of a polyline. */
export function vertexDirs(pts: V2[]): V2[] {
  const n = pts.length;
  const out: V2[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    out.push(norm(sub(b, a)));
  }
  return out;
}

/** Offset a polyline to the right by off(i) metres (negative = left). */
export function offsetPts(pts: V2[], off: (i: number) => number, dirs?: V2[]): V2[] {
  const d = dirs ?? vertexDirs(pts);
  return pts.map((p, i) => addScaled(p, rightN(d[i]), off(i)));
}

export function segIntersect(a: V2, b: V2, c: V2, d: V2): { t: number; u: number } | null {
  const r = sub(b, a), s = sub(d, c);
  const den = cross(r, s);
  if (Math.abs(den) < 1e-9) return null;
  const ca = sub(c, a);
  const t = cross(ca, s) / den, u = cross(ca, r) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u };
}

/** Intersection of two infinite lines p + t*d, q + u*e. */
export function lineIntersect(p: V2, d: V2, q: V2, e: V2): { t: number; u: number } | null {
  const den = cross(d, e);
  if (Math.abs(den) < 1e-6) return null;
  const w = sub(q, p);
  return { t: cross(w, e) / den, u: cross(w, d) / den };
}

export function pointInPoly(p: V2, poly: V2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.z > p.z) !== (b.z > p.z) && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

export interface Proj { s: number; d: number; i: number; t: number; dist: number; }

/** Project p on polyline; d is signed lateral offset (+ right of travel direction). */
export function projectPoly(pts: V2[], cum: number[], p: V2, i0 = 0, i1 = pts.length - 1): Proj {
  let best: Proj = { s: 0, d: 0, i: 0, t: 0, dist: Infinity };
  for (let i = Math.max(0, i0); i < Math.min(i1, pts.length - 1); i++) {
    const a = pts[i], b = pts[i + 1];
    const abx = b.x - a.x, abz = b.z - a.z;
    const l2 = abx * abx + abz * abz || 1e-9;
    let t = ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2;
    t = clamp(t, 0, 1);
    const qx = a.x + abx * t, qz = a.z + abz * t;
    const dd = Math.hypot(p.x - qx, p.z - qz);
    if (dd < best.dist) {
      const l = Math.sqrt(l2);
      const side = (abx * (p.z - a.z) - abz * (p.x - a.x)) / l; // cross => + right
      best = { s: cum[i] + t * l, d: side, i, t, dist: dd };
    }
  }
  return best;
}

export function polyAt(pts: V2[], cum: number[], s: number, out?: { x: number; z: number; dx: number; dz: number; i: number }) {
  const o = out ?? { x: 0, z: 0, dx: 1, dz: 0, i: 0 };
  const n = pts.length;
  if (n < 2) { o.x = pts[0].x; o.z = pts[0].z; return o; }
  const L = cum[n - 1];
  if (s <= 0) s = 0; else if (s >= L) s = L;
  // binary search
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const a = pts[lo], b = pts[hi];
  const segL = cum[hi] - cum[lo] || 1e-9;
  const t = (s - cum[lo]) / segL;
  o.x = a.x + (b.x - a.x) * t; o.z = a.z + (b.z - a.z) * t;
  o.dx = (b.x - a.x) / segL; o.dz = (b.z - a.z) / segL; o.i = lo;
  return o;
}

export function interpArr(arr: number[], cum: number[], s: number): number {
  const n = cum.length;
  if (s <= 0) return arr[0];
  if (s >= cum[n - 1]) return arr[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const t = (s - cum[lo]) / (cum[hi] - cum[lo] || 1e-9);
  return arr[lo] + (arr[hi] - arr[lo]) * t;
}

/** Spatial hash for arbitrary items with bounding boxes. */
export class Grid<T> {
  cells = new Map<number, T[]>();
  constructor(public size: number) {}
  key(ix: number, iz: number) { return (ix + 4096) * 8192 + (iz + 4096); }
  insertBox(minX: number, minZ: number, maxX: number, maxZ: number, item: T) {
    const s = this.size;
    for (let ix = Math.floor(minX / s); ix <= Math.floor(maxX / s); ix++)
      for (let iz = Math.floor(minZ / s); iz <= Math.floor(maxZ / s); iz++) {
        const k = this.key(ix, iz);
        let c = this.cells.get(k);
        if (!c) { c = []; this.cells.set(k, c); }
        c.push(item);
      }
  }
  query(x: number, z: number): T[] {
    return this.cells.get(this.key(Math.floor(x / this.size), Math.floor(z / this.size))) ?? EMPTY as T[];
  }
  queryBox(minX: number, minZ: number, maxX: number, maxZ: number, out: Set<T>) {
    const s = this.size;
    for (let ix = Math.floor(minX / s); ix <= Math.floor(maxX / s); ix++)
      for (let iz = Math.floor(minZ / s); iz <= Math.floor(maxZ / s); iz++) {
        const c = this.cells.get(this.key(ix, iz));
        if (c) for (const it of c) out.add(it);
      }
    return out;
  }
}
const EMPTY: unknown[] = [];

/** Moving-average smoothing of values along a polyline (window in metres each side). */
export function smoothArr(arr: number[], cum: number[], win: number): number[] {
  const out = new Array(arr.length);
  let lo = 0, hi = 0, sum = 0;
  for (let i = 0; i < arr.length; i++) {
    while (hi < arr.length && cum[hi] <= cum[i] + win) { sum += arr[hi]; hi++; }
    while (cum[lo] < cum[i] - win) { sum -= arr[lo]; lo++; }
    out[i] = sum / (hi - lo);
  }
  return out;
}
