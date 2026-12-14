import * as THREE from 'three';

export type P3 = [number, number, number];
const tmp = new THREE.Color();

interface Buf { pos: number[]; col: number[]; uv: number[]; }

/** Accumulates flat-shaded triangles into spatial chunks (one mesh per chunk). */
export class ChunkGeo {
  chunks = new Map<string, Buf>();
  constructor(public size = 250, public withUV = false) {}
  private buf(x: number, z: number): Buf {
    const k = `${Math.floor(x / this.size)},${Math.floor(z / this.size)}`;
    let b = this.chunks.get(k);
    if (!b) { b = { pos: [], col: [], uv: [] }; this.chunks.set(k, b); }
    return b;
  }
  tri(a: P3, b: P3, c: P3, color: number | THREE.Color, uva?: [number, number], uvb?: [number, number], uvc?: [number, number]) {
    const B = this.buf((a[0] + b[0] + c[0]) / 3, (a[2] + b[2] + c[2]) / 3);
    B.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    const col = typeof color === 'number' ? tmp.setHex(color) : color;
    for (let i = 0; i < 3; i++) B.col.push(col.r, col.g, col.b);
    if (this.withUV) B.uv.push(...(uva ?? [0, 0]), ...(uvb ?? [0, 0]), ...(uvc ?? [0, 0]));
  }
  /** Quad a-b-c-d (a,b on one edge; d,c on the other) — emits a,d,b + b,d,c. */
  quad(a: P3, b: P3, c: P3, d: P3, color: number | THREE.Color, uv?: [[number, number], [number, number], [number, number], [number, number]]) {
    if (uv) { this.tri(a, d, b, color, uv[0], uv[3], uv[1]); this.tri(b, d, c, color, uv[1], uv[3], uv[2]); }
    else { this.tri(a, d, b, color); this.tri(b, d, c, color); }
  }
  /** All chunks merged into one geometry (for small models such as vehicles). */
  single(): THREE.BufferGeometry {
    const pos: number[] = [], col: number[] = [], uv: number[] = [];
    for (const [, b] of this.chunks) { pos.push(...b.pos); col.push(...b.col); uv.push(...b.uv); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    if (this.withUV) geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
  }
  build(mat: THREE.Material, opts: { cast?: boolean; receive?: boolean; name?: string; order?: number } = {}): THREE.Group {
    const g = new THREE.Group();
    g.name = opts.name ?? 'chunks';
    for (const [, b] of this.chunks) {
      if (!b.pos.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
      if (this.withUV) geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = !!opts.cast;
      m.receiveShadow = opts.receive ?? true;
      m.matrixAutoUpdate = false;
      if (opts.order !== undefined) m.renderOrder = opts.order;
      g.add(m);
    }
    return g;
  }
}

/** Axis-aligned box helper for ChunkGeo (rotated about Y). */
export function boxInto(g: ChunkGeo, cx: number, cy: number, cz: number, w: number, h: number, d: number, rot: number, color: number | THREE.Color, top = true) {
  const c = Math.cos(rot), s = Math.sin(rot);
  const P = (u: number, y: number, v: number): P3 => [cx + c * u - s * v, cy + y, cz + s * u + c * v];
  const hw = w / 2, hd = d / 2;
  const corners = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
  for (let i = 0; i < 4; i++) {
    const [u0, v0] = corners[i], [u1, v1] = corners[(i + 1) % 4];
    g.quad(P(u0, 0, v0), P(u1, 0, v1), P(u1, h, v1), P(u0, h, v0), color);
  }
  if (top) g.quad(P(-hw, h, -hd), P(hw, h, -hd), P(hw, h, hd), P(-hw, h, hd), color);
}
