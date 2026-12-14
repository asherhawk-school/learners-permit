import * as THREE from 'three';
import './style.css';
import { buildMap } from './world/mapData';
import { compileWorld, type World, type Lane } from './world/world';
import { populate } from './world/scenery';
import { generateSigns } from './world/signs';
import { matchLane } from './world/locator';
import { buildWorldVisuals, type WorldVisuals } from './render/worldMesh';
import { Input } from './core/input';
import { Audio } from './core/audio';
import { store, TIME_HOURS } from './core/settings';
import { Player } from './vehicle/player';
import { PlayerCarModel } from './vehicle/carMesh';
import { CarCamera } from './vehicle/camera';
import type { OBB } from './vehicle/collide';
import { SignalSystem } from './traffic/signals';
import { Traffic, type Agent } from './traffic/traffic';
import { Pedestrians, type Ped } from './traffic/peds';
import { SpecialEvents } from './traffic/special';
import { LawEngine, type Violation } from './law/lawEngine';
import { RULES } from './law/cvc';
import { Police } from './police/police';
import { RoadTest } from './modes/roadTest';
import { Environment } from './env/environment';
import { Hud } from './ui/hud';
import { MiniMap } from './ui/minimap';
import { Menus } from './ui/menus';
import { toMph, wrapAngle } from './util/math';

const SIM_DT = 1 / 60;
type State = 'menu' | 'drive' | 'paused' | 'ticket';

export class Game {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  w: World;
  vis: WorldVisuals;
  input = new Input();
  audio = new Audio();
  player: Player;
  model: PlayerCarModel;
  cam: CarCamera;
  signals: SignalSystem;
  traffic: Traffic;
  peds: Pedestrians;
  special: SpecialEvents;
  law: LawEngine;
  police: Police;
  test: RoadTest;
  env: Environment;
  hud: Hud;
  minimap: MiniMap;
  menus: Menus;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  mirrorRT: THREE.WebGLRenderTarget;
  mirrorScene = new THREE.Scene();
  mirrorCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  state: State = 'menu';
  mode: 'practice' | 'test' = 'practice';
  t = 0; acc = 0; last = performance.now();
  fps = 60; fpsAcc = 0; fpsN = 0;
  parkBrake = false;
  bigMap: HTMLDivElement | null = null;
  heldAgents: { a: Agent; until: number }[] = [];
  lastBlink = false;
  trainHornT = 0;
  milesAcc = 0;
  dmvLane: Lane | null = null;

  constructor(parent: HTMLElement) {
    const { mb, extras } = buildMap();
    this.w = compileWorld(mb, (w) => populate(w, extras));
    generateSigns(this.w);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.info.autoReset = false;
    this.renderer.domElement.className = 'gl';
    parent.appendChild(this.renderer.domElement);

    this.vis = buildWorldVisuals(this.w, extras);
    this.scene.add(this.vis.root);
    this.scene.background = new THREE.Color(0xb4cde6);
    this.scene.fog = new THREE.Fog(0xb4cde6, 180, 720);
    this.hemi = new THREE.HemisphereLight(0xdbe9ff, 0x5a6b3a, 1.25);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -70; sc.right = 70; sc.top = 70; sc.bottom = -70; sc.near = 1; sc.far = 450;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun, this.sun.target);
    this.env = new Environment(this.scene, this.sun, this.hemi);

    this.player = new Player(this.w);
    this.model = new PlayerCarModel();
    this.scene.add(this.model.group);
    this.cam = new CarCamera(window.innerWidth / window.innerHeight);
    this.signals = new SignalSystem(this.w, this.vis);
    this.traffic = new Traffic(this.w, this.signals);
    this.scene.add(this.traffic.group);
    this.peds = new Pedestrians(this.w, this.signals);
    this.peds.traffic = this.traffic;
    this.traffic.peds = this.peds;
    this.scene.add(this.peds.group);
    this.special = new SpecialEvents(this.w, this.traffic, this.vis, this.scene);
    this.signals.railActiveAt = (x) => this.special.railActiveAt(x);
    this.traffic.railActiveAt = (x) => this.special.railActiveAt(x);
    this.special.horn = () => { if (this.t - this.trainHornT > 4) { this.trainHornT = this.t; this.audio.trainHorn(); } };
    this.law = new LawEngine(this.w, this.player, this.signals, this.traffic, this.peds, this.special);
    this.police = new Police(this.traffic, this.player, this.scene);
    this.test = new RoadTest(this.w, this.player, this.police);
    this.hud = new Hud(document.body);
    this.minimap = new MiniMap(this.w);
    this.menus = new Menus(this.w.spawns, {
      practice: (i) => this.startPractice(i),
      roadTest: () => this.startTest(),
      resume: () => { if (this.state === 'paused') this.state = 'drive'; },
      settingsChanged: () => this.applySettings(),
      resetLicense: () => { store.record.points = 0; store.record.tickets = []; store.record.tests = []; store.saveRecord(); },
      mainMenu: () => this.toMenu(),
    });
    this.dmvLane = this.w.roads.find((r) => r.name === 'DMV Dr')?.lanes.find((l) => l.drivable && l.endJ) ?? null;

