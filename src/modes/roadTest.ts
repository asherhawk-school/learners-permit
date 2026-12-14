import { type V2, V, rng, dist } from '../util/math';
import { type World, type Lane, type Junction, type Leg, classify } from '../world/world';
import type { Player } from '../vehicle/player';
import type { Violation } from '../law/lawEngine';
import type { Police } from '../police/police';

export interface Step { J: Junction; from: Leg; to: Leg; move: 'L' | 'R' | 'S' | 'U'; text: string; ring?: boolean; }

export type TestPhase = 'precheck' | 'driving' | 'park' | 'passed' | 'failed';

const ORD = ['first', 'second', 'third', 'fourth', 'fifth'];

/** DMV-style behind-the-wheel test: examiner directions, minor-error count, critical errors. */
export class RoadTest {
  phase: TestPhase = 'precheck';
  steps: Step[] = [];
  idx = 0;
  minors: Violation[] = [];
  critical: Violation | null = null;
  maxMinor = 15;
  instruction = '';
  preIdx = 0;
  R = rng(Date.now() % 100000);
  maneuvers = 0;
  targetManeuvers = 10;
  onSay: (text: string) => void = () => {};
  onEnd: (passed: boolean) => void = () => {};
  startT = 0;
  stoppedT = 0;
  pre = [
    { text: 'Before we start: fasten your seatbelt. (Press B)', done: (p: Player) => p.belt },
    { text: 'Show me your left turn signal. (Q)', done: (p: Player) => p.blinker === -1 },
    { text: 'Now your right turn signal. (E)', done: (p: Player) => p.blinker === 1 },
    { text: 'Turn on your headlights. (H)', done: (p: Player) => p.headlights },
    { text: 'Good. Turn the signal off, shift into Drive (X) and drive out of the lot onto DMV Drive.', done: (p: Player) => p.car.gear === 'D' && p.blinker === 0 },
  ];

  constructor(private w: World, private player: Player, private police: Police | null) {}

  start(startLane: Lane | null) {
    this.phase = 'precheck'; this.preIdx = 0; this.idx = 0; this.minors = []; this.critical = null; this.maneuvers = 0;
    this.steps = startLane ? this.plan(startLane, 26) : [];
    this.say(this.pre[0].text);
    void this.police;
  }

  private say(t: string) { if (t !== this.instruction) { this.instruction = t; this.onSay(t); } }

