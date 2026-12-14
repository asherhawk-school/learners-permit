import {
  V, type V2, add, sub, scale, dot, norm, rightN, addScaled, angleOf, wrapAngle, clamp, lerp, smoothstep, dist,
  cumLengths, resample, smoothPath, vertexDirs, polyAt, lineIntersect, segIntersect, quadBezier, bezier, Grid, interpArr, smoothArr,
} from '../util/math';
import type { Boundary, Control, District, Item, ItemKind, JunctionDef, Move, Profile, RoadDef, SignDef, Stripe, ZoneDef } from './types';
import type { MapBuilder, BuildingDef, TreeDef, LotDef, ParkedCarDef, PropDef } from './builder';
import { naturalHeight, TerrainGrid } from './terrain';

export interface LaneStop { s: number; kind: 'rail' | 'meter' | 'xwalk'; ref: number; }

export interface Lane {
  id: number;
  kind: ItemKind | 'connector';
  road: Road | null;
  item: number;
  junction: Junction | null;
  dir: 1 | -1 | 0;
  pts: V2[]; cum: number[]; len: number; ys: number[]; ws: number[];
  speed: number;
  next: Lane[]; prev: Lane[];
  left: Lane | null; right: Lane | null;
  leftB: Boundary; rightB: Boundary;
  endJ: Junction | null; endLeg: Leg | null; stopS: number;
  startJ: Junction | null; startLeg: Leg | null;
  moves: Set<Move>;
  forcedTurn: boolean;
  move: Move | null; fromLeg: Leg | null; toLeg: Leg | null;
  conflicts: { lane: Lane; s: number; os: number }[];
  stops: LaneStop[];
  drivable: boolean;
  district: District;
}

export interface Road {
  id: number;
  def: RoadDef;
  name: string;
  pts: V2[]; cum: number[]; len: number; dirs: V2[]; ys: number[];
  items: Item[];
  edges: Float32Array[];   // edges[k][i] offset of boundary k at point i
  bounds: Boundary[];
  lanes: Lane[];           // one per item
  trimA: number; trimB: number;
  ja: Junction | null; jb: Junction | null;
  legA: Leg | null; legB: Leg | null;
  speed: number;
  district: District;
  swL: number; swR: number;
  minY: number; maxY: number;
}

export interface Crosswalk {
  id: number;
  a: V2; b: V2;          // curb endpoints (centre line of the crosswalk)
  y: number;
  dir: V2;               // unit a→b
  road: Road;
  leg: Leg | null;
  junction: Junction | null;
  school: boolean;
  signal: boolean;
  width: number;
}

export interface Leg {
  j: Junction;
  idx: number;
  road: Road;
  end: 'a' | 'b';
  u: V2; n: V2;
  lo: number; ro: number; swL: number; swR: number;
  trim: number;
  angle: number;
  control: Control;
  incoming: Lane[];      // driver-left → driver-right
  outgoing: Lane[];      // driver-left → driver-right
  crosswalk: Crosswalk | null;
  ntor: boolean;
  group: number;
  ringRole?: 'in' | 'out' | 'approach';
}

export interface Corner { inner: V2[]; outer: V2[]; legA: number; legB: number; straight: boolean; mid: V2; }

export interface Junction {
  id: number;
  def: JunctionDef;
  name: string;
  p: V2; y: number;
  legs: Leg[];
  poly: V2[];
  corners: Corner[];
  connectors: Lane[];
  control: JunctionDef['control'];
  roundabout: boolean;
  district: District;
  radius: number;
}

export interface Obstacle { kind: 'box' | 'circle' | 'seg'; p: V2; hw: number; hd: number; rot: number; r: number; a?: V2; b?: V2; tag: string; y0: number; y1: number; }

export interface PedEdge { id: number; a: number; b: number; pts: V2[]; crosswalk: Crosswalk | null; len: number; }
export interface PedNode { id: number; p: V2; y: number; edges: PedEdge[]; }

export class World {
  roads: Road[] = [];
  lanes: Lane[] = [];
  junctions: Junction[] = [];
  crosswalks: Crosswalk[] = [];
  zones: ZoneDef[] = [];
  signs: SignDef[] = [];
  buildings: BuildingDef[] = [];
  trees: TreeDef[] = [];
  lots: LotDef[] = [];
  parked: ParkedCarDef[] = [];
  props: PropDef[] = [];
  obstacles: Obstacle[] = [];
  obstacleGrid = new Grid<Obstacle>(20);
  roadGrid = new Grid<{ road: Road; i: number }>(25);
  junctionGrid = new Grid<Junction>(25);
  sidewalkGrid = new Grid<V2[]>(25);
  lotGrid = new Grid<LotDef>(25);
  laneCells = new Grid<Lane>(100);
  railroad: V2[] | null = null;
  railCum: number[] = [];
  terrain!: TerrainGrid;
  pedNodes: PedNode[] = [];
  pedEdges: PedEdge[] = [];
  spawns: MapBuilder['spawns'] = [];
  busStops: MapBuilder['busStops'] = [];
  bounds = { minX: -1800, maxX: 1800, minZ: -1800, maxZ: 1800 };
  cornerPolys: V2[][] = [];

  roadById(id: number) { return this.roads[id]; }

  zonesAt(p: V2): ZoneDef[] {
    const out: ZoneDef[] = [];
    for (const z of this.zones) if (pointInRectPoly(p, z.poly)) out.push(z);
    return out;
  }
}

