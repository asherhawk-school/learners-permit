import * as THREE from 'three';
import { type V2, V, polyAt, interpArr, clamp, rng, fromMph, wrapAngle, angleOf, dist } from '../util/math';
import type { World, Lane, Junction } from '../world/world';
import { buildKit, PAINTS, type VehicleKit, type VehicleType } from '../vehicle/carMesh';
import type { SignalSystem } from './signals';
import type { OBB } from '../vehicle/collide';

export type Role = 'civ' | 'police' | 'ambulance' | 'bus' | 'tow' | 'parked';

export interface Agent {
  id: number; type: VehicleType; color: number; role: Role;
  lane: Lane; s: number; v: number; acc: number;
  lat: number; latTarget: number;
  lc: { target: Lane; dir: -1 | 1; t: number } | null;
  next: Lane | null;
  desired: number;
  x: number; z: number; y: number; h: number;
  px: number; pz: number; py: number; ph: number;
  committed: Lane | null;       // connector we are cleared to enter
  stopT: number; arrival: number;
  blinker: -1 | 0 | 1; brake: boolean;
  /** Test-only: an invisible AI car the player's car is slaved to (clean-driving regression checks). */
  ghost?: boolean;
  zoneLim?: number; zoneT?: number;
  hold: boolean;                // forced stop (pulled over, bus stop)
  pullRight: boolean;           // yielding to an emergency vehicle
  siren: boolean; flashing: boolean;
  manual: boolean;              // pose driven by another system (police chase)
  len: number; wid: number;
  causedByPlayer: number;       // decel (m/s^2) forced by the player this tick
  lcCooldown: number;
  waitT: number;                // time spent waiting (for patience)
  honkT: number;
  dead: boolean;
  tag: string;
}

export interface PedQuery { crosswalkBusy(cwId: number, from?: V2, radius?: number): boolean; childrenPresent: boolean; }
export interface PlayerView { x: number; z: number; h: number; v: number; hl: number; hw: number; lane: Lane | null; laneS: number; conn: Lane | null; connS: number; inJunction: Junction | null; }

interface Leader { gap: number; v: number; player: boolean; }

const TYPES: VehicleType[] = ['sedan', 'hatch', 'suv', 'pickup', 'van', 'police', 'bus', 'ambulance', 'tow'];
const CAP: Record<VehicleType, number> = { sedan: 150, hatch: 90, suv: 110, pickup: 60, van: 60, police: 8, bus: 4, ambulance: 3, tow: 4 };

/** AI traffic: lane following with IDM, signals, stop-sign order, yielding, lane changes. */
export class Traffic {
  agents: Agent[] = [];
  occ = new Map<number, Agent[]>();
  stopQueue = new Map<number, { who: Agent | 'player'; t: number; leg: number }[]>();
  kits = new Map<VehicleType, VehicleKit>();
  paint = new Map<VehicleType, THREE.InstancedMesh>();
  trim = new Map<VehicleType, THREE.InstancedMesh>();
  lamps: THREE.InstancedMesh;
  group = new THREE.Group();
  density = 80;
  R = rng(77);
  nextId = 1;
  t = 0;
  spawnLanes: Lane[];
  vcap = new Map<number, Float32Array>();
  player: PlayerView | null = null;
  peds: PedQuery | null = null;
  playerStopped = { lane: -1, t: 0 };
  hardBrakes: { agent: Agent; decel: number }[] = [];
  honks: Agent[] = [];
  railActiveAt: (x: number) => boolean = () => false;
  virtualStops: { x: number; z: number; applies: (a: Agent) => boolean }[] = [];
  night = false;
  private m4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private sc = new THREE.Vector3(1, 1, 1);
  private pos = new THREE.Vector3(); private col = new THREE.Color(); private yAxis = new THREE.Vector3(0, 1, 0);

