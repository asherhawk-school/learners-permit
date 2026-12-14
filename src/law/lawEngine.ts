import { V, type V2, wrapAngle, toMph, fromMph, dist, Grid } from '../util/math';
import { type World, type Lane, type Junction, type Leg, boundaryRule, classify } from '../world/world';
import type { Player } from '../vehicle/player';
import type { SignalSystem } from '../traffic/signals';
import { isLeftOnly } from '../traffic/signals';
import type { Traffic, Agent } from '../traffic/traffic';
import type { Pedestrians } from '../traffic/peds';
import type { SpecialEvents } from '../traffic/special';
import { RULES, type Rule } from './cvc';
import type { SignDef } from '../world/types';

export interface Violation { rule: Rule; detail: string; t: number; x: number; z: number; }
export interface LawEnv { night: boolean; weather: 'clear' | 'rain' | 'fog'; childrenPresent: boolean; tolerance: number; mode: 'practice' | 'test'; hints: boolean; }

interface Approach {
  lane: Lane; minV: number; stopFs: number | null; crossed: boolean; sigAtLine: string; stoppedAtLine: boolean; prevFs: number; arrival: number;
}
interface Passage {
  J: Junction; fromLane: Lane; fromLeg: Leg; sigEntry: string; stopped: boolean; blinkSide: number; blinkDist: number; t0: number; queueAhead: number;
  control: string;
}

const MPS_STOP = 0.3; // "stopped" threshold (~0.7 mph)

/** Watches the player's driving every tick and reports California Vehicle Code violations. */
export class LawEngine {
  onViolation: (v: Violation) => void = () => {};
  onWarn: (text: string) => void = () => {};
  onPassage: (J: Junction, to: Leg, move: string) => void = () => {};
  hints: string[] = [];
  limit: number | null = null;
  advisory: number | null = null;
  env: LawEnv = { night: false, weather: 'clear', childrenPresent: true, tolerance: 1, mode: 'practice', hints: true };
  enabled = true;
  t = 0;
  log: Violation[] = [];
  private cool = new Map<string, number>();
  private warnCool = new Map<string, number>();
  private appr: Approach | null = null;
  private jp: Passage | null = null;
  private lastPassage: { p: Passage; move: string; t: number } | null = null;
  private blinkSide = 0; private blinkDist = 0; private blinkT = 0;
  private prevRoadId = -1; private prevItem = -1; private prevLane: Lane | null = null;
  private lastLaneChange = -99; private lastLaneChangeDir = 0;
  private timers: Record<string, number> = {};
  private dists: Record<string, number> = {};
  private prevLimit = 25; private limitDropT = 0;
  private passOkUntil = -1;
  private cwDone = new Set<number>();
  private busSide: number | null = null;
  private busRef: unknown = null;
  private busExempt = false;
  private towSide: number | null = null;
  private stopsDone = new Set<string>();
  private curveSigns = new Grid<SignDef>(60);
  private lastLot = -99;
  private prevV = 0;

  constructor(private w: World, private p: Player, private sig: SignalSystem, private traffic: Traffic, private peds: Pedestrians, private special: SpecialEvents) {
    for (const s of w.signs) if (s.type.startsWith('curve:')) this.curveSigns.insertBox(s.p.x, s.p.z, s.p.x, s.p.z, s);
  }

  reset() {
    this.appr = null; this.jp = null; this.lastPassage = null; this.cool.clear(); this.timers = {}; this.dists = {};
    this.cwDone.clear(); this.busSide = null; this.towSide = null; this.prevRoadId = -1; this.prevItem = -1; this.prevLane = null;
    this.log = []; this.stopsDone.clear();
  }

  private emit(id: string, detail: string, cooldown = 12) {
    const r = RULES[id];
    if (!r || !this.enabled) return;
    if (r.testOnly && this.env.mode === 'practice') { this.warn(id, `Tip: ${r.title}. ${r.how}`, 25); return; }
    const last = this.cool.get(id) ?? -1e9;
    if (this.t - last < cooldown) return;
    this.cool.set(id, this.t);
    const c = this.p.car;
    const v: Violation = { rule: r, detail, t: this.t, x: c.x, z: c.z };
    this.log.push(v);
    this.onViolation(v);
    // reckless: 3 different real violations within 60 s (equipment and parking don't count)
    if (!r.testOnly && id !== 'reckless' && r.points > 0) {
      const seen = new Set<string>();
      for (const x of this.log) if (!x.rule.testOnly && x.rule.points > 0 && x.rule.id !== 'reckless' && this.t - x.t < 60) seen.add(x.rule.title.toLowerCase());
      if (seen.size >= 3) this.emit('reckless', `${seen.size} different violations in under a minute: ${[...seen].join(', ')}.`, 60);
    }
  }
  private warn(key: string, text: string, cooldown = 15) {
    const last = this.warnCool.get(key) ?? -1e9;
    if (this.t - last < cooldown) return;
    this.warnCool.set(key, this.t);
    this.onWarn(text);
  }
  private timer(key: string, cond: boolean, dt: number): number {
    this.timers[key] = cond ? (this.timers[key] ?? 0) + dt : 0;
    return this.timers[key];
  }
  private accum(key: string, cond: boolean, d: number): number {
    this.dists[key] = cond ? (this.dists[key] ?? 0) + d : 0;
    return this.dists[key];
  }

