import * as THREE from 'three';
import type { World, Junction, Lane, Leg } from '../world/world';
import type { WorldVisuals } from '../render/worldMesh';

export type Ball = 'G' | 'Y' | 'R' | 'FR';
export type Arrow = 'G' | 'Y' | 'R' | 'FY' | 'none';
export type Ped = 'walk' | 'flash' | 'dont';
export interface LegSignal { ball: Ball; arrow: Arrow; ped: Ped; }

interface Phase { kind: 'left' | 'leftY' | 'main' | 'mainY' | 'allred'; group: number; dur: number; }

interface Ctl {
  J: Junction;
  phases: Phase[];
  cycle: number;
  offset: number;
  arrowLegs: Set<number>;     // legs that have a protected-left arrow head
  groupHasArrow: boolean[];
  flash: boolean;
  state: LegSignal[];
  phase: Phase | null;
  phaseT: number;             // time into current phase
  pedFlash: number[];
}

export function isLeftOnly(l: Lane) { return l.forcedTurn && l.moves.has('L') && !l.moves.has('S'); }

export class SignalSystem {
  t = 0;
  ctl = new Map<number, Ctl>();
  meters = new Map<number, { green: boolean; offset: number }>();
  railActiveAt: (x: number) => boolean = () => false;

  constructor(private w: World, private vis: WorldVisuals | null) {
    let seed = 1;
    for (const J of w.junctions) {
      if (J.control !== 'signal') continue;
      const G = Math.max(...J.legs.map((l) => l.group)) + 1;
      const arrowLegs = new Set<number>();
      const groupHasArrow = new Array(G).fill(false);
      for (const leg of J.legs) if (leg.incoming.some(isLeftOnly)) { arrowLegs.add(leg.idx); groupHasArrow[leg.group] = true; }
      const fast = J.legs.some((l) => l.road.speed >= 40);
      const phases: Phase[] = [];
      for (let g = 0; g < G; g++) {
        const legs = J.legs.filter((l) => l.group === g && l.incoming.length);
        if (!legs.length) continue;
        const spd = Math.max(...legs.map((l) => l.road.speed));
        const yellow = 3.2 + Math.max(0, spd - 25) * 0.045;
        if (groupHasArrow[g]) { phases.push({ kind: 'left', group: g, dur: 7 }); phases.push({ kind: 'leftY', group: g, dur: 3 }); }
        const isMain = legs.some((l) => l.road.speed >= 35);
        phases.push({ kind: 'main', group: g, dur: (fast ? 20 : 15) + (isMain ? 6 : 0) });
        phases.push({ kind: 'mainY', group: g, dur: yellow });
        phases.push({ kind: 'allred', group: g, dur: 1.6 });
      }
      const cycle = phases.reduce((a, p) => a + p.dur, 0);
      seed = (seed * 16807) % 2147483647;
      this.ctl.set(J.id, {
        J, phases, cycle, offset: (seed / 2147483647) * cycle, arrowLegs, groupHasArrow, flash: !!J.def.flash,
        state: J.legs.map(() => ({ ball: 'R', arrow: 'none', ped: 'dont' })), phase: null, phaseT: 0, pedFlash: J.legs.map(() => 0),
      });
    }
    let k = 0;
    for (const road of w.roads) for (const f of road.def.features) if (f.kind === 'meter') this.meters.set(road.id, { green: false, offset: (k++ * 1.7) % 6 });
    this.update(0);
  }

  legSignal(J: Junction, legIdx: number): LegSignal | null {
    return this.ctl.get(J.id)?.state[legIdx] ?? null;
  }

  /** What a driver in this lane must obey at the end of it ('none' if no signal). */
  laneSignal(l: Lane): 'G' | 'Y' | 'R' | 'FR' | 'FY' | 'none' {
    if (!l.endJ || !l.endLeg) return 'none';
    const s = this.legSignal(l.endJ, l.endLeg.idx);
    if (!s) return 'none';
    if (isLeftOnly(l) && s.arrow !== 'none') return s.arrow;
    return s.ball;
  }

  /** Remaining time (s) of the current phase for this junction (for AI yellow decisions). */
  timeLeft(J: Junction): number {
    const c = this.ctl.get(J.id);
    if (!c || !c.phase) return 99;
    return c.phase.dur - c.phaseT;
  }

  pedState(J: Junction, legIdx: number): Ped { return this.ctl.get(J.id)?.state[legIdx]?.ped ?? 'walk'; }

