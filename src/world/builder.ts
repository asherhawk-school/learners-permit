import { V, type V2 } from '../util/math';
import type { Control, District, Item, JunctionDef, Profile, RoadDef, RoadFeature, SignDef, ZoneDef } from './types';

export interface BuildingDef { p: V2; w: number; d: number; h: number; rot: number; color: number; kind: 'tower' | 'house' | 'shop' | 'school' | 'civic' | 'warehouse'; roof?: number; label?: string; }
export interface TreeDef { p: V2; s: number; kind: 0 | 1 | 2; }
export interface LotDef { poly: V2[]; stalls: { p: V2; h: number; disabled?: boolean }[]; name: string; }
export interface ParkedCarDef { p: V2; h: number; color: number; }
export interface PropDef { kind: 'hydrant' | 'cone' | 'worker' | 'barrel' | 'streetlight' | 'bench' | 'busstop'; p: V2; h?: number; }

export interface TwoWayOpts {
  lanes?: number | [number, number];
  laneW?: number;
  center?: 'double' | 'dashed' | 'pass_fwd' | 'pass_bwd' | 'none' | 'twltl' | 'median' | 'double_double';
  centerW?: number;
  parking?: boolean;
  bike?: boolean;
  shoulder?: number;
  curb?: boolean;
  sidewalk?: number;
  speed: number;
  pocket?: 'fwd' | 'bwd';
  pocketW?: number;
}

export function twoWay(o: TwoWayOpts): Profile {
  const [nb, nf] = typeof o.lanes === 'number' ? [o.lanes, o.lanes] : (o.lanes ?? [1, 1]);
  const lw = o.laneW ?? 3.6;
  const left: Item[] = [], right: Item[] = [];
  // bwd side (dir -1), listed left→right means outermost first
  if (o.shoulder) left.push({ kind: 'shoulder', dir: -1, w: o.shoulder });
  if (o.parking) left.push({ kind: 'parking', dir: -1, w: 2.4 });
  if (o.bike) left.push({ kind: 'bike', dir: -1, w: 1.6 });
  for (let i = 0; i < nb; i++) left.push({ kind: 'drive', dir: -1, w: lw });
  for (let i = 0; i < nf; i++) right.push({ kind: 'drive', dir: 1, w: lw });
  if (o.bike) right.push({ kind: 'bike', dir: 1, w: 1.6 });
  if (o.parking) right.push({ kind: 'parking', dir: 1, w: 2.4 });
  if (o.shoulder) right.push({ kind: 'shoulder', dir: 1, w: o.shoulder });
  let center: Item[] = [];
  let cline: Profile['center'] = 'double';
  const c = o.center ?? 'double';
  if (c === 'twltl') center = [{ kind: 'twltl', dir: 0, w: o.centerW ?? 3.6 }];
  else if (c === 'median') center = [{ kind: 'median', dir: 0, w: o.centerW ?? 6 }];
  else cline = c;
  if (o.pocket) {
    center = [{ kind: 'drive', dir: o.pocket === 'fwd' ? 1 : -1, w: o.pocketW ?? 3.4, turn: ['L', 'U'] }];
    cline = 'double';
  }
  const items = [...left, ...center, ...right];
  const leftW = left.reduce((a, b) => a + b.w, 0);
  const cw = center.reduce((a, b) => a + b.w, 0);
  return {
    items, left: -(leftW + cw / 2), sidewalkL: o.sidewalk ?? 0, sidewalkR: o.sidewalk ?? 0,
    curb: o.curb ?? true, center: cline, speed: o.speed,
  };
}

export interface OneWayOpts {
  lanes: number;
  laneW?: number;
  parkingL?: boolean; parkingR?: boolean;
  bikeR?: boolean;
  shoulderL?: number; shoulderR?: number;
  curb?: boolean; sidewalk?: number;
  speed: number;
  align?: 'center' | 'left';
  hov?: boolean;
  extraR?: Item[];  // appended after travel lanes (before right shoulder)
  extraL?: Item[];
}