  update(dt: number, t: number) {
    this.t = t;
    const p = this.p, c = p.car, loc = p.loc;
    if (!loc) return;
    const v = Math.abs(c.u), mph = toMph(v);
    const moved = v * dt;
    const hints: string[] = [];
    // blinker distance tracking (for the 100 ft rule)
    if (p.blinker !== this.blinkSide) { this.blinkSide = p.blinker; this.blinkDist = 0; this.blinkT = t; }
    else if (p.blinker !== 0) this.blinkDist += moved;

    const lane = loc.kind === 'road' ? loc.lane : null;
    const roadLane = lane && lane.road ? lane : null;
    const fwd = c.u > 0.3, rev = c.u < -0.3;
    const headErr = roadLane ? Math.abs(wrapAngle(c.h - loc.laneHeading)) : 0;
    const aligned = roadLane && headErr < 1.0;

    // ---------------------------------------------------------------- speed limit
    let limit: number | null = null;
    let zoneKind: string | null = null;
    if (roadLane && roadLane.drivable) limit = roadLane.speed;
    else if (loc.kind === 'junction' && this.prevLane) limit = this.prevLane.speed;
    else if (loc.kind === 'lot') limit = 15;
    else if (roadLane) limit = roadLane.speed;
    if (limit !== null) {
      for (const z of this.w.zonesAt(V(c.x, c.z))) {
        if (z.kind === 'school' && this.env.childrenPresent && z.speed && z.speed < limit) { limit = z.speed; zoneKind = 'school'; }
        if (z.kind === 'construction' && z.speed && z.speed < limit) { limit = z.speed; zoneKind = 'construction'; }
      }
    }
    if (limit !== null && limit < this.prevLimit) this.limitDropT = t;
    if (limit !== null) this.prevLimit = limit;
    this.limit = limit;
    if (limit !== null && fwd) {
      const over = mph - limit;
      const tol = this.env.tolerance;
      const grace = t - this.limitDropT < 5;
      if (mph > 100) this.emit('speed100', `Your speed: ${Math.round(mph)} mph.`, 30);
      const st = this.timer('speed', over > tol && !grace, dt);
      if (st > 2) {
        const id = zoneKind === 'school' ? 'school_speed' : zoneKind === 'construction' ? 'work_zone_speed' : 'speeding';
        this.emit(id, `Your speed: ${Math.round(mph)} mph in a ${limit} mph zone.`, 20);
      }
      if (this.env.mode === 'test' && this.timer('speedMinor', over > 0.5 && over <= tol, dt) > 3) this.emit('m_speed_minor', `${Math.round(mph)} mph in a ${limit} zone.`, 30);
      if (this.env.weather !== 'clear') {
        const safe = limit - (this.env.weather === 'fog' ? 15 : 10);
        if (mph > safe + 2) {
          hints.push(`${this.env.weather === 'fog' ? 'Fog' : 'Rain'}: slow to about ${Math.max(15, safe)} mph`);
          if (this.timer('cond', true, dt) > 4) this.emit('m_conditions', `${Math.round(mph)} mph in ${this.env.weather}.`, 30);
          if (mph > safe + 15 && this.timer('cond2', true, dt) > 4) this.emit('unsafe_conditions', `${Math.round(mph)} mph in ${this.env.weather}; a safe speed was about ${safe} mph.`, 30);
        } else { this.timer('cond', false, dt); this.timer('cond2', false, dt); }
      }
    } else this.timer('speed', false, dt);
    if (zoneKind === 'school') hints.push('School zone: 25 mph when children are present');
    if (zoneKind === 'construction') hints.push('Work zone: fines doubled');

    // ---------------------------------------------------------------- equipment
    if (this.timer('belt', mph > 5 && !p.belt, dt) > 2) this.emit('seatbelt', 'You drove without your seatbelt fastened.', 60);
    if (!p.belt && c.gear !== 'P') hints.push('Press B to fasten your seatbelt');
    const needLights = this.env.night || this.env.weather !== 'clear' || p.wipers;
    if (this.timer('lights', needLights && !p.headlights && mph > 3, dt) > 5)
      this.emit('headlights', p.wipers && !this.env.night ? 'Your wipers were on but your headlights were off.' : this.env.weather === 'fog' ? 'Headlights off in fog.' : 'Headlights off after dark.', 60);
    if (needLights && !p.headlights) hints.push('Turn on your headlights (H)');
    if (this.env.weather === 'rain' && !p.wipers) hints.push('Rain: turn on the wipers (V)');

    // ---------------------------------------------------------------- surface rules
    const onSidewalk = loc.kind === 'sidewalk' && fwd;
    if (this.timer('sidewalk', loc.kind === 'sidewalk' && v > 0.5, dt) > 0.35) {
      if (this.env.mode === 'test' && v < 3 && (this.timers['sidewalk'] ?? 0) < 1) this.emit('m_curb', 'Your wheels went up on the curb.', 15);
      else this.emit('sidewalk', 'Your car drove onto the sidewalk.', 20);
    }
    void onSidewalk;
    if (this.timer('median', loc.onMedian && v > 0.5, dt) > 0.3) this.emit('median', 'Your car drove over the raised median.', 20);
    if (this.timer('offroad', loc.kind === 'offroad' && v > 3, dt) > 1.0) this.emit('off_road', 'Your car left the paved road.', 20);
    if (loc.kind === 'lot') this.lastLot = t;

    // ---------------------------------------------------------------- lane-based rules
    if (roadLane && roadLane.road) {
      const road = roadLane.road;
      const kind = loc.itemKind;
      // wrong way
      const opp = fwd && headErr > 2.1 && roadLane.drivable;
      const oneWay = road.items.every((it) => it.dir !== -1 || it.kind === 'shoulder' || it.kind === 'parking' || it.kind === 'bike') && road.items.some((it) => it.dir === 1)
        || road.items.every((it) => it.dir !== 1 || it.kind === 'shoulder' || it.kind === 'parking' || it.kind === 'bike');
      const allowPass = t < this.passOkUntil;
      const wt = this.timer('wrong', opp, dt);
      if (wt > (allowPass ? 12 : 1.2)) {
        const code = road.def.freeway || road.def.ramp ? 'You drove against traffic on a freeway or ramp.' : oneWay ? 'You drove the wrong way on a one-way street.' : 'You drove on the wrong side of the road.';
        this.emit('wrong_way', code, 15);
      }
      if (opp && !allowPass) hints.push('WRONG WAY: you are facing oncoming traffic');
      // boundary crossing (lane changes & lines)
      if (this.prevRoadId === road.id && this.prevItem >= 0 && loc.item >= 0 && loc.item !== this.prevItem && !rev) {
        const a = this.prevItem, b = loc.item;
        const step = b > a ? 1 : -1;
        let worst: string = 'ok';
        let yellow = false, oppDir = false;
        for (let k = a; k !== b; k += step) {
          const bi = Math.max(k, k + step);
          const bd = road.bounds[bi];
          // skip taper zones (lane appearing/disappearing)
          const wA = road.edges[k + 1][loc.i] - road.edges[k][loc.i], wB = road.edges[k + step + 1]?.[loc.i] - road.edges[k + step]?.[loc.i];
          if (wA < 1.6 || (wB ?? 9) < 1.6) continue;
          const rule = boundaryRule(bd, step === 1);
          if (rule === 'illegal' || (rule === 'discouraged' && worst === 'ok')) worst = rule;
          if (bd.stripes.some((s) => s.c === 'y')) yellow = true;
          if (road.items[k].dir !== road.items[k + step].dir) oppDir = true;
        }
        const fromIt = road.items[a], toIt = road.items[b];
        const travel = (k: string) => k === 'drive' || k === 'hov' || k === 'exit' || k === 'accel';
        const driverDir = fromIt.dir === -1 ? -1 : 1;
        const side = step * driverDir; // +1 = moved to the driver's right
        if (worst === 'illegal') {
          const isPassZone = road.bounds[Math.max(a, b)].stripes.length === 2 && road.bounds[Math.max(a, b)].stripes.some((s) => !s.solid);
          if (yellow) this.emit(isPassZone ? 'no_passing' : 'double_yellow', isPassZone ? 'You crossed into the oncoming lane where the yellow line on your side is solid.' : 'You drove across double yellow lines.', 10);
          else if (fromIt.kind === 'hov' || toIt.kind === 'hov') this.emit('double_white', 'You crossed the double white lines of the carpool lane.', 10);
          else this.emit('double_yellow', 'You crossed a line you may not cross.', 10);
        } else if (worst === 'discouraged' && travel(fromIt.kind) && travel(toIt.kind)) this.emit('m_solid_white', 'Lane change over a solid white line.', 10);
        if (oppDir && worst !== 'illegal') this.passOkUntil = t + 14;
        // lane change between travel lanes in the same direction: signal check
        if (travel(fromIt.kind) && travel(toIt.kind) && !oppDir) {
          this.lastLaneChange = t; this.lastLaneChangeDir = side;
          const held = p.blinker === side ? t - this.blinkT : 0;
          const need = road.def.freeway ? 3 : 1.0;
          if (held < 0.4) this.emit('no_signal_lane', `You moved one lane to the ${side > 0 ? 'right' : 'left'} without signaling.`, 8);
          else if (held < need) this.emit('m_late_signal', `Signal was on for only ${held.toFixed(1)} s before the lane change.`, 8);
        }
        if (oppDir && worst !== 'illegal' && p.blinker !== side && fwd) this.emit('no_signal_lane', 'You pulled out to pass without signaling.', 8);
      }
      // carpool lane
      if (this.timer('hov', kind === 'hov' && fwd, dt) > 1.0) this.emit('hov', 'You drove in the carpool (HOV) lane with only one person in the car.', 30);
      // bike lane
      const nearRight = roadLane.endJ && roadLane.len - loc.laneS < 61;
      if (this.accum('bike', kind === 'bike' && fwd && !nearRight, moved) > 15) this.emit('bike_lane', 'You drove in the bike lane.', 20);
      // TWLTL
      if (this.accum('twltl', kind === 'twltl' && fwd, moved) > 61) this.emit('twltl', 'You drove more than 200 feet in the center two-way left-turn lane.', 20);
      // shoulder
      if (this.accum('shoulder', kind === 'shoulder' && v > 6, moved) > 40) this.emit('shoulder', 'You drove along the shoulder.', 20);
      // straddling
      const hasNeighbour = roadLane.drivable && (roadLane.left !== null || roadLane.right !== null);
      const edgeD = loc.laneW / 2 - Math.abs(loc.laneD);
      if (this.timer('straddle', hasNeighbour && aligned === true && edgeD < 0.45 && v > 4 && roadLane.kind === 'drive', dt) > 4) this.emit('straddle', 'Your car was riding on the lane line instead of staying in one lane.', 20);
      if (this.env.mode === 'test' && this.timer('drift', roadLane.drivable && aligned === true && Math.abs(loc.laneD) > 0.85 && edgeD >= 0.45 && v > 4, dt) > 3) this.emit('m_drift', 'You drifted toward the edge of your lane.', 20);
      // impeding / stopping on freeway
      if (road.def.freeway && kind === 'drive') {
        const lead = this.leaderGap();
        if (this.timer('impede', mph < 40 && mph > 2 && lead > 90, dt) > 10) this.emit('impeding', `You drove ${Math.round(mph)} mph on the freeway with no traffic ahead.`, 30);
        if (this.timer('fwystop', v < 0.5 && lead > 30, dt) > 5) this.emit('freeway_stop', 'You stopped in a freeway lane.', 30);
      }
      // too slow (test minor)
      if (this.env.mode === 'test' && limit && limit >= 35 && this.timer('slow', mph < limit - 15 && mph > 3 && this.leaderGap() > 60 && !roadLane.endJ, dt) > 12) this.emit('m_too_slow', `${Math.round(mph)} mph in a ${limit} zone.`, 30);
      this.prevRoadId = road.id; this.prevItem = loc.item;
    } else if (loc.kind !== 'junction') { this.prevRoadId = -1; this.prevItem = -1; }

    // ---------------------------------------------------------------- following distance
    if (fwd && v > 8) {
      const gap = this.leaderGap();
      const tg = gap / v;
      if (tg < 2) hints.push('Too close: keep 3 seconds behind the car ahead');
      if (this.timer('tail', tg < 1.0, dt) > 3) this.emit('tailgate', `You followed ${tg.toFixed(1)} s behind the car ahead at ${Math.round(mph)} mph.`, 25);
      if (this.env.mode === 'test' && this.timer('tail3', tg < 2.0 && tg >= 1.0, dt) > 4) this.emit('m_follow', `Following gap ${tg.toFixed(1)} s.`, 30);
    } else { this.timer('tail', false, dt); }
    // harsh braking (test)
    const decel = (this.prevV - v) / dt;
    if (this.env.mode === 'test' && decel > 6.5 && v > 3) this.emit('m_harsh_brake', 'You braked very hard.', 15);
    this.prevV = v;

    // ---------------------------------------------------------------- junction approach & passage
    this.junctionRules(dt, roadLane, hints);

    // ---------------------------------------------------------------- mid-lane stops: rail & ramp meters & mid-block crosswalks
    if (roadLane && aligned && fwd) {
      const fs = loc.laneS + c.halfLen;
      const prevFs = fs - moved;
      for (const st of roadLane.stops) {
        if (st.s > fs + 90 || st.s < fs - 25) continue;
        const key = `${roadLane.id}:${st.s.toFixed(0)}`;
        if (st.kind === 'meter') {
          const red = !this.sig.meterGreen(st.ref);
          if (st.s - fs < 80 && st.s > fs) hints.push(red ? 'Ramp meter RED: stop at the line' : 'Ramp meter GREEN: one vehicle per green');
          if (prevFs < st.s && fs >= st.s && red) this.emit('ramp_meter', 'You passed the ramp meter on red.', 10);
        } else if (st.kind === 'rail') {
          const p0 = roadLane.pts[0];
          const atX = interpX(roadLane, st.s) ?? p0.x;
          const active = this.special.railActiveAt(atX);
          if (st.s - fs < 120 && st.s > fs - 2) hints.push(active ? 'Train coming: stop at the white line before the tracks' : 'Railroad crossing ahead: look and listen');
          if (prevFs < st.s && fs >= st.s && active) this.emit('rail', this.special.gatesDownNear(atX) ? 'You crossed the tracks with the gates down.' : 'You crossed the tracks while the crossing lights were flashing.', 10);
          // stopped on tracks (tracks are ~7 m past the stop line)
          if (fs > st.s + 4 && fs < st.s + 14 + c.halfLen * 2 && this.timer('onTracks' + key, v < 0.5, dt) > 2) this.emit('rail_stop', 'You stopped on the railroad tracks.', 30);
        } else if (st.kind === 'xwalk') {
          const busy = this.peds.crosswalkBusy(st.ref);
          const cw = this.w.crosswalks[st.ref];
          if (st.s - fs < 70 && st.s > fs - 2) hints.push(cw?.school ? 'School crosswalk ahead: watch for children' : busy ? 'Pedestrian in the crosswalk: stop' : 'Crosswalk ahead');
        }
        void key;
      }
    }

    // ---------------------------------------------------------------- pedestrians in crosswalks
    this.crosswalkRule();

    // ---------------------------------------------------------------- KEEP CLEAR & blocking
    if (roadLane?.road && v < MPS_STOP) {
      for (const f of roadLane.road.def.features) {
        if (f.kind !== 'keepclear') continue;
        const s = roadLane.dir === 1 ? loc.s : loc.s;
        const rs = f.s - roadLane.road.trimA;
        if (Math.abs(s - rs) < (f.len ?? 20) / 2 && this.timer('keepclear', true, dt) > 2.5) this.emit('keep_clear', 'You stopped inside the KEEP CLEAR area.', 30);
      }
    } else this.timer('keepclear', false, dt);

    // ---------------------------------------------------------------- school bus
    const bus = this.special.busFlashing();
    if (bus) {
      const dx = bus.x - c.x, dz = bus.z - c.z;
      const f = dx * Math.cos(c.h) + dz * Math.sin(c.h), lat = Math.abs(-dx * Math.sin(c.h) + dz * Math.cos(c.h));
      const sameDir = Math.abs(wrapAngle(bus.h - c.h)) < 1.2;
      const road = bus.lane.road;
      const divided = !!road?.items.some((it) => it.kind === 'median');
      const multi = (road?.items.filter((it) => it.kind === 'drive' && it.dir === bus.lane.dir).length ?? 1) >= 2;
      let applies = sameDir || (!divided && !multi);
      // the bus lit up its red lights when you were already too close to stop: not a violation
      if (bus !== this.busRef) {
        this.busRef = bus;
        this.busExempt = f > -25 && f < (v * v) / (2 * 4.5) + 6;
      }
      if (this.busExempt) applies = false;
      if (f > 0 && f < 120 && lat < 14 && applies) hints.push('School bus flashing RED: stop and wait');
      const sideNow = f > 0 ? 1 : -1;
      if (this.busSide === 1 && sideNow === -1 && lat < 14 && applies && v > 0.5) this.emit('school_bus', 'You passed a school bus with its red lights flashing.', 30);
      this.busSide = lat < 14 ? sideNow : null;
    } else { this.busSide = null; this.busRef = null; }

    // ---------------------------------------------------------------- emergency vehicle
    const amb = this.special.ambulanceBehind(p);
    if (amb !== null && amb < 90) {
      hints.push('Ambulance behind you! Signal right, pull to the curb and stop');
      if (this.timer('amb', mph > 8 && amb < 70, dt) > 8) this.emit('emergency', 'An ambulance with lights and siren was behind you and you did not pull over and stop.', 40);
    } else this.timer('amb', false, dt);

    // ---------------------------------------------------------------- move over
    const tow = this.special.towInfo();
    if (tow && roadLane?.road?.def.freeway) {
      const dx = tow.x - c.x, dz = tow.z - c.z;
      const f = dx * Math.cos(c.h) + dz * Math.sin(c.h), lat = -dx * Math.sin(c.h) + dz * Math.cos(c.h);
      if (f > 0 && f < 350) hints.push('Stopped tow truck on the shoulder: move over a lane or slow down');
      const sideNow = f > 0 ? 1 : -1;
      if (this.towSide === 1 && sideNow === -1 && Math.abs(lat) < 6.2 && limit && mph > limit - 10) this.emit('move_over', `You passed a stopped tow truck with flashing lights in the next lane at ${Math.round(mph)} mph.`, 60);
      this.towSide = Math.abs(lat) < 20 ? sideNow : null;
    }

    // ---------------------------------------------------------------- turnouts (mountain road)
    if (roadLane?.road && roadLane.district === 'mountain' && fwd) {
      const behind = this.queueBehind();
      if (behind >= 5) hints.push(`${behind} vehicles behind you: use the next turnout`);
      for (const f of roadLane.road.def.features) {
        if (f.kind !== 'turnout') continue;
        const rs = f.s - roadLane.road.trimA;
        const key = `to${roadLane.road.id}:${rs.toFixed(0)}`;
        const passed = Math.abs(loc.s - rs) < 3;
        if (passed && behind >= 5 && loc.itemKind !== 'shoulder' && !this.stopsDone.has(key)) {
          this.stopsDone.add(key);
          this.emit('turnout', `${behind} vehicles were stuck behind you and you passed a turnout.`, 60);
        }
      }
    }

    // ---------------------------------------------------------------- collisions
    for (const cr of p.crashes) {
      const tag = cr.tag;
      const mphI = Math.round(toMph(cr.impact));
      if (tag === 'pedestrian') this.emit('hit_ped', 'Your car hit a pedestrian.', 5);
      else if (['vehicle', 'parked car', 'school bus', 'police car'].includes(tag)) this.emit('collision', `You collided with a ${tag} (impact about ${mphI} mph).`, 5);
      else if (cr.impact > 1.5) this.emit('collision_object', `You hit a ${tag} (impact about ${mphI} mph).`, 5);
      else if (this.env.mode === 'test') this.emit('m_curb', `You bumped a ${tag}.`, 10);
    }
    p.crashes.length = 0;

    // ---------------------------------------------------------------- AI forced to brake hard by the player
    for (const hb of this.traffic.hardBrakes) this.blameHardBrake(hb.agent, hb.decel);

    // ---------------------------------------------------------------- parking
    if (c.gear === 'P' && v < 0.2) {
      if (this.timer('parked', true, dt) > 2 && !this.stopsDone.has('park' + Math.round(c.x) + Math.round(c.z))) {
        this.stopsDone.add('park' + Math.round(c.x) + Math.round(c.z));
        for (const pr of this.w.props) if (pr.kind === 'hydrant' && dist(pr.p, V(c.x, c.z)) < 4.6 + 2) { this.emit('park_hydrant', 'You parked within 15 feet of a fire hydrant.', 30); break; }
        if (loc.kind === 'junction') this.emit('park_illegal', 'You parked inside an intersection.', 30);
      }
    } else this.timer('parked', false, dt);

    // ---------------------------------------------------------------- advisory speed from curve signs
    this.advisory = null;
    const cs = this.curveSigns.query(c.x, c.z);
    for (const s of cs) {
      const dx = s.p.x - c.x, dz = s.p.z - c.z;
      const f = dx * Math.cos(c.h) + dz * Math.sin(c.h);
      if (f > 0 && f < 140 && Math.abs(wrapAngle(s.h - c.h - Math.PI)) < 0.6) {
        const adv = Number(s.type.split(':')[2]);
        if (adv) this.advisory = adv;
      }
    }
    if (this.advisory && limit && this.advisory < limit) hints.push(`Sharp curve ahead: slow to ${this.advisory} mph`);

    if (p.blinker !== 0 && t - this.blinkT > 25 && fwd) hints.push('Your turn signal is still on');
    this.hints = this.env.hints ? hints.slice(0, 3) : [];
  }

