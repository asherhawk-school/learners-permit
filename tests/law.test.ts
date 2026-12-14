import { describe, it, expect, beforeAll } from 'vitest';
import { Rig, Path, drive, ticks, world } from './rig';
import type { Lane, World } from '../src/world/world';
import { V, polyAt, fromMph, toMph } from '../src/util/math';
import { CarBody } from '../src/vehicle/carPhysics';

let w: World;
beforeAll(() => { w = world(); });

/** No school or work zone (which change the speed limit) along the lane. */
const noZones = (l: Lane) => l.pts.every((p, i) => i % 3 !== 0 || w.zonesAt(V(p.x, p.z)).every((z) => !z.speed));
const roadLane = (pred: (l: Lane) => boolean) => {
  const l = w.lanes.find((x) => x.drivable && x.kind === 'drive' && x.road && !x.road.def.freeway && !x.road.def.ramp && pred(x));
  if (!l) throw new Error('no lane for scenario');
  return l;
};
const conn = (l: Lane, move: string) => l.next.find((c) => c.kind === 'connector' && c.move === move) ?? null;
/** Lane ending at a junction with the given approach control that also offers the move. */
const approach = (control: string, move: string, minLen = 90, extra: (l: Lane) => boolean = () => true) =>
  roadLane((l) => {
    const c = conn(l, move);
    const out = c?.next[0];
    return l.len > minLen && l.endLeg?.control === control && !!out && out.len > 40 && !out.stops.length && !out.road?.def.ramp && !out.road?.def.freeway
      && noZones(l) && noZones(out) && !l.stops.length && extra(l);
  });
/** Path distance of the limit line for a lane that starts the path at `from`. */
const lineAt = (l: Lane, from: number) => l.stopS - from;

describe('speed', () => {
  const lane = () => roadLane((l) => l.speed === 25 && l.len > 260 && l.district === 'residential' && noZones(l));
  it('24 mph in a 25 zone is legal', () => {
    const r = new Rig(); const l = lane();
    r.place(l, 10, 24);
    drive(r, new Path([l], 10), () => 24, { until: 220 });
    expect(r.ids()).toEqual([]);
  });
  it('36 mph in a 25 zone is speeding (CVC 22350)', () => {
    const r = new Rig(); const l = lane();
    r.place(l, 10, 36);
    drive(r, new Path([l], 10), () => 36, { until: 240 });
    expect(r.ids()).toContain('speeding');
  });
  it('over 100 mph is its own 2-point violation', () => {
    const r = new Rig();
    const l = w.lanes.filter((x) => x.drivable && x.road?.def.freeway && x.kind !== 'connector').sort((a, b) => b.len - a.len)[0];
    r.place(l, 10, 104);
    drive(r, new Path([l], 10), () => 104, { until: Math.min(300, l.len - 20) });
    expect(r.ids()).toContain('speed100');
  });
});

describe('equipment', () => {
  const lane = () => roadLane((l) => l.len > 200 && noZones(l));
  it('driving unbelted is a seatbelt violation (CVC 27315)', () => {
    const r = new Rig(); const l = lane();
    r.place(l, 10, 15); r.player.belt = false;
    drive(r, new Path([l], 10), () => 15, { until: 120 });
    expect(r.ids()).toContain('seatbelt');
  });
  it('belted is fine', () => {
    const r = new Rig(); const l = lane();
    r.place(l, 10, 15);
    drive(r, new Path([l], 10), () => 15, { until: 120 });
    expect(r.ids()).toEqual([]);
  });
  it('no headlights at night (CVC 24400)', () => {
    const r = new Rig(); const l = lane();
    r.place(l, 10, 15); r.law.env.night = true;
    drive(r, new Path([l], 10), () => 15, { until: 150 });
    expect(r.ids()).toContain('headlights');
  });
  it('headlights on at night is fine', () => {
    const r = new Rig(); const l = lane();
    r.place(l, 10, 15); r.law.env.night = true; r.player.headlights = true;
    drive(r, new Path([l], 10), () => 15, { until: 150 });
    expect(r.ids()).toEqual([]);
  });
});

describe('stop signs (CVC 22450)', () => {
  it('a full stop at the line passes', () => {
    const r = new Rig();
    const l = approach('stop', 'S');
    const c = conn(l, 'S')!, out = c.next[0];
    const from = l.stopS - 70;
    r.place(l, from, 20);
    const path = new Path([l, c, out], from);
    drive(r, path, () => 20, { stopAt: lineAt(l, from), until: path.len - 15 });
    expect(r.ids()).toEqual([]);
  });
  it('rolling through at 5 mph is a rolling stop', () => {
    const r = new Rig();
    const l = approach('stop', 'S');
    const c = conn(l, 'S')!, out = c.next[0];
    const from = l.stopS - 70;
    r.place(l, from, 20);
    const line = lineAt(l, from);
    const path = new Path([l, c, out], from);
    drive(r, path, (s) => (s > line - 30 && s < line + 5 ? 5 : 20), { until: path.len - 15 });
    expect(r.ids()).toContain('rolling_stop');
  });
});

