import { V, type V2, rng, addScaled, rightN, polyAt, dist, angleOf, clamp } from '../util/math';
import { clearance, type World } from './world';
import type { BuildingDef } from './builder';
import { districtAt, type MapExtras } from './mapData';

const PALETTE = {
  tower: [0x8d99a6, 0xa7a29a, 0x6f7f8f, 0xb8b0a2, 0x7d8b98, 0x9aa7b3, 0xc2b59b, 0x8a6f5a],
  house: [0xe8dcc4, 0xd9c7a7, 0xc9d6df, 0xf0e6d2, 0xd7b99a, 0xb7c9a8, 0xe3c9c9, 0xcfd8c6, 0xf2d7a6],
  shop: [0xd8cbb3, 0xc4b6a0, 0xb9c4c9, 0xe2d4bc],
  roof: [0x7a4a3a, 0x5c5c66, 0x8a5a44, 0x6b4d3d, 0x4f5560],
};
const CAR_COLORS = [0xd0d4d8, 0x2b2f36, 0x8e1b1b, 0x1d3b6e, 0xf1f1ee, 0x6f7479, 0x3f5a3a, 0x9a7b4f, 0x1a1a1a, 0xb0b8c0, 0x5a1f3d, 0x2f5f8f];

export function populate(w: World, extras: MapExtras) {
  const R = rng(20251213);
  const pick = <T>(a: T[]) => a[Math.floor(R() * a.length)];
  const occ = new Set<number>();
  const cellKey = (x: number, z: number) => (Math.floor(x / 4) + 2000) * 4000 + (Math.floor(z / 4) + 2000);
  const footprint = (b: BuildingDef) => {
    const c = Math.cos(b.rot), s = Math.sin(b.rot);
    const pts: V2[] = [];
    for (let u = -b.w / 2; u <= b.w / 2 + 0.01; u += 3) for (let v = -b.d / 2; v <= b.d / 2 + 0.01; v += 3)
      pts.push(V(b.p.x + c * u - s * v, b.p.z + s * u + c * v));
    return pts;
  };
  const tryPlace = (b: BuildingDef, margin = 1.5) => {
    const fp = footprint(b);
    for (const p of fp) if (occ.has(cellKey(p.x, p.z))) return false;
    const corners = [-1, 1].flatMap((su) => [-1, 1].map((sv) => {
      const c = Math.cos(b.rot), s = Math.sin(b.rot);
      return V(b.p.x + c * su * b.w / 2 - s * sv * b.d / 2, b.p.z + s * su * b.w / 2 + c * sv * b.d / 2);
    }));
    for (const p of [...corners, b.p]) if (clearance(w, p, 20) < margin) return false;
    for (const p of [...corners, b.p]) if (Math.abs(p.z - 600) < 40 && Math.abs(p.x) < 1550) return false; // freeway corridor
    for (const is of extras.islands) if (dist(b.p, is.p) < is.r + 20) return false;
    for (const p of fp) occ.add(cellKey(p.x, p.z));
    w.buildings.push(b);
    return true;
  };

  // ---- landmarks
  tryPlace({ p: V(-690, -375), w: 70, d: 40, h: 8, rot: 0, color: 0xd9b48f, kind: 'school', label: 'Lincoln Elementary' }, 0);
  tryPlace({ p: V(-412, 1100), w: 34, d: 90, h: 7, rot: 0, color: 0xd8d2c0, kind: 'civic', label: 'DMV' }, 0);
  tryPlace({ p: V(75, -478), w: 26, d: 22, h: 9, rot: 0, color: 0xa33a2e, kind: 'civic', label: 'Fire Station 3' }, 0);
  tryPlace({ p: V(-75, -230), w: 40, d: 30, h: 12, rot: 0, color: 0x9aa3ad, kind: 'civic', label: 'Police' }, 0);
  for (const x of [880, 950, 1020]) tryPlace({ p: V(x, -276), w: 66, d: 24, h: 7, rot: 0, color: pick(PALETTE.shop), kind: 'shop' }, 0);
  for (let x = -520; x <= -80; x += 70) tryPlace({ p: V(x, -840), w: 50, d: 30, h: 9, rot: 0, color: 0xa8a294, kind: 'warehouse' });
  for (let x = 160; x <= 720; x += 70) tryPlace({ p: V(x, -845), w: 50, d: 30, h: 9, rot: 0, color: 0x9a9f94, kind: 'warehouse' });

  // ---- street-facing buildings along every road
  for (const road of w.roads) {
    if (road.def.freeway || road.def.ramp || road.def.district === 'lot') continue;
    const mid = road.pts[road.pts.length >> 1];
    const dist0 = districtAt(mid.x, mid.z);
    if (road.name === 'Roundabout' || road.name === 'Alley') continue;
    for (const side of [1, -1]) {
      let s = 14;
      while (s < road.len - 14) {
        const at = polyAt(road.pts, road.cum, s);
        const d = V(at.dx, at.dz), n = rightN(d);
        const edge = side === 1 ? road.edges[road.items.length][at.i] + road.swR : road.edges[0][at.i] - road.swL;
        let b: BuildingDef | null = null;
        let step = 20;
        if (dist0 === 'business') {
          const wd = 18 + R() * 20, dp = 18 + R() * 16;
          const centrality = 1 - clamp(Math.hypot(mid.x, mid.z + 300) / 450, 0, 1);
          const h = 10 + R() * 18 + centrality * centrality * 60 * R();
          const off = edge + side * (dp / 2 + 2.2);
          b = { p: addScaled(addScaled(V(at.x, at.z), n, off), d, 0), w: wd, d: dp, h, rot: angleOf(d), color: pick(PALETTE.tower), kind: 'tower' };
          step = wd + 1;
        } else if (dist0 === 'residential' || dist0 === 'suburban') {
          const big = road.speed >= 35;
          if (big && R() < 0.5) {
            const wd = 16 + R() * 14, dp = 14 + R() * 8;
            b = { p: addScaled(V(at.x, at.z), n, edge + side * (dp / 2 + 5)), w: wd, d: dp, h: 5 + R() * 4, rot: angleOf(d), color: pick(PALETTE.shop), kind: 'shop' };
            step = wd + 4;
          } else {
            const wd = 9 + R() * 4, dp = 10 + R() * 4;
            b = { p: addScaled(V(at.x, at.z), n, edge + side * (dp / 2 + 7)), w: wd, d: dp, h: 3.6 + R() * 2.4, rot: angleOf(d), color: pick(PALETTE.house), kind: 'house', roof: pick(PALETTE.roof) };
            step = 17 + R() * 5;
            // front-yard tree
            if (R() < 0.55) {
              const tp = addScaled(addScaled(V(at.x, at.z), n, edge + side * 3), d, (R() - 0.5) * 8);
              if (clearance(w, tp, 10) > 1.2) w.trees.push({ p: tp, s: 0.8 + R() * 0.6, kind: 0 });
            }
          }
        } else if (dist0 === 'rural' && R() < 0.08 && road.speed >= 45) {
          const wd = 12, dp = 10;
          b = { p: addScaled(V(at.x, at.z), n, edge + side * (dp / 2 + 25)), w: wd, d: dp, h: 5, rot: angleOf(d), color: pick([0xb5452f, 0xe3dccb, 0x8c6d4f]), kind: 'house', roof: pick(PALETTE.roof) };
          step = 160;
        } else step = 60;
        if (b) tryPlace(b, dist0 === 'business' ? 1.0 : 1.5);
        s += step;
      }
    }
  }

  // ---- parks + scattered trees
  const scatter = (x0: number, z0: number, x1: number, z1: number, spacing: number, prob: number, kind: 0 | 1 | 2) => {
    for (let x = x0; x < x1; x += spacing) for (let z = z0; z < z1; z += spacing) {
      if (R() > prob) continue;
      const p = V(x + (R() - 0.5) * spacing, z + (R() - 0.5) * spacing);
      if (occ.has(cellKey(p.x, p.z))) continue;
      if (Math.abs(p.z - 600) < 40 && Math.abs(p.x) < 1550) continue;
      if (clearance(w, p, 12) < 3) continue;
      w.trees.push({ p, s: 0.8 + R() * 0.9, kind });
    }
  };
  scatter(-290, 160, -160, 290, 12, 0.6, 0);         // park
  scatter(-740, -440, -610, -310, 16, 0.25, 0);      // schoolyard edges
  scatter(-1780, -1780, -100, -1000, 16, 0.55, 1);   // mountain pines
  scatter(-100, -1780, 1780, -960, 26, 0.18, 2);     // rural oaks
  scatter(-1780, -960, -1250, 1780, 30, 0.12, 2);
  scatter(1450, -960, 1780, 1780, 30, 0.12, 2);
  scatter(-1780, 1430, 1780, 1780, 26, 0.2, 0);
  scatter(-1250, 700, 1450, 980, 40, 0.15, 0);
  scatter(-1780, -1780, 1780, -1700, 20, 0.5, 1);

  // ---- parked cars, hydrants, street lights
  for (const l of w.lanes) {
    if (l.kind !== 'parking' || !l.road) continue;
    const road = l.road;
    for (let s = 14; s < l.len - 14; s += 7) {
      const at = polyAt(l.pts, l.cum, s);
      const hydrantHere = Math.round(s) % 110 < 7 && s > 30;
      if (hydrantHere) {
        const n = rightN(V(at.dx, at.dz));
        w.props.push({ kind: 'hydrant', p: addScaled(V(at.x, at.z), n, l.ws[at.i] / 2 + 0.6) });
        s += 7;
        continue;
      }
      if (R() < (road.district === 'business' ? 0.55 : 0.4)) w.parked.push({ p: V(at.x, at.z), h: angleOf(V(at.dx, at.dz)), color: pick(CAR_COLORS) });
    }
  }
  for (const road of w.roads) {
    const lit = road.speed >= 35 || road.district === 'business' || road.def.freeway;
    if (!lit || road.def.ramp) continue;
    for (const side of [1, -1]) {
      for (let s = 10 + (side === 1 ? 0 : 22); s < road.len - 8; s += road.def.freeway ? 60 : 45) {
        const at = polyAt(road.pts, road.cum, s);
        const n = rightN(V(at.dx, at.dz));
        const off = side === 1 ? road.edges[road.items.length][at.i] + Math.max(road.swR - 0.5, 0.8) : road.edges[0][at.i] - Math.max(road.swL - 0.5, 0.8);
        if (road.def.freeway && side === -1) continue;
        w.props.push({ kind: 'streetlight', p: addScaled(V(at.x, at.z), n, off), h: angleOf(V(at.dx, at.dz)) + (side === 1 ? -Math.PI / 2 : Math.PI / 2) });
      }
    }
  }
  for (const c of extras.cones) w.props.push({ kind: 'cone', p: c });
  // lot cars (DMV and plaza): fill some stalls
  for (const lot of w.lots) {
    for (const st of lot.stalls) {
      if (st.disabled) continue;
      if (R() < 0.35) w.parked.push({ p: st.p, h: st.h, color: pick(CAR_COLORS) });
    }
  }
}
