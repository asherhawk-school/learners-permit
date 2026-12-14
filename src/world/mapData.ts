// The town of "Valle Verde, CA" — every road type a learner meets.
import { MapBuilder, twoWay, oneWay, type RoadOpts } from './builder';
import { V, type V2, smoothPath, resample, cumLengths, smoothArr, interpArr, curveBetween, arcPts, smoothstep } from '../util/math';
import { naturalHeight } from './terrain';
import type { District, Item, JunctionDef, Move, Profile, RoadFeature } from './types';

export const FWY_Y = 7;
export const fwyY = (x: number) => FWY_Y * smoothstep(1520, 1300, Math.abs(x));
export const EBZ = 603, WBZ = 597;

export function districtAt(x: number, z: number): District {
  if (x >= -320 && x <= 320 && z >= -620 && z <= 20) return 'business';
  if (z < -700) return x < -100 && z < -1000 ? 'mountain' : 'rural';
  if (Math.abs(x) > 1520) return 'rural';
  if (z > 1300) return 'suburban';
  return 'residential';
}

// ---------- profiles ----------
const RES = (speed = 25) => twoWay({ lanes: 1, laneW: 3.3, center: 'none', parking: true, sidewalk: 2.5, speed });
const RESL = (speed = 30) => twoWay({ lanes: 1, laneW: 3.5, center: 'double', parking: true, sidewalk: 2.5, speed });
const DT2 = () => twoWay({ lanes: 2, center: 'double', sidewalk: 4, speed: 25 });
const DT1P = () => twoWay({ lanes: 1, center: 'double', parking: true, sidewalk: 4, speed: 25 });
const DT1B = () => twoWay({ lanes: 1, center: 'double', bike: true, parking: true, sidewalk: 3.5, speed: 25 });
const OW3 = () => oneWay({ lanes: 3, sidewalk: 4, speed: 25, parkingR: true });
const OW2 = () => oneWay({ lanes: 2, sidewalk: 4, speed: 25, parkingL: true, parkingR: true });
const BLVD = (speed: number) => twoWay({ lanes: 2, center: 'double', sidewalk: 3, speed });
const BLVDT = (speed: number) => twoWay({ lanes: 2, center: 'twltl', sidewalk: 3, speed });
const ART = (pocket?: 'fwd' | 'bwd') => twoWay({ lanes: 2, center: 'twltl', bike: true, sidewalk: 3, speed: 40, pocket, pocketW: 3.6 });
const BIKE1 = (speed: number) => twoWay({ lanes: 1, center: 'double', bike: true, sidewalk: 2.5, speed });
const RURAL = (speed: number, center: Profile['center'] = 'double') => twoWay({ lanes: 1, center, shoulder: 2.4, curb: false, sidewalk: 0, speed });
const MTN = (center: Profile['center'] = 'double') => twoWay({ lanes: 1, center, shoulder: 0.8, curb: false, sidewalk: 0, laneW: 3.4, speed: 35 });
const EXPWY = () => twoWay({ lanes: 2, center: 'median', centerW: 8, shoulder: 2, curb: false, sidewalk: 0, speed: 50 });
const ALLEY = () => twoWay({ lanes: 1, laneW: 2.7, center: 'none', sidewalk: 0, speed: 15, curb: true });
const RAMP = (speed: number): Profile => ({
  items: [{ kind: 'shoulder', dir: 1, w: 1.2 }, { kind: 'drive', dir: 1, w: 3.6 }, { kind: 'shoulder', dir: 1, w: 2.4 }],
  left: -3.0, sidewalkL: 0, sidewalkR: 0, curb: false, center: 'none', speed,
});
const RING = () => oneWay({ lanes: 1, laneW: 5.2, curb: true, sidewalk: 0, speed: 15 });

function withTurn(p: Profile, idx: number, moves: Move[]): Profile {
  const items = p.items.map((it, i) => (i === idx ? { ...it, turn: moves } : it));
  return { ...p, items };
}

function fw(o: { hov: 'full' | 'in' | 'out' | 'none'; extra?: 'exit' | 'accel'; extraTaper?: 'in' | 'out'; access?: boolean }): Profile {
  const items: Item[] = [{ kind: 'shoulder', dir: 1, w: 2 }];
  if (o.hov !== 'none') items.push({ kind: 'hov', dir: 1, w: 3.6, taperIn: o.hov === 'in' ? 150 : undefined, taperOut: o.hov === 'out' ? 150 : undefined });
  for (let i = 0; i < 3; i++) items.push({ kind: 'drive', dir: 1, w: 3.6 });
  if (o.extra) items.push({ kind: o.extra, dir: 1, w: 3.6, taperIn: o.extraTaper === 'in' ? 60 : undefined, taperOut: o.extraTaper === 'out' ? 90 : undefined });
  items.push({ kind: 'shoulder', dir: 1, w: 3 });
  return { items, left: 0, sidewalkL: 0, sidewalkR: 0, curb: false, center: 'none', speed: 65, hovAccess: o.access };
}