  /** Random walk on the junction graph from a lane, producing examiner steps. */
  plan(lane: Lane, maxSteps: number): Step[] {
    const steps: Step[] = [];
    let cur: Lane | null = lane;
    const visited = new Map<number, number>();
    let turns = 0;
    for (let k = 0; k < maxSteps && cur; k++) {
      // follow free-end links to the next junction
      let guard = 0;
      while (cur && !cur.endJ && cur.next.length && guard++ < 12) cur = cur.next[0];
      if (!cur || !cur.endJ || !cur.endLeg) break;
      const J = cur.endJ, from = cur.endLeg;
      const opts: { to: Leg; move: 'L' | 'R' | 'S' | 'U'; w: number }[] = [];
      for (const to of J.legs) {
        if (!to.outgoing.length) continue;
        const mv = to === from ? (J.legs.length === 1 ? 'U' : null) : classify(J, from, to);
        if (!mv || mv === 'U') continue;
        const r = to.road;
        if (r.def.freeway || r.def.ramp || r.district === 'lot' || r.district === 'mountain' || r.district === 'rural') continue;
        if (r.name === 'Alley') continue;
        // must be reachable from some incoming lane of this leg
        if (!from.incoming.some((l) => l.next.some((c) => c.toLeg === to))) continue;
        const farJ = to.end === 'a' ? r.jb : r.ja;
        const seen = farJ ? visited.get(farJ.id) ?? 0 : 0;
        let wv = mv === 'S' ? 1.1 : 1.3;
        if (J.legs.length <= 2) wv = 1;
        wv /= 1 + seen * 3;
        const p = to.road.pts[to.road.pts.length >> 1];
        if (dist(p, V(-260, 1000)) > 1100) wv *= 0.15; // stay near the DMV
        opts.push({ to, move: mv as 'L' | 'R' | 'S', w: wv });
      }
      if (!opts.length) break;
      let tot = opts.reduce((a, o) => a + o.w, 0), r = this.R() * tot;
      let pick = opts[0];
      for (const o of opts) { r -= o.w; if (r <= 0) { pick = o; break; } }
      visited.set(J.id, (visited.get(J.id) ?? 0) + 1);
      steps.push({ J, from, to: pick.to, move: pick.move, text: '', ring: J.roundabout });
      if (pick.move !== 'S' && J.legs.length >= 3) turns++;
      cur = pick.to.outgoing[pick.to.outgoing.length - 1] ?? null;
      if (turns >= this.targetManeuvers + 2) break;
    }
    // compose instruction texts
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      const name = s.to.road.name;
      const where = s.J.control === 'signal' ? (s.J.def.flash ? 'At the flashing red light' : 'At the traffic light') : s.from.control === 'stop' ? 'At the stop sign' : 'At the next intersection';
      if (s.J.roundabout) {
        // count exits until we leave the ring
        if (s.from.ringRole === 'approach') {
          let n = 0, j = i;
          while (j + 1 < steps.length && steps[j + 1].J.roundabout && steps[j + 1].move === 'S') { n++; j++; }
          const exitName = steps[Math.min(j + 1, steps.length - 1)].to.road.name;
          s.text = `At the roundabout, yield, then take the ${ORD[Math.min(n, 4)]} exit${exitName ? ` onto ${exitName}` : ''}.`;
        } else s.text = s.move === 'S' ? 'Stay in the roundabout.' : `Take this exit${name ? ` onto ${name}` : ''}.`;
      } else if (s.J.legs.length <= 2) s.text = 'Follow the road.';
      else if (s.move === 'S') s.text = `${where}, continue straight${s.J.control === 'stop' || s.from.control === 'stop' ? ' after stopping' : ''}.`;
      else s.text = `${where}, turn ${s.move === 'L' ? 'left' : 'right'}${name ? ` onto ${name}` : ''}.`;
    }
    return steps;
  }

  /** Called by the law engine when the player leaves a junction. */
  passage(J: Junction, to: Leg) {
    if (this.phase !== 'driving') return;
    const s = this.steps[this.idx];
    if (!s) return;
    if (s.J === J) {
      if (s.to === to) {
        if (s.move !== 'S' && J.legs.length >= 3) this.maneuvers++;
        this.idx++;
      } else {
        this.minors.push({ rule: { id: 'm_wrong_route', title: 'Did not follow the instruction', code: 'DMV test', points: 0, testOnly: true, category: 'Turns', law: '', how: '' }, detail: s.text, t: 0, x: 0, z: 0 });
        this.onSay('That\'s alright, we\'ll take a different way.');
        this.replanFrom(to);
      }
    } else if (J.legs.length >= 3) {
      // drove through a junction the plan did not expect: re-plan quietly
      this.replanFrom(to);
    }
    if (this.maneuvers >= this.targetManeuvers || this.idx >= this.steps.length) {
      this.phase = 'park';
      this.say('Very good. When it is safe, signal, pull over to the right curb, stop and put the car in Park.');
    }
  }

  private replanFrom(to: Leg) {
    const lane = to.outgoing[to.outgoing.length - 1];
    this.steps = lane ? this.plan(lane, 26) : [];
    this.idx = 0;
  }

  /** Report a law violation: critical errors fail the test, minors are counted. */
  violation(v: Violation) {
    if (this.phase === 'passed' || this.phase === 'failed') return;
    if (v.rule.testOnly) {
      this.minors.push(v);
      if (this.minors.length > this.maxMinor) { this.phase = 'failed'; this.onEnd(false); }
    } else {
      this.critical = v;
      this.phase = 'failed';
      this.onEnd(false);
    }
  }

  update(dt: number, pulledOver: () => boolean) {
    const p = this.player;
    if (this.phase === 'precheck') {
      const st = this.pre[this.preIdx];
      if (st && st.done(p)) {
        this.preIdx++;
        if (this.preIdx >= this.pre.length) { this.phase = 'driving'; this.idx = 0; }
        else this.say(this.pre[this.preIdx].text);
      }
      if (this.phase !== 'driving') return;
    }
    if (this.phase === 'driving' && p.loc.kind === 'lot' && this.idx === 0) {
      this.say('Pull out of the parking lot onto DMV Drive and follow the road.');
    } else if (this.phase === 'driving') {
      // next instruction that is a real decision (skip bends)
      let i = this.idx;
      while (i < this.steps.length && this.steps[i].J.legs.length <= 2) i++;
      const s = this.steps[i];
      if (s) this.say(s.text);
      else { this.phase = 'park'; this.say('Very good. When it is safe, signal, pull over to the right curb, stop and put the car in Park.'); }
    } else if (this.phase === 'park') {
      if (p.car.gear === 'P' && pulledOver()) {
        this.stoppedT += dt;
        if (this.stoppedT > 0.5) {
          this.phase = this.minors.length <= this.maxMinor ? 'passed' : 'failed';
          this.onEnd(this.phase === 'passed');
        }
      } else this.stoppedT = 0;
    }
  }

  /** Points along the planned route for the minimap. */
  routeLine(): V2[] {
    const out: V2[] = [];
    for (let i = this.idx; i < this.steps.length; i++) {
      const s = this.steps[i];
      out.push(s.J.p);
      const r = s.to.road;
      const m = r.pts[r.pts.length >> 1];
      out.push(m);
    }
    return out;
  }
}