  constructor(private w: World, private signals: SignalSystem) {
    for (const t of TYPES) {
      const kit = buildKit(t);
      this.kits.set(t, kit);
      const pm = new THREE.InstancedMesh(kit.paint, new THREE.MeshLambertMaterial({ vertexColors: true }), CAP[t] + (t === 'sedan' || t === 'suv' || t === 'hatch' ? 250 : 0));
      const tm = new THREE.InstancedMesh(kit.trim, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), pm.count);
      for (const m of [pm, tm]) { m.count = 0; m.castShadow = true; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.group.add(m); }
      this.paint.set(t, pm); this.trim.set(t, tm);
    }
    const lampGeo = new THREE.BoxGeometry(1, 1, 1);
    this.lamps = new THREE.InstancedMesh(lampGeo, new THREE.MeshBasicMaterial({ toneMapped: false }), 4000);
    this.lamps.count = 0; this.lamps.frustumCulled = false;
    this.group.add(this.lamps);
    this.spawnLanes = w.lanes.filter((l) => l.drivable && l.kind !== 'connector' && l.len > 25 && l.kind !== 'exit' && !l.forcedTurn && l.road?.district !== 'lot' && l.kind !== 'accel');
    // parked cars are static agents
    const R = rng(5);
    for (const pc of w.parked) {
      const a = this.makeAgent(R() < 0.6 ? 'sedan' : R() < 0.5 ? 'suv' : 'hatch', w.lanes[0], 0, 'parked');
      a.x = a.px = pc.p.x; a.z = a.pz = pc.p.z; a.h = a.ph = pc.h; a.y = a.py = Math.max(0, w.terrain.heightAt(pc.p.x, pc.p.z));
      a.color = pc.color; a.manual = true;
      this.agents.push(a);
    }
  }

  private makeAgent(type: VehicleType, lane: Lane, s: number, role: Role = 'civ'): Agent {
    const kit = this.kits.get(type)!;
    return {
      id: this.nextId++, type, color: PAINTS[Math.floor(this.R() * PAINTS.length)], role, lane, s, v: 0, acc: 0, lat: 0, latTarget: 0,
      lc: null, next: null, desired: 0.92 + this.R() * 0.16, x: 0, z: 0, y: 0, h: 0, px: 0, pz: 0, py: 0, ph: 0,
      committed: null, stopT: 0, arrival: -1, blinker: 0, brake: false, hold: false, pullRight: false, siren: false, flashing: false,
      manual: false, len: kit.len, wid: kit.wid, causedByPlayer: 0, lcCooldown: 3 + this.R() * 5, waitT: 0, honkT: 0, dead: false,
      tag: type === 'bus' ? 'school bus' : type === 'police' ? 'police car' : 'vehicle',
    };
  }

  /** Place an AI vehicle on a lane (used by spawning and special events). */
  spawn(type: VehicleType, lane: Lane, s: number, role: Role = 'civ', v = -1): Agent {
    const a = this.makeAgent(type, lane, s, role);
    if (role === 'police') a.color = 0xf4f4f4;
    if (role === 'ambulance') a.color = 0xf4f4f4;
    if (role === 'bus') a.color = 0xf2b705;
    if (role === 'tow') a.color = 0xd8d8d8;
    a.v = v >= 0 ? v : fromMph(lane.speed) * 0.8;
    this.pose(a);
    a.px = a.x; a.pz = a.z; a.py = a.y; a.ph = a.h;
    this.agents.push(a);
    return a;
  }

  get active() { return this.agents.filter((a) => a.role !== 'parked'); }

  // ---------------------------------------------------------------- helpers
  capOf(l: Lane): Float32Array {
    let c = this.vcap.get(l.id);
    if (c) return c;
    c = new Float32Array(l.pts.length);
    const lim = fromMph(l.speed) * 1.15;
    for (let i = 0; i < l.pts.length; i++) {
      const i0 = Math.max(0, i - 3), i1 = Math.min(l.pts.length - 1, i + 3);
      if (i1 - i0 < 2) { c[i] = lim; continue; }
      const a = l.pts[i0], m = l.pts[i], b = l.pts[i1];
      const h0 = Math.atan2(m.z - a.z, m.x - a.x), h1 = Math.atan2(b.z - m.z, b.x - m.x);
      const dh = Math.abs(wrapAngle(h1 - h0));
      const ds = (l.cum[i1] - l.cum[i0]) / 2;
      const R = dh > 1e-3 ? ds / dh : 1e6;
      c[i] = Math.min(lim, Math.sqrt(2.6 * R) + 1.5);
    }
    if (l.kind === 'connector') for (let i = 0; i < c.length; i++) c[i] = Math.min(c[i], l.move === 'S' ? lim : fromMph(l.move === 'U' ? 8 : 16));
    this.vcap.set(l.id, c);
    return c;
  }

  private pose(a: Agent) {
    const l = a.lane;
    const p = polyAt(l.pts, l.cum, a.s);
    let lat = a.lat;
    if (a.lc) lat += a.lc.dir * this.laneGap(a) * smooth01(a.lc.t);
    const rx = -p.dz, rz = p.dx;
    a.x = p.x + rx * lat; a.z = p.z + rz * lat;
    a.y = interpArr(l.ys, l.cum, a.s);
    let h = Math.atan2(p.dz, p.dx);
    if (a.lc) h += a.lc.dir * 0.09 * Math.sin(Math.PI * a.lc.t);
    a.h = h;
  }

  private laneGap(a: Agent) {
    if (!a.lc) return 3.6;
    const l = a.lane, i = Math.min(l.ws.length - 1, Math.max(0, Math.floor((a.s / (l.len || 1)) * (l.ws.length - 1))));
    return (l.ws[i] + (a.lc.target.ws[i] ?? l.ws[i])) / 2;
  }

  private occAdd(l: Lane, a: Agent) {
    let arr = this.occ.get(l.id);
    if (!arr) { arr = []; this.occ.set(l.id, arr); }
    arr.push(a);
  }

  private chooseNext(a: Agent): Lane | null {
    const opts = a.lane.next;
    if (!opts.length) return null;
    if (opts.length === 1) return opts[0];
    if (a.role === 'bus' || a.role === 'ambulance') {
      const s = opts.find((o) => o.move === 'S');
      if (s && this.R() < 0.75) return s;
    }
    let tot = 0;
    const wts = opts.map((o) => { const wv = o.move === 'S' ? 5 : o.move === 'R' ? 2.2 : o.move === 'L' ? 2 : o.move === 'U' ? 0.3 : 1; tot += wv; return wv; });
    let r = this.R() * tot;
    for (let i = 0; i < opts.length; i++) { r -= wts[i]; if (r <= 0) return opts[i]; }
    return opts[opts.length - 1];
  }

  /** Nearest obstacle ahead along the agent's path. */
  private leader(a: Agent, range: number): Leader {
    let best: Leader = { gap: Infinity, v: 0, player: false };
    let lane: Lane | null = a.lane, base = -a.s, k = 0;
    const lanes: Lane[] = [];
    while (lane && base < range && k < 4) {
      lanes.push(lane);
      const list = this.occ.get(lane.id);
      if (list) for (const o of list) {
        if (o === a) continue;
        const os = o.lane === lane ? o.s : (o.lc && o.lc.target === lane ? o.s : -1);
        if (os < 0) continue;
        const g = base + os - (a.len + o.len) / 2 - (k === 0 ? 0 : 0);
        if (k === 0 && os <= a.s) continue;
        if (g < best.gap) best = { gap: g, v: o.v, player: false };
      }
      const P = this.player;
      if (P) {
        const ps = P.lane === lane ? P.laneS : P.conn === lane ? P.connS : -1;
        if (ps >= 0 && (k > 0 || ps > a.s)) {
          const g = base + ps - (a.len / 2 + P.hl);
          if (g < best.gap) best = { gap: g, v: Math.max(0, P.v), player: true };
        }
      }
      base += lane.len;
      lane = lane === a.lane ? a.next ?? null : lane.next.length === 1 ? lane.next[0] : null;
      k++;
    }
    // corridor check (player / nearby cars not on our lanes, e.g. crossing a junction)
    const fx = Math.cos(a.h), fz = Math.sin(a.h);
    const P = this.player;
    if (P) {
      const dx = P.x - a.x, dz = P.z - a.z;
      const f = dx * fx + dz * fz, l = -dx * fz + dz * fx;
      const reach = Math.max(18, a.v * 2.2);
      const rel = Math.abs(wrapAngle(P.h - a.h));
      const halfW = a.wid / 2 + (rel > 0.5 && rel < 2.6 ? P.hl : P.hw) + 0.35;
      if (f > 0 && f < reach && Math.abs(l) < halfW) {
        const g = f - a.len / 2 - (rel > 0.5 && rel < 2.6 ? P.hw : P.hl);
        const pv = P.v * Math.cos(rel);
        if (g < best.gap) best = { gap: Math.max(0, g), v: Math.max(0, pv), player: true };
      }
    }
    return best;
  }

  /** Is the conflict zone of connector c clear for us to enter? */
  private conflictsClear(a: Agent, c: Lane, gapT: number, priorityOnly: boolean): boolean {
    for (const cf of c.conflicts) {
      const B = cf.lane;
      const on = this.occ.get(B.id);
      if (on) for (const o of on) if (o !== a && o.lane === B && o.s < cf.os + 2 + o.len / 2) return false;
      const appr0 = B.prev[0];
      if (!appr0) continue;
      // look back along the approach (short segments between close junctions included)
      let appr: Lane | null = appr0, base = cf.os;
      for (let hop = 0; appr && hop < 3 && base < 90; hop++) {
        const list = this.occ.get(appr.id);
        if (list) for (const o of list) {
          if (o === a || o.lane !== appr) continue;
          const d = base + appr.len - o.s;
          if (d > 90) continue;
          if (hop === 0 && o.committed === B) { if (d / Math.max(o.v, 1.5) < gapT + 1) return false; continue; }
          if (priorityOnly && !this.hasPriority(o, appr0, B)) continue;
          if (hop === 0 && o.v < 0.5 && appr.len - o.s < 4) continue; // waiting at its own line
          if (hop === 1 && o.next && o.next !== appr0) continue; // turning elsewhere
          if (d / Math.max(o.v, 0.5) < gapT) return false;
        }
        base += appr.len;
        appr = appr.prev.length === 1 ? appr.prev[0] : null;
      }
    }
    // player in or approaching the junction
    const P = this.player;
    if (P && c.junction) {
      const J = c.junction;
      const dj = dist(V(P.x, P.z), J.p);
      if (P.inJunction === J && P.v > 0.3) {
        // only wait if player is in front of us / crossing our path
        const dx = P.x - a.x, dz = P.z - a.z;
        if (dx * Math.cos(a.h) + dz * Math.sin(a.h) > -2) return false;
      }
      if (P.inJunction === J && dj < J.radius) {
        for (const cf of c.conflicts) {
          const cp = polyAt(c.pts, c.cum, cf.s);
          if (Math.hypot(P.x - cp.x, P.z - cp.z) < 6) return false;
        }
      }
      if (P.lane && P.lane.endJ === J && P.lane !== a.lane && P.v > 1) {
        const d = P.lane.len - P.laneS;
        const conflicting = P.lane.next.some((pc) => c.conflicts.some((cf) => cf.lane === pc));
        if (conflicting && d / P.v < gapT && d < 80) {
          const pr = priorityOnly ? this.playerPriority(P.lane) : true;
          if (pr) return false;
        }
      }
    }
    return true;
  }

  private hasPriority(o: Agent, appr: Lane, B: Lane): boolean {
    const leg = appr.endLeg;
    if (!leg) return true;
    const sig = this.signals.laneSignal(appr);
    if (sig !== 'none') return sig === 'G' || sig === 'Y' || sig === 'FY';
    void o; void B;
    return leg.control === 'none';
  }

  private playerPriority(l: Lane): boolean {
    const sig = this.signals.laneSignal(l);
    if (sig !== 'none') return sig === 'G' || sig === 'Y';
    return (l.endLeg?.control ?? 'none') === 'none';
  }

  private crosswalkBlocked(a: Agent, next: Lane | null): boolean {
    if (!this.peds) return false;
    const l = a.lane;
    if (l.endLeg?.crosswalk && this.peds.crosswalkBusy(l.endLeg.crosswalk.id)) return true;
    if (next && next.toLeg?.crosswalk && this.peds.crosswalkBusy(next.toLeg.crosswalk.id)) return true;
    return false;
  }

  /** Decide whether to stop at the end of the current lane. Returns distance to stop point or Infinity. */
  private stopDemand(a: Agent): number {
    const l = a.lane;
    const toEnd = l.len - a.s;
    // mid-lane stops (rail, ramp meter, mid-block crosswalk)
    for (const st of l.stops) {
      const d = st.s - a.s;
      if (d < -0.5 || d > 80) continue;
      if (st.kind === 'rail' && d > -0.5 && this.railActiveAt(polyAt(l.pts, l.cum, st.s).x)) return Math.max(0, d - a.len / 2);
      if (st.kind === 'meter' && !this.signals.meterGreen(st.ref) && d > -0.3) return Math.max(0, d - a.len / 2);
      if (st.kind === 'xwalk' && this.peds?.crosswalkBusy(st.ref)) return Math.max(0, d - a.len / 2);
    }
    const fx = Math.cos(a.h), fz = Math.sin(a.h);
    for (const vs of this.virtualStops) {
      const dx = vs.x - a.x, dz = vs.z - a.z;
      const f = dx * fx + dz * fz, lat = -dx * fz + dz * fx;
      if (f > 0 && f < 60 && Math.abs(lat) < 9 && vs.applies(a)) return Math.max(0, f - 9 - a.len / 2);
    }
    if (l.kind === 'connector') {
      if (a.next === null && this.peds && l.toLeg?.crosswalk && this.peds.crosswalkBusy(l.toLeg.crosswalk.id) && toEnd > 1) return Math.max(0, toEnd - 1 - a.len / 2);
      return Infinity;
    }
    if (!l.endJ || !l.endLeg || toEnd > 90) return Infinity;
    if (!a.next) a.next = this.chooseNext(a);
    const c = a.next;
    if (!c || c.kind !== 'connector') return Infinity;
    const stopAt = l.stopS - a.s - a.len / 2;
    if (a.committed === c) {
      // committed: only peds on the far crosswalk can still stop us before the box
      if (this.crosswalkBlocked(a, c) && stopAt > -2) return Math.max(0, stopAt);
      return Infinity;
    }
    if (stopAt < -3) { a.committed = c; return Infinity; } // already past the line
    const leg = l.endLeg, J = l.endJ;
    const sig = a.role === 'ambulance' ? 'G' : this.signals.laneSignal(l);
    const move = c.move;
    const turning = move === 'L' || move === 'U';
    let go = false;
    const stopped = a.v < 0.3 && stopAt < 3;
    if (stopped) a.stopT += 1 / 60; else if (a.v > 1) a.stopT = 0;
    const stopSign = () => {
      if (!stopped || a.stopT < 0.9) return false;
      if (a.arrival < 0) { a.arrival = this.t; this.enqueue(J, a, leg.idx); }
      const q = this.stopQueue.get(J.id) ?? [];
      const allWay = J.legs.every((lg) => !lg.incoming.length || lg.control === 'stop' || this.signals.laneSignal(lg.incoming[0]) === 'FR');
      if (allWay) {
        for (const e of q) if (e.who !== a && e.t < a.arrival - 0.05 && e.leg !== leg.idx) return false;
        return this.conflictsClear(a, c, 1.5, false);
      }
      return this.conflictsClear(a, c, move === 'R' ? 4.5 : 5.5, true);
    };
    if (sig === 'R') {
      if (move === 'R' && !leg.ntor && !(a.role === 'bus')) go = stopSign() && this.conflictsClear(a, c, 5, true);
      else go = false;
    } else if (sig === 'Y') {
      const need = (a.v * a.v) / (2 * 3.2);
      go = stopAt < need;
      if (go && turning) go = this.conflictsClear(a, c, 3, true);
    } else if (sig === 'FR') {
      go = stopSign();
    } else if (sig === 'G' || sig === 'FY') {
      go = turning || sig === 'FY' ? this.conflictsClear(a, c, 5, true) : true;
      if (move === 'R') go = go && !this.crosswalkBlocked(a, c);
    } else {
      const ctl = leg.control;
      if (ctl === 'stop') go = stopSign();
      else if (ctl === 'yield') {
        const slow = a.v < 6 || stopAt > 20;
        go = slow && this.conflictsClear(a, c, J.roundabout ? 3.5 : 4.5, true);
        if (!go && a.v < 0.3) a.stopT += 0;
      } else go = this.conflictsClear(a, c, turning ? 5 : 2.2, true);
    }
    if (go && this.crosswalkBlocked(a, c)) go = false;
    if (go && a.role !== 'ambulance') {
      // don't block the box: need space on the exit lane
      const exit = c.next[0];
      const occ = exit ? this.occ.get(exit.id) : null;
      if (occ) for (const o of occ) if (o.lane === exit && o.s < a.len + 2 && o.v < 2) { go = false; break; }
    }
    if (go) {
      if (stopAt < Math.max(6, a.v * 1.3)) { a.committed = c; this.dequeue(J, a); }
      return Infinity;
    }
    return Math.max(0, stopAt);
  }

  enqueue(J: Junction, who: Agent | 'player', leg: number) {
    let q = this.stopQueue.get(J.id);
    if (!q) { q = []; this.stopQueue.set(J.id, q); }
    if (!q.some((e) => e.who === who)) q.push({ who, t: this.t, leg });
  }
  dequeue(J: Junction, who: Agent | 'player') {
    const q = this.stopQueue.get(J.id);
    if (q) { const i = q.findIndex((e) => e.who === who); if (i >= 0) q.splice(i, 1); }
  }

  // ---------------------------------------------------------------- update
  /** Fill the area around a new spawn point at once (after teleporting). */
  refill = false;

  update(dt: number, px: number, pz: number) {
    this.t += dt;
    this.hardBrakes.length = 0;
    this.honks.length = 0;
    // occupancy
    this.occ.clear();
    for (const a of this.agents) {
      if (a.role === 'parked' || a.manual || a.dead) continue;
      this.occAdd(a.lane, a);
      if (a.lc) this.occAdd(a.lc.target, a);
    }
    for (const a of this.agents) {
      a.px = a.x; a.pz = a.z; a.py = a.y; a.ph = a.h;
      if (a.role === 'parked' || a.manual || a.dead) continue;
      if (a.ghost) { const P = this.player; this.player = null; this.drive(a, dt); this.player = P; continue; }
      this.drive(a, dt);
    }
    // despawn & spawn
    const far = 560;
    for (const a of this.agents) {
      if (a.role === 'civ' && !a.dead && Math.hypot(a.x - px, a.z - pz) > far) a.dead = true;
    }
    for (const a of this.agents) if (a.dead) for (const q of this.stopQueue.values()) { const i = q.findIndex((e) => e.who === a); if (i >= 0) q.splice(i, 1); }
    this.agents = this.agents.filter((a) => !a.dead);
    let civ = 0;
    for (const a of this.agents) if (a.role === 'civ') civ++;
    let tries = 0;
    const initial = this.t < 0.5 || this.refill;
    this.refill = false;
    while (civ < this.density && tries < (initial ? 8000 : 8)) {
      tries++;
      if (this.trySpawn(px, pz, initial)) civ++;
    }
  }

  private trySpawn(px: number, pz: number, initial: boolean): boolean {
    const l = this.spawnLanes[Math.floor(this.R() * this.spawnLanes.length)];
    const s = 5 + this.R() * Math.max(1, l.len - 10);
    const p = polyAt(l.pts, l.cum, s);
    const d = Math.hypot(p.x - px, p.z - pz);
    const minD = initial ? 45 : 260, maxD = initial ? 520 : 500;
    if (d < minD || d > maxD) return false;
    // bias toward the player so the streets around you feel busy
    if (this.R() > Math.min(1, (initial ? 140 : 300) / d)) return false;
    if (l.kind === 'hov' && this.R() < 0.6) return false;
    // density weighting: fewer cars on rural/mountain roads
    const dist0 = l.district;
    if ((dist0 === 'rural' || dist0 === 'mountain') && this.R() < 0.55) return false;
    const list = this.occ.get(l.id);
    if (list) for (const o of list) if (Math.abs(o.s - s) < 18) return false;
    for (const a of this.agents) if (a.role !== 'parked' && Math.abs(a.x - p.x) < 12 && Math.abs(a.z - p.z) < 12) return false;
    const r = this.R();
    const type: VehicleType = r < 0.36 ? 'sedan' : r < 0.54 ? 'hatch' : r < 0.78 ? 'suv' : r < 0.9 ? 'pickup' : 'van';
    const a = this.spawn(type, l, s, 'civ', fromMph(l.speed) * (0.7 + this.R() * 0.3));
    this.occAdd(l, a);
    return true;
  }

  private drive(a: Agent, dt: number) {
    const l = a.lane;
    if (a.lcCooldown > 0) a.lcCooldown -= dt;
    // target speed from limit & curvature ahead
    const lim = (a.role === 'ambulance' ? fromMph(l.speed + 15) : fromMph(l.speed) * a.desired);
    let v0 = lim;
    // school & work zones (checked a little ahead so we slow before the zone)
    if ((a.zoneT = (a.zoneT ?? 0) - dt) <= 0) {
      a.zoneT = 0.4;
      a.zoneLim = Infinity;
      const ax = Math.cos(a.h), az = Math.sin(a.h);
      for (const k of [0, 25]) for (const z of this.w.zonesAt(V(a.x + ax * k, a.z + az * k))) {
        if (!z.speed) continue;
        if (z.kind === 'construction' || (z.kind === 'school' && this.peds?.childrenPresent)) a.zoneLim = Math.min(a.zoneLim, z.speed);
      }
    }
    if (a.role !== 'ambulance' && a.zoneLim! < Infinity) v0 = Math.min(v0, fromMph(a.zoneLim!) * Math.min(a.desired, 0.97));
    const cap = this.capOf(l);
    const look = Math.max(25, a.v * 3.5);
    for (let s = a.s; s < Math.min(l.len, a.s + look); s += 4) {
      const i = Math.min(cap.length - 1, Math.floor((s / (l.len || 1)) * (cap.length - 1)));
      const allowed = Math.sqrt(cap[i] * cap[i] + 2 * 2.2 * Math.max(0, s - a.s - 4));
      if (allowed < v0) v0 = allowed;
    }
    if (a.next && l.len - a.s < look) {
      const c2 = this.capOf(a.next);
      let mn = Infinity;
      for (let i = 0; i < c2.length; i += 2) mn = Math.min(mn, c2[i]);
      const allowed = Math.sqrt(mn * mn + 2 * 2.2 * Math.max(0, l.len - a.s - 3));
      if (allowed < v0) v0 = allowed;
    }
    if (a.pullRight) v0 = Math.min(v0, Math.max(0, a.v - 4));
    v0 = Math.max(v0, 0.1);
    // leader & stop demand
    const ld = this.leader(a, Math.max(60, a.v * 5));
    const sd = a.hold ? 0 : this.stopDemand(a);
    // IDM
    const amax = a.role === 'bus' ? 1.1 : 1.7, b = 2.6, T = a.role === 'police' ? 1.0 : 1.4, s0 = 2.4;
    let acc = amax * (1 - Math.pow(a.v / v0, 4));
    let byPlayer = false;
    const idmGap = (gap: number, vl: number) => {
      const ss = s0 + a.v * T + (a.v * (a.v - vl)) / (2 * Math.sqrt(amax * b));
      return -amax * (Math.max(0, ss) / Math.max(gap, 0.3)) ** 2;
    };
    let accL = Infinity;
    if (ld.gap < 200) {
      accL = amax * (1 - Math.pow(a.v / v0, 4)) + idmGap(ld.gap, ld.v);
      if (accL < acc) { acc = accL; byPlayer = ld.player; }
    }
    if (sd < 200) {
      const as = amax * (1 - Math.pow(a.v / v0, 4)) + idmGap(sd + 0.8, 0) * 0.85;
      const need = sd > 0.3 ? -(a.v * a.v) / (2 * sd) : -9;
      const accS = Math.min(as, need < -1 ? need * 1.05 : as);
      if (accS < acc) { acc = accS; byPlayer = false; }
    }
    acc = clamp(acc, -8.5, amax);
    // blame the player only when physics says this driver was truly forced to brake hard:
    // the constant deceleration needed to avoid the player exceeds ~0.4 g
    let forced = 0;
    // (not when this driver had to stop at a line before reaching the player anyway)
    if (byPlayer && ld.gap < sd - 1) {
      const dv = a.v - ld.v;
      forced = dv > 0 ? (dv * dv) / (2 * Math.max(ld.gap, 0.5)) : 0;
    }
    if (byPlayer && forced > 4 && acc < -3.5 && a.v > 4) { a.causedByPlayer = forced; this.hardBrakes.push({ agent: a, decel: Math.min(forced, 9.5) }); }
    else a.causedByPlayer = 0;
    a.acc = acc;
    a.v = Math.max(0, a.v + acc * dt);
    if (a.v < 0.05 && acc <= 0) a.v = 0;
    a.brake = acc < -0.6 || a.v < 0.1;
    // waiting impatience → honk at a player blocking a green light
    if (a.v < 0.1 && ld.player && ld.gap < 12) {
      a.waitT += dt;
      const sig = this.signals.laneSignal(this.player?.lane ?? l);
      if (a.waitT > 3 && sig === 'G' && a.honkT <= 0) { this.honks.push(a); a.honkT = 6; }
    } else a.waitT = 0;
    if (a.honkT > 0) a.honkT -= dt;
    // lateral: pull right for emergency vehicles
    a.latTarget = a.pullRight ? Math.min(1.6, (l.ws[0] ?? 3.6) / 2 + 0.2) : 0;
    a.lat += clamp(a.latTarget - a.lat, -1.2 * dt, 1.2 * dt);
    // advance
    a.s += a.v * dt;
    // lane change progress / decisions
    if (a.lc) {
      a.lc.t += dt / 3.2;
      if (a.lc.t >= 1) {
        const tgt = a.lc.target;
        a.s = mapS(l, tgt, a.s);
        a.lane = tgt; a.lc = null; a.blinker = 0; a.next = null; a.committed = null; a.lcCooldown = 6 + this.R() * 6;
      }
    } else if (l.kind !== 'connector' && a.lcCooldown <= 0 && !a.hold && a.role !== 'bus') this.considerLaneChange(a, ld);
    // lane end
    let guard = 0;
    while (a.s >= a.lane.len && guard++ < 4) {
      const cur = a.lane;
      if (a.lc) { a.lc = null; a.blinker = 0; }
      const nx = a.next ?? this.chooseNext(a);
      if (!nx) { a.dead = a.role === 'civ'; a.s = cur.len - 0.01; a.v = 0; break; }
      a.s -= cur.len;
      a.lane = nx; a.next = null; a.committed = null; a.arrival = -1; a.stopT = 0;
      if (cur.endJ) this.dequeue(cur.endJ, a);
    }
    // blinker for the upcoming turn
    if (!a.lc) {
      const nx = a.lane.kind === 'connector' ? a.lane : a.next;
      const toEnd = a.lane.kind === 'connector' ? 0 : a.lane.len - a.s;
      a.blinker = nx && toEnd < 60 && (nx.move === 'L' || nx.move === 'U') ? -1 : nx && toEnd < 60 && nx.move === 'R' ? 1 : 0;
      if (a.pullRight) a.blinker = 1;
    }
    this.pose(a);
  }

  private considerLaneChange(a: Agent, ld: Leader) {
    const l = a.lane;
    const forced = l.next.length === 0 && l.len - a.s < 220; // tapering lane (merge)
    const wantsPass = ld.gap < 45 && ld.v < a.v * 0.9 - 0.5 && l.kind !== 'accel' && a.v > 4;
    if (!forced && !wantsPass && !(l.kind === 'hov' && this.R() < 0.002)) return;
    const opts: [Lane | null, -1 | 1][] = forced ? [[l.left, -1], [l.right, 1]] : [[l.left, -1], [l.right, 1]];
    for (const [tgt, dir] of opts) {
      if (!tgt || !tgt.drivable) continue;
      if (tgt.forcedTurn || tgt.kind === 'exit' && !forced) continue;
      if (tgt.kind === 'hov' && this.R() < 0.85) continue;
      if (l.rightB && dir === 1 && l.rightB.stripes.some((s) => s.solid) && !forced) continue;
      if (l.leftB && dir === -1 && l.leftB.stripes.some((s) => s.solid) && !forced) continue;
      const ts = mapS(l, tgt, a.s);
      if (ts < 5 || ts > tgt.len - 30) continue;
      // gaps in the target lane
      let ok = true;
      const list = this.occ.get(tgt.id);
      if (list) for (const o of list) {
        const ds = (o.lane === tgt ? o.s : mapS(o.lane, tgt, o.s)) - ts;
        if (ds > -(10 + Math.max(0, o.v - a.v) * 2.2) && ds < (forced ? 10 : 22)) { ok = false; break; }
      }
      const P = this.player;
      if (ok && P && P.lane === tgt && Math.abs(P.laneS - ts) < 25) ok = false;
      if (!ok) continue;
      a.lc = { target: tgt, dir, t: 0 };
      a.blinker = dir;
      return;
    }
  }

  /** Boxes for collision with the player. */
  obbsNear(x: number, z: number, r = 25): (OBB & { tag: string; agent: Agent })[] {
    const out: (OBB & { tag: string; agent: Agent })[] = [];
    for (const a of this.agents) {
      if (a.ghost || Math.abs(a.x - x) > r || Math.abs(a.z - z) > r) continue;
      out.push({ x: a.x, z: a.z, h: a.h, hl: a.len / 2, hw: a.wid / 2, tag: a.role === 'parked' ? 'parked car' : a.tag, agent: a });
    }
    return out;
  }

  // ---------------------------------------------------------------- render
  render(alpha: number, camX: number, camZ: number, t: number) {
    const counts = new Map<VehicleType, number>();
    let li = 0;
    const blink = Math.floor(t * 2.5) % 2 === 0;
    const strobe = Math.floor(t * 6) % 2;
    // moving vehicles first (always drawn), then parked cars near the camera with what capacity is left
    for (let pass = 0; pass < 2; pass++) for (const a of this.agents) {
      if ((a.role === 'parked') !== (pass === 1)) continue;
      const x = a.px + (a.x - a.px) * alpha, z = a.pz + (a.z - a.pz) * alpha, y = a.py + (a.y - a.py) * alpha;
      const r = pass === 0 ? 650 : 300;
      if (a.ghost || Math.abs(x - camX) > r || Math.abs(z - camZ) > r) continue;
      const dh = wrapAngle(a.h - a.ph);
      const h = a.ph + dh * alpha;
      const pm = this.paint.get(a.type)!, tm = this.trim.get(a.type)!;
      const i = counts.get(a.type) ?? 0;
      if (i >= pm.instanceMatrix.count) continue;
      counts.set(a.type, i + 1);
      this.pos.set(x, y, z);
      this.q.setFromAxisAngle(this.yAxis, -h);
      this.m4.compose(this.pos, this.q, this.sc);
      pm.setMatrixAt(i, this.m4); tm.setMatrixAt(i, this.m4);
      pm.setColorAt(i, this.col.setHex(a.color));
      // lamps (only for nearby cars)
      if (Math.abs(x - camX) < 220 && Math.abs(z - camZ) < 220 && li < 3990) {
        const kit = this.kits.get(a.type)!;
        const tailOn = a.brake ? 0xff1a1a : this.night ? 0x8a1010 : 0x4a1010;
        for (let k = 0; k < kit.tail.length; k++) {
          const side = k === 0 ? -1 : 1;
          const blinking = a.blinker === side && blink;
          li = this.lamp(li, kit.tail[k], 0.08, 0.16, 0.34, blinking ? 0xffa000 : tailOn);
        }
        for (let k = 0; k < kit.head.length; k++) {
          const side = k === 0 ? -1 : 1;
          const blinking = a.blinker === side && blink;
          li = this.lamp(li, kit.head[k], 0.08, 0.14, 0.38, blinking ? 0xffa000 : this.night ? 0xfffbe0 : 0x8a8a80);
        }
        if (a.flashing || a.siren) {
          kit.bar.forEach((p, k) => {
            const c = a.role === 'police' ? (k % 2 === strobe ? 0xff2020 : 0x2050ff) : a.role === 'bus' ? ((k % 2) === (blink ? 1 : 0) ? 0xff1a1a : 0x330808) : a.role === 'tow' ? (k % 2 === strobe ? 0xffa000 : 0x553300) : (k % 2 === strobe ? 0xff2020 : 0xffffff);
            li = this.lamp(li, p, 0.22, 0.14, 0.3, c);
          });
        }
      }
    }
    for (const t2 of TYPES) {
      const n = counts.get(t2) ?? 0;
      const pm = this.paint.get(t2)!, tm = this.trim.get(t2)!;
      pm.count = n; tm.count = n;
      pm.instanceMatrix.needsUpdate = true; tm.instanceMatrix.needsUpdate = true;
      if (pm.instanceColor) pm.instanceColor.needsUpdate = true;
    }
    this.lamps.count = li;
    this.lamps.instanceMatrix.needsUpdate = true;
    if (this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true;
  }
  private lm = new THREE.Matrix4(); private lp = new THREE.Vector3(); private ls = new THREE.Vector3(); private lq = new THREE.Quaternion();
  private lamp(i: number, p: [number, number, number], sx: number, sy: number, sz: number, color: number): number {
    this.lp.set(p[0], p[1], p[2]);
    this.ls.set(sx, sy, sz);
    this.lm.compose(this.lp, this.lq, this.ls);
    this.lm.premultiply(this.m4);
    this.lamps.setMatrixAt(i, this.lm);
    this.lamps.setColorAt(i, this.col.setHex(color));
    return i + 1;
  }
}

function smooth01(t: number) { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); }

/** Map a distance along lane a to the corresponding distance along a parallel lane b of the same road. */
export function mapS(a: Lane, b: Lane, s: number): number {
  if (a === b) return s;
  if (a.road && a.road === b.road && a.pts.length === b.pts.length && a.dir === b.dir) {
    const n = a.cum.length;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a.cum[m] <= s) lo = m; else hi = m; }
    const t = (s - a.cum[lo]) / (a.cum[hi] - a.cum[lo] || 1);
    return b.cum[lo] + t * (b.cum[hi] - b.cum[lo]);
  }
  const p = polyAt(a.pts, a.cum, s);
  // fallback: project
  let best = 0, bd = Infinity;
  for (let i = 0; i < b.pts.length; i++) { const d = Math.hypot(b.pts[i].x - p.x, b.pts[i].z - p.z); if (d < bd) { bd = d; best = b.cum[i]; } }
  return best;
}

export { angleOf };