function pointInRectPoly(p: V2, poly: V2[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.z > p.z) !== (b.z > p.z) && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

// ---------------- boundaries ----------------

const W = (solid: boolean): Stripe => ({ c: 'w', solid });
const Y = (solid: boolean): Stripe => ({ c: 'y', solid });
const isTravel = (k: ItemKind) => k === 'drive' || k === 'hov' || k === 'exit' || k === 'accel';
export const isDrivableKind = isTravel;

function boundaryBetween(A: Item | null, B: Item | null, p: Profile): Boundary {
  if (!A && !B) return { stripes: [] };
  if (!A || !B) {
    const it = (A ?? B)!;
    const isLeftEdge = !A;
    if (it.kind === 'median') return { stripes: [], curb: true };
    if (p.curb) return { stripes: [], curb: true, edge: true };
    if (isTravel(it.kind)) {
      // painted edge line: yellow on the driver's left of a one-way/divided carriageway, else white
      const driverLeft = (isLeftEdge && it.dir === 1) || (!isLeftEdge && it.dir === -1);
      return { stripes: [driverLeft ? Y(true) : W(true)], edge: true };
    }
    return { stripes: [], edge: true };
  }
  if (A.kind === 'median' || B.kind === 'median') {
    const other = A.kind === 'median' ? B : A;
    if (isTravel(other.kind)) return { stripes: [Y(true)], curb: true };
    return { stripes: [], curb: true };
  }
  if (A.kind === 'twltl') return { stripes: [Y(false), Y(true)] };
  if (B.kind === 'twltl') return { stripes: [Y(true), Y(false)] };
  if (isTravel(A.kind) && isTravel(B.kind)) {
    if (A.dir !== B.dir) {
      switch (p.center) {
        case 'dashed': return { stripes: [Y(false)] };
        case 'pass_fwd': return { stripes: [Y(true), Y(false)] }; // fwd lanes (right side) see dashed
        case 'pass_bwd': return { stripes: [Y(false), Y(true)] };
        case 'none': return { stripes: [] };
        case 'double_double': return { stripes: [Y(true), Y(true), Y(true), Y(true)] };
        default: return { stripes: [Y(true), Y(true)] };
      }
    }
    if (A.kind === 'hov' || B.kind === 'hov') return p.hovAccess ? { stripes: [W(false)] } : { stripes: [W(true), W(true)] };
    if (A.turn || B.turn) return { stripes: [W(true)] };
    return { stripes: [W(false)] };
  }
  // travel vs shoulder / bike / parking
  const travel = isTravel(A.kind) ? A : isTravel(B.kind) ? B : null;
  const other = travel === A ? B : A;
  if (travel) {
    if (other.kind === 'shoulder') {
      const shoulderOnDriverLeft = (other === A && travel.dir === 1) || (other === B && travel.dir === -1);
      return { stripes: [shoulderOnDriverLeft ? Y(true) : W(true)] };
    }
    if (other.kind === 'bike') return { stripes: [W(true)] };
    if (other.kind === 'parking') return { stripes: [W(true)] };
  }
  if ((A.kind === 'bike' && B.kind === 'parking') || (A.kind === 'parking' && B.kind === 'bike')) return { stripes: [W(true)] };
  return { stripes: [] };
}

const mirror = (b: Boundary): Boundary => ({ ...b, stripes: b.stripes.slice().reverse() });

/** Can a driver in the lane cross the boundary on the given side (by stripe nearest to them)? */
export function boundaryRule(b: Boundary, fromSideIsLeft: boolean): 'ok' | 'discouraged' | 'illegal' | 'curb' | 'none' {
  if (b.curb) return 'curb';
  if (!b.stripes.length) return 'none';
  // stripes are left→right as seen by the driver whose lane this boundary belongs to.
  const nearest = fromSideIsLeft ? b.stripes[0] : b.stripes[b.stripes.length - 1];
  const solids = b.stripes.filter((s) => s.solid).length;
  if (b.stripes.length >= 2 && solids >= 2) return 'illegal';
  if (nearest.c === 'y' && nearest.solid) return 'illegal';
  if (nearest.c === 'w' && nearest.solid) return 'discouraged';
  return 'ok';
}

// ---------------- compile ----------------

export function compileWorld(mb: MapBuilder, populate?: (w: World) => void): World {
  const w = new World();
  w.zones = mb.zones; w.signs = mb.signs.slice(); w.buildings = mb.buildings; w.trees = mb.trees; w.lots = mb.lots;
  w.parked = mb.parked; w.props = mb.props; w.spawns = mb.spawns; w.busStops = mb.busStops; w.bounds = mb.bounds;
  w.railroad = mb.railroad ? resample(mb.railroad, 4) : null;
  if (w.railroad) w.railCum = cumLengths(w.railroad);

  // ---- junction shells
  for (const jd of mb.junctions) {
    w.junctions.push({
      id: jd.id, def: jd, name: jd.name, p: jd.p, y: 0, legs: [], poly: [], corners: [], connectors: [],
      control: jd.control, roundabout: jd.control === 'roundabout', district: jd.district, radius: 10,
    });
  }

  // ---- raw road polylines
  interface Raw { def: RoadDef; pts: V2[]; cum: number[]; L: number; }
  const raws: Raw[] = mb.roads.map((def) => {
    const pts = def.smooth ? smoothPath(def.ctrl, 2) : resampleCorners(def.ctrl, 3);
    const cum = cumLengths(pts);
    return { def, pts, cum, L: cum[cum.length - 1] };
  });

  const profileEdges = (p: Profile) => {
    const total = p.items.reduce((a, b) => a + b.w, 0);
    return { eL: p.left, eR: p.left + total };
  };

  // ---- legs + trims
  for (const J of w.junctions) {
    const jd = J.def;
    const legsRaw: { raw: Raw; end: 'a' | 'b'; u: V2; lo: number; ro: number; swL: number; swR: number; angle: number }[] = [];
    for (const raw of raws) {
      for (const end of ['a', 'b'] as const) {
        if ((end === 'a' ? raw.def.a : raw.def.b) !== J.id) continue;
        const s0 = end === 'a' ? 0 : raw.L;
        const s1 = end === 'a' ? Math.min(8, raw.L / 2) : Math.max(raw.L - 8, raw.L / 2);
        const pa = polyAt(raw.pts, raw.cum, s0), pb = polyAt(raw.pts, raw.cum, s1);
        const u = norm(V(pb.x - pa.x, pb.z - pa.z));
        const { eL, eR } = profileEdges(raw.def.profile);
        const pr = raw.def.profile;
        legsRaw.push(end === 'a'
          ? { raw, end, u, lo: eL, ro: eR, swL: pr.sidewalkL, swR: pr.sidewalkR, angle: angleOf(u) }
          : { raw, end, u, lo: -eR, ro: -eL, swL: pr.sidewalkR, swR: pr.sidewalkL, angle: angleOf(u) });
      }
    }
    legsRaw.sort((a, b) => a.angle - b.angle);
    const n = legsRaw.length;
    const R = jd.curbR ?? (J.roundabout ? 3 : 5);
    const tReq = new Array(n).fill(0);
    const cornerInfo: { t: number; u: number; q: V2 | null }[] = [];
    for (let i = 0; i < n; i++) {
      const A = legsRaw[i], B = legsRaw[(i + 1) % n];
      let phi = B.angle - A.angle;
      if (n === 1) phi = Math.PI * 2;
      while (phi <= 0) phi += Math.PI * 2;
      let info = { t: 0, u: 0, q: null as V2 | null };
      if (n > 1 && phi < (170 * Math.PI) / 180) {
        const pA = addScaled(J.p, rightN(A.u), A.ro), pB = addScaled(J.p, rightN(B.u), B.lo);
        const hit = lineIntersect(pA, A.u, pB, B.u);
        if (hit && hit.t > 0 && hit.u > 0) {
          info = { t: hit.t, u: hit.u, q: addScaled(pA, A.u, hit.t) };
          tReq[i] = Math.max(tReq[i], hit.t);
          tReq[(i + 1) % n] = Math.max(tReq[(i + 1) % n], hit.u);
        }
      }
      cornerInfo.push(info);
    }
    const trims = legsRaw.map((L, i) => {
      if (jd.medianOpening) return 9;
      const halfW = Math.max(Math.abs(L.lo), Math.abs(L.ro));
      return Math.min(Math.max(tReq[i] + R, 3, n === 2 ? 2 : halfW * 0.3), L.raw.L * 0.45);
    });
    // junction elevation
    const usesTerrain = legsRaw.some((l) => l.raw.def.elev === 'terrain');
    J.y = jd.elev ?? (usesTerrain ? avgTerrain(J.p, 12) : 0);
    legsRaw.forEach((L, i) => {
      const leg: Leg = {
        j: J, idx: i, road: null as unknown as Road, end: L.end, u: L.u, n: rightN(L.u), lo: L.lo, ro: L.ro,
        swL: L.swL, swR: L.swR, trim: trims[i], angle: L.angle, control: 'none', incoming: [], outgoing: [],
        crosswalk: null, ntor: false, group: 0,
      };
      (leg as unknown as { raw: Raw }).raw = L.raw;
      J.legs.push(leg);
    });
    // polygon & corners
    const poly: V2[] = [];
    for (let i = 0; i < n; i++) {
      const A = J.legs[i], B = J.legs[(i + 1) % n];
      const aL = addScaled(addScaled(J.p, A.u, A.trim), A.n, A.lo);
      const aR = addScaled(addScaled(J.p, A.u, A.trim), A.n, A.ro);
      poly.push(aL, aR);
      if (n === 1) {
        // cul-de-sac bulb
        const c = addScaled(J.p, A.u, -2);
        const r = Math.max(A.ro, -A.lo) + 6;
        const a0 = angleOf(sub(aR, c)), a1 = a0 + Math.PI * 2 - (angleOf(sub(aR, c)) - angleOf(sub(aL, c)) + Math.PI * 2) % (Math.PI * 2);
        const arc: V2[] = [];
        const steps = 20;
        for (let k = 1; k < steps; k++) {
          const a = lerp(a0, a1, k / steps);
          arc.push(V(c.x + Math.cos(a) * r, c.z + Math.sin(a) * r));
        }
        poly.push(...arc);
        J.corners.push({ inner: [aR, ...arc, aL], outer: [addScaled(aR, A.n, A.swR), ...arc.map((p) => addScaled(c, norm(sub(p, c)), r + (A.swR || 2))), addScaled(aL, A.n, -A.swL)], legA: 0, legB: 0, straight: false, mid: arc[steps >> 1] });
        J.radius = r + 4;
        continue;
      }
      const bL = addScaled(addScaled(J.p, B.u, B.trim), B.n, B.lo);
      const ci = cornerInfo[i];
      const oA = addScaled(aR, A.n, A.swR), oB = addScaled(bL, B.n, -B.swL);
      let inner: V2[], outer: V2[], straight = false;
      if (ci.q) {
        inner = quadBezier(aR, ci.q, bL, 8);
        const pAo = addScaled(J.p, A.n, A.ro + A.swR), pBo = addScaled(J.p, B.n, B.lo - B.swL);
        const hit = lineIntersect(pAo, A.u, pBo, B.u);
        const qo = hit && hit.t > 0 && hit.u > 0 ? addScaled(pAo, A.u, hit.t) : ci.q;
        outer = quadBezier(oA, qo, oB, 8);
      } else {
        inner = [aR, bL]; outer = [oA, oB]; straight = true;
      }
      for (let k = 1; k < inner.length - 1; k++) poly.push(inner[k]);
      J.corners.push({ inner, outer, legA: i, legB: (i + 1) % n, straight, mid: lerpMid(inner, outer) });
    }
    J.poly = poly;
    J.radius = Math.max(J.radius, ...poly.map((p) => dist(p, J.p)));
  }

  // ---- roads (trimmed)
  for (const raw of raws) {
    const def = raw.def;
    const legA = def.a !== null ? w.junctions[def.a].legs.find((l) => (l as unknown as { raw: Raw }).raw === raw && l.end === 'a')! : null;
    const legB = def.b !== null ? w.junctions[def.b].legs.find((l) => (l as unknown as { raw: Raw }).raw === raw && l.end === 'b')! : null;
    const trimA = legA?.trim ?? 0, trimB = legB?.trim ?? 0;
    const pts = cutPoly(raw.pts, raw.cum, trimA, raw.L - trimB);
    const cum = cumLengths(pts);
    const L = cum[cum.length - 1];
    const dirs = vertexDirs(pts);
    // elevation
    let ys: number[];
    const ya = def.a !== null ? w.junctions[def.a].y : null;
    const yb = def.b !== null ? w.junctions[def.b].y : null;
    if (typeof def.elev === 'number') ys = pts.map(() => def.elev as number);
    else if (typeof def.elev === 'function') {
      const f = def.elev;
      ys = pts.map((p, i) => f(p, cum[i] + trimA, raw.L));
    } else if (def.elev === 'terrain') {
      const nat = pts.map((p) => naturalHeight(p.x, p.z));
      ys = smoothArr(nat, cum, 45);
      ys = smoothArr(ys, cum, 30);
    } else {
      const y0 = ya ?? 0, y1 = yb ?? 0;
      ys = pts.map((_, i) => lerp(y0, y1, cum[i] / (L || 1)));
    }
    // blend to junction elevations
    if (ya !== null) ys = ys.map((y, i) => lerp(ya, y, smoothstep(0, 30, cum[i])));
    if (yb !== null) ys = ys.map((y, i) => lerp(yb, y, smoothstep(0, 30, L - cum[i])));
    const items = def.profile.items;
    const nI = items.length;
    const edges: Float32Array[] = [];
    for (let k = 0; k <= nI; k++) edges.push(new Float32Array(pts.length));
    // anchor = first item without a taper; tapered items grow away from it
    let anchor = items.findIndex((it) => !it.taperIn && !it.taperOut);
    if (anchor < 0) anchor = 0;
    let anchorLeft = def.profile.left;
    for (let k = 0; k < anchor; k++) anchorLeft += items[k].w;
    const widthAt = (k: number, i: number) => {
      const it = items[k];
      let wd = it.w;
      if (it.taperIn) wd *= smoothstep(0, it.taperIn, cum[i]);
      if (it.taperOut) wd *= smoothstep(0, it.taperOut, L - cum[i]);
      return wd;
    };
    for (let i = 0; i < pts.length; i++) {
      edges[anchor][i] = anchorLeft;
      for (let k = anchor - 1; k >= 0; k--) edges[k][i] = edges[k + 1][i] - widthAt(k, i);
      for (let k = anchor; k < nI; k++) edges[k + 1][i] = edges[k][i] + widthAt(k, i);
    }
    const bounds: Boundary[] = [];
    for (let k = 0; k <= nI; k++) bounds.push(boundaryBetween(items[k - 1] ?? null, items[k] ?? null, def.profile));
    const road: Road = {
      id: def.id, def, name: def.name, pts, cum, len: L, dirs, ys, items, edges, bounds, lanes: [], trimA, trimB,
      ja: def.a !== null ? w.junctions[def.a] : null, jb: def.b !== null ? w.junctions[def.b] : null, legA, legB,
      speed: def.profile.speed, district: def.district, swL: def.profile.sidewalkL, swR: def.profile.sidewalkR,
      minY: Math.min(...ys), maxY: Math.max(...ys),
    };
    if (legA) legA.road = road;
    if (legB) legB.road = road;
    w.roads.push(road);

    // lanes per item
    for (let k = 0; k < nI; k++) {
      const it = items[k];
      const centre = (i: number) => (edges[k][i] + edges[k + 1][i]) / 2;
      let lp = pts.map((p, i) => addScaled(p, rightN(dirs[i]), centre(i)));
      let lys = ys.slice();
      let lws = pts.map((_, i) => edges[k + 1][i] - edges[k][i]);
      if (it.dir === -1) { lp = lp.reverse(); lys = lys.reverse(); lws = lws.reverse(); }
      const lcum = cumLengths(lp);
      const lane: Lane = {
        id: w.lanes.length, kind: it.kind, road, item: k, junction: null, dir: it.dir, pts: lp, cum: lcum,
        len: lcum[lcum.length - 1], ys: lys, ws: lws, speed: def.profile.speed, next: [], prev: [], left: null, right: null,
        leftB: it.dir === -1 ? mirror(bounds[k + 1]) : bounds[k], rightB: it.dir === -1 ? mirror(bounds[k]) : bounds[k + 1],
        endJ: null, endLeg: null, stopS: -1, startJ: null, startLeg: null, moves: new Set(), forcedTurn: !!it.turn,
        move: null, fromLeg: null, toLeg: null, conflicts: [], stops: [], drivable: isTravel(it.kind), district: def.district,
      };
      road.lanes.push(lane);
      w.lanes.push(lane);
    }
    // adjacency
    for (let k = 0; k < nI; k++) {
      const ln = road.lanes[k], it = items[k];
      if (!ln.drivable) continue;
      const nb = (kk: number) => {
        const o = road.lanes[kk];
        if (!o || !o.drivable || items[kk].dir !== it.dir) return null;
        const b = bounds[Math.max(k, kk)];
        return b.curb ? null : o;
      };
      if (it.dir === 1) { ln.left = nb(k - 1); ln.right = nb(k + 1); }
      else if (it.dir === -1) { ln.left = nb(k + 1); ln.right = nb(k - 1); }
    }
  }

  // ---- legs: lanes, control, crosswalks
  for (const J of w.junctions) {
    const jd = J.def;
    if (!J.name) J.name = [...new Set(J.legs.map((l) => l.road.name))].join(' & ');
    for (const leg of J.legs) {
      const road = leg.road;
      const nI = road.items.length;
      const order = (dirWanted: 1 | -1, ascending: boolean) => {
        const ls: Lane[] = [];
        for (let k = 0; k < nI; k++) if (road.items[k].dir === dirWanted && road.lanes[k].drivable) ls.push(road.lanes[k]);
        return ascending ? ls : ls.reverse();
      };
      if (leg.end === 'b') { leg.incoming = order(1, true); leg.outgoing = order(-1, false); }
      else { leg.incoming = order(-1, false); leg.outgoing = order(1, true); }
      // control
      let c: Control;
      if (J.control === 'roundabout') c = 'none';
      else c = jd.legControl?.[road.id] ?? (J.control as Control);
      leg.control = c;
      leg.ntor = !!jd.ntor || !!jd.ntorRoads?.includes(road.id);
      for (const l of leg.incoming) { l.endJ = J; l.endLeg = leg; }
      for (const l of leg.outgoing) { l.startJ = J; l.startLeg = leg; }
      // crosswalk
      const hasWalk = (jd.crosswalks ?? true) && !J.roundabout && !road.def.freeway && !road.def.ramp && (leg.swL > 0 || leg.swR > 0) && J.legs.length > 2;
      if (hasWalk) {
        const d = leg.trim + 2;
        const base = addScaled(J.p, leg.u, d);
        const a = addScaled(base, leg.n, leg.lo), b = addScaled(base, leg.n, leg.ro);
        const cw: Crosswalk = {
          id: w.crosswalks.length, a, b, y: J.y, dir: norm(sub(b, a)), road, leg, junction: J,
          school: !!jd.schoolXing, signal: J.control === 'signal', width: 3,
        };
        leg.crosswalk = cw;
        w.crosswalks.push(cw);
      }
    }
    // ring roles for roundabouts
    if (J.roundabout) {
      for (const leg of J.legs) {
        const oneway = leg.road.items.every((it) => it.dir !== -1) || leg.road.items.every((it) => it.dir !== 1);
        if (!oneway) { leg.ringRole = 'approach'; leg.control = 'yield'; }
        else leg.ringRole = leg.incoming.length ? 'in' : 'out';
      }
    }
    // stop lines
    for (const leg of J.legs) {
      const back = leg.crosswalk ? 4.6 : leg.control === 'yield' && J.roundabout ? 1.5 : 1.0;
      for (const l of leg.incoming) l.stopS = Math.max(0.5, l.len - back);
    }
    // signal groups (axes)
    const g = new Array(J.legs.length).fill(-1);
    let gi = 0;
    for (let i = 0; i < J.legs.length; i++) {
      if (g[i] >= 0) continue;
      g[i] = gi;
      for (let k = i + 1; k < J.legs.length; k++) {
        if (g[k] >= 0) continue;
        const dA = Math.abs(wrapAngle(J.legs[i].angle - J.legs[k].angle));
        if (dA > (150 * Math.PI) / 180) { g[k] = gi; break; }
      }
      gi++;
    }
    J.legs.forEach((l, i) => (l.group = g[i]));
    buildConnectors(w, J);
  }

  // ---- conflicts
  for (const J of w.junctions) computeConflicts(J);

  // ---- free-end lane links
  linkFreeEnds(w);

  // ---- lane stops: rail, meters, mid-block crosswalks
  for (const road of w.roads) {
    for (const f of road.def.features) {
      if (f.kind === 'xwalk') {
        const s = clamp(f.s - road.trimA, 1, road.len - 1);
        const p = polyAt(road.pts, road.cum, s);
        const d = V(p.dx, p.dz), n = rightN(d);
        const c = V(p.x, p.z);
        const a = addScaled(c, n, road.edges[0][p.i]), b = addScaled(c, n, road.edges[road.items.length][p.i]);
        const cw: Crosswalk = { id: w.crosswalks.length, a, b, y: interpArr(road.ys, road.cum, s), dir: norm(sub(b, a)), road, leg: null, junction: null, school: !!f.school, signal: false, width: 3 };
        w.crosswalks.push(cw);
        for (const l of road.lanes) {
          if (!l.drivable) continue;
          const ls = l.dir === 1 ? s : l.len - s;
          l.stops.push({ s: ls - 3, kind: 'xwalk', ref: cw.id });
        }
      } else if (f.kind === 'meter') {
        const s = clamp(f.s - road.trimA, 1, road.len - 1);
        for (const l of road.lanes) if (l.drivable) l.stops.push({ s: l.dir === 1 ? s : l.len - s, kind: 'meter', ref: road.id });
      }
    }
  }
  if (w.railroad) {
    for (const l of w.lanes) {
      if (!l.drivable) continue;
      for (let i = 0; i < l.pts.length - 1; i++) {
        for (let k = 0; k < w.railroad.length - 1; k++) {
          const hit = segIntersect(l.pts[i], l.pts[i + 1], w.railroad[k], w.railroad[k + 1]);
          if (hit) {
            const s = l.cum[i] + hit.t * (l.cum[i + 1] - l.cum[i]);
            l.stops.push({ s: Math.max(0.5, s - 7), kind: 'rail', ref: Math.round(s) });
          }
        }
      }
    }
  }
  for (const l of w.lanes) l.stops.sort((a, b) => a.s - b.s);

  // ---- terrain (after roads, flattened)
  buildTerrain(w);

  // ---- spatial indices
  for (const road of w.roads) {
    const maxOff = Math.max(Math.abs(road.def.profile.left), Math.abs(road.edges[road.items.length][0])) + Math.max(road.swL, road.swR) + 3;
    for (let i = 0; i < road.pts.length - 1; i++) {
      const a = road.pts[i], b = road.pts[i + 1];
      w.roadGrid.insertBox(Math.min(a.x, b.x) - maxOff, Math.min(a.z, b.z) - maxOff, Math.max(a.x, b.x) + maxOff, Math.max(a.z, b.z) + maxOff, { road, i });
    }
  }
  for (const J of w.junctions) {
    const xs = J.poly.map((p) => p.x), zs = J.poly.map((p) => p.z);
    w.junctionGrid.insertBox(Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs), J);
    for (const c of J.corners) {
      const poly = [...c.inner, ...c.outer.slice().reverse()];
      w.cornerPolys.push(poly);
      const pxs = poly.map((p) => p.x), pzs = poly.map((p) => p.z);
      w.sidewalkGrid.insertBox(Math.min(...pxs), Math.min(...pzs), Math.max(...pxs), Math.max(...pzs), poly);
    }
  }
  for (const lot of w.lots) {
    const xs = lot.poly.map((p) => p.x), zs = lot.poly.map((p) => p.z);
    w.lotGrid.insertBox(Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs), lot);
  }
  for (const l of w.lanes) {
    if (!l.drivable || l.kind === 'connector') continue;
    const m = l.pts[l.pts.length >> 1];
    w.laneCells.insertBox(m.x, m.z, m.x, m.z, l);
  }

  buildPedGraph(w);
  if (populate) populate(w);
  buildObstacles(w);
  return w;
}