  // ------------------------------------------------------------------ junctions
  private junctionRules(dt: number, roadLane: Lane | null, hints: string[]) {
    const p = this.p, c = p.car, loc = p.loc;
    const v = Math.abs(c.u);
    const t = this.t;
    if (roadLane && roadLane.endJ && roadLane.endLeg && roadLane.drivable) {
      const L = roadLane;
      if (!this.appr || this.appr.lane !== L) this.appr = { lane: L, minV: 99, stopFs: null, crossed: false, sigAtLine: 'none', stoppedAtLine: false, prevFs: loc.laneS + c.halfLen, arrival: -1 };
      const A = this.appr;
      const fs = loc.laneS + c.halfLen * Math.cos(Math.min(1.2, Math.abs(wrapAngle(c.h - loc.laneHeading))));
      const toLine = L.stopS - fs;
      const control = this.controlFor(L);
      const sigNow = this.sig.laneSignal(L);
      if (toLine < 12 && toLine > -2.5) {
        A.minV = Math.min(A.minV, v);
        if (v < MPS_STOP && A.stopFs === null) { A.stopFs = fs; }
        if (v < MPS_STOP && A.arrival < 0 && (control === 'stop' || sigNow === 'FR')) { A.arrival = t; this.traffic.enqueue(L.endJ!, 'player', L.endLeg!.idx); }
      }
      if (!A.crossed && A.prevFs < L.stopS && fs >= L.stopS && c.u > 0) {
        A.crossed = true;
        A.sigAtLine = sigNow;
        A.stoppedAtLine = A.minV < MPS_STOP;
      }
      A.prevFs = fs;
      // hints for the approaching control
      if (toLine > -1 && toLine < 90 && c.u >= 0) {
        if (sigNow === 'R') hints.push(isLeftOnly(L) && this.sig.legSignal(L.endJ!, L.endLeg!.idx)?.arrow === 'R' ? 'Red arrow: wait for the green arrow' : L.endLeg!.ntor ? 'Red light, NO TURN ON RED: stop at the line' : 'Red light: stop at the limit line');
        else if (sigNow === 'Y') hints.push('Yellow: stop if you can do so safely');
        else if (sigNow === 'FY') hints.push('Flashing yellow arrow: left turn allowed, but yield to oncoming traffic');
        else if (sigNow === 'FR') hints.push('Flashing red: treat it as a stop sign');
        else if (sigNow === 'G' && (L.moves.has('L') && L.moves.size <= 2)) hints.push('Green light: left turns must yield to oncoming traffic');
        else if (control === 'stop') hints.push(L.endJ!.legs.every((lg) => !lg.incoming.length || lg.control === 'stop') ? 'All-way stop ahead: full stop, first to stop goes first' : 'Stop sign ahead: cross traffic does not stop');
        else if (control === 'yield') hints.push(L.endJ!.roundabout ? 'Roundabout: yield to traffic already circling (from the left)' : 'Yield: slow down and give way');
        if (L.endLeg!.crosswalk && this.peds.crosswalkBusy(L.endLeg!.crosswalk.id)) hints.push('Pedestrian in the crosswalk: stop and wait');
        if (L.forcedTurn && toLine < 60) hints.push(`This lane is ${[...L.moves].map((m) => ({ L: 'LEFT', R: 'RIGHT', S: 'STRAIGHT', U: 'U-TURN' }[m])).join(' / ')} only`);
      }
    } else if (loc.kind !== 'junction') {
      if (this.appr && this.appr.arrival >= 0 && this.appr.lane.endJ) this.traffic.dequeue(this.appr.lane.endJ, 'player');
      if (loc.kind !== 'road') this.appr = null;
    }

    // entering a junction
    if (loc.kind === 'junction' && loc.junction && !this.jp) {
      const J = loc.junction;
      const A = this.appr;
      const L = A && A.lane.endJ === J ? A.lane : this.prevLane && this.prevLane.endJ === J ? this.prevLane : null;
      if (L && L.endLeg) {
        const sigEntry = this.sig.laneSignal(L);
        const control = this.controlFor(L);
        const stopped = (A?.minV ?? 99) < MPS_STOP;
        // queue order at all-way stops
        let queueAhead = 0;
        if (control === 'stop' || sigEntry === 'FR') {
          const q = this.traffic.stopQueue.get(J.id) ?? [];
          const myArr = A?.arrival ?? t;
          for (const e of q) if (e.who !== 'player' && e.t < myArr - 0.3 && e.leg !== L.endLeg.idx) {
            const ag = e.who as Agent;
            if (ag.lane === ag.lane && ag.v < 0.5) queueAhead++;
          }
        }
        this.jp = { J, fromLane: L, fromLeg: L.endLeg, sigEntry: A?.crossed ? A.sigAtLine : sigEntry, stopped, blinkSide: this.blinkSide, blinkDist: this.blinkDist, t0: t, queueAhead, control };
        // immediate checks
        if (control === 'stop' || sigEntry === 'FR' || this.jp.sigEntry === 'FR') {
          if (!stopped && c.u > 0) {
            const minMph = toMph(A?.minV ?? v);
            this.emit('rolling_stop', minMph > 8 ? `You drove through the ${sigEntry === 'FR' ? 'flashing red light' : 'stop sign'} at ${Math.round(toMph(v))} mph without stopping.` : `Rolling stop: your lowest speed at the limit line was ${minMph.toFixed(1)} mph. A full stop means 0 mph.`, 8);
          } else if (A && A.stopFs !== null && A.stopFs > L.stopS + 1.5) this.emit('m_stop_past', 'You stopped past the limit line.', 10);
          if (queueAhead > 0 && control === 'stop' && J.legs.every((lg) => !lg.incoming.length || lg.control === 'stop')) this.emit('yield_4way', `${queueAhead} vehicle${queueAhead > 1 ? 's were' : ' was'} already stopped and waiting before you, so it was their turn to go first.`, 10);
        }
        const red = this.jp.sigEntry === 'R';
        if (red && !stopped && c.u > 0) {
          const arrow = isLeftOnly(L) && this.sig.legSignal(J, L.endLeg.idx)?.arrow === 'R';
          this.emit(arrow ? 'red_arrow' : 'red_light', `You entered the intersection on a red ${arrow ? 'arrow' : 'light'} at ${Math.round(toMph(v))} mph without stopping.`, 8);
          this.jp.sigEntry = 'R-reported';
        }
        if (this.traffic) this.traffic.dequeue(J, 'player');
      }
    }
    // blocking the intersection
    if (loc.kind === 'junction' && this.jp && v < MPS_STOP && this.jp.J.control === 'signal') {
      const s = this.sig.laneSignal(this.jp.fromLane);
      // waiting in the box for a left-turn gap is legal; being stuck behind a queue you could not clear is not
      const stuck = s === 'R' && this.leaderGap() < 12;
      if (this.timer('box', stuck, dt) > 3) this.emit('block_box', 'You entered the intersection without room to get through, and were stuck in it when the light turned red.', 30);
      if (s === 'R' && !stuck && this.timer('boxwait', true, dt) > 6) hints.push('Light is red: finish your turn and clear the intersection when safe');
    } else { this.timer('box', false, dt); this.timer('boxwait', false, dt); }

    // leaving the junction
    if (this.jp && loc.kind === 'road' && loc.road) {
      const J = this.jp.J;
      const toLeg = J.legs.find((lg) => lg.road === loc.road) ?? null;
      if (toLeg) this.finishPassage(toLeg);
      else if (t - this.jp.t0 > 1) this.jp = null;
    } else if (this.jp && loc.kind !== 'junction' && loc.kind !== 'road') {
      if (t - this.jp.t0 > 2) this.jp = null;
    }
    if (this.jp && t - this.jp.t0 > 90) this.jp = null;
    if (roadLane && roadLane.drivable) this.prevLane = roadLane;
  }