export interface MapExtras {
  walls: { a: V2; b: V2; ya: number; yb: number }[];
  islands: { p: V2; r: number }[];
  cones: V2[];
}

export function buildMap(): { mb: MapBuilder; extras: MapExtras } {
  const mb = new MapBuilder();
  const extras: MapExtras = { walls: [], islands: [], cones: [] };
  const jmap = new Map<string, number>();
  const jAt = (x: number, z: number, o: Partial<JunctionDef> = {}) => {
    const k = `${x},${z}`;
    let id = jmap.get(k);
    if (id === undefined) {
      id = mb.junction(x, z, 'none', { district: districtAt(x, z), name: '', ...o });
      jmap.set(k, id);
    } else Object.assign(mb.junctions[id], o);
    return id;
  };
  const road = (a: number | null, b: number | null, p: Profile, o: RoadOpts) => {
    const s = a !== null ? mb.junctions[a].p : o.start!, e = b !== null ? mb.junctions[b].p : o.end!;
    return mb.road(a, b, p, { district: districtAt((s.x + e.x) / 2, (s.z + e.z) / 2), ...o });
  };
  /** N-S street through x at the listed z values (a = first point). */
  const nsStreet = (name: string, x: number, zs: number[], prof: (z0: number, z1: number, i: number) => Profile, extra: (z0: number, z1: number) => Partial<RoadOpts> = () => ({})) => {
    for (let i = 0; i < zs.length - 1; i++) road(jAt(x, zs[i]), jAt(x, zs[i + 1]), prof(zs[i], zs[i + 1], i), { name, ...extra(zs[i], zs[i + 1]) });
  };
  const ewStreet = (name: string, z: number, xs: number[], prof: (x0: number, x1: number, i: number) => Profile, extra: (x0: number, x1: number) => Partial<RoadOpts> = () => ({})) => {
    for (let i = 0; i < xs.length - 1; i++) road(jAt(xs[i], z), jAt(xs[i + 1], z), prof(xs[i], xs[i + 1], i), { name, ...extra(xs[i], xs[i + 1]) });
  };

  const XS = [-1200, -1050, -900, -750, -600, -450, -300, -150, 0, 150, 300];
  const ZS = [-600, -450, -300, -150, 0, 150, 300, 450];
  const XE = [300, 500, 800, 1100, 1400];

  // ================= Central + west grid: N-S streets =================
  nsStreet('Pine St', -1200, ZS, () => RES());
  nsStreet('Cedar St', -1050, [-600, -450, -300, -225, -150, 0, 150, 300, 450], () => RES());
  nsStreet('Walnut St', -750, [-600, -450, -300, -225, -150, 0, 150, 300, 450], () => RES());
  nsStreet('Olive St', -450, ZS, () => RES());
  nsStreet('Birch Ave', -900, [-600, -450, -300, -225, -150, 0, 150, 300, 450, 510, 690, 1000, 1200, 1400], () => BLVD(35));
  nsStreet('Westside Blvd', -600, ZS, (z0) => (z0 === -600 ? withTurn(BLVD(35), 0, ['R']) : BLVD(35)), (z0) =>
    z0 === -450 ? { features: [{ kind: 'xwalk', s: 75, school: true }] } : {});
  nsStreet('Grand Ave', -300, ZS, (z0) => (z0 < 0 ? DT1P() : RES()));
  // Broadway: two-way south of Central, one-way northbound downtown
  nsStreet('Broadway', -150, [450, 300, 150, 0], () => RES());
  nsStreet('Broadway', -150, [0, -150, -300, -450, -600], () => OW3());
  // Main St: south→north. NB right lane at 5th is right-turn only (Route 7 is one lane).
  nsStreet('Main St', 0, [450, 300, 150, 0, -150, -300, -450, -600], (z0, z1) =>
    z1 === -600 ? withTurn(DT2(), 3, ['R']) : z0 > 0 ? BLVD(35) : DT2());
  nsStreet('Spring St', 150, [450, 300, 150, 0], () => RES());
  nsStreet('Spring St', 150, [-600, -450, -300, -150, 0], () => OW3());
  nsStreet('Hill St', 300, ZS, () => DT1B());

  // ================= E-W streets =================
  ewStreet('5th St', -600, [...XS, 500, 800, 1100, 1400, 1600], (x0, x1) => (x1 <= -300 ? BLVD(35) : x0 >= 300 ? BLVD(40) : DT2()));
  ewStreet('4th St', -450, XS, (x0) => (x0 >= -300 ? DT1P() : RES()), (x0) =>
    x0 === 0 ? { features: [{ kind: 'keepclear', s: 75, len: 22 }, { kind: 'firestation', s: 75 }] } : {});
  ewStreet('3rd St', -300, [-1200, -1050, -900, -750, -600, -450, -300], () => RES());
  // 3rd St downtown: one-way WESTBOUND (built east→west)
  ewStreet('3rd St', -300, [300, 150, 0, -150, -300], () => OW2());
  ewStreet('3rd St', -300, [300, 500, 800, 1100, 1400], () => RES());
  ewStreet('2nd St', -150, [-1200, -1050, -900, -750, -600, -450, -300], () => RES());
  ewStreet('2nd St', -150, [-300, -150, 0, 150, 300], () => OW2());
  ewStreet('Central Ave', 0, [-1600, -1200, -1050, -900, -750, -600, -450, -300], (x0) => (x0 === -1600 ? BLVDT(40) : BLVDT(35)));
  ewStreet('Central Ave', 0, [-300, -150, 0, 150, 300], () => DT2());
  ewStreet('Elm St', 150, XS, () => RES());
  ewStreet('Oak St', 300, [...XS, 500, 800, 1100, 1400], () => RES());
  ewStreet('Maple St', 450, XS, () => RES());
  ewStreet('Maple Ave', 450, [300, 500, 800, 1100, 1400, 1600], () => BIKE1(30));
  // alley behind Birch Ave (15 mph)
  ewStreet('Alley', -225, [-1050, -900, -750], () => ALLEY());

  // Central Ave east: arterial with TWLTL, bike lanes and left-turn pockets at signals
  const arterial = (xa: number, xb: number, pa: boolean, pb: boolean) => {
    const a = jAt(xa, 0), b = jAt(xb, 0);
    const P = 70;
    const xs = [xa, ...(pa ? [xa + P] : []), ...(pb ? [xb - P] : []), xb];
    for (let i = 0; i < xs.length - 1; i++) {
      let prof = ART();
      if (pa && i === 0) prof = ART('bwd');
      else if (pb && i === xs.length - 2) prof = ART('fwd');
      road(i === 0 ? a : null, i === xs.length - 2 ? b : null, prof, { name: 'Central Ave', start: V(xs[i], 0), end: V(xs[i + 1], 0) });
    }
  };
  arterial(300, 500, false, true);
  arterial(500, 800, true, true);
  arterial(800, 950, true, false);
  arterial(950, 1100, false, true);
  arterial(1100, 1400, true, true);
  arterial(1400, 1600, true, false);

  // East N-S
  nsStreet('Lincoln Ave', 500, [-600, -300, 0, 300, 450], () => RESL(30));
  nsStreet('Bay St', 1100, [-600, -300, 0, 300, 450], () => RESL(30));
  nsStreet('Harbor St', 1400, [-600, -300, 0, 300, 450], () => RESL(30));
  nsStreet('Eastgate Ave', 800, [-600, -300, -150, 0, 300, 450, 510, 690, 1000, 1200, 1400], () => BLVD(40));
  // shopping centre driveways
  road(jAt(800, -150), null, twoWay({ lanes: 1, center: 'double', sidewalk: 2, speed: 15 }), { name: 'Plaza Dr', end: V(842, -150), district: 'lot' });
  road(jAt(950, 0), null, twoWay({ lanes: 1, center: 'double', sidewalk: 2, speed: 15 }), { name: 'Plaza Dr', end: V(950, -48), district: 'lot' });

  // ================= South suburbs =================
  ewStreet('Ocean Ave', 1000, [-1600, -900, -450, -270, 0, 800, 1200, 1600], () => BIKE1(35));
  road(jAt(-270, 1000), null, twoWay({ lanes: 1, center: 'double', sidewalk: 2, speed: 15 }), { name: 'DMV Dr', end: V(-270, 1046), district: 'lot' });
  nsStreet('Main St', 0, [450, 510, 690, 1000, 1200, 1400], () => BLVD(40));
  // roundabouts on residential streets
  const roundabout = (cx: number, cz: number, R: number) => {
    const P = { N: V(cx, cz - R), E: V(cx + R, cz), S: V(cx, cz + R), W: V(cx - R, cz) };
    const ids = {
      N: jAt(P.N.x, P.N.z, { control: 'roundabout', name: 'Roundabout' }),
      E: jAt(P.E.x, P.E.z, { control: 'roundabout', name: 'Roundabout' }),
      S: jAt(P.S.x, P.S.z, { control: 'roundabout', name: 'Roundabout' }),
      W: jAt(P.W.x, P.W.z, { control: 'roundabout', name: 'Roundabout' }),
    };
    const c = V(cx, cz);
    const arc = (a0: number, a1: number) => arcPts(c, R, a0, a1, 2);
    const ring = (from: number, to: number, a0: number, a1: number) => {
      const pts = arc(a0, a1);
      mb.road(from, to, RING(), { name: 'Roundabout', pts: pts.slice(1, -1), district: 'residential' });
    };
    ring(ids.E, ids.N, 0, -Math.PI / 2);
    ring(ids.N, ids.W, -Math.PI / 2, -Math.PI);
    ring(ids.W, ids.S, Math.PI, Math.PI / 2);
    ring(ids.S, ids.E, Math.PI / 2, 0);
    extras.islands.push({ p: c, r: R - 3.4 });
    return ids;
  };
  const r1 = roundabout(-450, 1200, 24);
  road(jAt(-450, 1000), r1.N, RES(), { name: 'Palm Ave' });
  road(r1.S, jAt(-450, 1400), RES(), { name: 'Palm Ave' });
  road(jAt(-900, 1200), jAt(-700, 1200), RES(), { name: 'Bay View Dr' });
  road(jAt(-700, 1200), r1.W, RES(), { name: 'Bay View Dr' });
  road(r1.E, jAt(0, 1200), RES(), { name: 'Bay View Dr' });
  // cul-de-sac
  road(jAt(-700, 1200), jAt(-700, 1085), RES(), { name: 'Shell Ct' });
  const r2 = roundabout(1200, 1200, 24);
  road(jAt(1200, 1000), r2.N, RES(), { name: 'Bay St' });
  road(r2.S, jAt(1200, 1400), RES(), { name: 'Bay St' });
  road(jAt(800, 1200), r2.W, RES(), { name: 'Seaside Dr' });
  road(r2.E, jAt(1600, 1200), RES(), { name: 'Seaside Dr' });
  // Sunset Expressway (divided, median openings for U-turns, construction zone)
  const sunsetXs = [-1600, -1250, -900, -450, 0, 400, 800, 1200, 1600];
  for (const x of [-1250, 400]) jAt(x, 1400, { medianOpening: true, name: 'Median opening' });
  ewStreet('Sunset Expwy', 1400, sunsetXs, () => EXPWY(), (x0) =>
    x0 === -1600 ? { features: [{ kind: 'closure', s: 120, len: 200, item: 5 }] } : {});
  // construction cones: close the eastbound right lane
  for (let x = -1540; x <= -1280; x += 6) {
    const zLine = 1400 + 4 + 3.6;
    const z = x < -1480 ? zLine + 3.6 * (1 - (x + 1540) / 60) : zLine;
    extras.cones.push(V(x, z + 0.2));
  }
  mb.zoneRect('construction', -1560, 1402, -1270, 1414, { speed: 35, name: 'Work zone' });
  for (const x of [-1420, -1390, -1350]) mb.props.push({ kind: 'worker', p: V(x, 1409.6) });

  // ================= Perimeter rural roads =================
  nsStreet('Coast Rd', -1600, [-1350, 0, 560, 640, 1000, 1400], () => RURAL(50), (z0) => (z0 === -1350 ? { elev: 'terrain' } : {}));
  nsStreet('East Rd', 1600, [-1300, -600, 0, 450, 560, 640, 1000, 1200, 1400], () => RURAL(50), (z0) => (z0 === -1300 ? { elev: 'terrain' } : {}));
  // Route 7 north of town (Main St continues)
  const longRoad = (a: number | null, b: number | null, ctrl: V2[], segs: { to: number; prof: Profile; features?: RoadFeature[] }[], o: RoadOpts & { terrain?: boolean; smoothCtrl?: boolean }) => {
    const pts = o.smoothCtrl === false ? resample(ctrl, 2) : smoothPath(ctrl, 2);
    const cum = cumLengths(pts);
    const L = cum[cum.length - 1];
    let ys: number[];
    if (o.terrain) { ys = smoothArr(pts.map((p) => naturalHeight(p.x, p.z)), cum, 45); ys = smoothArr(ys, cum, 30); }
    else ys = pts.map(() => 0);
    if (a !== null && mb.junctions[a].elev === undefined) mb.junctions[a].elev = ys[0];
    if (b !== null && mb.junctions[b].elev === undefined) mb.junctions[b].elev = ys[ys.length - 1];
    let s0 = 0, i0 = 0;
    segs.forEach((sg, k) => {
      const last = k === segs.length - 1;
      const s1 = last ? L : Math.min(sg.to, L);
      let i1 = i0;
      while (i1 < pts.length - 1 && cum[i1] < s1) i1++;
      const piece = pts.slice(i0, i1 + 1);
      const base = s0;
      road(k === 0 ? a : null, last ? b : null, sg.prof, {
        ...o, name: o.name, start: piece[0], end: piece[piece.length - 1], pts: piece.slice(1, -1), smooth: false,
        elev: (_p, s) => interpArr(ys, cum, base + s), features: sg.features,
      });
      s0 = cum[i1]; i0 = i1;
    });
  };
  const summit = jAt(0, -1150, { name: 'Summit Jct' });
  longRoad(jAt(0, -600), summit, [V(0, -600), V(0, -1150)], [
    { to: 150, prof: RURAL(40) },
    { to: 230, prof: RURAL(55, 'dashed') },
    { to: 370, prof: RURAL(55) },
    { to: 450, prof: RURAL(55, 'pass_bwd') },
    { to: 9999, prof: RURAL(55) },
  ], { name: 'Route 7', smoothCtrl: false, terrain: true });
  const r7e = jAt(800, -1260, { name: 'Route 7 / Eastgate' });
  longRoad(summit, r7e, [V(0, -1150), V(250, -1290), V(540, -1345), V(800, -1260)], [
    { to: 150, prof: RURAL(55) }, { to: 420, prof: RURAL(55, 'dashed') }, { to: 9999, prof: RURAL(55) },
  ], { name: 'Route 7', terrain: true });
  longRoad(r7e, jAt(1600, -1300), [V(800, -1260), V(1060, -1190), V(1320, -1360), V(1600, -1300)], [
    { to: 150, prof: RURAL(55) }, { to: 430, prof: RURAL(55, 'pass_fwd') }, { to: 620, prof: RURAL(55, 'dashed') }, { to: 9999, prof: RURAL(55) },
  ], { name: 'Route 7', terrain: true });
  longRoad(jAt(800, -600), r7e, [V(800, -600), V(800, -1260)], [
    { to: 200, prof: RURAL(45) }, { to: 9999, prof: RURAL(45, 'double') },
  ], { name: 'Eastgate Ave', smoothCtrl: false, terrain: true });
  const canyonJ = jAt(-600, -1230, { name: 'Canyon Jct' });
  longRoad(jAt(-600, -600), canyonJ, [V(-600, -600), V(-600, -1000), V(-590, -1120), V(-600, -1230)], [
    { to: 9999, prof: RURAL(45) },
  ], { name: 'Canyon Rd', terrain: true });
  // Mountain Rd: Summit → Canyon Jct → switchbacks → Coast Rd
  longRoad(summit, canyonJ, [V(0, -1150), V(-200, -1205), V(-420, -1245), V(-600, -1230)], [{ to: 9999, prof: MTN() }],
    { name: 'Mountain Rd', terrain: true, noUturn: true });
  const hp1 = arcPts(V(-1050, -1395), 35, Math.PI / 2, (3 * Math.PI) / 2, 3);
  const hp2 = arcPts(V(-850, -1465), 35, Math.PI / 2, -Math.PI / 2, 3);
  const mtnCtrl: V2[] = [
    V(-600, -1230), V(-700, -1290), V(-820, -1340), V(-950, -1356),
    ...hp1, V(-950, -1430),
    ...hp2, V(-980, -1503), V(-1120, -1530), V(-1300, -1620), V(-1470, -1585), V(-1570, -1470), V(-1600, -1350),
  ];
  const turnout = (side: 'fwd' | 'bwd'): Profile => {
    const p = MTN();
    const t: Item = { kind: 'shoulder', dir: side === 'fwd' ? 1 : -1, w: 3.4, taperIn: 25, taperOut: 25 };
    const items = side === 'fwd' ? [...p.items, t] : [t, ...p.items];
    return { ...p, items, left: side === 'fwd' ? p.left : p.left - 3.4 };
  };
  longRoad(canyonJ, jAt(-1600, -1350, { name: 'Coast Rd / Mountain Rd' }), mtnCtrl, [
    { to: 160, prof: MTN() },
    { to: 260, prof: turnout('fwd'), features: [{ kind: 'turnout', s: 50 }] },
    { to: 820, prof: MTN() },
    { to: 920, prof: turnout('fwd'), features: [{ kind: 'turnout', s: 50 }] },
    { to: 1350, prof: MTN() },
    { to: 1450, prof: turnout('bwd'), features: [{ kind: 'turnout', s: 50 }] },
    { to: 9999, prof: MTN() },
  ], { name: 'Mountain Rd', terrain: true, noUturn: true, smoothCtrl: true });

  // ================= Freeway SR-47 (elevated) =================
  const fwOpts = (name: string): RoadOpts => ({ name, freeway: true, district: 'freeway', elev: (p) => fwyY(p.x) });
  const ebSegs: [number, number, Profile][] = [
    [-1450, -1300, fw({ hov: 'in' })],
    [-1300, -1150, fw({ hov: 'full', extra: 'exit', extraTaper: 'in' })],
    [-1150, -650, fw({ hov: 'full' })],
    [-650, -250, fw({ hov: 'full', extra: 'exit' })],
    [-250, 250, fw({ hov: 'full', access: true })],
    [250, 550, fw({ hov: 'full', extra: 'exit' })],
    [550, 1050, fw({ hov: 'full' })],
    [1050, 1300, fw({ hov: 'full', extra: 'accel', extraTaper: 'out' })],
    [1300, 1450, fw({ hov: 'out' })],
  ];
  for (const [x0, x1, p] of ebSegs) road(null, null, p, { ...fwOpts('SR-47 East'), start: V(x0, EBZ), end: V(x1, EBZ) });
  const wbSegs: [number, number, Profile][] = [
    [1450, 1300, fw({ hov: 'in' })],
    [1300, 1050, fw({ hov: 'full', extra: 'exit', extraTaper: 'in' })],
    [1050, 550, fw({ hov: 'full' })],
    [550, 250, fw({ hov: 'full', extra: 'exit' })],
    [250, -250, fw({ hov: 'full', access: true })],
    [-250, -650, fw({ hov: 'full', extra: 'exit' })],
    [-650, -1150, fw({ hov: 'full' })],
    [-1150, -1300, fw({ hov: 'full', extra: 'accel', extraTaper: 'out' })],
    [-1300, -1450, fw({ hov: 'out' })],
  ];
  for (const [x0, x1, p] of wbSegs) road(null, null, p, { ...fwOpts('SR-47 West'), start: V(x0, WBZ), end: V(x1, WBZ) });
  // at-grade ends
  const endCurve = (a: V2, ha: number, b: V2, hb: number) => curveBetween(a, ha, b, hb, 3, 0.4).slice(1, -1);
  road(jAt(-1600, 640, { name: 'SR-47 begins' }), null, fw({ hov: 'none' }), { ...fwOpts('SR-47 East'), end: V(-1450, EBZ), pts: endCurve(V(-1600, 640), 0, V(-1450, EBZ), 0) });
  road(null, jAt(1600, 640, { name: 'SR-47 ends' }), fw({ hov: 'none' }), { ...fwOpts('SR-47 East'), start: V(1450, EBZ), pts: endCurve(V(1450, EBZ), 0, V(1600, 640), 0) });
  road(jAt(1600, 560, { name: 'SR-47 begins' }), null, fw({ hov: 'none' }), { ...fwOpts('SR-47 West'), end: V(1450, WBZ), pts: endCurve(V(1600, 560), Math.PI, V(1450, WBZ), Math.PI) });
  road(null, jAt(-1600, 560, { name: 'SR-47 ends' }), fw({ hov: 'none' }), { ...fwOpts('SR-47 West'), start: V(-1450, WBZ), pts: endCurve(V(-1450, WBZ), Math.PI, V(-1600, 560), Math.PI) });
  // median barrier
  for (let x = -1440; x < 1440; x += 40) extras.walls.push({ a: V(x, 600), b: V(x + 40, 600), ya: fwyY(x), yb: fwyY(x + 40) });

  const EXZ = EBZ + 18.2, WXZ = WBZ - 18.2;
  const offElev = (_p: V2, s: number, L: number) => FWY_Y * (1 - smoothstep(L * 0.08, L * 0.75, s));
  const onElev = (_p: V2, s: number, L: number) => FWY_Y * smoothstep(L * 0.3, L * 0.95, s);
  const interchanges = [{ x: -900, name: 'Birch Ave' }, { x: 0, name: 'Main St' }, { x: 800, name: 'Eastgate Ave' }];
  for (const ic of interchanges) {
    const X0 = ic.x;
    const jN = jAt(X0, 510, { name: `${ic.name} / SR-47 ramps` });
    const jS = jAt(X0, 690, { name: `${ic.name} / SR-47 ramps` });
    const cur = (a: V2, ha: number, b: V2, hb: number) => curveBetween(a, ha, b, hb, 3, 0.4).slice(1, -1);
    road(null, jS, RAMP(45), { name: `${ic.name} exit`, ramp: true, district: 'freeway', start: V(X0 - 250, EXZ), pts: cur(V(X0 - 250, EXZ), 0, V(X0, 690), 0), elev: offElev });
    road(jS, null, RAMP(55), { name: `SR-47 East on-ramp`, ramp: true, district: 'freeway', end: V(X0 + 250, EXZ), pts: cur(V(X0, 690), 0, V(X0 + 250, EXZ), 0), elev: onElev, features: [{ kind: 'meter', s: 75 }] });
    road(null, jN, RAMP(45), { name: `${ic.name} exit`, ramp: true, district: 'freeway', start: V(X0 + 250, WXZ), pts: cur(V(X0 + 250, WXZ), Math.PI, V(X0, 510), Math.PI), elev: offElev });
    road(jN, null, RAMP(55), { name: `SR-47 West on-ramp`, ramp: true, district: 'freeway', end: V(X0 - 250, WXZ), pts: cur(V(X0, 510), Math.PI, V(X0 - 250, WXZ), Math.PI), elev: onElev, features: [{ kind: 'meter', s: 75 }] });
  }

  // ================= Railroad =================
  mb.railroad = [V(-1850, -900), V(1850, -900)];

  // ================= Lots =================
  const lot = (name: string, x0: number, z0: number, x1: number, z1: number, gapX: number[], disabledNear?: number) => {
    const stalls: { p: V2; h: number; disabled?: boolean }[] = [];
    let z = z0 + 2;
    while (z + 5.5 + 7 + 5.5 <= z1 - 1) {
      for (const [rz, h] of [[z + 2.75, -Math.PI / 2], [z + 12.5 + 2.75, Math.PI / 2]] as [number, number][]) {
        for (let x = x0 + 3 + 1.35; x <= x1 - 3 - 1.35; x += 2.7) {
          if (gapX.some((g) => Math.abs(x - g) < 8)) continue;
          if (rz + 2.75 > z1 - 1) continue;
          const disabled = disabledNear !== undefined && Math.abs(x - disabledNear) < 6 && rz < z0 + 10;
          stalls.push({ p: V(x, rz), h, disabled });
        }
      }
      z += 18.5;
    }
    mb.lots.push({ name, poly: [V(x0, z0), V(x1, z0), V(x1, z1), V(x0, z1)], stalls });
  };
  lot('DMV', -385, 1040, -130, 1170, [-270], -375);
  lot('Valle Verde Plaza', 830, -255, 1070, -45, [950], 840);

  // ================= Zones =================
  mb.zoneRect('business', -330, -630, 330, 30);
  mb.zoneRect('school', -615, -560, -585, -190, { speed: 25, name: 'Lincoln Elementary' });
  mb.zoneRect('firestation', 40, -462, 110, -438, { name: 'Fire Station 3' });
  mb.zoneRect('residential', -1250, -650, 330, 500);

  // ================= Controls =================
  const plan = new Map<number, { c: 'signal' | 'stop' | 'none' | 'flash'; stopOn?: string[]; ntor?: boolean; noU?: boolean; school?: boolean }>();
  const P = (x: number, z: number, c: 'signal' | 'stop' | 'none' | 'flash', o: { stopOn?: string[]; ntor?: boolean; noU?: boolean; school?: boolean } = {}) => {
    const id = jmap.get(`${x},${z}`);
    if (id === undefined) throw new Error(`no junction at ${x},${z}`);
    plan.set(id, { c, ...o });
  };
  // downtown
  for (const z of [-600, -450, -300, -150, 0]) P(0, z, 'signal', { ntor: z === -300 });
  for (const x of [-150, 150]) for (const z of [-600, -300, -150, 0]) P(x, z, 'signal', { ntor: x === -150 && z === -150 });
  P(-150, -450, 'stop'); P(150, -450, 'stop');
  for (const x of [-300, 300]) { P(x, -600, 'signal'); P(x, 0, 'signal'); }
  P(-300, -450, 'stop'); P(-300, -300, 'stop'); P(-300, -150, 'stop');
  P(300, -450, 'stop'); P(300, -300, 'flash'); P(300, -150, 'stop');
  // arterials
  for (const z of [-600, -300, 0, 450]) P(-600, z, 'signal', { school: z === -300 });
  P(-600, -450, 'none', { stopOn: ['4th St'], school: true });
  for (const z of [-600, 0, 450, 510, 690, 1000, 1400]) P(-900, z, 'signal');
  for (const z of [510, 690, 1000, 1400]) P(0, z, 'signal');
  for (const z of [300, 450]) P(0, z, 'signal');
  for (const x of [500, 800, 1100, 1400]) P(x, 0, 'signal');
  for (const z of [-600, 450, 510, 690, 1000, 1400]) P(800, z, 'signal');
  P(800, -300, 'stop'); P(1100, -300, 'stop'); P(500, -300, 'stop');
  P(-1600, 560, 'signal'); P(1600, 640, 'signal');
  P(-1600, 640, 'none'); P(1600, 560, 'none');
  P(0, -1150, 'stop');
  P(-1200, 0, 'signal');
  P(-450, 1400, 'none', { stopOn: ['Palm Ave'] });
  P(1200, 1400, 'none', { stopOn: ['Bay St'] });
  P(-1250, 1400, 'none'); P(400, 1400, 'none');
  P(-700, 1200, 'none', { stopOn: ['Shell Ct'] });
  P(950, 0, 'none', { stopOn: ['Plaza Dr'] });
  P(800, -150, 'none', { stopOn: ['Plaza Dr'] });
  P(-270, 1000, 'none', { stopOn: ['DMV Dr'] });
  P(0, -600, 'signal', { noU: true });
  P(-1600, 1400, 'none', { stopOn: ['Sunset Expwy'] });
  P(1600, 1400, 'none', { stopOn: ['Sunset Expwy'] });
  P(-600, -1230, 'none', { stopOn: ['Canyon Rd'] });

  const rank = (name: string) => {
    const rs = mb.roads.filter((r) => r.name === name);
    return Math.max(...rs.map((r) => r.profile.speed * 10 + r.profile.items.filter((i) => i.kind === 'drive').length));
  };
  for (const J of mb.junctions) {
    if (J.control === 'roundabout' || J.medianOpening) continue;
    const roads = mb.roads.filter((r) => r.a === J.id || r.b === J.id);
    const names = [...new Set(roads.map((r) => r.name))];
    const pl = plan.get(J.id);
    if (pl) {
      J.control = pl.c === 'flash' ? 'signal' : pl.c === 'stop' ? 'stop' : pl.c === 'signal' ? 'signal' : 'none';
      J.flash = pl.c === 'flash';
      J.ntor = pl.ntor;
      J.noUturn = pl.noU;
      J.schoolXing = pl.school;
      if (pl.stopOn) for (const r of roads) if (pl.stopOn.includes(r.name)) { J.legControl = J.legControl ?? {}; J.legControl[r.id] = 'stop'; }
      continue;
    }
    if (roads.length <= 2) { J.control = 'none'; continue; }
    // default: minor street stops; equal residential streets alternate all-way / two-way stops
    const byRank = names.map((n) => ({ n, r: rank(n) })).sort((a, b) => b.r - a.r);
    if (byRank.length === 1) { J.control = 'stop'; continue; }
    const major = byRank[0], minor = byRank[byRank.length - 1];
    const ix = Math.round(J.p.x / 150), iz = Math.round(J.p.z / 150);
    if (major.r === minor.r && roads.length === 4) {
      if ((ix + iz) % 2 === 0) J.control = 'stop';
      else if ((ix * 7 + iz * 3) % 5 === 0) J.control = 'none'; // uncontrolled residential intersection
      else {
        J.control = 'none';
        const ns = roads.filter((r) => Math.abs(r.ctrl[0].x - r.ctrl[r.ctrl.length - 1].x) < 1);
        J.legControl = {};
        for (const r of ns) J.legControl[r.id] = 'stop';
      }
    } else {
      J.control = 'none';
      J.legControl = {};
      // stop every leg that isn't the major street (T stems etc.)
      const majorName = roads.filter((r) => r.name === major.n).length >= 2 ? major.n : null;
      for (const r of roads) if (r.name !== majorName) J.legControl[r.id] = 'stop';
      if (!majorName) J.control = 'stop';
    }
  }
  // Remove dead junctions (unused)
  const used = new Set<number>();
  for (const r of mb.roads) { if (r.a !== null) used.add(r.a); if (r.b !== null) used.add(r.b); }
  const remap = new Map<number, number>();
  const kept = mb.junctions.filter((j) => used.has(j.id));
  kept.forEach((j, i) => { remap.set(j.id, i); });
  for (const r of mb.roads) {
    if (r.a !== null) r.a = remap.get(r.a)!;
    if (r.b !== null) r.b = remap.get(r.b)!;
  }
  for (const j of kept) {
    if (j.legControl) {
      const lc: Record<number, typeof j.legControl[number]> = {};
      for (const [k, v] of Object.entries(j.legControl)) lc[Number(k)] = v;
      j.legControl = lc;
    }
    j.id = remap.get(j.id)!;
  }
  mb.junctions = kept;

  // ================= Spawns =================
  mb.spawns.push(
    { name: 'Downtown', p: V(-150, -60), h: -Math.PI / 2, desc: 'Traffic signals, one-way streets, NO TURN ON RED, pedestrians' },
    { name: 'Residential grid', p: V(-1050, -60), h: -Math.PI / 2, desc: '4-way & 2-way stops, uncontrolled corners, alley, parked cars' },
    { name: 'School zone', p: V(-602, -100), h: -Math.PI / 2, desc: '25 mph when children are present, school crosswalk' },
    { name: 'Freeway on-ramp', p: V(4, 860), h: -Math.PI / 2, desc: 'Ramp meter, merging, HOV lane, exits (head north on Main St, right onto SR-47 East)' },
    { name: 'Central Ave arterial', p: V(380, 4), h: 0, desc: 'Two-way left-turn lane, bike lanes, turn pockets, shopping driveways' },
    { name: 'Route 7 & railroad', p: V(2, -680), h: -Math.PI / 2, desc: 'Rural 55 mph, passing zones, railroad crossing' },
    { name: 'Mountain Rd', p: V(-650, -1262), h: Math.PI, desc: 'Switchbacks, curve advisories, slow-vehicle turnouts' },
    { name: 'Roundabout', p: V(-452, 1060), h: Math.PI / 2, desc: 'Yield on entry, counter-clockwise flow' },
    { name: 'Expressway & work zone', p: V(-1560, 1406), h: 0, desc: 'Divided road, median U-turn openings, lane closure' },
    { name: 'DMV parking lot', p: V(-300, 1064), h: Math.PI / 2, desc: 'Start of the road test; parking practice' },
  );
  return { mb, extras };
}