/** Distance from p to the nearest paved/sidewalk surface (negative = inside one). */
export function clearance(w: World, p: V2, search = 30): number {
  let best = search;
  const seen = new Set<{ road: Road; i: number }>();
  w.roadGrid.queryBox(p.x - search, p.z - search, p.x + search, p.z + search, seen);
  for (const { road, i } of seen) {
    const a = road.pts[i], b = road.pts[i + 1];
    const abx = b.x - a.x, abz = b.z - a.z;
    const l2 = abx * abx + abz * abz || 1;
    const t = clamp(((p.x - a.x) * abx + (p.z - a.z) * abz) / l2, 0, 1);
    const qx = a.x + abx * t, qz = a.z + abz * t;
    const l = Math.sqrt(l2);
    const side = (abx * (p.z - a.z) - abz * (p.x - a.x)) / l;
    const along = Math.hypot(p.x - qx, p.z - qz);
    const lo = road.edges[0][i] - road.swL, hi = road.edges[road.items.length][i] + road.swR;
    let d: number;
    if (Math.abs(along - Math.abs(side)) > 0.5) d = along - Math.max(Math.abs(lo), Math.abs(hi));
    else d = side < lo ? lo - side : side > hi ? side - hi : -Math.min(side - lo, hi - side);
    if (d < best) best = d;
  }
  const js = new Set<Junction>();
  w.junctionGrid.queryBox(p.x - search, p.z - search, p.x + search, p.z + search, js);
  for (const J of js) {
    const d = dist(p, J.p) - J.radius - 3;
    if (d < best) best = d;
  }
  for (const lot of w.lots) {
    const xs = lot.poly.map((q) => q.x), zs = lot.poly.map((q) => q.z);
    const dx = Math.max(Math.min(...xs) - p.x, 0, p.x - Math.max(...xs));
    const dz = Math.max(Math.min(...zs) - p.z, 0, p.z - Math.max(...zs));
    const d = dx === 0 && dz === 0 ? -1 : Math.hypot(dx, dz);
    if (d < best) best = d;
  }
  if (w.railroad && Math.abs(p.z - w.railroad[0].z) < 8) best = Math.min(best, Math.abs(p.z - w.railroad[0].z) - 8);
  return best;
}