  private controlFor(L: Lane): string {
    const leg = L.endLeg!;
    const s = this.sig.laneSignal(L);
    if (s !== 'none') return 'signal';
    return leg.control;
  }

  private finishPassage(toLeg: Leg) {
    const jp = this.jp!;
    this.jp = null;
    const J = jp.J, from = jp.fromLeg;
    let move: string;
    if (toLeg === from) move = 'U';
    else move = classify(J, from, toLeg) ?? (() => {
      const a = wrapAngle(Math.atan2(toLeg.u.z, toLeg.u.x) - Math.atan2(-from.u.z, -from.u.x));
      return Math.abs(a) < 0.6 ? 'S' : a > 0 ? 'R' : 'L';
    })();
    this.lastPassage = { p: jp, move, t: this.t };
    this.onPassage(J, toLeg, move);
    const L = jp.fromLane;
    // red-light turns that were deferred (driver stopped first)
    if (jp.sigEntry === 'R') {
      const oneWayFrom = !L.road!.items.some((it) => it.dir !== L.dir && (it.kind === 'drive'));
      const oneWayTo = !toLeg.road.items.some((it) => it.dir !== toLeg.outgoing[0]?.dir && it.kind === 'drive');
      const arrow = isLeftOnly(L);
      if (move === 'R' && jp.stopped) {
        if (from.ntor) this.emit('ntor', 'You turned right on red where a NO TURN ON RED sign is posted.', 10);
      } else if (move === 'L' && jp.stopped && oneWayFrom && oneWayTo && !arrow) {
        // legal left on red from one-way onto one-way
      } else this.emit(arrow ? 'red_arrow' : 'red_light', move === 'R' ? 'You turned right on red.' : `You went ${move === 'S' ? 'straight' : move === 'L' ? 'left' : 'through'} on a red light after stopping.`, 8);
    }
    // turn signal (100 ft rule); bends and roundabouts are exempt
    const realJunction = J.legs.length >= 3 && !J.roundabout;
    if (realJunction && (move === 'L' || move === 'R' || move === 'U')) {
      const need = move === 'R' ? 1 : -1;
      if (jp.blinkSide !== need) this.emit('no_signal_turn', `You turned ${move === 'R' ? 'right' : move === 'L' ? 'left' : '(U-turn)'} without using your turn signal.`, 8);
      else if (jp.blinkDist < 30) this.emit(jp.blinkDist < 8 ? 'no_signal_turn' : 'm_late_signal', `Your signal was on for only ${Math.round(jp.blinkDist / 0.3048)} ft before the turn (100 ft required).`, 8);
    }
    // wrong lane for the move
    if (realJunction && L.moves.size > 0 && !L.moves.has(move as never)) {
      const allowedU = move === 'U' && L.moves.has('L');
      if (!allowedU) {
        const lanes = [...L.moves].map((m) => ({ L: 'left', R: 'right', S: 'straight', U: 'U-turn' }[m])).join('/');
        this.emit('wrong_lane_turn', `You went ${move === 'S' ? 'straight' : move === 'L' ? 'left' : move === 'R' ? 'right' : 'for a U-turn'} from a lane marked for ${lanes} only.`, 8);
      }
    }
    // U-turn legality
    if (move === 'U' && J.legs.length > 1) {
      const oneWay = !from.road.items.some((it) => it.dir === 1) || !from.road.items.some((it) => it.dir === -1);
      if (J.def.noUturn || from.road.def.noUturn || oneWay) this.emit('illegal_uturn', J.def.noUturn || from.road.def.noUturn ? 'You made a U-turn where a NO U-TURN sign is posted.' : 'You made a U-turn on a one-way street.', 8);
    }
  }

