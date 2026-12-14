import * as THREE from 'three';
import { V, type V2, addScaled, rightN, polyAt, angleOf, dist, sub, norm, dirOf, hash2, clamp, lerp, interpArr, dot, scale } from '../util/math';
import { type World, type Road, onOtherPavement, isDrivableKind } from '../world/world';
import { naturalHeight } from '../world/terrain';
import { ChunkGeo, boxInto, type P3 } from './geo';
import { SignAtlas, DecalAtlas } from './atlas';
import { districtAt, type MapExtras } from '../world/mapData';

export interface SignalLamp { j: number; leg: number; kind: 'ball' | 'larrow' | 'ped' | 'meter' | 'rail'; color: 'R' | 'Y' | 'G' | 'W' | 'H'; index: number; ref?: number; side?: number; }

export interface WorldVisuals {
  root: THREE.Group;
  lamps: THREE.InstancedMesh;          // disc lamps
  arrowLamps: THREE.InstancedMesh;     // arrow lamps
  lampList: SignalLamp[];
  arrowList: SignalLamp[];
  buildingMat: THREE.MeshLambertMaterial;
  streetLampHeads: THREE.InstancedMesh;
  gates: { pivot: THREE.Object3D; road: number; x: number; z: number }[];
  railLampsIdx: number[];
}

const C = {
  asphalt: 0x46484c, asphaltDark: 0x3b3d40, shoulder: 0x5d6064, concrete: 0xb9b4aa, curb: 0xcac6bd,
  median: 0x5e7a3c, white: 0xf2f2ee, yellow: 0xf3c623, blue: 0x2a62c9, lot: 0x4a4c50, deck: 0x9b9890,
};