function lerpMid(inner: V2[], outer: V2[]): V2 {
  const a = inner[inner.length >> 1], b = outer[outer.length >> 1];
  return V((a.x + b.x) / 2, (a.z + b.z) / 2);
}

function avgTerrain(p: V2, r: number) {
  let s = 0, n = 0;
  for (let dx = -r; dx <= r; dx += r) for (let dz = -r; dz <= r; dz += r) { s += naturalHeight(p.x + dx, p.z + dz); n++; }
  return s / n;
}

function resampleCorners(ctrl: V2[], step: number): V2[] {
  return resample(ctrl, step);
}

function cutPoly(pts: V2[], cum: number[], s0: number, s1: number): V2[] {
  const out: V2[] = [];
  const a = polyAt(pts, cum, s0);
  out.push(V(a.x, a.z));
  for (let i = 0; i < pts.length; i++) if (cum[i] > s0 + 0.3 && cum[i] < s1 - 0.3) out.push(pts[i]);
  const b = polyAt(pts, cum, s1);
  out.push(V(b.x, b.z));
  return out.length < 2 ? [V(a.x, a.z), V(b.x, b.z)] : out;
}

// ---------------- connectors ----------------

export function classify(J: Junction, from: Leg, to: Leg): Move | null {
  if (J.roundabout) {
    if (from === to) return null;
    if (from.ringRole === 'approach' && to.ringRole === 'out') return 'R';
    if (from.ringRole === 'in' && to.ringRole === 'approach') return 'R';
    if (from.ringRole === 'in' && to.ringRole === 'out') return 'S';
    return null;
  }
  if (from === to) return J.legs.length === 1 ? 'U' : null;
  const inDir = scale(from.u, -1);
  const a = wrapAngle(angleOf(to.u) - angleOf(inDir));
  if (Math.abs(a) < (35 * Math.PI) / 180) return 'S';
  if (Math.abs(a) > (160 * Math.PI) / 180) return null;
  return a > 0 ? 'R' : 'L';
}