describe('traffic signals (CVC 21453)', () => {
  const sigLane = () => approach('signal', 'S', 90, (l) => !l.endJ!.def.flash);
  it('entering on red is a red-light violation', () => {
    const r = new Rig();
    const l = sigLane();
    const c = conn(l, 'S')!, out = c.next[0];
    const from = l.stopS - 45;
    r.place(l, from, 0);
    // wait (stopped) until our light just turned red
    let prev = r.signals.laneSignal(l);
    for (let i = 0; i < 60 * 200; i++) { ticks(r, 1 / 60); const s = r.signals.laneSignal(l); if (s === 'R' && prev !== 'R') break; prev = s; }
    const path = new Path([l, c, out], from);
    drive(r, path, () => 22, { until: path.len - 10 });
    expect(r.ids()).toContain('red_light');
  });
  it('waiting for green, then going, is legal', () => {
    const r = new Rig();
    const l = sigLane();
    const c = conn(l, 'S')!, out = c.next[0];
    const from = l.stopS - 45;
    r.place(l, from, 15);
    const path = new Path([l, c, out], from);
    drive(r, path, () => 22, { stopAt: lineAt(l, from), hold: () => r.signals.laneSignal(l) !== 'G', until: path.len - 10, maxT: 200 });
    expect(r.ids()).toEqual([]);
  });
});

describe('turn signals (CVC 22107/22108)', () => {
  const turnLane = () => approach('stop', 'R', 110);
  it('signaling 100+ ft before a right turn is legal', () => {
    const r = new Rig();
    const l = turnLane(); const c = conn(l, 'R')!, out = c.next[0];
    const from = l.stopS - 80;
    r.place(l, from, 20);
    r.player.setBlinker(1, r.t);
    const path = new Path([l, c, out], from);
    drive(r, path, () => 15, { stopAt: lineAt(l, from), until: path.len - 10 });
    expect(r.ids()).toEqual([]);
  });
  it('turning without a signal is a violation', () => {
    const r = new Rig();
    const l = turnLane(); const c = conn(l, 'R')!, out = c.next[0];
    const from = l.stopS - 80;
    r.place(l, from, 20);
    const path = new Path([l, c, out], from);
    drive(r, path, () => 15, { stopAt: lineAt(l, from), until: path.len - 10 });
    expect(r.ids()).toContain('no_signal_turn');
  });
});

describe('lanes', () => {
  it('driving against traffic is wrong-way driving (CVC 22650/21650)', () => {
    const r = new Rig();
    const l = roadLane((x) => x.len > 200 && x.dir === 1 && !!x.road!.lanes.find((o) => o.drivable && o.kind === 'drive' && o.dir === -1) && noZones(x));
    const opp = l.road!.lanes.find((o) => o.drivable && o.kind === 'drive' && o.dir === -1)!;
    // drive the opposite lane backwards (i.e. in our lane's direction but on the wrong side)
    const pts = [...opp.pts].reverse();
    const back = { pts };
    const p0 = pts[0], p1 = pts[1];
    r.player.spawn(p0.x, p0.z, Math.atan2(p1.z - p0.z, p1.x - p0.x));
    r.player.car.gear = 'D'; r.player.belt = true; r.player.car.u = fromMph(15);
    r.law.reset(); r.log.length = 0;
    const path = new Path([back], 0);
    drive(r, path, () => 15, { until: Math.min(150, path.len - 30) });
    expect(r.ids()).toContain('wrong_way');
  });
});

describe('car physics', () => {
  it('stops from 60 mph in a realistic distance (about 120-140 ft)', () => {
    const c = new CarBody();
    c.setPose(0, 0, 0, 0); c.gear = 'D'; c.u = fromMph(60);
    let d = 0;
    for (let i = 0; i < 60 * 20 && c.u > 0.05; i++) { const x0 = c.x; c.step(1 / 120, { throttle: 0, brake: 1, steer: 0, handbrake: false }, 0, 0); c.step(1 / 120, { throttle: 0, brake: 1, steer: 0, handbrake: false }, 0, 0); d += c.x - x0; }
    const ft = d * 3.281;
    expect(ft).toBeGreaterThan(100);
    expect(ft).toBeLessThan(165);
  });
  it('reaches 60 mph in a plausible time (6-14 s)', () => {
    const c = new CarBody();
    c.setPose(0, 0, 0, 0); c.gear = 'D';
    let t = 0;
    while (toMph(c.u) < 60 && t < 30) { c.step(1 / 120, { throttle: 1, brake: 0, steer: 0, handbrake: false }, 0, 0); t += 1 / 120; }
    expect(t).toBeGreaterThan(6);
    expect(t).toBeLessThan(14);
  });
});

void polyAt;

describe('turning on red (CVC 21453(b))', () => {
  const run = (ntor: boolean) => {
    const r = new Rig();
    const l = approach('signal', 'R', 90, (x) => !x.endJ!.def.flash && !!x.endLeg!.ntor === ntor);
    const c = conn(l, 'R')!, out = c.next[0];
    const from = l.stopS - 40;
    r.place(l, from, 0);
    let prev = r.signals.laneSignal(l);
    for (let i = 0; i < 60 * 200; i++) { ticks(r, 1 / 60); const s = r.signals.laneSignal(l); if (s === 'R' && prev !== 'R') break; prev = s; }
    r.player.setBlinker(1, r.t);
    const path = new Path([l, c, out], from);
    drive(r, path, () => 15, { stopAt: lineAt(l, from), until: path.len - 10 });
    return r;
  };
  it('right on red after a full stop is legal', () => {
    expect(run(false).ids()).toEqual([]);
  });
  it('right on red at a NO TURN ON RED sign is a violation', () => {
    expect(run(true).ids()).toContain('ntor');
  });
});