  /** An AI driver had to brake hard because of the player: decide whose fault it is. */
  private blameHardBrake(a: Agent, decel: number) {
    const t = this.t;
    const c = this.p.car;
    // player directly ahead and braking hard themselves → the follower's fault, not ours
    const dx = c.x - a.x, dz = c.z - a.z;
    const sameDir = Math.abs(wrapAngle(c.h - a.h)) < 0.6;
    const inJ = this.jp || (this.lastPassage && t - this.lastPassage.t < 2.5);
    const detail = `A driver had to brake hard (${(decel / 9.81).toFixed(1)} g) to avoid you.`;
    if (inJ) {
      const P = this.jp ?? this.lastPassage!.p;
      const move = this.lastPassage && !this.jp ? this.lastPassage.move : '?';
      const ctl = P.control;
      if (ctl === 'stop') this.emit(P.J.legs.every((lg) => !lg.incoming.length || lg.control === 'stop') ? 'yield_4way' : 'yield_stop', detail, 10);
      else if (ctl === 'yield') this.emit('yield_sign', detail, 10);
      else if (move === 'L' || move === 'U' || P.sigEntry === 'G' || P.sigEntry === 'FY') this.emit('yield_left', detail, 10);
      else this.emit('yield_general', detail, 10);
      return;
    }
    if (t - this.lastLaneChange < 4 && sameDir) { this.emit('unsafe_lane_change', 'You changed lanes in front of another car and it had to brake hard.', 10); return; }
    if (t - this.lastLot < 6) { this.emit('yield_general', 'You pulled out into traffic and another car had to brake hard.', 10); return; }
    void dx; void dz;
  }