function buildConnectors(w: World, J: Junction) {
  for (const from of J.legs) {
    if (!from.incoming.length) continue;
    const targets: { to: Leg; move: Move }[] = [];
    for (const to of J.legs) {
      if (!to.outgoing.length) continue;
      const m = classify(J, from, to);
      if (m) targets.push({ to, move: m });
    }
    const hasS = targets.some((t) => t.move === 'S');
    const lanes = from.incoming;
    const unforced = lanes.filter((l) => !l.forcedTurn);
    const forcedL = lanes.some((l) => l.forcedTurn && from.road.items[l.item].turn?.includes('L'));
    const allowed = new Map<Lane, Set<Move>>();
    for (const l of lanes) {
      const set = new Set<Move>();
      if (l.forcedTurn) for (const m of from.road.items[l.item].turn!) set.add(m);
      allowed.set(l, set);
    }
    const m = unforced.length;
    if (m > 0) {
      if (hasS) {
        for (const l of unforced) allowed.get(l)!.add('S');
        if (!forcedL) allowed.get(unforced[0])!.add('L');
        allowed.get(unforced[m - 1])!.add('R');
      } else {
        const hasL = targets.some((t) => t.move === 'L' || t.move === 'U');
        const hasR = targets.some((t) => t.move === 'R');
        if (m === 1 || !hasL || !hasR) {
          for (const l of unforced) { if (hasL) { allowed.get(l)!.add('L'); allowed.get(l)!.add('U'); } if (hasR) allowed.get(l)!.add('R'); }
        } else {
          const half = Math.ceil(m / 2);
          unforced.forEach((l, i) => allowed.get(l)!.add(i < half ? 'L' : 'R'));
        }
      }
    }
    for (const t of targets) {
      const doing = lanes.filter((l) => allowed.get(l)!.has(t.move));
      const outs = t.to.outgoing;
      doing.forEach((l, idx) => {
        let oi: number;
        if (t.move === 'L' || t.move === 'U') oi = Math.min(idx, outs.length - 1);
        else if (t.move === 'R') oi = Math.max(0, outs.length - 1 - (doing.length - 1 - idx));
        else {
          const p = unforced.indexOf(l);
          oi = Math.min(Math.max(p, 0), outs.length - 1);
        }
        makeConnector(w, J, l, outs[oi], from, t.to, t.move);
        l.moves.add(t.move);
      });
    }
  }
}