export function buildWorldVisuals(w: World, extras: MapExtras): WorldVisuals {
  const root = new THREE.Group();
  const signAtlas = new SignAtlas(2048);
  const decals = new DecalAtlas();

  // ---------- materials
  const matTerrain = new THREE.MeshLambertMaterial({ vertexColors: true });
  const matRoad = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const matMark = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  const matMisc = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const matDecal = new THREE.MeshLambertMaterial({ map: decals.tex, alphaTest: 0.4, transparent: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6, vertexColors: true });
  const matSign = new THREE.MeshLambertMaterial({ map: signAtlas.tex, alphaTest: 0.5, side: THREE.FrontSide, vertexColors: true });

  // ---------- terrain
  {
    const T = w.terrain;
    const n = T.n;
    const pos = new Float32Array(n * n * 3);
    const col = new Float32Array(n * n * 3);
    const c = new THREE.Color();
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const k = iz * n + ix;
      const x = T.vx(ix), z = T.vx(iz), y = T.h[k];
      pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
      const nz = hash2(ix * 1.7, iz * 2.3);
      if (z < -980 && x > -100) c.setHex(0xb3a165).lerp(new THREE.Color(0x8d9152), nz * 0.5);          // golden CA hills
      else if (z < -980) c.setHex(0x4e6b39).lerp(new THREE.Color(0x6b6443), clamp((y - 40) / 50, 0, 1) * 0.7 + nz * 0.2);
      else if (districtAt(x, z) === 'business') c.setHex(0x8f8d86).lerp(new THREE.Color(0x9d9a92), nz * 0.6);
      else c.setHex(0x6f8f4a).lerp(new THREE.Color(0x87a05a), nz * 0.6);
      if (Math.max(Math.abs(x), Math.abs(z)) > 1720) c.lerp(new THREE.Color(0x7a7a55), 0.5);
      col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
    }
    const idx: number[] = [];
    for (let iz = 0; iz < n - 1; iz++) for (let ix = 0; ix < n - 1; ix++) {
      const a = iz * n + ix, b = a + 1, d = a + n, e = d + 1;
      idx.push(a, d, e, a, e, b);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(idx);
    const ni = geo.toNonIndexed();
    ni.computeVertexNormals();
    const m = new THREE.Mesh(ni, matTerrain);
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    root.add(m);
  }

  const roads = new ChunkGeo(200);
  const marks = new ChunkGeo(200);
  const misc = new ChunkGeo(200);
  const decalGeo = new ChunkGeo(200, true);
  const signGeo = new ChunkGeo(200, true);
  const poles = new ChunkGeo(200);

  const decal = (key: string, p: V2, y: number, fwd: V2, scaleK = 1, color = 0xffffff) => {
    const e = decals.entries.get(key);
    if (!e) return;
    const r = rightN(fwd);
    const hw = (e.ww * scaleK) / 2, hl = (e.wh * scaleK) / 2;
    const P = (u: number, v: number): P3 => { const q = addScaled(addScaled(p, r, u), fwd, v); return [q.x, y + 0.035, q.z]; };
    // texture top = forward
    decalGeo.quad(P(-hw, -hl), P(-hw, hl), P(hw, hl), P(hw, -hl), color, [[e.u0, e.v0], [e.u0, e.v1], [e.u1, e.v1], [e.u1, e.v0]]);
  };

  // ---------- roads
  for (const road of w.roads) buildRoad(w, road, roads, marks, misc, decal);

  // ---------- junctions
  for (const J of w.junctions) {
    const y = J.y + 0.003;
    const c: P3 = [J.p.x, y, J.p.z];
    for (let i = 0; i < J.poly.length; i++) {
      const a = J.poly[i], b = J.poly[(i + 1) % J.poly.length];
      roads.tri(c, [a.x, y, a.z], [b.x, y, b.z], C.asphalt);
    }
    // corners (sidewalk + curb)
    for (const cn of J.corners) {
      const hasWalk = dist(cn.inner[0], cn.outer[0]) > 0.6;
      if (!hasWalk) continue;
      for (let i = 0; i < cn.inner.length - 1; i++) {
        const a = cn.inner[i], b = cn.inner[i + 1], o1 = cn.outer[i], o0 = cn.outer[Math.min(i + 1, cn.outer.length - 1)];
        misc.quad([a.x, J.y + 0.15, a.z], [b.x, J.y + 0.15, b.z], [o0.x, J.y + 0.15, o0.z], [o1.x, J.y + 0.15, o1.z], C.concrete);
        misc.quad([a.x, J.y, a.z], [b.x, J.y, b.z], [b.x, J.y + 0.15, b.z], [a.x, J.y + 0.15, a.z], C.curb);
      }
    }
    // crosswalks & stop lines
    for (const leg of J.legs) {
      if (leg.crosswalk) drawCrosswalk(leg.crosswalk.a, leg.crosswalk.b, leg.u, J.y, leg.crosswalk.school, marks);
      if (!leg.incoming.length) continue;
      const ctl = leg.control;
      const ln0 = leg.incoming[0], ln1 = leg.incoming[leg.incoming.length - 1];
      const s = ln0.stopS;
      const pa = polyAt(ln0.pts, ln0.cum, s), pb = polyAt(ln1.pts, ln1.cum, ln1.stopS);
      const da = V(pa.dx, pa.dz);
      const left = addScaled(V(pa.x, pa.z), rightN(da), -ln0.ws[pa.i] / 2);
      const right = addScaled(V(pb.x, pb.z), rightN(da), ln1.ws[pb.i] / 2);
      if (ctl === 'stop' || J.control === 'signal' || (ctl === 'yield' && !J.roundabout) || leg.crosswalk) {
        stripeQuad(marks, left, right, da, 0.45, J.y + 0.02, C.white);
      } else if (ctl === 'yield' && J.roundabout) {
        // yield line "shark teeth"
        const L = dist(left, right), n = Math.max(2, Math.floor(L / 0.9));
        for (let i = 0; i < n; i++) {
          const p0 = addScaled(left, norm(sub(right, left)), (i + 0.1) * (L / n)), p1 = addScaled(left, norm(sub(right, left)), (i + 0.9) * (L / n));
          const tip = addScaled(addScaled(left, norm(sub(right, left)), (i + 0.5) * (L / n)), da, 0.9);
          const yy = J.y + 0.022;
          marks.tri([p0.x, yy, p0.z], [tip.x, yy, tip.z], [p1.x, yy, p1.z], C.white);
        }
      }
      // lane arrows + STOP paint
      for (const ln of leg.incoming) {
        const at = polyAt(ln.pts, ln.cum, Math.max(2, ln.stopS - 9));
        const fwd = V(at.dx, at.dz);
        const m = ln.moves;
        let key: string | null = null;
        const L = m.has('L'), S = m.has('S'), R = m.has('R');
        if (leg.incoming.length > 1 || ln.forcedTurn) {
          if (L && S && R) key = null;
          else if (L && S) key = 'arrow_sl'; else if (S && R) key = 'arrow_sr'; else if (L && R) key = 'arrow_lr';
          else if (L) key = 'arrow_l'; else if (R) key = 'arrow_r'; else if (S) key = 'arrow_s';
        }
        if (key && ln.len > 25) decal(key, V(at.x, at.z), ln.ys[at.i], fwd, 1);
        if (ctl === 'stop' && ln.len > 20 && (w.junctions[J.id].district === 'residential' || ln.road?.speed && ln.road.speed >= 40)) {
          const st = polyAt(ln.pts, ln.cum, Math.max(1, ln.stopS - 4));
          decal('STOP', V(st.x, st.z), ln.ys[st.i], V(st.dx, st.dz), 1);
        }
      }
    }
  }
  // roundabout islands
  for (const is of extras.islands) {
    const n = 28, y = 0.18;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
      const p0: P3 = [is.p.x + Math.cos(a0) * is.r, y, is.p.z + Math.sin(a0) * is.r];
      const p1: P3 = [is.p.x + Math.cos(a1) * is.r, y, is.p.z + Math.sin(a1) * is.r];
      misc.tri([is.p.x, y + 0.3, is.p.z], p0, p1, C.median);
      misc.quad([p0[0], 0, p0[2]], [p1[0], 0, p1[2]], [p1[0], y, p1[2]], [p0[0], y, p0[2]], C.curb);
      const q0: P3 = [is.p.x + Math.cos(a0) * (is.r + 1.6), 0.02, is.p.z + Math.sin(a0) * (is.r + 1.6)];
      const q1: P3 = [is.p.x + Math.cos(a1) * (is.r + 1.6), 0.02, is.p.z + Math.sin(a1) * (is.r + 1.6)];
      misc.quad([p0[0], 0.02, p0[2]], [p1[0], 0.02, p1[2]], q1, q0, 0x8a8478); // truck apron
    }
  }

  // ---------- lots
  for (const lot of w.lots) {
    const y = 0.02;
    const cx = lot.poly.reduce((a, p) => a + p.x, 0) / lot.poly.length, cz = lot.poly.reduce((a, p) => a + p.z, 0) / lot.poly.length;
    for (let i = 0; i < lot.poly.length; i++) {
      const a = lot.poly[i], b = lot.poly[(i + 1) % lot.poly.length];
      roads.tri([cx, y, cz], [a.x, y, a.z], [b.x, y, b.z], C.lot);
    }
    for (const st of lot.stalls) {
      const f = dirOf(st.h), r = rightN(f);
      const col = st.disabled ? C.blue : C.white;
      for (const side of [-1, 1]) {
        const a = addScaled(addScaled(st.p, r, side * 1.35), f, -2.75), b = addScaled(addScaled(st.p, r, side * 1.35), f, 2.75);
        stripeQuad(marks, a, b, r, 0.1, y + 0.015, col, true);
      }
      if (st.disabled) {
        const q = st.p;
        marks.quad([q.x - 0.8, y + 0.017, q.z - 0.8], [q.x + 0.8, y + 0.017, q.z - 0.8], [q.x + 0.8, y + 0.017, q.z + 0.8], [q.x - 0.8, y + 0.017, q.z + 0.8], C.blue);
      }
    }
  }

  // ---------- railroad
  const gates: WorldVisuals['gates'] = [];
  if (w.railroad) {
    const rr = w.railroad;
    for (let i = 0; i < rr.length - 1; i++) {
      const a = rr[i], b = rr[i + 1];
      const d = norm(sub(b, a)), n = rightN(d);
      const y = 0.06;
      const mid = V((a.x + b.x) / 2, (a.z + b.z) / 2);
      const onRoad = onOtherPavement(w, mid, null as unknown as Road, 0);
      if (!onRoad) {
        const A0 = addScaled(a, n, -2.6), A1 = addScaled(a, n, 2.6), B0 = addScaled(b, n, -2.6), B1 = addScaled(b, n, 2.6);
        misc.quad([A0.x, y, A0.z], [B0.x, y, B0.z], [B1.x, y, B1.z], [A1.x, y, A1.z], 0x7b7064);
        for (let t = 0; t < 1; t += 0.25) {
          const p = addScaled(a, d, t * dist(a, b));
          boxInto(misc, p.x, y, p.z, 0.25, 0.08, 2.6, angleOf(d), 0x5a4632);
        }
      }
      for (const off of [-0.72, 0.72]) {
        const p0 = addScaled(a, n, off), p1 = addScaled(b, n, off);
        stripeQuad(misc, p0, p1, n, 0.12, onRoad ? 0.05 : 0.2, 0x8f8f8f, true);
      }
    }
    // crossing equipment: for each road crossing the track
    for (const road of w.roads) {
      for (let i = 0; i < road.pts.length - 1; i++) {
        const a = road.pts[i], b = road.pts[i + 1];
        if ((a.z - rr[0].z) * (b.z - rr[0].z) > 0) continue;
        const t = (rr[0].z - a.z) / (b.z - a.z);
        const X = V(a.x + (b.x - a.x) * t, rr[0].z);
        const d = norm(sub(b, a)), n = rightN(d);
        decal('RXR', addScaled(X, d, -22), 0, d, 1.2);
        decal('RXR', addScaled(X, d, 22), 0, scale(d, -1), 1.2);
        for (const dir of [1, -1] as const) {
          const fwd = scale(d, dir), right = rightN(fwd);
          const edge = dir === 1 ? road.edges[road.items.length][i] : -road.edges[0][i];
          const pole = addScaled(addScaled(X, fwd, -5.2), right, edge + 1.2);
          boxInto(poles, pole.x, 0, pole.z, 0.18, 4.2, 0.18, 0, 0xdedede);
          signGeoQuad(signGeo, signAtlas, 'crossbuck', pole, 3.9, scale(fwd, -1));
          gates.push({ pivot: makeGate(root, pole, fwd, right, edge, road), road: road.id, x: X.x, z: X.z });
        }
        // stop lines before the tracks
        for (const ln of road.lanes) {
          if (!ln.drivable) continue;
          for (const st of ln.stops) if (st.kind === 'rail') {
            const at = polyAt(ln.pts, ln.cum, st.s);
            const f = V(at.dx, at.dz);
            const l0 = addScaled(V(at.x, at.z), rightN(f), -ln.ws[at.i] / 2), l1 = addScaled(V(at.x, at.z), rightN(f), ln.ws[at.i] / 2);
            stripeQuad(marks, l0, l1, f, 0.4, ln.ys[at.i] + 0.02, C.white);
          }
        }
        break;
      }
    }
  }

  // ---------- walls / barriers
  for (const wl of extras.walls) {
    const L = dist(wl.a, wl.b), d = norm(sub(wl.b, wl.a));
    const m = addScaled(wl.a, d, L / 2);
    boxInto(misc, m.x, (wl.ya + wl.yb) / 2, m.z, L + 0.05, 0.95, 0.5, angleOf(d), 0xc9c5bb);
  }
  for (const o of w.obstacles) {
    if (o.kind !== 'seg' || o.tag !== 'barrier') continue;
    const L = dist(o.a!, o.b!), d = norm(sub(o.b!, o.a!));
    const m = addScaled(o.a!, d, L / 2);
    boxInto(misc, m.x, o.y0 + 1, m.z, L + 0.1, 0.9, 0.45, angleOf(d), 0xc9c5bb);
  }

  // ---------- buildings
  const winTex = makeWindowTexture(false), winEm = makeWindowTexture(true);
  const matBuilding = new THREE.MeshLambertMaterial({ map: winTex, emissiveMap: winEm, emissive: new THREE.Color(0x000000), vertexColors: true });
  const bld = new ChunkGeo(250, true);
  const roofG = new ChunkGeo(250);
  for (const b of w.buildings) {
    const y0 = w.terrain.heightAt(b.p.x, b.p.z) - 0.5;
    const c = Math.cos(b.rot), s = Math.sin(b.rot);
    const P = (u: number, y: number, v: number): P3 => [b.p.x + c * u - s * v, y0 + y, b.p.z + s * u + c * v];
    const hw = b.w / 2, hd = b.d / 2, h = b.h + 0.5;
    const cs = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
    const col = new THREE.Color(b.color);
    const floorH = b.kind === 'house' ? 3.4 : 3.6, bay = b.kind === 'house' ? 4.5 : 4;
    for (let i = 0; i < 4; i++) {
      const [u0, v0] = cs[i], [u1, v1] = cs[(i + 1) % 4];
      const len = Math.hypot(u1 - u0, v1 - v0);
      const ur = Math.max(1, Math.round(len / bay)), vr = Math.max(1, Math.round(h / floorH));
      bld.quad(P(u0, 0, v0), P(u1, 0, v1), P(u1, h, v1), P(u0, h, v0), col, [[0, 0], [ur, 0], [ur, vr], [0, vr]]);
    }
    if (b.kind === 'house' && b.roof) {
      const rc = new THREE.Color(b.roof), rh = 2.2;
      roofG.tri(P(-hw - 0.4, h, -hd - 0.4), P(hw + 0.4, h, -hd - 0.4), P(0, h + rh, -hd - 0.4), rc);
      roofG.tri(P(-hw - 0.4, h, hd + 0.4), P(hw + 0.4, h, hd + 0.4), P(0, h + rh, hd + 0.4), rc);
      roofG.quad(P(-hw - 0.4, h, -hd - 0.4), P(-hw - 0.4, h, hd + 0.4), P(0, h + rh, hd + 0.4), P(0, h + rh, -hd - 0.4), rc);
      roofG.quad(P(hw + 0.4, h, -hd - 0.4), P(hw + 0.4, h, hd + 0.4), P(0, h + rh, hd + 0.4), P(0, h + rh, -hd - 0.4), rc);
    } else {
      roofG.quad(P(-hw, h, -hd), P(hw, h, -hd), P(hw, h, hd), P(-hw, h, hd), col.clone().multiplyScalar(0.75));
      if (b.kind === 'tower' && b.h > 25) boxInto(roofG, b.p.x, y0 + h, b.p.z, Math.min(8, b.w * 0.4), 3, Math.min(8, b.d * 0.4), b.rot, 0x777a80);
    }
    if (b.label) {
      const key = b.label === 'DMV' ? 'dmv' : b.label.startsWith('Fire') ? 'firestation' : null;
      if (key) { /* labels drawn via signs */ }
    }
  }
  root.add(bld.build(matBuilding, { cast: true, receive: true, name: 'buildings' }));
  root.add(roofG.build(matMisc, { cast: true, name: 'roofs' }));

  // ---------- signs
  for (const sg of w.signs) {
    const e = signAtlas.get(sg.type);
    if (!e) continue;
    const yBase = sg.y ?? groundY(w, sg.p);
    const f = dirOf(sg.h);
    const sc = sg.scale ?? 1;
    const hgt = (sg.height ?? 2.2) + (sg.overhead ? 0 : 0);
    signGeoQuad(signGeo, signAtlas, sg.type, sg.p, yBase + hgt, f, sc);
    if (sg.overhead) {
      // gantry: two posts + beam
      const r = rightN(f);
      for (const side of [-1, 1]) {
        const pp = addScaled(sg.p, r, side * 4.5);
        boxInto(poles, pp.x, yBase, pp.z, 0.3, hgt + e.wh, 0.3, 0, 0x8d8f92);
      }
      const bm = sg.p;
      boxInto(poles, bm.x, yBase + hgt + e.wh * 0.5, bm.z, 9.2, 0.3, 0.3, angleOf(r), 0x8d8f92);
    } else {
      boxInto(poles, sg.p.x - f.x * 0.05, yBase, sg.p.z - f.z * 0.05, 0.08, hgt + e.wh * sc * 0.5, 0.08, 0, 0x9da1a5);
    }
  }

  // ---------- signals (heads + lamps)
  const lampList: SignalLamp[] = [], arrowList: SignalLamp[] = [];
  const lampPos: { p: THREE.Vector3; f: V2; r: number }[] = [], arrowPos: { p: THREE.Vector3; f: V2 }[] = [];
  const addHead = (p: V2, y: number, f: V2, j: number, leg: number, arrowHead: boolean) => {
    boxInto(poles, p.x - f.x * 0.1, y - 0.55, p.z - f.z * 0.1, 0.36, 1.1, 0.26, angleOf(f), 0x2b2b26);
    const cols: ('R' | 'Y' | 'G')[] = ['R', 'Y', 'G'];
    cols.forEach((cc, i) => {
      const lp = new THREE.Vector3(p.x + f.x * 0.04, y + 0.33 - i * 0.33, p.z + f.z * 0.04);
      if (arrowHead) { arrowList.push({ j, leg, kind: 'larrow', color: cc, index: arrowPos.length }); arrowPos.push({ p: lp, f }); }
      else { lampList.push({ j, leg, kind: 'ball', color: cc, index: lampPos.length }); lampPos.push({ p: lp, f, r: 0.13 }); }
    });
  };
  for (const J of w.junctions) {
    if (J.control !== 'signal') continue;
    for (const leg of J.legs) {
      if (!leg.incoming.length) continue;
      const back = scale(leg.u, -1);
      let far = 6;
      for (const q of J.poly) far = Math.max(far, dot(sub(q, J.p), back));
      far += 1.5;
      const at = (d: number) => addScaled(addScaled(J.p, back, far), leg.n, d);
      const laneOff = (ln: typeof leg.incoming[number]) => dot(sub(ln.pts[ln.pts.length - 1], J.p), leg.n);
      const offs = leg.incoming.map(laneOff);
      const poleOff = Math.min(...offs) - 3.2 - (leg.swL > 0 ? leg.swL * 0.5 : 0);
      const pole = at(poleOff);
      const armTop = J.y + 5.9;
      boxInto(poles, pole.x, J.y, pole.z, 0.3, 6.4, 0.3, 0, 0x7c8084);
      const armEnd = at(Math.max(...offs) + 0.5);
      const mid = V((pole.x + armEnd.x) / 2, (pole.z + armEnd.z) / 2);
      boxInto(poles, mid.x, armTop + 0.25, mid.z, dist(pole, armEnd), 0.18, 0.18, angleOf(leg.n), 0x7c8084);
      leg.incoming.forEach((ln, i) => {
        const onlyL = ln.forcedTurn && ln.moves.has('L') && !ln.moves.has('S');
        addHead(at(offs[i]), armTop - 0.4, leg.u, J.id, leg.idx, onlyL);
      });
      // post-mounted head on the near-right pole for visibility at the line
      const near = addScaled(addScaled(J.p, leg.u, leg.trim + 1), leg.n, leg.lo - (leg.swL > 0 ? leg.swL * 0.5 : 1.2));
      boxInto(poles, near.x, J.y, near.z, 0.16, 3.0, 0.16, 0, 0x7c8084);
      addHead(near, J.y + 3.4, leg.u, J.id, leg.idx, false);
    }
    // pedestrian heads
    for (const leg of J.legs) {
      const cw = leg.crosswalk;
      if (!cw) continue;
      for (const [p, f] of [[cw.a, cw.dir], [cw.b, scale(cw.dir, -1)]] as [V2, V2][]) {
        const pp = addScaled(p, f, -1.4);
        boxInto(poles, pp.x, J.y, pp.z, 0.1, 2.8, 0.1, 0, 0x7c8084);
        boxInto(poles, pp.x, J.y + 2.4, pp.z, 0.34, 0.6, 0.2, angleOf(f), 0x2b2b26);
        const hp = new THREE.Vector3(pp.x + f.x * 0.12, J.y + 2.85, pp.z + f.z * 0.12);
        lampList.push({ j: J.id, leg: leg.idx, kind: 'ped', color: 'H', index: lampPos.length }); lampPos.push({ p: hp, f, r: 0.1 });
        const wp = new THREE.Vector3(pp.x + f.x * 0.12, J.y + 2.6, pp.z + f.z * 0.12);
        lampList.push({ j: J.id, leg: leg.idx, kind: 'ped', color: 'W', index: lampPos.length }); lampPos.push({ p: wp, f, r: 0.1 });
      }
    }
  }
  // ramp meters
  for (const road of w.roads) {
    for (const f of road.def.features) {
      if (f.kind !== 'meter') continue;
      const s = Math.max(1, f.s - road.trimA);
      const at = polyAt(road.pts, road.cum, s);
      const d = V(at.dx, at.dz);
      const p = addScaled(V(at.x, at.z), rightN(d), road.edges[road.items.length][at.i] + 0.8);
      const y = road.ys[at.i];
      boxInto(poles, p.x, y, p.z, 0.15, 2.6, 0.15, 0, 0x7c8084);
      boxInto(poles, p.x, y + 2.4, p.z, 0.3, 0.75, 0.24, angleOf(d), 0x2b2b26);
      for (const [cc, dy] of [['R', 2.95], ['G', 2.6]] as ['R' | 'G', number][]) {
        lampList.push({ j: -1, leg: -1, kind: 'meter', color: cc, index: lampPos.length, ref: road.id });
        lampPos.push({ p: new THREE.Vector3(p.x - d.x * 0.14, y + dy, p.z - d.z * 0.14), f: scale(d, -1), r: 0.11 });
      }
      // meter stop line
      for (const ln of road.lanes) if (ln.drivable) {
        const a0 = addScaled(V(at.x, at.z), rightN(d), road.edges[ln.item][at.i]), a1 = addScaled(V(at.x, at.z), rightN(d), road.edges[ln.item + 1][at.i]);
        stripeQuad(marks, a0, a1, d, 0.4, y + 0.02, C.white);
      }
    }
  }
  // railroad crossing lamps (2 per gate)
  const railLampsIdx: number[] = [];
  for (const g of gates) {
    const base = g.pivot.parent!.position;
    void base;
  }
  for (const [gi, g] of gates.entries()) {
    const wp = new THREE.Vector3();
    g.pivot.getWorldPosition(wp);
    const fwdX = (g.pivot.userData.face as V2);
    const r = rightN(fwdX);
    for (const side of [-0.32, 0.32]) {
      const lp = new THREE.Vector3(wp.x + r.x * side + fwdX.x * 0.15, wp.y + 1.9, wp.z + r.z * side + fwdX.z * 0.15);
      railLampsIdx.push(lampPos.length);
      lampList.push({ j: -1, leg: -1, kind: 'rail', color: 'R', index: lampPos.length, side: side > 0 ? 1 : 0, ref: gi });
      lampPos.push({ p: lp, f: fwdX, r: 0.16 });
    }
  }

  const discGeo = new THREE.CircleGeometry(1, 12);
  const lamps = new THREE.InstancedMesh(discGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false }), Math.max(1, lampPos.length));
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
  const look = new THREE.Object3D();
  lampPos.forEach((L, i) => {
    look.position.copy(L.p);
    look.lookAt(L.p.x + L.f.x, L.p.y, L.p.z + L.f.z);
    q.copy(look.quaternion);
    sc.set(L.r, L.r, L.r);
    m4.compose(L.p, q, sc);
    lamps.setMatrixAt(i, m4);
    lamps.setColorAt(i, new THREE.Color(0x222222));
  });
  lamps.instanceMatrix.needsUpdate = true;
  root.add(lamps);
  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(-0.12, -0.04); arrowShape.lineTo(0.02, -0.04); arrowShape.lineTo(0.02, -0.11); arrowShape.lineTo(0.13, 0);
  arrowShape.lineTo(0.02, 0.11); arrowShape.lineTo(0.02, 0.04); arrowShape.lineTo(-0.12, 0.04); arrowShape.closePath();
  const arrowGeo = new THREE.ShapeGeometry(arrowShape);
  arrowGeo.rotateZ(Math.PI); // point left as seen by the driver
  const arrowLamps = new THREE.InstancedMesh(arrowGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false }), Math.max(1, arrowPos.length));
  arrowPos.forEach((L, i) => {
    look.position.copy(L.p);
    look.lookAt(L.p.x + L.f.x, L.p.y, L.p.z + L.f.z);
    m4.compose(L.p, look.quaternion, sc.set(1.1, 1.1, 1.1));
    arrowLamps.setMatrixAt(i, m4);
    arrowLamps.setColorAt(i, new THREE.Color(0x222222));
  });
  root.add(arrowLamps);

  // ---------- trees (instanced, in 300 m cells so off-screen cells are culled)
  {
    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.25, 1, 6); trunkGeo.translate(0, 0.5, 0);
    const crowns = [new THREE.IcosahedronGeometry(1, 0), new THREE.ConeGeometry(1, 1, 7), new THREE.IcosahedronGeometry(1, 0)];
    crowns[1].translate(0, 0.5, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x6b4a32 });
    const crownMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
    const col = new THREE.Color();
    for (const cell of byCell(w.trees, (t) => t.p, 300)) {
      const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, cell.length);
      const crownMeshes = crowns.map((g, k) => new THREE.InstancedMesh(g, crownMat, Math.max(1, cell.filter((t) => t.kind === k).length)));
      const counts = [0, 0, 0];
      cell.forEach((t, i) => {
        const y = w.terrain.heightAt(t.p.x, t.p.z) - 0.1;
        const r = hash2(t.p.x, t.p.z);
        const th = (t.kind === 1 ? 2.2 : 2.6) * t.s;
        m4.compose(new THREE.Vector3(t.p.x, y, t.p.z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), r * 6), sc.set(t.s, th, t.s));
        trunkMesh.setMatrixAt(i, m4);
        const k = t.kind, ci = counts[k]++;
        if (k === 0) { m4.compose(new THREE.Vector3(t.p.x, y + th + 1.4 * t.s, t.p.z), q, sc.set(2.4 * t.s, 2.2 * t.s, 2.4 * t.s)); col.setHSL(0.27 + r * 0.06, 0.45, 0.28 + r * 0.08); }
        else if (k === 1) { m4.compose(new THREE.Vector3(t.p.x, y + th * 0.6, t.p.z), q, sc.set(2.0 * t.s, 7 * t.s, 2.0 * t.s)); col.setHSL(0.33, 0.4, 0.2 + r * 0.06); }
        else { m4.compose(new THREE.Vector3(t.p.x, y + th + 1.0 * t.s, t.p.z), q, sc.set(3.2 * t.s, 1.9 * t.s, 3.2 * t.s)); col.setHSL(0.2 + r * 0.05, 0.35, 0.3 + r * 0.06); }
        crownMeshes[k].setMatrixAt(ci, m4);
        crownMeshes[k].setColorAt(ci, col);
      });
      crownMeshes.forEach((m, k) => { m.count = counts[k]; });
      for (const m of [trunkMesh, ...crownMeshes]) {
        if (!m.count) continue;
        m.castShadow = true; m.receiveShadow = false; m.frustumCulled = true;
        m.computeBoundingSphere();
        root.add(m);
      }
    }
  }

  // ---------- props
  const streetLights = w.props.filter((p) => p.kind === 'streetlight');
  const slPoleGeo = new THREE.BoxGeometry(0.18, 8, 0.18).translate(0, 4, 0), slArmGeo = new THREE.BoxGeometry(2.2, 0.12, 0.12).translate(1.1, 7.9, 0), slHeadGeo = new THREE.BoxGeometry(0.7, 0.18, 0.35).translate(2.1, 7.78, 0);
  const slMat = new THREE.MeshLambertMaterial({ color: 0x8c9196 }), slHeadMat = new THREE.MeshBasicMaterial({ color: 0x555555 });
  let slHead: THREE.InstancedMesh | null = null;
  for (const cell of byCell(streetLights, (p) => p.p, 300)) {
    const pole = new THREE.InstancedMesh(slPoleGeo, slMat, cell.length), arm = new THREE.InstancedMesh(slArmGeo, slMat, cell.length), head = new THREE.InstancedMesh(slHeadGeo, slHeadMat, cell.length);
    cell.forEach((p, i) => {
      const y = groundY(w, p.p);
      m4.compose(new THREE.Vector3(p.p.x, y, p.p.z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -(p.h ?? 0)), sc.set(1, 1, 1));
      pole.setMatrixAt(i, m4); arm.setMatrixAt(i, m4); head.setMatrixAt(i, m4);
    });
    for (const m of [pole, arm, head]) { m.frustumCulled = true; m.computeBoundingSphere(); root.add(m); }
    slHead ??= head;
  }
  slHead ??= new THREE.InstancedMesh(slHeadGeo, slHeadMat, 1);
  for (const p of w.props) {
    const y = groundY(w, p.p);
    if (p.kind === 'hydrant') { boxInto(misc, p.p.x, y, p.p.z, 0.3, 0.75, 0.3, 0, 0xc8282a); boxInto(misc, p.p.x, y + 0.75, p.p.z, 0.2, 0.15, 0.2, 0, 0xd8d8d0); }
    if (p.kind === 'cone') { boxInto(misc, p.p.x, y, p.p.z, 0.4, 0.05, 0.4, 0, 0xef6c00); boxInto(misc, p.p.x, y + 0.05, p.p.z, 0.22, 0.65, 0.22, 0.6, 0xff7a00); boxInto(misc, p.p.x, y + 0.4, p.p.z, 0.24, 0.12, 0.24, 0.6, 0xf5f5f5); }
    if (p.kind === 'worker') { boxInto(misc, p.p.x, y, p.p.z, 0.4, 0.9, 0.3, 0, 0x2f3a4a); boxInto(misc, p.p.x, y + 0.9, p.p.z, 0.5, 0.7, 0.32, 0, 0xff8f1f); boxInto(misc, p.p.x, y + 1.6, p.p.z, 0.25, 0.25, 0.25, 0, 0xd9a273); boxInto(misc, p.p.x, y + 1.85, p.p.z, 0.32, 0.1, 0.32, 0, 0xffd400); }
  }

  root.add(roads.build(matRoad, { receive: true, name: 'roads' }));
  root.add(marks.build(matMark, { receive: true, name: 'markings' }));
  root.add(misc.build(matMisc, { cast: true, receive: true, name: 'misc' }));
  root.add(decalGeo.build(matDecal, { receive: true, name: 'decals' }));
  root.add(signGeo.build(matSign, { receive: false, name: 'signs' }));
  root.add(poles.build(matMisc, { cast: true, receive: false, name: 'poles' }));

  return { root, lamps, arrowLamps, lampList, arrowList, buildingMat: matBuilding, streetLampHeads: slHead, gates, railLampsIdx };
}

