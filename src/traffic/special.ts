import * as THREE from 'three';
import { V, polyAt, rng, fromMph, wrapAngle, angleOf } from '../util/math';
import type { World, Lane } from '../world/world';
import type { Traffic, Agent } from './traffic';
import type { WorldVisuals } from '../render/worldMesh';
import type { Player } from '../vehicle/player';
import { mapS } from './traffic';

/** Trains + crossing gates, school buses, ambulances, and a stopped tow truck (move-over law). */
export class SpecialEvents {
  R = rng(4242);
  t = 0;
  // ---- train
  trainX = -99999; trainDir: 1 | -1 = 1; trainV = 22; trainLen = 130; trainTimer = 25;
  crossings: number[] = [];
  trainGroup = new THREE.Group();
  private cars: THREE.Mesh[] = [];
  gateAngle = new Map<number, number>();
  // ---- bus / ambulance / tow
  bus: Agent | null = null; busTimer = 30; busStopT = 0; busState: 'drive' | 'stopped' | 'leaving' = 'drive'; busDriveFor = 0;
  ambulance: Agent | null = null; ambTimer = 200;
  tow: Agent | null = null; towCooldown = 0;
  enabled = { train: true, bus: true, ambulance: true, tow: true };
  horn: (() => void) | null = null;
  railZ = -900;

  constructor(private w: World, private traffic: Traffic, private vis: WorldVisuals, scene: THREE.Scene) {
    if (w.railroad) this.railZ = w.railroad[0].z;
    const xs = new Set<number>();
    for (const g of vis.gates) xs.add(Math.round(g.x));
    this.crossings = [...xs];
    const loco = new THREE.MeshLambertMaterial({ color: 0x1f3a5f });
    const car = new THREE.MeshLambertMaterial({ color: 0x8a5a3c });
    for (let i = 0; i < 7; i++) {
      const L = i === 0 ? 20 : 17;
      const m = new THREE.Mesh(new THREE.BoxGeometry(L, i === 0 ? 4.4 : 3.8, 3.1), i === 0 ? loco : car);
      m.castShadow = true;
      this.cars.push(m);
      this.trainGroup.add(m);
    }
    this.trainGroup.visible = false;
    scene.add(this.trainGroup);
  }

  /** Is the crossing at x active (lights flashing / gates coming down)? */
  railActiveAt(x: number): boolean {
    if (!this.trainGroup.visible) return false;
    const front = this.trainX, back = this.trainX - this.trainDir * this.trainLen;
    const lo = Math.min(front, back), hi = Math.max(front, back);
    if (x >= lo - 6 && x <= hi + 6) return true;
    const ahead = (x - front) * this.trainDir;
    return ahead > 0 && ahead / this.trainV < 24;
  }

  update(dt: number, player: Player) {
    this.t += dt;
    const c = player.car;
    // ---------------- train
    if (this.enabled.train) {
      if (!this.trainGroup.visible) {
        this.trainTimer -= dt;
        if (this.trainTimer <= 0) {
          this.trainDir = this.R() < 0.5 ? 1 : -1;
          this.trainX = -this.trainDir * 1900;
          this.trainV = fromMph(45 + this.R() * 15);
          this.trainGroup.visible = true;
        }
      } else {
        this.trainX += this.trainDir * this.trainV * dt;
        if ((this.trainX - this.trainDir * this.trainLen) * this.trainDir > 1950) { this.trainGroup.visible = false; this.trainTimer = 90 + this.R() * 90; }
        let off = 0;
        this.cars.forEach((m, i) => {
          const L = i === 0 ? 20 : 17;
          const cx = this.trainX - this.trainDir * (off + L / 2);
          m.position.set(cx, (i === 0 ? 2.2 : 1.9) + 0.35, this.railZ);
          off += L + 1;
        });
        // horn when approaching a crossing near the player
        for (const x of this.crossings) {
          const ahead = (x - this.trainX) * this.trainDir;
          if (ahead > 0 && ahead < this.trainV * 5 && Math.abs(c.x - x) < 300 && Math.abs(c.z - this.railZ) < 300 && Math.floor(this.t * 0.5) % 3 === 0) this.horn?.();
        }
      }
    }
    // gates animate
    for (const [i, g] of this.vis.gates.entries()) {
      const down = this.railActiveAt(g.x);
      const cur = this.gateAngle.get(i) ?? -Math.PI / 2 * 0.95;
      const target = down ? 0 : -Math.PI / 2 * 0.95;
      const nv = cur + Math.max(-dt * 0.6, Math.min(dt * 0.6, target - cur));
      this.gateAngle.set(i, nv);
      g.pivot.rotation.z = nv;
    }
    // ---------------- school bus
    const vs: Traffic['virtualStops'] = [];
    if (this.enabled.bus) this.updateBus(dt, player, vs);
    if (this.enabled.ambulance) this.updateAmbulance(dt, player);
    if (this.enabled.tow) this.updateTow(dt, player);
    this.traffic.virtualStops = vs;
  }