  private crosswalkRule() {
    const c = this.p.car;
    const v = Math.abs(c.u);
    if (v < 0.5) return;
    const fx = Math.cos(c.h), fz = Math.sin(c.h);
    for (const cw of this.w.crosswalks) {
      if (Math.abs(cw.a.x - c.x) > 40 || Math.abs(cw.a.z - c.z) > 40) continue;
      // distance from car centre to crosswalk centre-line, and position along it
      const dx = c.x - cw.a.x, dz = c.z - cw.a.z;
      const along = dx * cw.dir.x + dz * cw.dir.z;
      const len = dist(cw.a, cw.b);
      const across = -dx * cw.dir.z + dz * cw.dir.x;
      const over = Math.abs(across) < c.halfLen + cw.width / 2 && along > -1 && along < len + 1;
      if (!over) { if (Math.abs(across) > 12) this.cwDone.delete(cw.id); continue; }
      if (this.cwDone.has(cw.id)) continue;
      // moving across it?
      const crossing = Math.abs(fx * cw.dir.z - fz * cw.dir.x) > 0.3;
      if (!crossing) continue;
      for (const ped of this.peds.pedsOn(cw.id)) {
        const pa = (ped.x - cw.a.x) * cw.dir.x + (ped.z - cw.a.z) * cw.dir.z;
        if (pa < -1.5 || pa > len + 1.5) continue;
        if (Math.abs(pa - along) < 6.5) {
          this.cwDone.add(cw.id);
          this.emit('ped_crosswalk', `A pedestrian was in the crosswalk ${Math.round(Math.abs(pa - along) / 0.3048)} ft from your car.`, 10);
          break;
        }
      }
    }
  }

