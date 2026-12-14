import { V, type V2, addScaled, rightN, polyAt, angleOf, scale, dist, sub, norm, dot, wrapAngle } from '../util/math';
import type { World, Road, Leg } from './world';
import type { SignDef } from './types';

/** Generate regulatory/warning/guide signs from the compiled road network. */
export function generateSigns(w: World) {
  const S = w.signs;
  const add = (type: string, p: V2, faceTowards: V2, o: Partial<SignDef> = {}) => {
    S.push({ type, p, h: angleOf(faceTowards), ...o });
  };
  // ---- junction approach signs
  for (const J of w.junctions) {
    const allway = J.control === 'stop' && J.legs.filter((l) => l.control === 'stop').length >= 3;
    for (const leg of J.legs) {
      if (!leg.incoming.length) continue;
      const corner = curbRightOfApproach(leg, leg.trim + (leg.crosswalk ? 5.2 : 1.6));
      const face = leg.u; // face toward approaching drivers
      let stack = 0;
      if (leg.control === 'stop') {
        add('stop', corner, face, { height: 2.2 });
        if (allway) add('allway', corner, face, { height: 1.75, scale: 0.6 });
        stack++;
      } else if (leg.control === 'yield') { add('yield', corner, face, { height: 2.2 }); stack++; }
      if (J.control === 'signal' && leg.ntor) add('ntor', corner, face, { height: 2.6 - stack * 0.0 + (stack ? 0.8 : 0) });
      if (J.def.noUturn) add('nouturn', curbLeftOfApproach(leg, leg.trim + 6), face, { height: 2.4 });
      // stop/signal ahead on fast approaches
      const spd = leg.road.speed;
      if (spd >= 45 && (leg.control === 'stop' || J.control === 'signal') && leg.road.len > 200) {
        const d = leg.trim + 150;
        add(leg.control === 'stop' ? 'stop_ahead' : 'signal_ahead', curbRightOfApproach(leg, d), face, { height: 2.3 });
      }
      if (J.roundabout && leg.ringRole === 'approach' && leg.road.len > 120) {
        add('roundabout_ahead', curbRightOfApproach(leg, leg.trim + 70), face, { height: 2.3 });
      }
    }
    // one-way / do-not-enter
    for (const leg of J.legs) {
      const r = leg.road;
      const oneway = r.items.every((it) => it.dir !== -1) || r.items.every((it) => it.dir !== 1);
      if (!oneway || J.roundabout || r.def.freeway) continue;
      if (leg.outgoing.length && !leg.incoming.length && !r.def.ramp) {
        // ONE WAY signs at both corners, facing cross traffic
        for (const sgn of [1, -1]) {
          const p = addScaled(addScaled(J.p, leg.u, leg.trim + 1.5), leg.n, sgn > 0 ? leg.ro + 1.2 : leg.lo - 1.2);
          const f1 = leg.n, f2 = scale(leg.n, -1);
          for (const f of [f1, f2]) {
            const viewerRight = scale(rightN(f), -1);
            add(dot(viewerRight, leg.u) > 0 ? 'oneway_r' : 'oneway_l', p, f, { height: 2.9 });
          }
        }
      }
      if (leg.incoming.length && !leg.outgoing.length) {
        const back = scale(leg.u, -1);
        for (const sgn of [1, -1]) {
          const p = addScaled(addScaled(J.p, leg.u, leg.trim + 3), leg.n, sgn > 0 ? leg.ro + 1.2 : leg.lo - 1.2);
          add('dne', p, back, { height: 2.2 });
          if (r.def.ramp || r.len > 80) {
            const p2 = addScaled(addScaled(J.p, leg.u, leg.trim + 40), leg.n, sgn > 0 ? leg.ro + 1.2 : leg.lo - 1.2);
            add('wrongway', p2, back, { height: 1.8 });
          }
        }
      }
    }
    // street name blades (one corner per junction)
    const names = [...new Set(J.legs.map((l) => l.road.name))].filter((n) => !/Roundabout|ramp|exit|SR-47|Median|Plaza|DMV/.test(n));
    if (names.length >= 2 && J.corners.length >= 2) {
      const c = J.corners[0];
      const p = c.mid;
      const legA = J.legs[c.legA], legB = J.legs[c.legB];
      add(`street:${legA.road.name}`, p, legB.u, { height: 3.4, scale: 1 });
      add(`street:${legA.road.name}`, p, scale(legB.u, -1), { height: 3.4, scale: 1 });
      if (legB.road.name !== legA.road.name) {
        add(`street:${legB.road.name}`, p, legA.u, { height: 3.65, scale: 1 });
        add(`street:${legB.road.name}`, p, scale(legA.u, -1), { height: 3.65, scale: 1 });
      }
    }
  }

  // ---- speed limits along roads (each direction, near the start)
  for (const road of w.roads) {
    if (road.name === 'Roundabout' || road.name === 'Alley' || road.def.district === 'lot') continue;
    const minLen = road.def.freeway ? 300 : 110;
    if (road.len < minLen) continue;
    const hasFwd = road.items.some((i) => i.dir === 1 && isTravel(i.kind));
    const hasBwd = road.items.some((i) => i.dir === -1 && isTravel(i.kind));
    const key = road.def.ramp ? null : `speed:${road.speed}`;
    if (!key) continue;
    const every = road.def.freeway ? 900 : road.speed >= 45 ? 700 : 400;
    for (let s = 28; s < road.len - 25; s += every) {
      if (hasFwd) placeRoadside(road, s, 1, key, add);
      if (hasBwd) placeRoadside(road, road.len - s, -1, key, add);
    }
  }

  // ---- curve warnings for rural/mountain roads
  for (const road of w.roads) {
    if (!(road.district === 'rural' || road.district === 'mountain') || road.def.freeway || road.def.ramp) continue;
    const pts = road.pts, n = pts.length;
    const step = 4;
    let i = 0;
    while (i < n - step * 2) {
      const a = pts[i], b = pts[i + step], c = pts[i + step * 2];
      const d1 = norm(sub(b, a)), d2 = norm(sub(c, b));
      const turn = wrapAngle(angleOf(d2) - angleOf(d1));
      const segLen = dist(a, c) / 2;
      const radius = Math.abs(turn) > 1e-3 ? segLen / Math.abs(turn) : 1e9;
      if (radius < 160) {
        const adv = Math.max(15, Math.floor(Math.sqrt(radius * 9.81 * 0.17) * 2.237 / 5) * 5);
        if (adv <= road.speed - 10) {
          const s = road.cum[i];
          const hairpin = radius < 45;
          const dirKey = turn > 0 ? 'r' : 'l';
          if (s > 70) placeRoadside(road, s - 60, 1, `${hairpin ? 'hairpin' : 'curve'}:${dirKey}:${adv}`, add);
          const sb = road.cum[Math.min(n - 1, i + step * 2)];
          if (road.len - sb > 70) placeRoadside(road, sb + 60, -1, `${hairpin ? 'hairpin' : 'curve'}:${turn > 0 ? 'l' : 'r'}:${adv}`, add);
          i += step * 12;
          continue;
        }
      }
      i += step;
    }
  }

  // ---- railroad advance warning
  if (w.railroad) {
    for (const l of w.lanes) {
      if (!l.drivable || l.kind === 'connector') continue;
      for (const st of l.stops) {
        if (st.kind !== 'rail') continue;
        const at = polyAt(l.pts, l.cum, Math.max(2, st.s - 90));
        const d = V(at.dx, at.dz);
        const p = addScaled(V(at.x, at.z), rightN(d), l.ws[at.i] / 2 + 3.2);
        if (isRightmost(l)) add('rxr', p, scale(d, -1), { height: 2.3 });
      }
    }
  }

  // ---- mountain turnouts
  for (const road of w.roads) {
    for (const f of road.def.features) {
      if (f.kind === 'turnout') {
        const fwd = road.items[road.items.length - 1].taperIn !== undefined;
        if (fwd) placeRoadside(road, Math.max(2, -150 + 10), 1, 'turnout_ahead', add);
        else placeRoadside(road, road.len - 2, -1, 'turnout_ahead', add);
      }
      if (f.kind === 'meter') {
        placeRoadside(road, Math.max(2, f.s - road.trimA - 30), 1, 'meter', add);
      }
      if (f.kind === 'xwalk' && f.school) {
        placeRoadside(road, Math.max(2, f.s - road.trimA - 35), 1, 'school_xing', add);
        placeRoadside(road, Math.min(road.len - 2, f.s - road.trimA + 35), -1, 'school_xing', add);
      }
    }
  }
  const mtn = w.roads.find((r) => r.name === 'Mountain Rd' && r.ja?.name === 'Canyon Jct');
  if (mtn) placeRoadside(mtn, 30, 1, 'turnouts', add);

  // ---- school zone entries (Westside Blvd)
  const ws = w.roads.filter((r) => r.name === 'Westside Blvd');
  for (const r of ws) {
    const zA = r.pts[0].z, zB = r.pts[r.pts.length - 1].z;
    if (Math.max(zA, zB) > -150 && Math.min(zA, zB) < -150) { /* not used */ }
  }
  schoolZoneSigns(w, add);

  // ---- freeway guide & HOV signs
  for (const road of w.roads) {
    if (!road.def.freeway) continue;
    const hovIdx = road.items.findIndex((i) => i.kind === 'hov');
    if (hovIdx >= 0 && road.len > 300) {
      const at = polyAt(road.pts, road.cum, 60);
      const d = V(at.dx, at.dz);
      add('hov', addScaled(V(at.x, at.z), rightN(d), road.edges[0][at.i] - 0.6), scale(d, -1), { height: 2.4, y: road.ys[at.i] });
    }
    const exitIdx = road.items.findIndex((i) => i.kind === 'exit');
    if (exitIdx >= 0) {
      // the ramp continuing from the exit lane tells us the destination
      const exitLane = road.lanes[exitIdx];
      const ramp = exitLane.next.find((l) => l.road?.def.ramp);
      const name = ramp?.road?.name.replace(' exit', '') ?? '';
      if (name) {
        const s = Math.max(10, road.len - 220);
        const at = polyAt(road.pts, road.cum, s);
        const d = V(at.dx, at.dz);
        const off = (road.edges[exitIdx][at.i] + road.edges[exitIdx + 1][at.i]) / 2;
        add(`guide:EXIT|${name}`, addScaled(V(at.x, at.z), rightN(d), off), scale(d, -1), { overhead: true, height: 5.6, y: road.ys[at.i], scale: 1 });
        add('exit_only', addScaled(V(at.x, at.z), rightN(d), road.edges[road.items.length][at.i] + 0.8), scale(d, -1), { height: 2.4, y: road.ys[at.i] });
      }
    }
    const accIdx = road.items.findIndex((i) => i.kind === 'accel');
    if (accIdx >= 0) {
      const s = Math.max(10, road.len - 160);
      const at = polyAt(road.pts, road.cum, s);
      const d = V(at.dx, at.dz);
      add('merge_l', addScaled(V(at.x, at.z), rightN(d), road.edges[road.items.length][at.i] + 0.8), scale(d, -1), { height: 2.4, y: road.ys[at.i] });
    }
    // end freeway
    if ((road.jb && road.jb.def.name.includes('ends'))) {
      const at = polyAt(road.pts, road.cum, Math.max(5, road.len - 120));
      const d = V(at.dx, at.dz);
      add('end_fwy', addScaled(V(at.x, at.z), rightN(d), road.edges[road.items.length][at.i] + 0.8), scale(d, -1), { height: 2.4, y: road.ys[at.i] });
    }
  }
  // freeway entrance signs at on-ramp starts
  for (const road of w.roads) {
    if (!road.def.ramp || !road.ja) continue;
    placeRoadside(road, 12, 1, road.name.includes('East') ? 'fwy_entrance:EAST' : 'fwy_entrance:WEST', add);
  }
  // construction
  add('roadwork', V(-1588, 1413), V(-1, 0), { height: 2.2 });
  add('lane_closed', V(-1548, 1413), V(-1, 0), { height: 2.2 });
  add('speed:35', V(-1515, 1413.5), V(-1, 0), { height: 2.2 });
  add('fines', V(-1515, 1413.5), V(-1, 0), { height: 1.4, scale: 0.8 });
  add('end_roadwork', V(-1270, 1413), V(-1, 0), { height: 2.2 });
  // fire station
  add('firestation', V(60, -455.5), V(1, 0), { height: 2.4 });
  add('firestation', V(92, -444.5), V(-1, 0), { height: 2.4 });
  // DMV
  add('dmv', V(-262, 1012), V(0, -1), { height: 2.2 });
}

