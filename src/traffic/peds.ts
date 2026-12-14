import * as THREE from 'three';
import { type V2, V, polyAt, cumLengths, rng, dist } from '../util/math';
import type { World, PedEdge, Crosswalk } from '../world/world';
import type { SignalSystem } from './signals';
import { ChunkGeo } from '../render/geo';
import type { Traffic } from './traffic';
import { districtAt } from '../world/mapData';

export interface Ped {
  id: number;
  edge: PedEdge | null;       // null => free path (mid-block crossing)
  path: V2[]; cum: number[]; len: number;
  dir: 1 | -1; s: number; speed: number;
  node: number;               // node we walk toward
  waiting: boolean; waitT: number;
  crossing: Crosswalk | null;
  child: boolean;
  x: number; z: number; y: number; h: number; px: number; pz: number;
  shirt: number; dead: boolean; hitT: number;
}

const SHIRTS = [0xc0392b, 0x2980b9, 0x27ae60, 0xf39c12, 0x8e44ad, 0x16a085, 0xd35400, 0x2c3e50, 0xe8e8e8, 0x7f8c8d, 0xf1c40f, 0xe84393];

/** Pedestrians on the sidewalk graph; they obey walk signals and use crosswalks. */
export class Pedestrians {
  peds: Ped[] = [];
  R = rng(99);
  nextId = 1;
  body: THREE.InstancedMesh; rest: THREE.InstancedMesh;
  group = new THREE.Group();
  density = 60;
  t = 0;
  childrenPresent = true;
  midTimer = 0;
  traffic: Traffic | null = null;
  playerPos: V2 = V(0, 0); playerV = 0; playerH = 0;
  private m4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private p3 = new THREE.Vector3(); private sc = new THREE.Vector3(); private col = new THREE.Color();
  private busy = new Map<number, Ped[]>();