  /** Gap (m) to the nearest vehicle ahead in roughly our lane. */
  leaderGap(): number {
    const c = this.p.car;
    const fx = Math.cos(c.h), fz = Math.sin(c.h);
    let best = Infinity;
    for (const a of this.traffic.agents) {
      if (a.ghost) continue;
      const dx = a.x - c.x, dz = a.z - c.z;
      if (Math.abs(dx) > 120 || Math.abs(dz) > 120) continue;
      const f = dx * fx + dz * fz;
      if (f <= 0) continue;
      const lat = -dx * fz + dz * fx;
      if (Math.abs(lat) > 1.6) continue;
      if (Math.abs(wrapAngle(a.h - c.h)) > 0.7) continue;
      const g = f - a.len / 2 - c.halfLen;
      if (g < best) best = g;
    }
    return best;
  }

  private queueBehind(): number {
    const c = this.p.car;
    const fx = Math.cos(c.h), fz = Math.sin(c.h);
    let n = 0;
    for (const a of this.traffic.agents) {
      if (a.role === 'parked') continue;
      const dx = a.x - c.x, dz = a.z - c.z;
      const f = dx * fx + dz * fz;
      if (f > -2 || f < -160) continue;
      if (Math.abs(wrapAngle(a.h - c.h)) > 1.2) continue;
      if (Math.abs(-dx * fz + dz * fx) > 30) continue;
      n++;
    }
    return n;
  }
}

function interpX(l: Lane, s: number): number | null {
  for (let i = 0; i < l.cum.length - 1; i++) if (l.cum[i + 1] >= s) { const t = (s - l.cum[i]) / (l.cum[i + 1] - l.cum[i] || 1); return l.pts[i].x + (l.pts[i + 1].x - l.pts[i].x) * t; }
  return null;
}

export { fromMph, type V2 };