function makeConnector(w: World, J: Junction, a: Lane, b: Lane, from: Leg, to: Leg, move: Move) {
  const A = a.pts[a.pts.length - 1], B = b.pts[0];
  const da = norm(sub(A, a.pts[a.pts.length - 2])), db = norm(sub(b.pts[1], B));
  let pts: V2[];
  const d = dist(A, B);
  if (move === 'S' && dot(da, db) > 0.995) pts = resample([A, B], 2);
  else {
    const hit = lineIntersect(A, da, B, scale(db, -1));
    if (hit && hit.t > 0.5 && hit.u > 0.5 && hit.t < d * 1.5 && hit.u < d * 1.5) {
      const k = 0.55;
      pts = resample(bezier(A, addScaled(A, da, hit.t * k), addScaled(B, db, -hit.u * k), B, 24), 1.5);
    } else {
      const k = move === 'U' ? d * 1.1 + 6 : d * 0.4;
      pts = resample(bezier(A, addScaled(A, da, k), addScaled(B, db, -k), B, 24), 1.5);
    }
  }
  const cum = cumLengths(pts);
  const lane: Lane = {
    id: w.lanes.length, kind: 'connector', road: null, item: -1, junction: J, dir: 1, pts, cum, len: cum[cum.length - 1],
    ys: pts.map(() => J.y), ws: pts.map(() => Math.max(a.ws[a.ws.length - 1], 3.2)), speed: a.speed, next: [b], prev: [a],
    left: null, right: null, leftB: { stripes: [] }, rightB: { stripes: [] }, endJ: null, endLeg: null, stopS: -1,
    startJ: null, startLeg: null, moves: new Set(), forcedTurn: false, move, fromLeg: from, toLeg: to, conflicts: [],
    stops: [], drivable: true, district: J.district,
  };
  a.next.push(lane);
  b.prev.push(lane);
  J.connectors.push(lane);
  w.lanes.push(lane);
}