  /** Gate arm closed (mostly down)? */
  gatesDownNear(x: number): boolean {
    for (const [i, g] of this.vis.gates.entries()) if (Math.abs(g.x - x) < 25 && (this.gateAngle.get(i) ?? -1) > -0.5) return true;
    return false;
  }

  private spawnAhead(player: Player, dist: number, sameDir: boolean): { lane: Lane; s: number } | null {
    const L = player.loc?.lane;
    if (!L || !L.road) return null;
    const road = L.road;
    const cands = road.lanes.filter((l) => l.drivable && l.kind === 'drive' && (sameDir ? l.dir === L.dir : l.dir !== L.dir));
    if (!cands.length) return null;
    const ln = sameDir ? cands[cands.length - 1] : cands[0];
    const s0 = mapS(L, ln, player.loc.laneS);
    const s = sameDir ? s0 + dist : s0 - dist;
    if (s < 10 || s > ln.len - 40) return null;
    return { lane: ln, s };
  }

  private updateBus(dt: number, player: Player, vs: Traffic['virtualStops']) {
    const c = player.car;
    if (!this.bus) {
      this.busTimer -= dt;
      const L = player.loc?.lane;
      if (this.busTimer <= 0 && L && L.road && (L.district === 'residential') && L.speed <= 30 && c.speed > 3) {
        const twoWay = L.road.items.some((it) => it.dir === 1) && L.road.items.some((it) => it.dir === -1);
        if (!twoWay) { this.busTimer = 5; return; }
        const opposite = this.R() < 0.45;
        const sp = this.spawnAhead(player, opposite ? 140 : 110, !opposite);
        if (!sp) { this.busTimer = 4; return; }
        this.bus = this.traffic.spawn('bus', sp.lane, sp.s, 'bus', fromMph(15));
        this.bus.desired = 0.85;
        this.busState = 'drive'; this.busDriveFor = opposite ? 55 : 35 + this.R() * 20; this.busStopT = 0;
      }
      return;
    }
    const b = this.bus;
    if (!this.traffic.agents.includes(b)) { this.bus = null; this.busTimer = 120; return; }
    if (this.busState === 'drive') {
      this.busDriveFor -= b.v * dt;
      if (this.busDriveFor <= 0 && b.lane.kind !== 'connector' && b.lane.len - b.s > 30) { this.busState = 'stopped'; b.hold = true; b.pullRight = true; }
    } else if (this.busState === 'stopped') {
      if (b.v < 0.2) { this.busStopT += dt; b.flashing = true; }
      if (this.busStopT > 16) { this.busState = 'leaving'; b.hold = false; b.pullRight = false; b.flashing = false; }
      if (b.flashing) {
        const divided = !!b.lane.road?.items.some((it) => it.kind === 'median' || it.kind === 'twltl');
        const multi = (b.lane.road?.items.filter((it) => it.kind === 'drive' && it.dir === b.lane.dir).length ?? 1) >= 2;
        vs.push({ x: b.x, z: b.z, applies: (a) => a !== b && (Math.abs(wrapAngle(a.h - b.h)) < 1 || (!divided && !multi)) });
      }
    } else {
      if (Math.hypot(b.x - c.x, b.z - c.z) > 400) { b.dead = true; this.bus = null; this.busTimer = 150; }
    }
  }

  /** Info for the law engine. */
  busFlashing(): Agent | null { return this.bus && this.bus.flashing ? this.bus : null; }

