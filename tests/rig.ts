import * as THREE from 'three';
import { buildMap } from '../src/world/mapData';
import { compileWorld, type World, type Lane } from '../src/world/world';
import { populate } from '../src/world/scenery';
import { generateSigns } from '../src/world/signs';
import type { WorldVisuals } from '../src/render/worldMesh';
import { Player } from '../src/vehicle/player';
import { SignalSystem } from '../src/traffic/signals';
import { Traffic } from '../src/traffic/traffic';
import { Pedestrians } from '../src/traffic/peds';
import { SpecialEvents } from '../src/traffic/special';
import { LawEngine, type Violation } from '../src/law/lawEngine';
import { type V2, V, polyAt, wrapAngle, fromMph, clamp } from '../src/util/math';

let cached: World | null = null;
export function world(): World {
  if (cached) return cached;
  const { mb, extras } = buildMap();
  cached = compileWorld(mb, (w) => populate(w, extras));
  generateSigns(cached);
  return cached;
}

const stubVis = () => ({
  lampList: [], arrowList: [], gates: [],
  lamps: { instanceColor: null }, arrowLamps: { instanceColor: null },
}) as unknown as WorldVisuals;

/** A whole driving simulation without rendering: real car physics, signals, law engine. No AI traffic. */
export class Rig {
  w = world();
  player = new Player(this.w);
  signals: SignalSystem;
  traffic: Traffic;
  peds: Pedestrians;
  special: SpecialEvents;
  law: LawEngine;
  t = 0;
  log: Violation[] = [];
  warns: string[] = [];

  constructor() {
    const vis = stubVis();
    this.signals = new SignalSystem(this.w, vis);
    this.traffic = new Traffic(this.w, this.signals);
    this.traffic.density = 0;
    this.traffic.agents = this.traffic.agents.filter(() => false); // no parked cars either
    this.peds = new Pedestrians(this.w, this.signals);
    this.peds.density = 0;
    this.special = new SpecialEvents(this.w, this.traffic, vis, new THREE.Scene());
    this.law = new LawEngine(this.w, this.player, this.signals, this.traffic, this.peds, this.special);
    this.law.onViolation = (v) => this.log.push(v);
    this.law.onWarn = (t) => this.warns.push(t);
    this.law.enabled = true;
  }

  ids() { return this.log.map((v) => v.rule.id); }

  /** Place the car on a lane at distance s, ready to drive (belt on, in D). */
  place(l: Lane, s: number, mph = 0) {
    const p = polyAt(l.pts, l.cum, s);
    const b = polyAt(l.pts, l.cum, Math.min(l.len, s + 1));
    const h = Math.atan2(b.z - p.z, b.x - p.x);
    this.player.spawn(p.x, p.z, h);
    const c = this.player.car;
    c.gear = 'D';
    c.u = fromMph(mph);
    this.player.belt = true;
    this.player.blinker = 0;
    this.law.reset();
    this.log.length = 0;
  }

  /** One 1/60 s game tick, like Game.tick (without AI). */
  tick(ctl: { throttle: number; brake: number; steer: number }) {
    const dt = 1 / 60;
    this.t += dt;
    const p = this.player, c = p.car;
    p.prev = { x: c.x, y: c.y, z: c.z, h: c.h };
    const cc = { ...ctl, handbrake: false };
    p.step(dt / 2, cc, this.t); p.step(dt / 2, cc, this.t);
    this.signals.update(dt);
    this.law.update(dt, this.t);
  }
}

/** A path made of lanes (or of explicit points), followed with pure-pursuit steering and a speed profile. */
export class Path {
  pts: V2[] = []; cum: number[] = [0];
  constructor(parts: (Lane | { pts: V2[] })[], from = 0) {
    let first = true;
    for (const part of parts) {
      let ps = part.pts;
      if (first && 'cum' in part && from > 0) {
        const lane = part as Lane;
        ps = [polyAt(lane.pts, lane.cum, from), ...lane.pts.filter((_, i) => lane.cum[i] > from)];
      }
      first = false;
      for (const p of ps) {
        const last = this.pts[this.pts.length - 1];
        if (last && Math.hypot(p.x - last.x, p.z - last.z) < 0.05) continue;
        if (last) this.cum.push(this.cum[this.cum.length - 1] + Math.hypot(p.x - last.x, p.z - last.z));
        this.pts.push(V(p.x, p.z));
      }
    }
  }
  get len() { return this.cum[this.cum.length - 1]; }
  at(s: number) { return polyAt(this.pts, this.cum, clamp(s, 0, this.len)); }
  /** Distance along the path of the point nearest to (x, z). */
  project(x: number, z: number): number {
    let best = Infinity, bs = 0;
    for (let i = 0; i < this.pts.length - 1; i++) {
      const a = this.pts[i], b = this.pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1;
      const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / L2, 0, 1);
      const px = a.x + dx * t, pz = a.z + dz * t;
      const d = (x - px) ** 2 + (z - pz) ** 2;
      if (d < best) { best = d; bs = this.cum[i] + t * Math.sqrt(L2); }
    }
    return bs;
  }
}

/**
 * Drive along a path. speed(s) gives the target mph at path distance s (of the car centre);
 * stopAt (path distance for the front bumper) makes the driver brake to a full stop there.
 * Returns when the car passes `until` or after maxT seconds.
 */
export function drive(rig: Rig, path: Path, speed: (s: number) => number, opts: { until?: number; maxT?: number; stopAt?: number; hold?: () => boolean; each?: (s: number) => void } = {}) {
  const c = rig.player.car;
  const until = opts.until ?? path.len - 2;
  const maxT = opts.maxT ?? 120;
  let t = 0, stoppedT = 0, released = false;
  for (; t < maxT; t += 1 / 60) {
    const s = path.project(c.x, c.z);
    if (s >= until) break;
    opts.each?.(s);
    // steering: pure pursuit
    const ld = 4 + Math.abs(c.u) * 0.5;
    const tp = path.at(s + ld);
    const alpha = wrapAngle(Math.atan2(tp.z - c.z, tp.x - c.x) - c.h);
    const want = Math.atan2(2 * c.L * Math.sin(alpha), ld);
    const steer = clamp(want / c.steerMax(), -1, 1);
    // speed
    let vt = fromMph(speed(s));
    if (opts.stopAt !== undefined && !released) {
      const dStop = opts.stopAt - (s + c.halfLen);
      vt = Math.min(vt, Math.sqrt(2 * 2.2 * Math.max(0, dStop - 0.3)));
      if (dStop < 0.6) vt = 0;
      stoppedT = Math.abs(c.u) < 0.05 ? stoppedT + 1 / 60 : 0;
      // after a full stop of at least 1.5 s, go when allowed
      if (stoppedT > 1.5 && (opts.hold ? !opts.hold() : true)) released = true;
    }
    const err = vt - c.u;
    const throttle = vt > 0.05 ? clamp(err * 0.6 + 0.08, 0, 1) : 0;
    const brake = vt <= 0.05 ? 1 : clamp(-err * 0.5, 0, 1);
    rig.tick({ throttle, brake, steer });
  }
  if (t >= maxT) throw new Error(`test driver did not reach s=${until.toFixed(0)} (at ${path.project(c.x, c.z).toFixed(0)} of ${path.len.toFixed(0)})`);
  return t;
}

export const ticks = (rig: Rig, seconds: number, ctl = { throttle: 0, brake: 1, steer: 0 }) => { for (let i = 0; i < seconds * 60; i++) rig.tick(ctl); };