  constructor(private w: World, private signals: SignalSystem) {
    const B = new ChunkGeo(1e6), Rr = new ChunkGeo(1e6);
    const box = (g: ChunkGeo, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, c: number) => {
      const P = (x: number, y: number, z: number): [number, number, number] => [x, y, z];
      g.quad(P(x0, y0, z0), P(x1, y0, z0), P(x1, y1, z0), P(x0, y1, z0), c);
      g.quad(P(x1, y0, z0), P(x1, y0, z1), P(x1, y1, z1), P(x1, y1, z0), c);
      g.quad(P(x1, y0, z1), P(x0, y0, z1), P(x0, y1, z1), P(x1, y1, z1), c);
      g.quad(P(x0, y0, z1), P(x0, y0, z0), P(x0, y1, z0), P(x0, y1, z1), c);
      g.quad(P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1), c);
    };
    box(B, -0.14, 0.14, 0.85, 1.45, -0.22, 0.22, 0xffffff);
    box(Rr, -0.1, 0.1, 0, 0.85, -0.18, -0.03, 0x2c3440);
    box(Rr, -0.1, 0.1, 0, 0.85, 0.03, 0.18, 0x2c3440);
    box(Rr, -0.11, 0.11, 1.48, 1.72, -0.11, 0.11, 0xd9a273);
    box(Rr, -0.12, 0.12, 1.66, 1.76, -0.12, 0.12, 0x3b2a1e);
    this.body = new THREE.InstancedMesh(B.single(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), 400);
    this.rest = new THREE.InstancedMesh(Rr.single(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), 400);
    for (const m of [this.body, this.rest]) { m.count = 0; m.frustumCulled = false; m.castShadow = true; this.group.add(m); }
  }

  crosswalkBusy(cwId: number): boolean {
    const l = this.busy.get(cwId);
    return !!l && l.length > 0;
  }
  pedsOn(cwId: number): Ped[] { return this.busy.get(cwId) ?? []; }

  private place(p: Ped) {
    const a = polyAt(p.path, p.cum, p.dir === 1 ? p.s : p.len - p.s);
    p.x = a.x; p.z = a.z;
    p.h = Math.atan2(a.dz * p.dir, a.dx * p.dir);
    p.y = p.crossing ? p.crossing.y + 0.02 : Math.max(0, this.w.terrain.heightAt(p.x, p.z)) + 0.15;
  }

  private startEdge(p: Ped, e: PedEdge, fromNode: number) {
    p.edge = e;
    p.path = e.pts; p.cum = cumLengths(e.pts); p.len = p.cum[p.cum.length - 1];
    p.dir = e.a === fromNode ? 1 : -1;
    p.node = p.dir === 1 ? e.b : e.a;
    p.s = 0;
    p.crossing = null;
    p.waiting = !!e.crosswalk;
    p.waitT = 0;
  }

  private spawnOne(px: number, pz: number, initial: boolean): boolean {
    const edges = this.w.pedEdges;
    if (!edges.length) return false;
    const e = edges[Math.floor(this.R() * edges.length)];
    if (e.crosswalk) return false;
    const m = e.pts[e.pts.length >> 1];
    const d = Math.hypot(m.x - px, m.z - pz);
    if (d > 240 || d < (initial ? 25 : 150)) return false;
    const dist0 = districtAt(m.x, m.z);
    if (dist0 !== 'business' && this.R() < 0.6) return false;
    const p: Ped = {
      id: this.nextId++, edge: null, path: [], cum: [], len: 0, dir: 1, s: 0, speed: 1.15 + this.R() * 0.4, node: 0,
      waiting: false, waitT: 0, crossing: null, child: false, x: 0, z: 0, y: 0, h: 0, px: 0, pz: 0,
      shirt: SHIRTS[Math.floor(this.R() * SHIRTS.length)], dead: false, hitT: 0,
    };
    this.startEdge(p, e, this.R() < 0.5 ? e.a : e.b);
    p.s = this.R() * p.len;
    this.place(p); p.px = p.x; p.pz = p.z;
    this.peds.push(p);
    return true;
  }

  /** A pedestrian crossing a mid-block (school) crosswalk. */
  private spawnCrosser(cw: Crosswalk) {
    const fromA = this.R() < 0.5;
    const a = fromA ? cw.a : cw.b, b = fromA ? cw.b : cw.a;
    const dir = { x: (b.x - a.x), z: (b.z - a.z) };
    const L = Math.hypot(dir.x, dir.z);
    const ux = dir.x / L, uz = dir.z / L;
    const path = [V(a.x - ux * 2.5, a.z - uz * 2.5), V(b.x + ux * 2.5, b.z + uz * 2.5)];
    const p: Ped = {
      id: this.nextId++, edge: null, path, cum: cumLengths(path), len: L + 5, dir: 1, s: 0, speed: 1.1 + this.R() * 0.3, node: -1,
      waiting: true, waitT: 0, crossing: null, child: cw.school && this.childrenPresent, x: path[0].x, z: path[0].z, y: 0.15, h: 0, px: 0, pz: 0,
      shirt: SHIRTS[Math.floor(this.R() * SHIRTS.length)], dead: false, hitT: 0,
    };
    (p as Ped & { midCw: Crosswalk }).midCw = cw;
    this.place(p); p.px = p.x; p.pz = p.z;
    this.peds.push(p);
  }

  private carsApproaching(cw: Crosswalk, horizon: number): boolean {
    const c = V((cw.a.x + cw.b.x) / 2, (cw.a.z + cw.b.z) / 2);
    const check = (x: number, z: number, h: number, v: number) => {
      if (v < 0.5) return false;
      const dx = c.x - x, dz = c.z - z;
      const f = dx * Math.cos(h) + dz * Math.sin(h);
      if (f < -2) return false;
      const d = Math.hypot(dx, dz);
      return d < 12 || (f > 0 && f / v < horizon && d < 60);
    };
    if (check(this.playerPos.x, this.playerPos.z, this.playerH, this.playerV)) return true;
    if (this.traffic) for (const a of this.traffic.agents) {
      if (a.role === 'parked') continue;
      if (Math.abs(a.x - c.x) > 60 || Math.abs(a.z - c.z) > 60) continue;
      if (check(a.x, a.z, a.h, a.v)) return true;
    }
    return false;
  }

  /** Fill the area around a new spawn point at once (after teleporting). */
  refill = false;

  update(dt: number, px: number, pz: number) {
    this.t += dt;
    this.busy.clear();
    for (const p of this.peds) {
      p.px = p.x; p.pz = p.z;
      if (p.hitT > 0) { p.hitT -= dt; if (p.hitT <= 0) p.dead = true; continue; }
      const mid = (p as Ped & { midCw?: Crosswalk }).midCw;
      if (p.waiting) {
        p.waitT += dt;
        const cw = mid ?? p.edge?.crosswalk ?? null;
        if (!cw) { p.waiting = false; continue; }
        let go: boolean;
        if (cw.signal && cw.leg && cw.junction) go = this.signals.pedState(cw.junction, cw.leg.idx) === 'walk' && p.waitT > 0.6;
        else go = (!this.carsApproaching(cw, 3.2) && p.waitT > 1.2) || p.waitT > 25;
        if (go) { p.waiting = false; p.crossing = cw; }
        else { this.place(p); continue; }
      }
      p.s += p.speed * (p.crossing ? 1.15 : 1) * dt;
      if (p.crossing) {
        const arr = this.busy.get(p.crossing.id) ?? [];
        arr.push(p); this.busy.set(p.crossing.id, arr);
      }
      if (p.s >= p.len) {
        if (mid || !p.edge) { p.dead = true; continue; }
        // choose next edge at node
        const node = this.w.pedNodes[p.node];
        const opts = node.edges.filter((e) => e !== p.edge);
        const e = opts.length ? opts[Math.floor(this.R() * opts.length)] : p.edge;
        this.startEdge(p, e, node.id);
      }
      this.place(p);
    }
    for (const p of this.peds) if (Math.hypot(p.x - px, p.z - pz) > 280) p.dead = true;
    this.peds = this.peds.filter((p) => !p.dead);
    const initial = this.t < 0.5 || this.refill;
    this.refill = false;
    let tries = 0;
    while (this.peds.length < this.density && tries++ < (initial ? 3000 : 4)) this.spawnOne(px, pz, initial);
    // mid-block crossers near the player
    this.midTimer -= dt;
    if (this.midTimer <= 0) {
      this.midTimer = 9 + this.R() * 10;
      for (const cw of this.w.crosswalks) {
        if (cw.leg) continue;
        const d = dist(V(px, pz), cw.a);
        if (d < 220 && d > 45 && this.R() < (cw.school ? 0.8 : 0.4)) this.spawnCrosser(cw);
      }
    }
  }

  /** Circle obstacles for collision with the player car. */
  near(x: number, z: number, r: number): Ped[] {
    return this.peds.filter((p) => Math.abs(p.x - x) < r && Math.abs(p.z - z) < r && p.hitT <= 0);
  }

  render(alpha: number) {
    let i = 0;
    for (const p of this.peds) {
      if (i >= 400) break;
      const x = p.px + (p.x - p.px) * alpha, z = p.pz + (p.z - p.pz) * alpha;
      const s = p.child ? 0.68 : 1;
      this.p3.set(x, p.y, z);
      if (p.hitT > 0) { this.q.setFromEuler(new THREE.Euler(Math.PI / 2, -p.h, 0, 'YXZ')); }
      else this.q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -p.h);
      const bob = p.waiting ? 0 : Math.abs(Math.sin(this.t * 7 + p.id)) * 0.04;
      this.p3.y += bob;
      this.m4.compose(this.p3, this.q, this.sc.set(s, s, s));
      this.body.setMatrixAt(i, this.m4); this.rest.setMatrixAt(i, this.m4);
      this.body.setColorAt(i, this.col.setHex(p.shirt));
      i++;
    }
    this.body.count = this.rest.count = i;
    this.body.instanceMatrix.needsUpdate = this.rest.instanceMatrix.needsUpdate = true;
    if (this.body.instanceColor) this.body.instanceColor.needsUpdate = true;
  }
}