/** Group items into square cells (for culling instanced meshes by area). */
function byCell<T>(items: T[], pos: (t: T) => { x: number; z: number }, size: number): T[][] {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const p = pos(it);
    const k = `${Math.floor(p.x / size)},${Math.floor(p.z / size)}`;
    let a = m.get(k);
    if (!a) m.set(k, (a = []));
    a.push(it);
  }
  return [...m.values()];
}

export function groundY(w: World, p: V2): number {
  return Math.max(w.terrain.heightAt(p.x, p.z), 0) + (Math.abs(w.terrain.heightAt(p.x, p.z)) < 0.3 ? 0.15 : 0);
}

function makeGate(root: THREE.Group, pole: V2, fwd: V2, right: V2, edge: number, road: Road): THREE.Object3D {
  const base = new THREE.Group();
  base.position.set(pole.x, 0, pole.z);
  const pivot = new THREE.Object3D();
  pivot.position.set(0, 1.1, 0);
  base.add(pivot);
  // arm extends to the left of the approaching driver across their lanes
  const len = Math.max(4, edge + 0.5);
  const armGeo = new THREE.BoxGeometry(len, 0.12, 0.12);
  armGeo.translate(-len / 2 - 0.2, 0, 0);
  const stripes = new THREE.MeshLambertMaterial({ color: 0xf2f2f2 });
  const arm = new THREE.Mesh(armGeo, stripes);
  // orient: local -x should point toward the road centre (opposite of `right`)
  const ang = Math.atan2(right.z, right.x);
  pivot.rotation.order = 'YXZ';
  pivot.rotation.y = -ang;
  pivot.add(arm);
  for (let k = 0; k < Math.floor(len / 1.2); k++) {
    const r = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.13, 0.13), new THREE.MeshLambertMaterial({ color: 0xc8102e }));
    r.position.set(-0.6 - k * 1.2, 0, 0);
    pivot.add(r);
  }
  pivot.userData.face = scale(fwd, -1);
  root.add(base);
  void road;
  return pivot;
}