  update(dt: number) {
    this.t += dt;
    for (const c of this.ctl.values()) {
      const J = c.J;
      if (c.flash) {
        for (const s of c.state) { s.ball = 'FR'; s.arrow = 'none'; s.ped = 'dont'; }
        continue;
      }
      let tt = (this.t + c.offset) % c.cycle;
      let ph = c.phases[0];
      for (const p of c.phases) { if (tt < p.dur) { ph = p; break; } tt -= p.dur; }
      c.phase = ph; c.phaseT = tt;
      J.legs.forEach((leg: Leg, i: number) => {
        const s = c.state[i];
        const mine = leg.group === ph.group;
        const hasArrow = c.arrowLegs.has(i);
        s.ball = 'R';
        s.arrow = hasArrow ? 'R' : 'none';
        if (mine) {
          switch (ph.kind) {
            case 'left': if (hasArrow) s.arrow = 'G'; break;
            case 'leftY': if (hasArrow) s.arrow = 'Y'; break;
            case 'main': s.ball = 'G'; if (hasArrow) s.arrow = 'FY'; break;
            case 'mainY': s.ball = 'Y'; if (hasArrow) s.arrow = 'Y'; break;
          }
        }
        // pedestrians crossing this leg's road walk while another axis has its main green
        s.ped = 'dont';
        if (!mine && leg.crosswalk && (ph.kind === 'main')) {
          const w = Math.hypot(leg.crosswalk.a.x - leg.crosswalk.b.x, leg.crosswalk.a.z - leg.crosswalk.b.z);
          const flashT = Math.min(Math.max(w / 1.1, 7), ph.dur - 4);
          s.ped = tt < ph.dur - flashT ? 'walk' : 'flash';
        }
      });
    }
    for (const [, m] of this.meters) m.green = ((this.t + m.offset) % 6) > 4.6;
    if (this.vis) this.applyLamps(this.vis);
  }

  meterGreen(roadId: number) { return this.meters.get(roadId)?.green ?? true; }

  private applyLamps(vis: WorldVisuals) {
    const blink = Math.floor(this.t * 2) % 2 === 0;
    const set = (mesh: THREE.InstancedMesh, i: number, on: boolean, col: number) => {
      tmpC.setHex(on ? col : DIM[col] ?? 0x1c1c1c);
      mesh.setColorAt(i, tmpC);
    };
    for (const L of vis.lampList) {
      if (L.kind === 'ball') {
        const s = this.legSignal(this.w.junctions[L.j], L.leg);
        if (!s) continue;
        const on = s.ball === L.color || (s.ball === 'FR' && L.color === 'R' && blink);
        set(vis.lamps, L.index, on, LIT[L.color]);
      } else if (L.kind === 'ped') {
        const s = this.legSignal(this.w.junctions[L.j], L.leg);
        if (!s) continue;
        const on = L.color === 'W' ? s.ped === 'walk' : s.ped === 'dont' || (s.ped === 'flash' && blink);
        set(vis.lamps, L.index, on, LIT[L.color]);
      } else if (L.kind === 'meter') {
        const g = this.meterGreen(L.ref!);
        set(vis.lamps, L.index, L.color === 'G' ? g : !g, LIT[L.color]);
      } else if (L.kind === 'rail') {
        const on = this.railActiveAt(vis.gates[L.ref!].x) && Math.floor(this.t * 1.8) % 2 === L.side;
        set(vis.lamps, L.index, on, LIT.R);
      }
    }
    if (vis.lamps.instanceColor) vis.lamps.instanceColor.needsUpdate = true;
    for (const L of vis.arrowList) {
      const s = this.legSignal(this.w.junctions[L.j], L.leg);
      if (!s) continue;
      const on = s.arrow === L.color || (s.arrow === 'FY' && L.color === 'Y' && blink);
      set(vis.arrowLamps, L.index, on, LIT[L.color]);
    }
    if (vis.arrowLamps.instanceColor) vis.arrowLamps.instanceColor.needsUpdate = true;
  }
}

const tmpC = new THREE.Color();
const LIT: Record<string, number> = { R: 0xff2a1a, Y: 0xffb000, G: 0x19e07a, H: 0xff7b1a, W: 0xf4f4f4 };
const DIM: Record<number, number> = { 0xff2a1a: 0x3a1210, 0xffb000: 0x3a2a08, 0x19e07a: 0x0e3020, 0xff7b1a: 0x2a1a10, 0xf4f4f4: 0x2a2a2a };