const isTravel = (k: string) => k === 'drive' || k === 'hov' || k === 'exit' || k === 'accel';

function isRightmost(l: World['lanes'][number]) { return !l.right; }

function curbRightOfApproach(leg: Leg, d: number): V2 {
  const sw = leg.swL > 0 ? leg.swL * 0.6 : 1.4;
  return addScaled(addScaled(leg.j.p, leg.u, d), leg.n, leg.lo - sw);
}
function curbLeftOfApproach(leg: Leg, d: number): V2 {
  // driver's left edge of incoming lanes = centre line; for divided roads use the median, else far curb
  const sw = leg.swR > 0 ? leg.swR * 0.6 : 1.4;
  return addScaled(addScaled(leg.j.p, leg.u, d), leg.n, leg.ro + sw);
}

/** Place a sign on the driver's right edge for travel in `dir` along the road at road-s. */
function placeRoadside(road: Road, s: number, dir: 1 | -1, type: string, add: (t: string, p: V2, f: V2, o?: Partial<SignDef>) => void) {
  const at = polyAt(road.pts, road.cum, Math.min(Math.max(s, 0), road.len));
  const d = V(at.dx, at.dz);
  const n = rightN(d);
  const nI = road.items.length;
  const off = dir === 1 ? road.edges[nI][at.i] + (road.swR > 0 ? road.swR * 0.6 : 1.4) : road.edges[0][at.i] - (road.swL > 0 ? road.swL * 0.6 : 1.4);
  add(type, addScaled(V(at.x, at.z), n, off), scale(d, -dir), { height: 2.3, y: road.ys[at.i] });
}

function schoolZoneSigns(w: World, add: (t: string, p: V2, f: V2, o?: Partial<SignDef>) => void) {
  // Westside Blvd at x=-600: zone z in [-560,-190]
  add('school', V(-588.5, -175), V(0, 1), { height: 2.6 });
  add('school_speed', V(-588.5, -175), V(0, 1), { height: 1.4, scale: 0.9 });
  add('school', V(-611.5, -575), V(0, -1), { height: 2.6 });
  add('school_speed', V(-611.5, -575), V(0, -1), { height: 1.4, scale: 0.9 });
  add('speed:35', V(-611.5, -180), V(0, -1), { height: 2.3 });
  add('speed:35', V(-588.5, -570), V(0, 1), { height: 2.3 });
  void w;
}