function signGeoQuad(g: ChunkGeo, atlas: SignAtlas, key: string, p: V2, yCenter: number, face: V2, sc = 1) {
  const e = atlas.get(key);
  if (!e) return;
  const r = V(face.z, -face.x); // viewer's right
  const hw = (e.ww * sc) / 2, hh = (e.wh * sc) / 2;
  const P = (u: number, v: number): P3 => [p.x + r.x * u, yCenter + v, p.z + r.z * u];
  // front: CCW as seen from the viewer (face direction)
  g.tri(P(-hw, -hh), P(hw, -hh), P(hw, hh), 0xffffff, [e.u0, e.v0], [e.u1, e.v0], [e.u1, e.v1]);
  g.tri(P(-hw, -hh), P(hw, hh), P(-hw, hh), 0xffffff, [e.u0, e.v0], [e.u1, e.v1], [e.u0, e.v1]);
  // back (grey) — sample a corner pixel area that is transparent -> use a tiny opaque gray via vertex colour on a white pixel: reuse u0,v0 is risky, so offset slightly behind
  const off = 0.02;
  const Pb = (u: number, v: number): P3 => [p.x + r.x * u - face.x * off, yCenter + v, p.z + r.z * u - face.z * off];
  g.tri(Pb(-hw, -hh), Pb(hw, hh), Pb(hw, -hh), 0x8a8e92, [e.u0, e.v0], [e.u1, e.v1], [e.u1, e.v0]);
  g.tri(Pb(-hw, -hh), Pb(-hw, hh), Pb(hw, hh), 0x8a8e92, [e.u0, e.v0], [e.u0, e.v1], [e.u1, e.v1]);
}

