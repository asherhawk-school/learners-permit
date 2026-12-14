import type { Gear } from '../vehicle/carPhysics';

export interface HudState {
  mph: number; gear: Gear; autoGear: number; blinker: -1 | 0 | 1; blinkOn: boolean;
  belt: boolean; lights: boolean; wipers: boolean; parkBrake: boolean;
  limit: number | null; advisory: number | null; hints: string[];
  mode: 'practice' | 'test'; points: number; minor: number; maxMinor: number;
  fps: number; road: string; showFps: boolean; examiner: string | null; police: boolean;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement, html = '') => {
  const e = document.createElement(tag);
  e.className = cls;
  if (html) e.innerHTML = html;
  parent.appendChild(e);
  return e;
};

export class Hud {
  root: HTMLDivElement;
  private speed: HTMLElement; private unit: HTMLElement;
  private gears: HTMLElement[] = [];
  private bl: HTMLElement; private br: HTMLElement;
  private icBelt: HTMLElement; private icLights: HTMLElement; private icWipers: HTMLElement; private icPark: HTMLElement;
  private limit: HTMLElement; private limitNum: HTMLElement; private adv: HTMLElement;
  private hints: HTMLElement; private badge: HTMLElement; private score: HTMLElement; private fps: HTMLElement;
  private road: HTMLElement; private toasts: HTMLElement; private examiner: HTMLElement; private siren: HTMLElement;
  mapCanvas: HTMLCanvasElement;
  mirrorFrame: HTMLElement;
  private last: Record<string, string> = {};

  constructor(parent: HTMLElement) {
    this.root = el('div', 'hud', parent) as HTMLDivElement;
    const dash = el('div', 'dash panel', this.root);
    this.bl = el('div', 'blink left', dash, '&#9664;');
    const sp = el('div', 'spd', dash);
    this.speed = el('div', 'num', sp, '0');
    this.unit = el('div', 'unit', sp, 'MPH');
    this.br = el('div', 'blink right', dash, '&#9654;');
    const gr = el('div', 'gears', dash);
    for (const g of ['P', 'R', 'N', 'D']) this.gears.push(el('span', 'g', gr, g));
    const ic = el('div', 'icons', dash);
    this.icBelt = el('span', 'ic', ic, 'BELT');
    this.icLights = el('span', 'ic', ic, 'LIGHTS');
    this.icWipers = el('span', 'ic', ic, 'WIPERS');
    this.icPark = el('span', 'ic warn', ic, 'P-BRAKE');
    this.mapCanvas = el('canvas', 'minimap', this.root) as HTMLCanvasElement;
    this.mapCanvas.width = this.mapCanvas.height = 220;
    const tl = el('div', 'topleft', this.root);
    this.badge = el('div', 'badge', tl);
    this.score = el('div', 'score', tl);
    this.road = el('div', 'roadname', tl);
    const tr = el('div', 'topright', this.root);
    this.limit = el('div', 'limit', tr, '<div class="lt">SPEED<br>LIMIT</div>');
    this.limitNum = el('div', 'ln', this.limit);
    this.adv = el('div', 'adv', tr);
    this.hints = el('div', 'hints', tr);
    this.fps = el('div', 'fps', this.root);
    this.toasts = el('div', 'toasts', this.root);
    this.examiner = el('div', 'examiner panel', this.root);
    this.siren = el('div', 'siren', this.root);
    this.mirrorFrame = el('div', 'mirror', this.root);
  }

  private set(key: string, e: HTMLElement, v: string, html = false) {
    if (this.last[key] === v) return;
    this.last[key] = v;
    if (html) e.innerHTML = v; else e.textContent = v;
  }
  private cls(key: string, e: HTMLElement, c: string, on: boolean) {
    const k = key + c;
    const v = on ? '1' : '0';
    if (this.last[k] === v) return;
    this.last[k] = v;
    e.classList.toggle(c, on);
  }

  update(s: HudState) {
    this.set('spd', this.speed, String(Math.round(s.mph)));
    this.gears.forEach((g, i) => this.cls('g' + i, g, 'on', ['P', 'R', 'N', 'D'][i] === s.gear));
    this.set('gD', this.gears[3], s.gear === 'D' ? `D${s.autoGear}` : 'D');
    this.cls('bl', this.bl, 'on', s.blinker === -1 && s.blinkOn);
    this.cls('br', this.br, 'on', s.blinker === 1 && s.blinkOn);
    this.cls('belt', this.icBelt, 'on', s.belt);
    this.cls('belt', this.icBelt, 'warn', !s.belt);
    this.cls('lights', this.icLights, 'on', s.lights);
    this.cls('wip', this.icWipers, 'on', s.wipers);
    this.cls('park', this.icPark, 'hidden', !s.parkBrake);
    this.cls('lim', this.limit, 'hidden', s.limit === null);
    if (s.limit !== null) this.set('limn', this.limitNum, String(s.limit));
    this.cls('adv', this.adv, 'hidden', s.advisory === null);
    if (s.advisory !== null) this.set('advn', this.adv, `<div class="at">ADVISORY</div><div class="an">${s.advisory}</div><div class="at">MPH</div>`, true);
    this.set('hints', this.hints, s.hints.map((h) => `<div class="hint">${h}</div>`).join(''), true);
    this.set('badge', this.badge, s.mode === 'practice' ? 'PRACTICE' : 'ROAD TEST');
    this.cls('badge', this.badge, 'test', s.mode === 'test');
    this.set('score', this.score, s.mode === 'practice'
      ? `License points: <b class="${s.points >= 3 ? 'bad' : ''}">${s.points}</b> / 4`
      : `Minor errors: <b class="${s.minor >= s.maxMinor - 3 ? 'bad' : ''}">${s.minor}</b> / ${s.maxMinor}`, true);
    this.set('road', this.road, s.road);
    this.cls('fps', this.fps, 'hidden', !s.showFps);
    this.set('fps', this.fps, `${Math.round(s.fps)} fps`);
    this.cls('ex', this.examiner, 'hidden', !s.examiner);
    if (s.examiner) this.set('ext', this.examiner, `<span class="who">Examiner:</span> ${s.examiner}`, true);
    this.cls('siren', this.siren, 'on', s.police);
    void this.unit;
  }

  toast(text: string, kind: 'info' | 'bad' | 'good' | 'warn' = 'info', ms = 3500) {
    const t = el('div', 'toast ' + kind, this.toasts, text);
    setTimeout(() => t.classList.add('fade'), ms);
    setTimeout(() => t.remove(), ms + 600);
    while (this.toasts.children.length > 4) this.toasts.firstChild?.remove();
  }
}
