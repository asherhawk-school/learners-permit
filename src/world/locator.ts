import { type V2, V, clamp, angleOf, projectPoly, wrapAngle } from '../util/math';
import type { ItemKind } from './types';
import type { LotDef } from './builder';
import { type World, type Road, type Lane, type Junction, pointInPolySimple } from './world';

export interface Loc {
  kind: 'road' | 'junction' | 'lot' | 'sidewalk' | 'offroad';
  y: number;
  road: Road | null; i: number; t: number; s: number; d: number;
  item: number; itemKind: ItemKind | null;
  lane: Lane | null;
  laneS: number; laneD: number; laneHeading: number; laneW: number;
  junction: Junction | null;
  lot: LotDef | null;
  onSidewalk: boolean;
  onMedian: boolean;
}

const seenRoads = new Set<{ road: Road; i: number }>();

/** Where is point p (near height yHint)? Picks the surface nearest below/at the car. */
export function locate(w: World, x: number, z: number, yHint: number): Loc {
  const p = V(x, z);
  const L: Loc = {
    kind: 'offroad', y: 0, road: null, i: 0, t: 0, s: 0, d: 0, item: -1, itemKind: null, lane: null,
    laneS: 0, laneD: 0, laneHeading: 0, laneW: 3.6, junction: null, lot: null, onSidewalk: false, onMedian: false,
  };
  let bestScore = Infinity;
  // junction boxes
  for (const J of w.junctionGrid.query(x, z)) {
    const dy = Math.abs(J.y - yHint);
    if (J.y > yHint + 2.5 || dy > 4) continue;
    if (!pointInPolySimple(p, J.poly)) continue;
    const score = dy - 0.5;
    if (score < bestScore) { bestScore = score; L.kind = 'junction'; L.junction = J; L.y = J.y; }
  }
  // roads
  const cand = w.roadGrid.query(x, z);
  for (const c of cand) {
    const road = c.road, i = c.i;
    const a = road.pts[i], b = road.pts[i + 1];
    const abx = b.x - a.x, abz = b.z - a.z;
    const l2 = abx * abx + abz * abz || 1;
    const tr = ((x - a.x) * abx + (z - a.z) * abz) / l2;
    if (tr < -0.02 || tr > 1.02) continue;
    const t = clamp(tr, 0, 1);
    const l = Math.sqrt(l2);
    const d = (abx * (z - a.z) - abz * (x - a.x)) / l;
    const nI = road.items.length;
    const e0 = road.edges[0][i] + (road.edges[0][i + 1] - road.edges[0][i]) * t;
    const eN = road.edges[nI][i] + (road.edges[nI][i + 1] - road.edges[nI][i]) * t;
    const lo = e0 - road.swL, hi = eN + road.swR;
    if (d < lo || d > hi) continue;
    const ry = road.ys[i] + (road.ys[i + 1] - road.ys[i]) * t;
    if (ry > yHint + 2.5) continue;
    const dy = Math.abs(ry - yHint);
    if (dy > 4) continue;
    const onPave = d >= e0 && d <= eN;
    const score = dy + (onPave ? 0 : 0.3);
    if (score >= bestScore) continue;
    bestScore = score;
    L.kind = onPave ? 'road' : 'sidewalk';
    L.junction = null;
    L.road = road; L.i = i; L.t = t; L.d = d; L.s = road.cum[i] + t * (road.cum[i + 1] - road.cum[i]);
    L.y = ry + (onPave ? 0 : 0.15);
    L.onSidewalk = !onPave;
    L.item = -1; L.itemKind = null; L.lane = null; L.onMedian = false;
    if (onPave) {
      for (let k = 0; k < nI; k++) {
        const ek0 = road.edges[k][i] + (road.edges[k][i + 1] - road.edges[k][i]) * t;
        const ek1 = road.edges[k + 1][i] + (road.edges[k + 1][i + 1] - road.edges[k + 1][i]) * t;
        if (d >= ek0 && d <= ek1 && ek1 - ek0 > 0.05) {
          L.item = k;
          const it = road.items[k];
          L.itemKind = it.kind;
          if (it.kind === 'median') { L.onMedian = true; L.y = ry + 0.18; }
          const ln = road.lanes[k];
          L.lane = ln;
          const dir = it.dir === -1 ? -1 : 1;
          const centre = (ek0 + ek1) / 2;
          L.laneD = (d - centre) * dir;
          L.laneW = ek1 - ek0;
          const h = angleOf(road.dirs[i]);
          L.laneHeading = dir === 1 ? h : wrapAngle(h + Math.PI);
          const N = road.pts.length;
          if (dir === 1) L.laneS = ln.cum[i] + t * (ln.cum[i + 1] - ln.cum[i]);
          else { const j = N - 2 - i; L.laneS = ln.cum[j] + (1 - t) * (ln.cum[j + 1] - ln.cum[j]); }
          break;
        }
      }
    }
  }
  seenRoads.clear();
  if (L.kind === 'road' || L.kind === 'junction') return L;
  // corner sidewalks
  for (const poly of w.sidewalkGrid.query(x, z)) {
    if (pointInPolySimple(p, poly)) {
      const ty = Math.max(0, w.terrain.heightAt(x, z));
      if (Math.abs(ty - yHint) < 3) { L.kind = 'sidewalk'; L.onSidewalk = true; L.y = Math.round(ty) + 0.15; return L; }
    }
  }
  if (L.kind === 'sidewalk') return L;
  for (const lot of w.lotGrid.query(x, z)) {
    if (pointInPolySimple(p, lot.poly)) { L.kind = 'lot'; L.lot = lot; L.y = 0.02; return L; }
  }
  L.y = w.terrain.heightAt(x, z);
  return L;
}

/** Best-matching lane among candidates (e.g. a junction's connectors), by distance + heading. */
export function matchLane(cands: Lane[], p: V2, heading: number, maxDist = 4): { lane: Lane; s: number; d: number } | null {
  let best: { lane: Lane; s: number; d: number } | null = null, bestScore = Infinity;
  for (const ln of cands) {
    const pr = projectPoly(ln.pts, ln.cum, p);
    if (pr.dist > maxDist) continue;
    const a = ln.pts[pr.i], b = ln.pts[Math.min(pr.i + 1, ln.pts.length - 1)];
    const hd = Math.abs(wrapAngle(angleOf(V(b.x - a.x, b.z - a.z)) - heading));
    const score = pr.dist + hd * 3;
    if (score < bestScore) { bestScore = score; best = { lane: ln, s: pr.s, d: pr.d }; }
  }
  return best;
}