function stripeQuad(g: ChunkGeo, a: V2, b: V2, across: V2, width: number, y: number, color: number, alongIsAB = true) {
  // a thick line from a to b with thickness `width` measured along `across` direction
  const n = norm(across);
  const h = width / 2;
  const d = alongIsAB ? rightN(norm(sub(b, a))) : n;
  const k = alongIsAB ? d : n;
  g.quad([a.x - k.x * h, y, a.z - k.z * h], [b.x - k.x * h, y, b.z - k.z * h], [b.x + k.x * h, y, b.z + k.z * h], [a.x + k.x * h, y, a.z + k.z * h], color);
}

function drawCrosswalk(a: V2, b: V2, along: V2, y: number, school: boolean, g: ChunkGeo) {
  const L = dist(a, b), d = norm(sub(b, a));
  const col = school ? C.yellow : C.white;
  const n = Math.floor(L / 1.2);
  for (let i = 0; i < n; i++) {
    const c = addScaled(a, d, (i + 0.5) * (L / n));
    const p0 = addScaled(addScaled(c, d, -0.3), along, -1.5), p1 = addScaled(addScaled(c, d, 0.3), along, -1.5);
    const p2 = addScaled(addScaled(c, d, 0.3), along, 1.5), p3 = addScaled(addScaled(c, d, -0.3), along, 1.5);
    g.quad([p0.x, y + 0.02, p0.z], [p1.x, y + 0.02, p1.z], [p2.x, y + 0.02, p2.z], [p3.x, y + 0.02, p3.z], col);
  }
}