export function oneWay(o: OneWayOpts): Profile {
  const lw = o.laneW ?? 3.6;
  const items: Item[] = [];
  if (o.shoulderL) items.push({ kind: 'shoulder', dir: 1, w: o.shoulderL });
  if (o.parkingL) items.push({ kind: 'parking', dir: 1, w: 2.4 });
  if (o.extraL) items.push(...o.extraL);
  if (o.hov) items.push({ kind: 'hov', dir: 1, w: lw });
  for (let i = 0; i < o.lanes; i++) items.push({ kind: 'drive', dir: 1, w: lw });
  if (o.extraR) items.push(...o.extraR);
  if (o.bikeR) items.push({ kind: 'bike', dir: 1, w: 1.6 });
  if (o.parkingR) items.push({ kind: 'parking', dir: 1, w: 2.4 });
  if (o.shoulderR) items.push({ kind: 'shoulder', dir: 1, w: o.shoulderR });
  const total = items.reduce((a, b) => a + b.w, 0);
  return {
    items, left: o.align === 'left' ? 0 : -total / 2, sidewalkL: o.sidewalk ?? 0, sidewalkR: o.sidewalk ?? 0,
    curb: o.curb ?? true, center: 'none', speed: o.speed,
  };
}

export interface RoadOpts {
  name: string;
  pts?: V2[];          // intermediate control points
  start?: V2;          // when a is null
  end?: V2;            // when b is null
  smooth?: boolean;
  elev?: RoadDef['elev'];
  district?: District;
  noUturn?: boolean;
  freeway?: boolean;
  ramp?: boolean;
  bridge?: boolean;
  features?: RoadFeature[];
  barrier?: RoadDef['barrier'];
  culdesac?: 'a' | 'b';
}

export class MapBuilder {
  junctions: JunctionDef[] = [];
  roads: RoadDef[] = [];
  zones: ZoneDef[] = [];
  signs: SignDef[] = [];
  buildings: BuildingDef[] = [];
  trees: TreeDef[] = [];
  lots: LotDef[] = [];
  parked: ParkedCarDef[] = [];
  props: PropDef[] = [];
  railroad: V2[] | null = null;
  spawns: { name: string; p: V2; h: number; desc: string }[] = [];
  busStops: { road: number; s: number; side: 1 | -1 }[] = [];
  schoolBusRoute: number[] = [];
  bounds = { minX: -1800, maxX: 1800, minZ: -1800, maxZ: 1800 };

  junction(x: number, z: number, control: JunctionDef['control'], opts: Partial<JunctionDef> = {}): number {
    const id = this.junctions.length;
    this.junctions.push({
      id, name: opts.name ?? `J${id}`, p: V(x, z), control, district: opts.district ?? 'residential',
      crosswalks: opts.crosswalks ?? true, ...opts,
    } as JunctionDef);
    return id;
  }

  road(a: number | null, b: number | null, profile: Profile, o: RoadOpts): number {
    const id = this.roads.length;
    const start = a !== null ? this.junctions[a].p : o.start!;
    const end = b !== null ? this.junctions[b].p : o.end!;
    if (!start || !end) throw new Error(`road ${o.name} missing endpoint`);
    this.roads.push({
      id, name: o.name, ctrl: [start, ...(o.pts ?? []), end], smooth: o.smooth ?? false, a, b, profile,
      elev: o.elev, district: o.district ?? 'residential', noUturn: o.noUturn, freeway: o.freeway, ramp: o.ramp,
      bridge: o.bridge, features: o.features ?? [], barrier: o.barrier, culdesac: o.culdesac,
    });
    return id;
  }

  /** Chain of roads through a list of junctions with the same profile. */
  chain(js: number[], profile: Profile | ((i: number) => Profile), o: RoadOpts): number[] {
    const ids: number[] = [];
    for (let i = 0; i < js.length - 1; i++) {
      ids.push(this.road(js[i], js[i + 1], typeof profile === 'function' ? profile(i) : profile, { ...o }));
    }
    return ids;
  }

  setLegControl(j: number, road: number, c: Control) {
    const J = this.junctions[j];
    J.legControl = J.legControl ?? {};
    J.legControl[road] = c;
  }

  zoneRect(kind: ZoneDef['kind'], x0: number, z0: number, x1: number, z1: number, extra: Partial<ZoneDef> = {}) {
    this.zones.push({ kind, poly: [V(x0, z0), V(x1, z0), V(x1, z1), V(x0, z1)], ...extra });
  }
}
