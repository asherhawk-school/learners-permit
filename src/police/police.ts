import * as THREE from 'three';
import { wrapAngle } from '../util/math';
import type { Player } from '../vehicle/player';
import type { Traffic, Agent } from '../traffic/traffic';
import type { Violation } from '../law/lawEngine';

export type PoliceState = 'idle' | 'pursuit' | 'stopped' | 'walkup' | 'ticket' | 'leaving';

interface Crumb { x: number; z: number; y: number; h: number; d: number; }

/** Practice-mode police: lights & siren behind you, you pull over, the officer writes a ticket. */
export class Police {
  state: PoliceState = 'idle';
  car: Agent | null = null;
  pending: Violation[] = [];
  crumbs: Crumb[] = [];
  trailLen = 0;
  s = 0;            // police position along the trail (distance)
  v = 0;
  t = 0;            // time in state
  evadeT = 0;
  signaledRight = false;
  warnedEdge = false;
  officer: THREE.Group;
  onTicket: (vs: Violation[], notes: string[]) => void = () => {};
  onMessage: (text: string, kind: 'info' | 'bad' | 'warn' | 'good') => void = () => {};
  onEvade: () => void = () => {};
  notes: string[] = [];
  private lastX = 0; private lastZ = 0;

  constructor(private traffic: Traffic, private player: Player, scene: THREE.Scene) {
    this.officer = new THREE.Group();
    const uni = new THREE.MeshLambertMaterial({ color: 0x1f2a44 });
    const skin = new THREE.MeshLambertMaterial({ color: 0xc68e62 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.7, 0.46), uni); body.position.y = 1.15;
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.85, 0.36), uni); legs.position.y = 0.42;
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.24, 0.22), skin); head.position.y = 1.62;
    const hat = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.08, 0.3), uni); hat.position.y = 1.77;
    this.officer.add(body, legs, head, hat);
    this.officer.visible = false;
    scene.add(this.officer);
  }

  get active() { return this.state !== 'idle'; }

  reset() {
    if (this.car) this.car.dead = true;
    this.car = null; this.state = 'idle'; this.pending = []; this.officer.visible = false; this.crumbs = []; this.trailLen = 0;
  }

  /** Record the player's path so the patrol car can follow it exactly. */
  private record() {
    const c = this.player.car;
    const d = Math.hypot(c.x - this.lastX, c.z - this.lastZ);
    if (this.crumbs.length === 0 || d > 1) {
      this.trailLen += this.crumbs.length ? d : 0;
      this.crumbs.push({ x: c.x, z: c.z, y: c.y, h: c.h, d: this.trailLen });
      this.lastX = c.x; this.lastZ = c.z;
      if (this.crumbs.length > 700) this.crumbs.splice(0, this.crumbs.length - 700);
    }
  }

  private at(s: number): Crumb {
    const cr = this.crumbs;
    if (s <= cr[0].d) return cr[0];
    let lo = 0, hi = cr.length - 1;
    if (s >= cr[hi].d) return cr[hi];
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cr[m].d <= s) lo = m; else hi = m; }
    const a = cr[lo], b = cr[hi], t = (s - a.d) / (b.d - a.d || 1);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, y: a.y + (b.y - a.y) * t, h: a.h + wrapAngle(b.h - a.h) * t, d: s };
  }

  report(v: Violation) {
    if (this.state === 'leaving') return;
    this.pending.push(v);
    if (this.state === 'idle') this.dispatch();
  }

  private dispatch() {
    const c = this.player.car;
    // spawn on the trail behind the player (or right behind if no trail yet)
    const lane = this.player.loc?.lane ?? this.traffic.spawnLanes[0];
    const a = this.traffic.spawn('police', lane, 0, 'police', 0);
    a.manual = true; a.siren = true; a.flashing = true; a.tag = 'police car';
    this.car = a;
    this.s = Math.max(this.crumbs[0]?.d ?? 0, this.trailLen - 70);
    this.v = Math.max(8, Math.abs(c.u));
    this.place();
    this.state = 'pursuit';
    this.t = 0; this.evadeT = 0; this.signaledRight = false; this.warnedEdge = false; this.notes = [];
    this.onMessage('🚨 Police! Signal right, pull over to the curb, stop and shift into Park (Z)', 'bad');
  }

  private place() {
    if (!this.car || !this.crumbs.length) return;
    const p = this.at(this.s);
    const a = this.car;
    a.px = a.x; a.pz = a.z; a.py = a.y; a.ph = a.h;
    a.x = p.x; a.z = p.z; a.y = p.y; a.h = p.h; a.v = this.v;
  }

  /** Is the player properly pulled over (stopped at the right edge, not in an intersection)? */
  pulledOver(): { ok: boolean; why: string } {
    const p = this.player, c = p.car, loc = p.loc;
    if (Math.abs(c.u) > 0.3) return { ok: false, why: 'moving' };
    if (loc.kind === 'junction') return { ok: false, why: 'Do not stop in the intersection: pull over past it.' };
    if (loc.kind === 'lot') return { ok: true, why: '' };
    if (loc.kind === 'road' && loc.lane && loc.road) {
      const k = loc.itemKind;
      if (k === 'parking' || k === 'shoulder' || k === 'bike') return { ok: true, why: '' };
      // right-most drive lane & close to its right edge
      const right = loc.lane.right;
      if (!right && loc.laneD > 0.25) return { ok: true, why: '' };
      if (k === 'twltl' || k === 'hov' || right) return { ok: false, why: 'Move all the way to the right before stopping.' };
      return { ok: false, why: 'Pull closer to the right curb.' };
    }
    if (loc.kind === 'offroad' || loc.kind === 'sidewalk') return { ok: true, why: '' };
    return { ok: false, why: 'Pull over to the right.' };
  }

  update(dt: number) {
    this.record();
    const p = this.player, c = p.car;
    this.t += dt;
    if (this.state === 'idle') return;
    if (this.state === 'pursuit') {
      if (p.blinker === 1) this.signaledRight = true;
      // follow the trail; keep ~12 m behind, closing faster when far
      const a = this.car!;
      const gap = Math.min(this.trailLen - this.s, Math.hypot(a.x - c.x, a.z - c.z) - 5);
      const want = Math.abs(c.u) < 0.5 ? 9 : 12 + Math.abs(c.u) * 0.4;
      const vt = Math.max(0, Math.abs(c.u) + (gap - want) * 0.8);
      this.v += Math.max(-9 * dt, Math.min(4.5 * dt, Math.min(vt, 50) - this.v));
      if (gap < 4) this.v = Math.min(this.v, Math.max(0, gap));
      this.s = Math.min(this.trailLen - 6, this.s + this.v * dt);
      this.place();
      const po = this.pulledOver();
      if (po.ok && c.gear === 'P') { this.state = 'stopped'; this.t = 0; }
      else if (Math.abs(c.u) < 0.3 && !po.ok && po.why !== 'moving' && this.t > 4 && !this.warnedEdge) { this.onMessage(`Officer: "${po.why}"`, 'warn'); this.warnedEdge = true; }
      else if (Math.abs(c.u) < 0.3 && po.ok && c.gear !== 'P' && Math.floor(this.t) % 6 === 0 && this.t % 1 < dt) this.onMessage('Shift into Park (press Z until P) to finish pulling over', 'warn');
      // evasion
      const fleeing = Math.abs(c.u) > 4;
      this.evadeT = fleeing ? this.evadeT + dt : Math.max(0, this.evadeT - dt * 0.5);
      if (this.evadeT > 12 && this.evadeT - dt <= 12) this.onMessage('Officer on loudspeaker: "Pull over NOW!"', 'bad');
      if (this.evadeT > 25) { this.onEvade(); }
      if (this.warnedEdge && po.ok && Math.abs(c.u) < 0.3) this.warnedEdge = false;
    } else if (this.state === 'stopped') {
      this.v = Math.max(0, this.v - 6 * dt);
      const a = this.car!;
      if (Math.hypot(a.x - c.x, a.z - c.z) < 9) this.v = 0;
      this.s = Math.min(this.trailLen - 8, this.s + this.v * dt);
      this.place();
      if (this.t > 1.2) {
        this.state = 'walkup'; this.t = 0;
        this.officer.visible = true;
      }
    } else if (this.state === 'walkup') {
      const a = this.car!;
      // walk from the patrol car's driver door to the player's driver window (left side)
      const ox = a.x + Math.cos(a.h) * 1.5 + Math.sin(a.h) * 1.4, oz = a.z + Math.sin(a.h) * 1.5 - Math.cos(a.h) * 1.4;
      const tx = c.x - Math.cos(c.h) * 0.2 + Math.sin(c.h) * 1.6, tz = c.z - Math.sin(c.h) * 0.2 - Math.cos(c.h) * 1.6;
      const k = Math.min(1, this.t / 3.5);
      this.officer.position.set(ox + (tx - ox) * k, c.y + 0.02, oz + (tz - oz) * k);
      this.officer.rotation.y = -Math.atan2(tz - oz, tx - ox);
      if (this.t > 3.8) {
        this.state = 'ticket'; this.t = 0;
        const notes: string[] = [];
        notes.push(this.signaledRight ? 'You signaled before pulling over. Good.' : 'Tip: signal right before pulling over.');
        this.onTicket(this.pending.slice(), notes);
      }
    } else if (this.state === 'leaving') {
      const a = this.car;
      this.officer.visible = false;
      if (a) {
        a.siren = false; a.flashing = this.t < 3;
        // pull out around the player and drive off
        this.v = Math.min(this.v + 3 * dt, 15);
        a.px = a.x; a.pz = a.z; a.py = a.y; a.ph = a.h;
        const lat = Math.min(3.2, this.t * 1.2);
        a.h = c.h;
        const base = this.at(this.s);
        this.s += this.v * dt;
        const fx = Math.cos(base.h), fz = Math.sin(base.h);
        const ahead = this.s - this.trailLen;
        a.x = base.x + fx * Math.max(0, ahead) + fz * lat; a.z = base.z + fz * Math.max(0, ahead) - fx * lat; a.y = base.y;
        if (this.t > 14) { a.dead = true; this.car = null; this.state = 'idle'; }
      } else this.state = 'idle';
    }
  }

  /** Called when the player closes the ticket. */
  release() {
    this.pending = [];
    this.state = 'leaving';
    this.t = 0;
    this.v = 0;
  }
}