function computeConflicts(J: Junction) {
  const cs = J.connectors;
  for (let i = 0; i < cs.length; i++) {
    for (let k = i + 1; k < cs.length; k++) {
      const A = cs[i], B = cs[k];
      if (A.fromLeg === B.fromLeg && A.next[0] !== B.next[0]) continue;
      if (A.prev[0] === B.prev[0]) continue;
      let found = false;
      if (A.next[0] === B.next[0]) {
        A.conflicts.push({ lane: B, s: A.len, os: B.len });
        B.conflicts.push({ lane: A, s: B.len, os: A.len });
        continue;
      }
      for (let p = 0; p < A.pts.length - 1 && !found; p++) {
        for (let q = 0; q < B.pts.length - 1; q++) {
          const hit = segIntersect(A.pts[p], A.pts[p + 1], B.pts[q], B.pts[q + 1]);
          if (hit) {
            const sa = A.cum[p] + hit.t * (A.cum[p + 1] - A.cum[p]);
            const sb = B.cum[q] + hit.u * (B.cum[q + 1] - B.cum[q]);
            A.conflicts.push({ lane: B, s: sa, os: sb });
            B.conflicts.push({ lane: A, s: sb, os: sa });
            found = true;
            break;
          }
        }
      }
      // near-parallel paths that come very close (e.g. opposing lefts) - ignore
    }
  }
}

function linkFreeEnds(w: World) {
  const starts = new Grid<Lane>(4);
  for (const l of w.lanes) {
    if (!l.drivable || l.kind === 'connector') continue;
    if (l.startJ) continue;
    const p = l.pts[0];
    starts.insertBox(p.x, p.z, p.x, p.z, l);
  }
  for (const l of w.lanes) {
    if (!l.drivable || l.kind === 'connector' || l.endJ) continue;
    const p = l.pts[l.pts.length - 1];
    const d = norm(sub(p, l.pts[l.pts.length - 2]));
    const cand = new Set<Lane>();
    starts.queryBox(p.x - 1.5, p.z - 1.5, p.x + 1.5, p.z + 1.5, cand);
    for (const o of cand) {
      if (o === l || o.road === l.road) continue;
      const q = o.pts[0];
      const od = norm(sub(o.pts[1], q));
      if (dist(p, q) < 1.2 && dot(d, od) > 0.9 && Math.abs(l.ys[l.ys.length - 1] - o.ys[0]) < 1) {
        l.next.push(o); o.prev.push(l);
      }
    }
  }
}

// ---------------- terrain ----------------

function buildTerrain(w: World) {
  const T = new TerrainGrid(-1900, 1900, 20);
  const n = T.n;
  const best = new Float32Array(n * n).fill(1e9);
  const target = new Float32Array(n * n);
  const rad = new Float32Array(n * n);
  for (const road of w.roads) {
    const hw = Math.max(Math.abs(road.def.profile.left), Math.abs(road.edges[road.items.length][0])) + Math.max(road.swL, road.swR);
    const R1 = hw + T.cell * 1.5;
    const R2 = R1 + 28;
    for (let i = 0; i < road.pts.length; i++) {
      const p = road.pts[i], y = road.ys[i];
      const nat = naturalHeight(p.x, p.z);
      if (y - nat > 1.5 && (road.def.freeway || road.def.ramp || road.def.bridge)) continue;
      const ix0 = Math.floor((p.x - R2 - T.min) / T.cell), ix1 = Math.ceil((p.x + R2 - T.min) / T.cell);
      const iz0 = Math.floor((p.z - R2 - T.min) / T.cell), iz1 = Math.ceil((p.z + R2 - T.min) / T.cell);
      for (let iz = Math.max(0, iz0); iz <= Math.min(n - 1, iz1); iz++)
        for (let ix = Math.max(0, ix0); ix <= Math.min(n - 1, ix1); ix++) {
          const k = iz * n + ix;
          const d = Math.hypot(T.vx(ix) - p.x, T.vx(iz) - p.z);
          if (d < best[k] && d < R2) { best[k] = d; target[k] = y; rad[k] = R1; }
        }
    }
  }
  for (const J of w.junctions) {
    const R1 = J.radius + T.cell * 1.5, R2 = R1 + 28;
    const ix0 = Math.floor((J.p.x - R2 - T.min) / T.cell), ix1 = Math.ceil((J.p.x + R2 - T.min) / T.cell);
    const iz0 = Math.floor((J.p.z - R2 - T.min) / T.cell), iz1 = Math.ceil((J.p.z + R2 - T.min) / T.cell);
    for (let iz = Math.max(0, iz0); iz <= Math.min(n - 1, iz1); iz++)
      for (let ix = Math.max(0, ix0); ix <= Math.min(n - 1, ix1); ix++) {
        const k = iz * n + ix;
        const d = Math.hypot(T.vx(ix) - J.p.x, T.vx(iz) - J.p.z) - J.radius * 0.5;
        if (d < best[k]) { best[k] = Math.max(0, d); target[k] = J.y; rad[k] = R1 - J.radius * 0.5; }
      }
  }
  for (let k = 0; k < n * n; k++) {
    if (best[k] > 1e8) continue;
    const t = smoothstep(rad[k], rad[k] + 28, best[k]);
    T.h[k] = lerp(target[k] - 0.14, T.h[k], t);
  }
  w.terrain = T;
}

// ---------------- pedestrians ----------------

function buildPedGraph(w: World) {
  const cornerNode = new Map<string, number>();
  const node = (J: Junction, ci: number) => {
    const key = `${J.id}:${ci}`;
    let id = cornerNode.get(key);
    if (id === undefined) {
      id = w.pedNodes.length;
      w.pedNodes.push({ id, p: J.corners[ci].mid, y: J.y + 0.15, edges: [] });
      cornerNode.set(key, id);
    }
    return id;
  };
  const addEdge = (a: number, b: number, pts: V2[], cw: Crosswalk | null) => {
    const e: PedEdge = { id: w.pedEdges.length, a, b, pts, crosswalk: cw, len: cumLengths(pts).pop()! };
    w.pedEdges.push(e);
    w.pedNodes[a].edges.push(e); w.pedNodes[b].edges.push(e);
  };
  for (const J of w.junctions) {
    if (J.corners.length < 2) continue;
    const n = J.legs.length;
    for (let i = 0; i < n; i++) {
      const leg = J.legs[i];
      if (!leg.crosswalk) continue;
      // corners adjacent to leg i: (i-1,i) has index i-1 ; (i,i+1) has index i
      const cPrev = (i - 1 + n) % n, cNext = i;
      const a = node(J, cPrev), b = node(J, cNext);
      const cw = leg.crosswalk;
      const pa = addScaled(cw.a, cw.dir, -0.8), pb = addScaled(cw.b, cw.dir, 0.8);
      addEdge(a, b, [w.pedNodes[a].p, pa, pb, w.pedNodes[b].p], cw);
    }
  }
  for (const road of w.roads) {
    if (!road.ja || !road.jb || road.ja.corners.length < 2 || road.jb.corners.length < 2) continue;
    const legA = road.legA!, legB = road.legB!;
    const nA = road.ja.legs.length, nB = road.jb.legs.length;
    for (const side of [1, -1] as const) {
      const sw = side === 1 ? road.swR : road.swL;
      if (sw <= 0) continue;
      // ref-right side: at end a (outward = ref) it's the corner (idx, idx+1); at end b it's (idx-1, idx)
      const ca = side === 1 ? legA.idx : (legA.idx - 1 + nA) % nA;
      const cb = side === 1 ? (legB.idx - 1 + nB) % nB : legB.idx;
      const a = node(road.ja, ca), b = node(road.jb, cb);
      const off = (i: number) => side === 1 ? road.edges[road.items.length][i] + sw / 2 : road.edges[0][i] - sw / 2;
      const mid: V2[] = [];
      for (let i = 0; i < road.pts.length; i += 3) mid.push(addScaled(road.pts[i], rightN(road.dirs[i]), off(i)));
      addEdge(a, b, [w.pedNodes[a].p, ...mid, w.pedNodes[b].p], null);
    }
  }
}