  private updateAmbulance(dt: number, player: Player) {
    const c = player.car;
    if (!this.ambulance) {
      this.ambTimer -= dt;
      const L = player.loc?.lane;
      if (this.ambTimer <= 0 && L && L.road && L.kind === 'drive' && c.speed > 7 && !L.road.def.freeway && L.len > 200) {
        const s = player.loc.laneS - 160;
        if (s < 5) { this.ambTimer = 6; return; }
        const a = this.traffic.spawn('ambulance', L, s, 'ambulance', fromMph(L.speed + 12));
        a.siren = true; a.flashing = true; a.desired = 1.2;
        this.ambulance = a;
      }
      return;
    }
    const a = this.ambulance;
    if (!this.traffic.agents.includes(a)) { this.ambulance = null; this.ambTimer = 240 + this.R() * 120; return; }
    // vehicles ahead of the ambulance pull to the right and stop
    const fx = Math.cos(a.h), fz = Math.sin(a.h);
    for (const o of this.traffic.agents) {
      if (o === a || o.role === 'parked' || o.manual || o.role === 'bus') continue;
      const dx = o.x - a.x, dz = o.z - a.z;
      const f = dx * fx + dz * fz;
      const same = Math.abs(wrapAngle(o.h - a.h)) < 0.8;
      const near = f > 0 && f < 90 && Math.abs(-dx * fz + dz * fx) < 10;
      const opposite = !same && f > 0 && f < 70 && Math.abs(-dx * fz + dz * fx) < 12;
      o.pullRight = near && same || opposite;
      o.hold = o.pullRight;
    }
    // the ambulance squeezes left past vehicles that pulled over (incl. the player)
    const pdx = c.x - a.x, pdz = c.z - a.z;
    const pf = pdx * fx + pdz * fz;
    a.lat = pf > -5 && pf < 25 ? -1.4 : a.lat * 0.98;
    if (Math.hypot(pdx, pdz) > 450 && pf < 0) { a.dead = true; this.clearYield(); this.ambulance = null; this.ambTimer = 260 + this.R() * 120; }
  }
  private clearYield() { for (const o of this.traffic.agents) { if (o.pullRight && o.role !== 'bus') { o.pullRight = false; o.hold = false; } } }

  /** Ambulance behind the player (distance in metres, or null). */
  ambulanceBehind(player: Player): number | null {
    const a = this.ambulance;
    if (!a) return null;
    const c = player.car;
    const dx = c.x - a.x, dz = c.z - a.z;
    const f = dx * Math.cos(a.h) + dz * Math.sin(a.h);
    if (f < 0 || Math.abs(wrapAngle(c.h - a.h)) > 1.2) return null;
    return f;
  }

  private updateTow(dt: number, player: Player) {
    const c = player.car;
    this.towCooldown -= dt;
    const L = player.loc?.lane;
    if (!this.tow && this.towCooldown <= 0 && L && L.road?.def.freeway && c.speed > 15) {
      const road = L.road;
      const sh = road.lanes.filter((l) => l.kind === 'shoulder' && l.dir === L.dir);
      const shoulder = sh.sort((p, q) => (q.item - p.item) * L.dir)[0];
      if (shoulder) {
        const s = mapS(L, shoulder, player.loc.laneS) + 450;
        if (s > 20 && s < shoulder.len - 20) {
          const t = this.traffic.spawn('tow', shoulder, s, 'tow', 0);
          t.manual = true; t.flashing = true;
          const p = polyAt(shoulder.pts, shoulder.cum, s);
          t.x = t.px = p.x; t.z = t.pz = p.z; t.h = t.ph = Math.atan2(p.dz, p.dx);
          this.tow = t;
        }
      }
      this.towCooldown = 30;
    }
    if (this.tow) {
      const t = this.tow;
      const d = Math.hypot(t.x - c.x, t.z - c.z);
      const behind = ((t.x - c.x) * Math.cos(c.h) + (t.z - c.z) * Math.sin(c.h)) < -60;
      if (d > 600 || (behind && d > 200)) { t.dead = true; this.tow = null; this.towCooldown = 200; }
    }
  }

  towInfo(): Agent | null { return this.tow; }
}

export { V, angleOf };