    // wire events
    this.player.others = () => this.collidables();
    this.law.onViolation = (v) => this.onViolation(v);
    this.law.onWarn = (text) => this.hud.toast(text, 'warn', 4500);
    this.law.onPassage = (J, to) => { if (this.mode === 'test') this.test.passage(J, to); };
    this.police.onMessage = (text, kind) => this.hud.toast(text, kind, 5000);
    this.police.onTicket = (vs, notes) => this.showTicket(vs, notes);
    this.police.onEvade = () => this.evaded();
    this.test.onSay = (text) => this.say(text);
    this.test.onEnd = (passed) => this.endTest(passed);

    // mirror
    this.mirrorRT = new THREE.WebGLRenderTarget(512, 160);
    const pg = new THREE.PlaneGeometry(2, 2);
    const uv = pg.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
    this.mirrorScene.add(new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ map: this.mirrorRT.texture })));

    this.applySettings();
    const s = this.w.spawns[0];
    this.player.spawn(s.p.x, s.p.z, s.h);
    window.addEventListener('resize', () => this.resize());
    const startAudio = () => { this.audio.start(); this.audio.setMuted(!store.settings.sound); };
    window.addEventListener('keydown', startAudio);
    window.addEventListener('pointerdown', startAudio);
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        if (this.bigMap) { this.toggleMap(); return; }
        if (this.menus.open) { if (!this.menus.escape() && this.state === 'paused') { this.menus.close(); this.state = 'drive'; } return; }
        if (this.state === 'drive') { this.state = 'paused'; this.menus.showPause(); }
      }
      if (e.code === 'KeyM' && (this.state === 'drive' || this.bigMap)) this.toggleMap();
    });
    (window as unknown as { game: Game }).game = this;
    document.getElementById('loading')?.remove();
    this.menus.showMain(false);
    requestAnimationFrame((t) => this.frame(t));
  }

  // ------------------------------------------------------------------ setup & modes
  applySettings() {
    const s = store.settings;
    const pr = s.graphics === 'low' ? 1 : s.graphics === 'medium' ? Math.min(window.devicePixelRatio, 1.25) : Math.min(window.devicePixelRatio, 2);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = s.graphics !== 'low';
    const ms = s.graphics === 'high' ? 2048 : 1024;
    if (this.sun.shadow.mapSize.x !== ms) { this.sun.shadow.mapSize.set(ms, ms); this.sun.shadow.map?.dispose(); this.sun.shadow.map = null as unknown as THREE.WebGLRenderTarget; }
    this.env.autoCycle = s.time === 'cycle';
    this.env.hour = TIME_HOURS[s.time];
    this.env.weather = s.weather;
    this.traffic.density = s.traffic === 'low' ? 45 : s.traffic === 'medium' ? 90 : 140;
    this.peds.density = s.traffic === 'low' ? 35 : s.traffic === 'medium' ? 60 : 90;
    this.law.env.tolerance = s.tolerance;
    this.law.env.hints = s.hints;
    this.audio.setMuted(!s.sound);
  }

  resetWorldState() {
    this.traffic.refill = true;
    this.peds.refill = true;
    this.law.reset();
    this.police.reset();
    this.parkBrake = false;
    this.player.belt = false; this.player.headlights = false; this.player.wipers = false; this.player.blinker = 0;
    this.input.clearPresses();
  }

  startPractice(i: number) {
    this.mode = 'practice';
    this.resetWorldState();
    const s = this.w.spawns[i];
    this.spawnInLane(s.p.x, s.p.z, s.h);
    this.law.env.mode = 'practice';
    this.state = 'drive';
    this.hud.toast(`${s.name}: ${s.desc}`, 'info', 6000);
    if (store.record.points > 0) this.hud.toast(`You have ${store.record.points} point${store.record.points > 1 ? 's' : ''} on your license. 4 points = suspended.`, 'warn', 5000);
  }

  /** Spawn at a point, snapped to the centre of a lane going our way if we are on a road. */
  spawnInLane(x: number, z: number, h: number) {
    const p = this.player;
    p.spawn(x, z, h);
    const rx = -Math.sin(h), rz = Math.cos(h);
    for (let k = 0; k < 3; k++) {
      const L = p.loc;
      if (L.kind !== 'road' || !L.lane?.drivable) return;
      if (Math.abs(wrapAngle(L.laneHeading - h)) < 1.2) {
        p.spawn(x - rx * L.laneD, z - rz * L.laneD, L.laneHeading);
        return;
      }
      x += rx * 2.5; z += rz * 2.5;   // on the oncoming side: move right
      p.spawn(x, z, h);
    }
  }

  startTest() {
    this.mode = 'test';
    this.resetWorldState();
    this.player.spawn(-268.2, 1058, -Math.PI / 2);
    this.law.env.mode = 'test';
    this.test.start(this.dmvLane);
    this.state = 'drive';
    this.hud.toast('DMV Road Test: follow the examiner. Any dangerous error fails immediately; more than 15 minor errors also fails.', 'info', 7000);
  }

  toMenu() {
    this.state = 'menu';
    this.police.reset();
    this.menus.showMain(false);
  }

  say(text: string) {
    if (store.settings.voice && 'speechSynthesis' in window) {
      try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text.replace(/\(.*?\)/g, '')); u.rate = 1.02; speechSynthesis.speak(u); } catch { /* ignore */ }
    }
  }

  // ------------------------------------------------------------------ law outcomes
  onViolation(v: Violation) {
    if (this.state !== 'drive') return;
    if (this.mode === 'practice') {
      this.hud.toast(`⚠ ${v.rule.title}: ${v.detail}`, 'bad', 5000);
      this.audio.chime(true);
      this.police.report(v);
    } else {
      if (v.rule.testOnly) {
        this.hud.toast(`Minor error (${this.test.minors.length + 1}/15): ${v.rule.title}`, 'warn', 3500);
        this.audio.chime(true);
      }
      this.test.violation(v);
    }
  }

  showTicket(vs: Violation[], notes: string[]) {
    this.state = 'ticket';
    const r = store.record;
    const before = r.points;
    for (const v of vs) {
      r.points += v.rule.points;
      r.tickets.push({ t: Date.now(), title: v.rule.title, code: v.rule.code, points: v.rule.points, detail: v.detail });
    }
    store.saveRecord();
    this.menus.showTicket(vs, notes, before, r.points, () => {
      if (r.points >= 4) {
        r.suspensions++;
        store.saveRecord();
        this.menus.showSuspended(() => {
          r.points = 0; r.tickets = []; store.saveRecord();
          this.police.reset();
          this.toMenu();
        });
      } else {
        this.police.release();
        this.state = 'drive';
        this.input.clearPresses();
      }
    });
  }

  evaded() {
    const v: Violation = { rule: RULES.evading, detail: 'You kept driving for more than 25 seconds after the officer turned on lights and siren.', t: this.t, x: 0, z: 0 };
    const vs = [...this.police.pending, v];
    this.police.pending = [];
    store.record.points = Math.max(store.record.points + 2, 4);
    this.state = 'ticket';
    this.menus.showTicket(vs, ['Fleeing from police leads to an immediate suspension.'], store.record.points - 2, store.record.points, () => {
      store.record.suspensions++;
      for (const x of vs) store.record.tickets.push({ t: Date.now(), title: x.rule.title, code: x.rule.code, points: x.rule.points, detail: x.detail });
      store.saveRecord();
      this.menus.showSuspended(() => { store.record.points = 0; store.record.tickets = []; store.saveRecord(); this.police.reset(); this.toMenu(); });
    });
  }

  endTest(passed: boolean) {
    this.state = 'ticket';
    store.record.tests.push({ t: Date.now(), passed, minors: this.test.minors.length, critical: this.test.critical?.rule.title ?? null });
    store.saveRecord();
    this.say(passed ? 'Congratulations, you passed.' : 'I\'m sorry, that is a fail.');
    this.audio.chime(!passed);
    this.menus.showTestResult(passed, this.test.minors, this.test.critical, () => this.toMenu());
  }

  // ------------------------------------------------------------------ loop
  resize() {
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.cam.resize(window.innerWidth / window.innerHeight);
  }

  collidables(): OBB[] {
    const c = this.player.car;
    const out: (OBB & { tag: string; ref?: unknown })[] = this.traffic.obbsNear(c.x, c.z, 12);
    for (const p of this.peds.near(c.x, c.z, 8)) out.push({ x: p.x, z: p.z, h: p.h, hl: 0.25, hw: 0.25, tag: 'pedestrian', ref: p });
    return out;
  }

  frame(now: number) {
    requestAnimationFrame((t) => this.frame(t));
    let dt = (now - this.last) / 1000;
    this.last = now;
    if (dt > 0.25) dt = 0.25;
    this.fpsAcc += dt; this.fpsN++;
    if (this.fpsAcc > 0.5) { this.fps = this.fpsN / this.fpsAcc; this.fpsAcc = 0; this.fpsN = 0; }
    if (this.state === 'drive' || this.state === 'menu') {
      this.acc += dt;
      let n = 0;
      while (this.acc >= SIM_DT && n < 5) { this.tick(SIM_DT); this.acc -= SIM_DT; n++; }
      if (n === 5) this.acc = 0;
    }
    this.render(Math.min(1, this.acc / SIM_DT), dt);
  }

  tick(dt: number) {
    const inp = this.input, p = this.player, c = p.car;
    this.t += dt;
    const driving = this.state === 'drive';
    const canDrive = driving && !(this.police.state === 'walkup' || this.police.state === 'ticket');
    if (canDrive) {
      if (inp.hit('KeyZ')) { const e = c.shift(-1); if (e) this.hud.toast(e, 'warn', 2000); }
      if (inp.hit('KeyX')) { const e = c.shift(1); if (e) this.hud.toast(e, 'warn', 2000); }
      if (inp.hit('KeyQ')) p.setBlinker(-1, this.t);
      if (inp.hit('KeyE')) p.setBlinker(1, this.t);
      if (inp.hit('KeyB')) { p.belt = !p.belt; this.hud.toast(p.belt ? 'Seatbelt fastened' : 'Seatbelt unfastened', p.belt ? 'good' : 'warn', 1500); }
      if (inp.hit('KeyH')) { p.headlights = !p.headlights; this.hud.toast(p.headlights ? 'Headlights on' : 'Headlights off', 'info', 1200); }
      if (inp.hit('KeyV')) { p.wipers = !p.wipers; this.hud.toast(p.wipers ? 'Wipers on' : 'Wipers off', 'info', 1200); }
      if (inp.hit('KeyC')) this.cam.cycle();
      if (inp.hit('Space')) { this.parkBrake = !this.parkBrake; this.hud.toast(this.parkBrake ? 'Parking brake set' : 'Parking brake released', 'info', 1200); }
    } else inp.clearPresses();
    p.horn = canDrive && inp.isDown('KeyG');
    this.cam.lookBack = canDrive && inp.isDown('Tab') ? (inp.isDown('KeyA', 'ArrowLeft') ? -1 : inp.isDown('KeyD', 'ArrowRight') ? 1 : 0) : 0;
    const ctl = canDrive && this.state !== 'menu'
      ? { throttle: inp.throttle, brake: inp.brake, steer: this.cam.lookBack ? 0 : inp.steer, handbrake: this.parkBrake }
      : { throttle: 0, brake: this.state === 'menu' ? 1 : inp.brake, steer: 0, handbrake: this.parkBrake };
    p.prev = { x: c.x, y: c.y, z: c.z, h: c.h };
    c.mu = this.env.grip;
    if (this.state !== 'menu') { p.step(dt / 2, ctl, this.t); p.step(dt / 2, ctl, this.t); }
    this.milesAcc += Math.abs(c.u) * dt;
    // crash side-effects
    for (const cr of p.crashes) {
      this.audio.crash(cr.impact);
      const ref = cr.ref as { agent?: Agent } | Ped | undefined;
      if (ref && 'agent' in ref && ref.agent) { ref.agent.v = 0; ref.agent.hold = true; this.heldAgents.push({ a: ref.agent, until: this.t + 8 }); }
      else if (ref && 'hitT' in ref) (ref as Ped).hitT = 4;
    }
    this.heldAgents = this.heldAgents.filter((h) => { if (this.t > h.until) { h.a.hold = false; return false; } return true; });
    // player as seen by AI
    const loc = p.loc;
    const alignedLane = loc?.lane && loc.lane.drivable && Math.abs(wrapAngle(c.h - loc.laneHeading)) < 1.2 ? loc.lane : null;
    let conn: Lane | null = null, connS = 0;
    if (loc?.kind === 'junction' && loc.junction) {
      const m = matchLane(loc.junction.connectors, { x: c.x, z: c.z }, c.h, 3);
      if (m) { conn = m.lane; connS = m.s; }
    }
    this.traffic.player = { x: c.x, z: c.z, h: c.h, v: c.u, hl: c.halfLen, hw: c.halfWid, lane: alignedLane, laneS: loc?.laneS ?? 0, conn, connS, inJunction: loc?.junction ?? null };
    this.peds.playerPos = { x: c.x, z: c.z }; this.peds.playerV = Math.abs(c.u); this.peds.playerH = c.h;
    this.peds.childrenPresent = this.env.hour > 7 && this.env.hour < 16.5;
    this.law.env.childrenPresent = this.peds.childrenPresent;
    this.law.env.night = this.env.isNight;
    this.law.env.weather = this.env.weather;
    this.signals.update(dt);
    this.special.update(dt, p);
    this.traffic.night = this.env.darkness > 0.5;
    this.traffic.update(dt, c.x, c.z);
    this.peds.update(dt, c.x, c.z);
    for (const a of this.traffic.honks) if (Math.hypot(a.x - c.x, a.z - c.z) < 60) { this.audio.honk(); this.hud.toast('Honk! The light is green.', 'info', 1500); }
    if (driving) {
      this.law.enabled = true;
      this.law.update(dt, this.t);
      if (this.mode === 'practice') this.police.update(dt);
      else this.test.update(dt, () => this.police.pulledOver().ok);
    } else p.crashes.length = 0;
    if (this.milesAcc > 160) { store.record.miles += this.milesAcc / 1609.34; this.milesAcc = 0; store.saveRecord(); }
  }

  render(alpha: number, dt: number) {
    const p = this.player, c = p.car, pr = p.prev;
    const x = pr.x + (c.x - pr.x) * alpha, z = pr.z + (c.z - pr.z) * alpha, y = pr.y + (c.y - pr.y) * alpha;
    const h = pr.h + wrapAngle(c.h - pr.h) * alpha;
    this.model.update(x, y, z, h, c.pitch, c.roll, c.delta, c.wheelSpin);
    const blinkOn = Math.floor(this.t * 2.5) % 2 === 0;
    if (p.blinker !== 0 && blinkOn !== this.lastBlink) this.audio.tick(blinkOn);
    this.lastBlink = blinkOn;
    const night = this.env.darkness > 0.5;
    this.model.blinkL.color.setHex(p.blinker === -1 && blinkOn ? 0xffa000 : 0x553300);
    this.model.blinkR.color.setHex(p.blinker === 1 && blinkOn ? 0xffa000 : 0x553300);
    this.model.tailMat.color.setHex(c.brk > 0.05 ? 0xff2020 : p.headlights ? 0x991515 : 0x551111);
    this.model.headMat.color.setHex(p.headlights ? 0xfffbe0 : 0x777766);
    this.model.revMat.color.setHex(c.gear === 'R' ? 0xffffff : 0x666666);
    this.cam.update(dt, x, y, z, h, c.pitch, c.roll, c.speed, this.model.kit.eye);
    const chase = this.cam.mode === 'chase';
    this.model.cockpit.visible = this.cam.mode === 'cockpit';
    this.model.body.visible = chase;
    for (const wv of this.model.wheels) wv.visible = chase;
    this.env.update(this.state === 'drive' ? dt : 0, x, y, z, h, p.headlights, this.vis.buildingMat, this.vis.streetLampHeads);
    // nothing past the fog is visible: cull it
    const far = (this.scene.fog as THREE.Fog).far + 40;
    if (this.cam.cam.far !== far) { this.cam.cam.far = far; this.cam.cam.updateProjectionMatrix(); }
    this.traffic.render(alpha, x, z, this.t);
    this.peds.render(alpha);

    const r = this.renderer;
    r.info.reset();
    r.setRenderTarget(null);
    r.autoClear = true;
    r.render(this.scene, this.cam.cam);
    // rear-view mirror (shares the shadow map of the main pass)
    const mv = this.model.group.visible;
    this.model.group.visible = false;
    const shadowAuto = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;
    r.setRenderTarget(this.mirrorRT);
    r.render(this.scene, this.cam.mirror);
    r.setRenderTarget(null);
    r.shadowMap.autoUpdate = shadowAuto;
    this.model.group.visible = mv;
    const rect = this.hud.mirrorFrame.getBoundingClientRect();
    r.autoClear = false;
    r.setViewport(rect.left + 4, window.innerHeight - rect.bottom + 4, rect.width - 8, rect.height - 8);
    r.render(this.mirrorScene, this.mirrorCam);
    r.setViewport(0, 0, window.innerWidth, window.innerHeight);
    r.autoClear = true;

    // audio
    let siren: number | null = null;
    for (const a of [this.police.car, this.special.ambulance]) if (a && a.siren) { const d = Math.hypot(a.x - x, a.z - z); siren = siren === null ? d : Math.min(siren, d); }
    this.audio.update(c.rpm, c.thr, c.skid, p.horn, siren, this.t, this.env.weather === 'rain');

    // HUD
    const loc = p.loc;
    const roadName = loc?.road?.name ?? loc?.junction?.name ?? (loc?.lot ? `${loc.lot.name} lot` : '');
    const hintsOn = store.settings.hints;
    this.hud.update({
      mph: toMph(Math.abs(c.u)), gear: c.gear, autoGear: c.autoGear, blinker: p.blinker, blinkOn,
      belt: p.belt, lights: p.headlights, wipers: p.wipers, parkBrake: this.parkBrake,
      limit: hintsOn ? this.law.limit : null, advisory: hintsOn ? this.law.advisory : null,
      hints: this.state === 'drive' ? this.law.hints : [],
      mode: this.mode, points: store.record.points, minor: this.test.minors.length, maxMinor: 15, fps: this.fps,
      road: `${roadName}${roadName ? ' · ' : ''}${this.env.label()}`, showFps: store.settings.showFps,
      examiner: this.mode === 'test' && this.state === 'drive' ? this.test.instruction : null,
      police: this.police.state === 'pursuit',
    });
    this.hud.root.classList.toggle('hidden', this.state === 'menu');
    const dots: { x: number; z: number; c: string }[] = [];
    for (const a of this.traffic.agents) {
      if (Math.abs(a.x - x) > 200 || Math.abs(a.z - z) > 200) continue;
      if (a.role === 'police' || a.role === 'ambulance') dots.push({ x: a.x, z: a.z, c: Math.floor(this.t * 4) % 2 ? '#ff3030' : '#3060ff' });
      else if (a.role === 'bus') dots.push({ x: a.x, z: a.z, c: '#ffc928' });
      else if (a.role === 'civ') dots.push({ x: a.x, z: a.z, c: '#d8d8d8' });
    }
    const route = this.mode === 'test' && this.state === 'drive' ? this.test.routeLine() : null;
    this.minimap.draw(this.hud.mapCanvas, x, z, h, dots, route);
    if (this.bigMap) {
      const cv = this.bigMap.querySelector('canvas')!;
      this.minimap.drawFull(cv, x, z, h, this.w.spawns.map((s) => ({ x: s.p.x, z: s.p.z, t: s.name })), route);
    }
  }

  toggleMap() {
    if (this.bigMap) { this.bigMap.remove(); this.bigMap = null; return; }
    const d = document.createElement('div');
    d.className = 'bigmap';
    const cv = document.createElement('canvas');
    const s = Math.min(window.innerWidth, window.innerHeight) * 0.92;
    cv.width = cv.height = Math.round(s);
    d.appendChild(cv);
    const cap = document.createElement('div');
    cap.className = 'cap';
    cap.textContent = 'Map of Valle Verde. Press M or Esc to close.';
    d.appendChild(cap);
    document.body.appendChild(d);
    this.bigMap = d;
  }
}

new Game(document.getElementById('app')!);