function buildRoad(w: World, road: Road, roads: ChunkGeo, marks: ChunkGeo, misc: ChunkGeo, decal: (key: string, p: V2, y: number, fwd: V2, s?: number, c?: number) => void) {
  const nI = road.items.length;
  const pts = road.pts, ys = road.ys, dirs = road.dirs;
  const at = (i: number, off: number, dy = 0): P3 => {
    const n = rightN(dirs[i]);
    return [pts[i].x + n.x * off, ys[i] + dy, pts[i].z + n.z * off];
  };
  const elevated = (i: number) => ys[i] - naturalHeight(pts[i].x, pts[i].z) > 1.2;
  const isFwy = road.def.freeway || road.def.ramp;
  for (let i = 0; i < pts.length - 1; i++) {
    // surface items
    let k = 0;
    while (k < nI) {
      const it = road.items[k];
      if (it.kind === 'median') {
        const yA = 0.18;
        misc.quad(at(i, road.edges[k][i], yA), at(i + 1, road.edges[k][i + 1], yA), at(i + 1, road.edges[k + 1][i + 1], yA), at(i, road.edges[k + 1][i], yA), C.median);
        misc.quad(at(i, road.edges[k][i]), at(i + 1, road.edges[k][i + 1]), at(i + 1, road.edges[k][i + 1], yA), at(i, road.edges[k][i], yA), C.curb);
        misc.quad(at(i, road.edges[k + 1][i]), at(i + 1, road.edges[k + 1][i + 1]), at(i + 1, road.edges[k + 1][i + 1], yA), at(i, road.edges[k + 1][i], yA), C.curb);
        k++;
        continue;
      }
      let k2 = k;
      const col = it.kind === 'shoulder' ? C.shoulder : C.asphalt;
      while (k2 + 1 < nI && road.items[k2 + 1].kind !== 'median' && (road.items[k2 + 1].kind === 'shoulder' ? C.shoulder : C.asphalt) === col) k2++;
      const y0 = isFwy ? 0 : 0.0;
      roads.quad(at(i, road.edges[k][i], y0), at(i + 1, road.edges[k][i + 1], y0), at(i + 1, road.edges[k2 + 1][i + 1], y0), at(i, road.edges[k2 + 1][i], y0), col);
      k = k2 + 1;
    }
    // elevated deck sides & underside
    if (elevated(i) || elevated(i + 1)) {
      for (const e of [0, nI]) {
        misc.quad(at(i, road.edges[e][i], -1.3), at(i + 1, road.edges[e][i + 1], -1.3), at(i + 1, road.edges[e][i + 1], 0), at(i, road.edges[e][i], 0), C.deck);
      }
      misc.quad(at(i, road.edges[0][i], -1.3), at(i + 1, road.edges[0][i + 1], -1.3), at(i + 1, road.edges[nI][i + 1], -1.3), at(i, road.edges[nI][i], -1.3), 0x6f6c66);
    }
    // sidewalks
    for (const side of [-1, 1]) {
      const sw = side === 1 ? road.swR : road.swL;
      if (sw <= 0) continue;
      const e = side === 1 ? nI : 0;
      const o0 = road.edges[e][i], o1 = road.edges[e][i + 1];
      const yS = 0.15;
      misc.quad(at(i, o0, yS), at(i + 1, o1, yS), at(i + 1, o1 + side * sw, yS), at(i, o0 + side * sw, yS), C.concrete);
      misc.quad(at(i, o0), at(i + 1, o1), at(i + 1, o1, yS), at(i, o0, yS), C.curb);
      misc.quad(at(i, o0 + side * sw, -0.4), at(i + 1, o1 + side * sw, -0.4), at(i + 1, o1 + side * sw, yS), at(i, o0 + side * sw, yS), C.concrete);
    }
  }
  // pillars under elevated roads
  if (road.def.freeway || road.def.ramp || road.def.bridge) {
    for (let s = 15; s < road.len; s += 32) {
      const p = polyAt(pts, road.cum, s);
      const y = interpArr(ys, road.cum, s);
      const g = naturalHeight(p.x, p.z);
      if (y - g < 2.5) continue;
      const n = rightN(V(p.dx, p.dz));
      const mid = (road.edges[0][p.i] + road.edges[nI][p.i]) / 2;
      const c = addScaled(V(p.x, p.z), n, mid);
      if (onOtherPavement(w, c, road, g)) continue;
      boxInto(misc, c.x, g - 0.5, c.z, 1.6, y - g - 0.8, 1.6, 0, 0xa9a59c);
    }
  }
  // markings
  const pavementCheck = isFwy;
  for (let k = 0; k <= nI; k++) {
    const b = road.bounds[k];
    if (!b.stripes.length) continue;
    const n = b.stripes.length;
    const tw = n * 0.12 + (n - 1) * 0.1;
    const leftIt = road.items[k - 1], rightIt = road.items[k];
    const bikeB = leftIt?.kind === 'bike' || rightIt?.kind === 'bike';
    const wide = leftIt?.kind === 'exit' || rightIt?.kind === 'exit' || leftIt?.kind === 'accel' || rightIt?.kind === 'accel';
    const fast = road.speed >= 40;
    b.stripes.forEach((st, j) => {
      const dOff = -tw / 2 + j * 0.22 + 0.06;
      const col = st.c === 'y' ? C.yellow : C.white;
      const wdt = wide ? 0.22 : 0.12;
      const period = wide ? 5 : fast ? 12 : 9, dash = wide ? 1.5 : 3;
      for (let i = 0; i < pts.length - 1; i++) {
        const sMid = (road.cum[i] + road.cum[i + 1]) / 2;
        let solid = st.solid;
        if (bikeB && st.solid) {
          // dashed bike-lane line within the last 60 m before a junction (for the lane's travel direction)
          const bikeIt = leftIt?.kind === 'bike' ? leftIt : rightIt;
          const toEnd = bikeIt.dir === 1 ? road.len - sMid : sMid;
          const atJ = bikeIt.dir === 1 ? road.jb : road.ja;
          if (atJ && toEnd < 60) solid = false;
        }
        if (!solid && (sMid % period) > dash) continue;
        const off0 = road.edges[k][i] + dOff, off1 = road.edges[k][i + 1] + dOff;
        if (pavementCheck) {
          const pm = at(i, off0);
          if (onOtherPavement(w, V(pm[0], pm[2]), road, ys[i])) continue;
        }
        if (Math.abs(road.edges[k][i] - road.edges[Math.max(0, k - 1)][i]) < 0.3 && k > 0 && road.items[k - 1].taperIn) continue;
        const yy = 0.02;
        marks.quad(at(i, off0 - wdt / 2, yy), at(i + 1, off1 - wdt / 2, yy), at(i + 1, off1 + wdt / 2, yy), at(i, off0 + wdt / 2, yy), col);
      }
    });
  }
  // TWLTL arrows, HOV diamonds, bike symbols, KEEP CLEAR, school paint
  for (let k = 0; k < nI; k++) {
    const it = road.items[k];
    const ln = road.lanes[k];
    if (it.kind === 'hov') {
      for (let s = 80; s < ln.len - 40; s += 280) { const p = polyAt(ln.pts, ln.cum, s); decal('HOV', V(p.x, p.z), ln.ys[p.i], V(p.dx, p.dz), 1.4); }
    }
    if (it.kind === 'bike' && ln.len > 60) { const p = polyAt(ln.pts, ln.cum, 15); decal('BIKE', V(p.x, p.z), ln.ys[p.i], V(p.dx, p.dz), 0.9); }
  }
  for (const f of road.def.features) {
    if (f.kind === 'keepclear') {
      for (const ln of road.lanes) {
        if (!isDrivableKind(ln.kind as never)) continue;
        const s = ln.dir === 1 ? f.s - road.trimA : ln.len - (f.s - road.trimA);
        const p = polyAt(ln.pts, ln.cum, s);
        const d = V(p.dx, p.dz);
        decal('KEEP', addScaled(V(p.x, p.z), d, 1.2), ln.ys[p.i], d, 1);
        decal('CLEAR', addScaled(V(p.x, p.z), d, -1.2), ln.ys[p.i], d, 1);
        const a = addScaled(V(p.x, p.z), d, -(f.len ?? 20) / 2), b2 = addScaled(V(p.x, p.z), d, (f.len ?? 20) / 2);
        for (const q of [a, b2]) stripeQuadAcross(marks, q, d, ln.ws[p.i], ln.ys[p.i] + 0.02);
      }
    }
    if (f.kind === 'xwalk') {
      const cw = w.crosswalks.find((c) => c.road === road && !c.leg && Math.abs(dist(c.a, polyAt(road.pts, road.cum, f.s - road.trimA)) ) < 40);
      if (cw) {
        const along = rightN(cw.dir);
        drawCrosswalk(cw.a, cw.b, along, cw.y, cw.school, marks);
        for (const ln of road.lanes) {
          if (!ln.drivable) continue;
          for (const st of ln.stops) if (st.kind === 'xwalk' && st.ref === cw.id) {
            const p = polyAt(ln.pts, ln.cum, Math.max(1, st.s - 25));
            const d = V(p.dx, p.dz);
            if (cw.school) { decal('SCHOOL', V(p.x, p.z), ln.ys[p.i], d, 1.1); decal('SLOW', addScaled(V(p.x, p.z), d, 3.5), ln.ys[p.i], d, 1); }
            const sl = polyAt(ln.pts, ln.cum, st.s - 3);
            stripeQuadAcross(marks, V(sl.x, sl.z), V(sl.dx, sl.dz), ln.ws[sl.i], ln.ys[sl.i] + 0.02, 0.3);
          }
        }
      }
    }
  }
  void lerp; void clamp;
}

function stripeQuadAcross(g: ChunkGeo, c: V2, along: V2, width: number, y: number, thick = 0.3) {
  const n = rightN(along);
  const a = addScaled(c, n, -width / 2), b = addScaled(c, n, width / 2);
  const h = thick / 2;
  g.quad([a.x - along.x * h, y, a.z - along.z * h], [a.x + along.x * h, y, a.z + along.z * h], [b.x + along.x * h, y, b.z + along.z * h], [b.x - along.x * h, y, b.z - along.z * h], 0xf2f2ee);
}

function makeWindowTexture(emissive: boolean): THREE.CanvasTexture {
  const S = 256, cells = 8, cs = S / cells;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const c = cv.getContext('2d')!;
  c.fillStyle = emissive ? '#000' : '#fff';
  c.fillRect(0, 0, S, S);
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < cells; i++) for (let j = 0; j < cells; j++) {
    const x = i * cs + cs * 0.22, y = j * cs + cs * 0.25, ww = cs * 0.56, hh = cs * 0.48;
    if (emissive) { c.fillStyle = rnd() < 0.45 ? '#ffd68a' : '#000'; }
    else c.fillStyle = '#5b6672';
    c.fillRect(x, y, ww, hh);
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.LinearFilter;
  return t;
}