// ---------------- obstacles ----------------

function buildObstacles(w: World) {
  const add = (o: Obstacle) => {
    w.obstacles.push(o);
    const r = o.kind === 'circle' ? o.r : o.kind === 'seg' ? 0.5 : Math.hypot(o.hw, o.hd);
    if (o.kind === 'seg') {
      w.obstacleGrid.insertBox(Math.min(o.a!.x, o.b!.x) - r, Math.min(o.a!.z, o.b!.z) - r, Math.max(o.a!.x, o.b!.x) + r, Math.max(o.a!.z, o.b!.z) + r, o);
    } else w.obstacleGrid.insertBox(o.p.x - r, o.p.z - r, o.p.x + r, o.p.z + r, o);
  };
  for (const b of w.buildings) {
    const y0 = w.terrain.heightAt(b.p.x, b.p.z);
    add({ kind: 'box', p: b.p, hw: b.w / 2, hd: b.d / 2, rot: b.rot, r: 0, tag: 'building', y0: y0 - 1, y1: y0 + b.h });
  }
  for (const t of w.trees) {
    const y0 = w.terrain.heightAt(t.p.x, t.p.z);
    add({ kind: 'circle', p: t.p, hw: 0, hd: 0, rot: 0, r: 0.35 * t.s, tag: 'tree', y0: y0 - 1, y1: y0 + 6 });
  }
  for (const c of w.parked) {
    add({ kind: 'box', p: c.p, hw: 2.25, hd: 0.92, rot: c.h, r: 0, tag: 'parked car', y0: -1, y1: 3 });
  }
  for (const p of w.props) {
    if (p.kind === 'cone' || p.kind === 'barrel') add({ kind: 'circle', p: p.p, hw: 0, hd: 0, rot: 0, r: 0.3, tag: 'traffic cone', y0: -1, y1: 2 });
    if (p.kind === 'hydrant') add({ kind: 'circle', p: p.p, hw: 0, hd: 0, rot: 0, r: 0.25, tag: 'fire hydrant', y0: -1, y1: 2 });
    if (p.kind === 'streetlight') add({ kind: 'circle', p: p.p, hw: 0, hd: 0, rot: 0, r: 0.2, tag: 'light pole', y0: -1, y1: 9 });
    if (p.kind === 'worker') add({ kind: 'circle', p: p.p, hw: 0, hd: 0, rot: 0, r: 0.4, tag: 'road worker', y0: -1, y1: 2 });
  }
  // barriers on elevated roads (skip points that lie on another road's pavement, e.g. ramp gores)
  for (const road of w.roads) {
    if (!(road.def.freeway || road.def.ramp || road.def.bridge || road.def.barrier)) continue;
    for (const side of [0, road.items.length]) {
      if (road.def.barrier === 'left' && side !== 0) continue;
      if (road.def.barrier === 'right' && side === 0) continue;
      let prev: V2 | null = null;
      for (let i = 0; i < road.pts.length; i++) {
        const elevated = road.ys[i] - naturalHeight(road.pts[i].x, road.pts[i].z) > 1.2;
        const off = road.edges[side][i] + (side === 0 ? -0.4 : 0.4);
        const p = addScaled(road.pts[i], rightN(road.dirs[i]), off);
        const onOther = (elevated || road.def.barrier) ? onOtherPavement(w, p, road, road.ys[i]) : true;
        if ((elevated || road.def.barrier) && !onOther) {
          if (prev && i % 2 === 0) {
            add({ kind: 'seg', p: prev, a: prev, b: p, hw: 0, hd: 0, rot: 0, r: 0.3, tag: 'barrier', y0: road.ys[i] - 1, y1: road.ys[i] + 1.2 });
            prev = p;
          } else if (!prev) prev = p;
        } else prev = null;
      }
    }
  }
}

/** Is p on the pavement of a road other than `self` at similar height? (used for gores) */
export function onOtherPavement(w: World, p: V2, self: Road, y: number): boolean {
  const cand = w.roadGrid.query(p.x, p.z);
  for (const { road, i } of cand) {
    if (road === self) continue;
    const a = road.pts[i], b = road.pts[i + 1];
    const abx = b.x - a.x, abz = b.z - a.z;
    const l2 = abx * abx + abz * abz || 1;
    const t = clamp(((p.x - a.x) * abx + (p.z - a.z) * abz) / l2, 0, 1);
    const l = Math.sqrt(l2);
    const d = (abx * (p.z - a.z) - abz * (p.x - a.x)) / l;
    const qx = a.x + abx * t, qz = a.z + abz * t;
    if (Math.hypot(p.x - qx, p.z - qz) - Math.abs(d) > 1) continue;
    const ry = road.ys[i] + (road.ys[i + 1] - road.ys[i]) * t;
    if (Math.abs(ry - y) > 2) continue;
    if (d >= road.edges[0][i] - 0.2 && d <= road.edges[road.items.length][i] + 0.2) return true;
  }
  for (const J of w.junctionGrid.query(p.x, p.z)) {
    if (Math.abs(J.y - y) < 2 && pointInPolySimple(p, J.poly)) return true;
  }
  return false;
}

function pointInPolySimple(p: V2, poly: V2[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.z > p.z) !== (b.z > p.z) && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

export { pointInPolySimple, add as v2add };
