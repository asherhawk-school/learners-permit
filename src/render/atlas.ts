import * as THREE from 'three';

export interface AtlasEntry { u0: number; v0: number; u1: number; v1: number; ww: number; wh: number; }

type Draw = (c: CanvasRenderingContext2D, w: number, h: number) => void;
interface Spec { pw: number; ph: number; ww: number; wh: number; draw: Draw; }

const YEL = '#f6c90e', FYG = '#c6e01f', RED = '#c8102e', GRN = '#0b6b3a', ORG = '#f28c00', BLK = '#111', WHT = '#fafafa';

function txt(c: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color = BLK, weight = '700', font = 'Arial Narrow, Arial, Helvetica, sans-serif') {
  c.fillStyle = color;
  c.font = `${weight} ${size}px ${font}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(s, x, y);
}
function fitTxt(c: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, maxW: number, color = BLK) {
  c.font = `700 ${size}px Arial Narrow, Arial, sans-serif`;
  let sz = size;
  while (c.measureText(s).width > maxW && sz > 8) { sz -= 2; c.font = `700 ${sz}px Arial Narrow, Arial, sans-serif`; }
  txt(c, s, x, y, sz, color);
}
function rrect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
  c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
  c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath();
}
function plate(c: CanvasRenderingContext2D, w: number, h: number, bg: string, border: string, bw = 6, r = 10) {
  c.fillStyle = border; rrect(c, 1, 1, w - 2, h - 2, r); c.fill();
  c.fillStyle = bg; rrect(c, bw, bw, w - bw * 2, h - bw * 2, r * 0.7); c.fill();
}
function diamond(c: CanvasRenderingContext2D, s: number, bg: string) {
  c.save(); c.translate(s / 2, s / 2); c.rotate(Math.PI / 4);
  const a = s / Math.SQRT2 - 4;
  c.fillStyle = BLK; rrect(c, -a / 2, -a / 2, a, a, 10); c.fill();
  c.fillStyle = bg; rrect(c, -a / 2 + 6, -a / 2 + 6, a - 12, a - 12, 7); c.fill();
  c.restore();
}
function arrow(c: CanvasRenderingContext2D, x: number, y: number, len: number, ang: number, color: string, w = 14) {
  c.save(); c.translate(x, y); c.rotate(ang);
  c.fillStyle = color;
  c.fillRect(-len / 2, -w / 2, len - w * 1.4, w);
  c.beginPath(); c.moveTo(len / 2, 0); c.lineTo(len / 2 - w * 2, -w * 1.5); c.lineTo(len / 2 - w * 2, w * 1.5); c.closePath(); c.fill();
  c.restore();
}

function specFor(key: string): Spec | null {
  const [k, a, b] = key.split(':');
  switch (k) {
    case 'stop': return { pw: 192, ph: 192, ww: 0.9, wh: 0.9, draw: (c, w) => {
      const oct = (r: number, col: string) => { c.fillStyle = col; c.beginPath(); for (let i = 0; i < 8; i++) { const t = Math.PI / 8 + (i * Math.PI) / 4; c.lineTo(w / 2 + Math.cos(t) * r, w / 2 + Math.sin(t) * r); } c.closePath(); c.fill(); };
      oct(w / 2 - 1, WHT); oct(w / 2 - 8, RED); txt(c, 'STOP', w / 2, w / 2 + 3, 62, WHT);
    } };
    case 'allway': return { pw: 192, ph: 64, ww: 0.6, wh: 0.2, draw: (c, w, h) => { plate(c, w, h, WHT, RED, 5, 6); txt(c, 'ALL WAY', w / 2, h / 2 + 2, 38, RED); } };
    case 'yield': return { pw: 192, ph: 176, ww: 0.9, wh: 0.8, draw: (c, w, h) => {
      c.fillStyle = RED; c.beginPath(); c.moveTo(2, 4); c.lineTo(w - 2, 4); c.lineTo(w / 2, h - 4); c.closePath(); c.fill();
      c.fillStyle = WHT; c.beginPath(); c.moveTo(38, 26); c.lineTo(w - 38, 26); c.lineTo(w / 2, h - 50); c.closePath(); c.fill();
      txt(c, 'YIELD', w / 2, 58, 30, RED);
    } };
    case 'speed': return { pw: 160, ph: 200, ww: 0.62, wh: 0.78, draw: (c, w, h) => {
      plate(c, w, h, WHT, BLK, 6, 10); txt(c, 'SPEED', w / 2, 34, 32); txt(c, 'LIMIT', w / 2, 70, 32); txt(c, a, w / 2, 138, 92);
    } };
    case 'school_speed': return { pw: 160, ph: 220, ww: 0.6, wh: 0.82, draw: (c, w, h) => {
      plate(c, w, h, WHT, BLK, 5, 8); txt(c, 'SPEED', w / 2, 24, 24); txt(c, 'LIMIT', w / 2, 50, 24); txt(c, '25', w / 2, 100, 68);
      txt(c, 'WHEN', w / 2, 150, 20); txt(c, 'CHILDREN', w / 2, 172, 20); txt(c, 'ARE PRESENT', w / 2, 194, 19);
    } };
    case 'school': case 'school_xing': return { pw: 180, ph: 200, ww: 0.75, wh: 0.85, draw: (c, w, h) => {
      c.fillStyle = BLK; c.beginPath(); c.moveTo(w / 2, 2); c.lineTo(w - 2, h * 0.42); c.lineTo(w - 2, h - 2); c.lineTo(2, h - 2); c.lineTo(2, h * 0.42); c.closePath(); c.fill();
      c.fillStyle = FYG; c.beginPath(); c.moveTo(w / 2, 10); c.lineTo(w - 9, h * 0.44); c.lineTo(w - 9, h - 9); c.lineTo(9, h - 9); c.lineTo(9, h * 0.44); c.closePath(); c.fill();
      // two children
      c.fillStyle = BLK;
      for (const [x, s] of [[w * 0.38, 1], [w * 0.62, 0.85]] as [number, number][]) {
        c.beginPath(); c.arc(x, h * 0.42, 9 * s, 0, Math.PI * 2); c.fill();
        c.fillRect(x - 7 * s, h * 0.47, 14 * s, 34 * s);
        c.fillRect(x - 7 * s, h * 0.47 + 32 * s, 5 * s, 22 * s); c.fillRect(x + 2 * s, h * 0.47 + 32 * s, 5 * s, 22 * s);
      }
      txt(c, k === 'school' ? 'SCHOOL' : 'XING', w / 2, h - 26, 26);
    } };
    case 'ntor': return { pw: 160, ph: 200, ww: 0.6, wh: 0.75, draw: (c, w, h) => {
      plate(c, w, h, WHT, BLK, 5, 8); txt(c, 'NO', w / 2, 30, 30); txt(c, 'TURN', w / 2, 72, 34); txt(c, 'ON', w / 2, 110, 30);
      c.fillStyle = RED; c.beginPath(); c.arc(w / 2, 158, 26, 0, Math.PI * 2); c.fill(); txt(c, 'RED', w / 2, 159, 18, WHT);
    } };
    case 'nouturn': return { pw: 180, ph: 180, ww: 0.7, wh: 0.7, draw: (c, w, h) => {
      plate(c, w, h, WHT, BLK, 5, 8);
      c.strokeStyle = BLK; c.lineWidth = 16; c.beginPath(); c.moveTo(70, 140); c.lineTo(70, 80); c.arc(95, 80, 25, Math.PI, 0); c.lineTo(120, 110); c.stroke();
      c.fillStyle = BLK; c.beginPath(); c.moveTo(100, 105); c.lineTo(140, 105); c.lineTo(120, 135); c.closePath(); c.fill();
      c.strokeStyle = RED; c.lineWidth = 14; c.beginPath(); c.arc(w / 2, h / 2, 66, 0, Math.PI * 2); c.stroke();
      c.beginPath(); c.moveTo(w / 2 - 46, h / 2 - 46); c.lineTo(w / 2 + 46, h / 2 + 46); c.stroke();
    } };
    case 'oneway_r': case 'oneway_l': return { pw: 256, ph: 86, ww: 0.95, wh: 0.32, draw: (c, w, h) => {
      plate(c, w, h, BLK, WHT, 4, 6);
      const dir = k === 'oneway_r' ? 1 : -1;
      c.fillStyle = WHT; c.beginPath();
      const x0 = dir > 0 ? 20 : w - 20, x1 = dir > 0 ? w - 20 : 20;
      c.moveTo(x0, h / 2 - 16); c.lineTo(x1 - dir * 44, h / 2 - 16); c.lineTo(x1 - dir * 44, h / 2 - 30); c.lineTo(x1, h / 2);
      c.lineTo(x1 - dir * 44, h / 2 + 30); c.lineTo(x1 - dir * 44, h / 2 + 16); c.lineTo(x0, h / 2 + 16); c.closePath(); c.fill();
      txt(c, 'ONE WAY', w / 2 - dir * 14, h / 2 + 1, 24, BLK);
    } };
    case 'dne': return { pw: 180, ph: 180, ww: 0.75, wh: 0.75, draw: (c, w, h) => {
      c.fillStyle = WHT; c.fillRect(0, 0, w, h);
      c.fillStyle = RED; c.beginPath(); c.arc(w / 2, h / 2, w / 2 - 6, 0, Math.PI * 2); c.fill();
      c.fillStyle = WHT; c.fillRect(24, h / 2 - 13, w - 48, 26);
      txt(c, 'DO NOT', w / 2, 46, 24, WHT); txt(c, 'ENTER', w / 2, h - 44, 24, WHT);
    } };
    case 'wrongway': return { pw: 220, ph: 150, ww: 0.9, wh: 0.6, draw: (c, w, h) => { plate(c, w, h, RED, WHT, 6, 8); txt(c, 'WRONG', w / 2, 48, 46, WHT); txt(c, 'WAY', w / 2, 104, 46, WHT); } };
    case 'curve': case 'hairpin': return { pw: 180, ph: 250, ww: 0.75, wh: 1.04, draw: (c, w) => {
      diamond(c, w, YEL);
      c.strokeStyle = BLK; c.lineWidth = 14; c.lineCap = 'butt';
      const dir = a === 'r' ? 1 : -1;
      c.beginPath();
      if (k === 'hairpin') { c.moveTo(w / 2 - dir * 22, w / 2 + 44); c.lineTo(w / 2 - dir * 22, w / 2 - 4); c.arc(w / 2, w / 2 - 4, 22, Math.PI, 0, dir < 0); c.lineTo(w / 2 + dir * 22, w / 2 + 18); }
      else { c.moveTo(w / 2 - dir * 10, w / 2 + 50); c.lineTo(w / 2 - dir * 10, w / 2); c.quadraticCurveTo(w / 2 - dir * 10, w / 2 - 30, w / 2 + dir * 22, w / 2 - 34); }
      c.stroke();
      if (k === 'hairpin') arrow(c, w / 2 + dir * 22, w / 2 + 30, 26, Math.PI / 2, BLK, 10);
      else arrow(c, w / 2 + dir * 26, w / 2 - 35, 24, dir > 0 ? 0 : Math.PI, BLK, 10);
      c.fillStyle = BLK; rrect(c, 22, w + 4, w - 44, 62, 6); c.fill(); c.fillStyle = YEL; rrect(c, 27, w + 9, w - 54, 52, 4); c.fill();
      txt(c, `${b} MPH`, w / 2, w + 36, 32);
    } };
    case 'rxr': return { pw: 180, ph: 180, ww: 0.75, wh: 0.75, draw: (c, w, h) => {
      c.fillStyle = BLK; c.beginPath(); c.arc(w / 2, h / 2, w / 2 - 2, 0, Math.PI * 2); c.fill();
      c.fillStyle = YEL; c.beginPath(); c.arc(w / 2, h / 2, w / 2 - 8, 0, Math.PI * 2); c.fill();
      c.strokeStyle = BLK; c.lineWidth = 12; c.beginPath(); c.moveTo(42, 42); c.lineTo(w - 42, h - 42); c.moveTo(w - 42, 42); c.lineTo(42, h - 42); c.stroke();
      txt(c, 'R', 46, h / 2, 40); txt(c, 'R', w - 46, h / 2, 40);
    } };
    case 'hov': return { pw: 200, ph: 250, ww: 0.75, wh: 0.94, draw: (c, w, h) => {
      plate(c, w, h, WHT, BLK, 5, 8); txt(c, 'CARPOOL', w / 2, 28, 28); txt(c, 'LANE', w / 2, 58, 28);
      c.strokeStyle = BLK; c.lineWidth = 6; c.beginPath(); c.moveTo(w / 2, 78); c.lineTo(w / 2 + 26, 108); c.lineTo(w / 2, 138); c.lineTo(w / 2 - 26, 108); c.closePath(); c.stroke();
      txt(c, '2+ ONLY', w / 2, 162, 28); txt(c, '6-10 AM', w / 2, 196, 24); txt(c, '3-7 PM', w / 2, 226, 24);
    } };
    case 'guide': {
      const [top, name] = (a ?? '').split('|');
      return { pw: 512, ph: 200, ww: 4.2, wh: 1.65, draw: (c, w, h) => {
        plate(c, w, h, GRN, WHT, 6, 14);
        c.fillStyle = YEL; rrect(c, w - 130, 12, 112, 40, 6); c.fill(); txt(c, top, w - 74, 33, 28);
        fitTxt(c, name, w / 2 - 20, h / 2 + 8, 64, w - 80, WHT);
        txt(c, '1/4 MILE', w / 2, h - 30, 30, WHT);
      } };
    }
    case 'exit_only': return { pw: 200, ph: 110, ww: 0.9, wh: 0.5, draw: (c, w, h) => { plate(c, w, h, YEL, BLK, 5, 8); txt(c, 'EXIT', w / 2, 36, 36); txt(c, 'ONLY', w / 2, 76, 36); } };
    case 'merge_l': return { pw: 180, ph: 180, ww: 0.85, wh: 0.85, draw: (c, w) => {
      diamond(c, w, YEL); txt(c, 'LANE', w / 2, w / 2 - 34, 24); txt(c, 'ENDS', w / 2, w / 2 - 8, 24); txt(c, 'MERGE', w / 2, w / 2 + 18, 22); txt(c, 'LEFT', w / 2, w / 2 + 42, 22);
    } };
    case 'end_fwy': return { pw: 200, ph: 150, ww: 0.9, wh: 0.68, draw: (c, w, h) => { plate(c, w, h, WHT, BLK, 5, 8); txt(c, 'END', w / 2, 48, 46); txt(c, 'FREEWAY', w / 2, 104, 40); } };
    case 'stop_ahead': case 'signal_ahead': case 'roundabout_ahead': return { pw: 180, ph: 180, ww: 0.85, wh: 0.85, draw: (c, w) => {
      diamond(c, w, YEL);
      if (k === 'stop_ahead') {
        c.fillStyle = RED; c.beginPath(); for (let i = 0; i < 8; i++) { const t = Math.PI / 8 + (i * Math.PI) / 4; c.lineTo(w / 2 + Math.cos(t) * 26, w / 2 - 14 + Math.sin(t) * 26); } c.closePath(); c.fill();
        arrow(c, w / 2, w / 2 + 34, 34, -Math.PI / 2, BLK, 10);
      } else if (k === 'signal_ahead') {
        c.fillStyle = BLK; rrect(c, w / 2 - 18, w / 2 - 46, 36, 92, 6); c.fill();
        for (const [i, col] of [[0, RED], [1, YEL], [2, '#0a0']] as [number, string][]) { c.fillStyle = col; c.beginPath(); c.arc(w / 2, w / 2 - 28 + i * 28, 11, 0, Math.PI * 2); c.fill(); }
      } else {
        c.strokeStyle = BLK; c.lineWidth = 10;
        for (let i = 0; i < 3; i++) { c.beginPath(); c.arc(w / 2, w / 2, 32, (i * 2 * Math.PI) / 3 + 0.3, ((i + 1) * 2 * Math.PI) / 3 - 0.3); c.stroke(); }
      }
    } };
    case 'turnouts': return { pw: 240, ph: 200, ww: 1.0, wh: 0.84, draw: (c, w, h) => {
      plate(c, w, h, WHT, BLK, 5, 8); txt(c, 'SLOWER', w / 2, 36, 34); txt(c, 'TRAFFIC USE', w / 2, 80, 30); txt(c, 'TURNOUTS', w / 2, 124, 34); arrow(c, w / 2, 168, 60, 0, BLK, 10);
    } };
    case 'turnout_ahead': return { pw: 220, ph: 120, ww: 0.95, wh: 0.52, draw: (c, w, h) => { plate(c, w, h, WHT, BLK, 5, 8); txt(c, 'TURNOUT', w / 2, 44, 40); txt(c, '→', w / 2, 88, 40); } };
    case 'meter': return { pw: 200, ph: 140, ww: 0.85, wh: 0.6, draw: (c, w, h) => { plate(c, w, h, WHT, BLK, 5, 8); txt(c, 'ONE CAR', w / 2, 40, 32); txt(c, 'PER', w / 2, 72, 28); txt(c, 'GREEN', w / 2, 104, 32, '#0a7a2a'); } };
    case 'roadwork': case 'lane_closed': return { pw: 180, ph: 180, ww: 1.0, wh: 1.0, draw: (c, w) => {
      diamond(c, w, ORG);
      if (k === 'roadwork') { txt(c, 'ROAD', w / 2, w / 2 - 24, 28); txt(c, 'WORK', w / 2, w / 2 + 4, 28); txt(c, 'AHEAD', w / 2, w / 2 + 32, 26); }
      else { txt(c, 'RIGHT LANE', w / 2, w / 2 - 22, 19); txt(c, 'CLOSED', w / 2, w / 2 + 2, 22); txt(c, 'AHEAD', w / 2, w / 2 + 26, 22); }
    } };
    case 'end_roadwork': return { pw: 220, ph: 110, ww: 1.0, wh: 0.5, draw: (c, w, h) => { plate(c, w, h, ORG, BLK, 5, 6); txt(c, 'END ROAD WORK', w / 2, h / 2, 28); } };
    case 'fines': return { pw: 200, ph: 110, ww: 0.75, wh: 0.42, draw: (c, w, h) => { plate(c, w, h, WHT, BLK, 5, 6); txt(c, 'FINES', w / 2, 36, 30); txt(c, 'HIGHER', w / 2, 74, 30); } };
    case 'firestation': return { pw: 220, ph: 140, ww: 0.9, wh: 0.57, draw: (c, w, h) => { plate(c, w, h, WHT, RED, 6, 8); txt(c, 'FIRE STATION', w / 2, 44, 26, RED); txt(c, 'KEEP CLEAR', w / 2, 92, 30, BLK); } };
    case 'dmv': return { pw: 240, ph: 120, ww: 1.4, wh: 0.7, draw: (c, w, h) => { plate(c, w, h, '#1c4f9c', WHT, 5, 8); txt(c, 'DMV', w / 2, 46, 52, WHT); txt(c, 'DRIVE TEST →', w / 2, 94, 22, WHT); } };
    case 'fwy_entrance': return { pw: 240, ph: 160, ww: 1.1, wh: 0.73, draw: (c, w, h) => {
      plate(c, w, h, GRN, WHT, 5, 10); txt(c, 'FREEWAY', w / 2, 36, 30, WHT); txt(c, 'ENTRANCE', w / 2, 70, 30, WHT); txt(c, `47 ${a}`, w / 2, 118, 36, WHT);
    } };
    case 'street': return { pw: 512, ph: 96, ww: 1.8, wh: 0.34, draw: (c, w, h) => { plate(c, w, h, GRN, WHT, 4, 6); fitTxt(c, (a ?? '').toUpperCase(), w / 2, h / 2 + 2, 60, w - 30, WHT); } };
    case 'crossbuck': return { pw: 256, ph: 256, ww: 1.3, wh: 1.3, draw: (c, w, h) => {
      c.save(); c.translate(w / 2, h / 2);
      for (const r of [Math.PI / 4, -Math.PI / 4]) {
        c.save(); c.rotate(r); c.fillStyle = BLK; c.fillRect(-w / 2, -24, w, 48); c.fillStyle = WHT; c.fillRect(-w / 2 + 3, -21, w - 6, 42);
        c.restore();
      }
      c.restore();
      c.save(); c.translate(w / 2, h / 2); c.rotate(-Math.PI / 4); txt(c, 'RAILROAD', 0, 1, 26); c.restore();
      c.save(); c.translate(w / 2, h / 2); c.rotate(Math.PI / 4); txt(c, 'CROSSING', 0, 1, 26); c.restore();
    } };
  }
  return null;
}

export class SignAtlas {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  entries = new Map<string, AtlasEntry>();
  private x = 0; private y = 0; private rowH = 0;
  constructor(public size = 2048) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = size;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
  }
  get(key: string): AtlasEntry | null {
    const e = this.entries.get(key);
    if (e) return e;
    const sp = specFor(key);
    if (!sp) return null;
    const pad = 4;
    if (this.x + sp.pw + pad > this.size) { this.x = 0; this.y += this.rowH + pad; this.rowH = 0; }
    if (this.y + sp.ph > this.size) { console.warn('sign atlas full'); return null; }
    const c = this.ctx;
    c.save(); c.translate(this.x, this.y);
    c.beginPath(); c.rect(0, 0, sp.pw, sp.ph); c.clip();
    sp.draw(c, sp.pw, sp.ph);
    c.restore();
    const ent: AtlasEntry = {
      u0: this.x / this.size, v0: 1 - (this.y + sp.ph) / this.size, u1: (this.x + sp.pw) / this.size, v1: 1 - this.y / this.size, ww: sp.ww, wh: sp.wh,
    };
    this.entries.set(key, ent);
    this.x += sp.pw + pad;
    this.rowH = Math.max(this.rowH, sp.ph);
    this.tex.needsUpdate = true;
    return ent;
  }
}

/** Road paint decals (white on transparent). */
export class DecalAtlas {
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  entries = new Map<string, AtlasEntry>();
  constructor() {
    const size = 1024;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = size;
    const c = this.canvas.getContext('2d')!;
    const cell = 256;
    const defs: [string, number, number, (c: CanvasRenderingContext2D, w: number, h: number) => void][] = [
      ['STOP', 2.6, 1.6, (c, w, h) => txt(c, 'STOP', w / 2, h / 2, 120, WHT, '700')],
      ['SCHOOL', 3.0, 1.6, (c, w, h) => txt(c, 'SCHOOL', w / 2, h / 2, 86, '#f6e04a', '700')],
      ['XING', 2.6, 1.6, (c, w, h) => txt(c, 'XING', w / 2, h / 2, 120, WHT)],
      ['SLOW', 2.6, 1.6, (c, w, h) => txt(c, 'SLOW', w / 2, h / 2, 120, WHT)],
      ['KEEP', 2.6, 1.6, (c, w, h) => txt(c, 'KEEP', w / 2, h / 2, 120, WHT)],
      ['CLEAR', 2.6, 1.6, (c, w, h) => txt(c, 'CLEAR', w / 2, h / 2, 110, WHT)],
      ['RXR', 3.0, 3.0, (c, w, h) => { c.strokeStyle = WHT; c.lineWidth = 16; c.beginPath(); c.moveTo(20, 20); c.lineTo(w - 20, h - 20); c.moveTo(w - 20, 20); c.lineTo(20, h - 20); c.stroke(); txt(c, 'R', 50, h / 2, 90, WHT); txt(c, 'R', w - 50, h / 2, 90, WHT); }],
      ['HOV', 1.4, 3.0, (c, w, h) => { c.strokeStyle = WHT; c.lineWidth = 18; c.beginPath(); c.moveTo(w / 2, 14); c.lineTo(w - 30, h / 2); c.lineTo(w / 2, h - 14); c.lineTo(30, h / 2); c.closePath(); c.stroke(); }],
      ['arrow_s', 1.0, 3.0, (c, w, h) => arrow(c, w / 2, h / 2, h - 30, -Math.PI / 2, WHT, 34)],
      ['arrow_l', 1.4, 3.0, (c, w, h) => { c.fillStyle = WHT; c.fillRect(w / 2 + 6, h * 0.45, 34, h * 0.55 - 10); arrow(c, w / 2 - 10, h * 0.42, w * 0.6, Math.PI, WHT, 34); }],
      ['arrow_r', 1.4, 3.0, (c, w, h) => { c.fillStyle = WHT; c.fillRect(w / 2 - 40, h * 0.45, 34, h * 0.55 - 10); arrow(c, w / 2 + 10, h * 0.42, w * 0.6, 0, WHT, 34); }],
      ['arrow_sl', 1.4, 3.0, (c, w, h) => { arrow(c, w / 2 + 20, h / 2, h - 30, -Math.PI / 2, WHT, 30); arrow(c, w / 2 - 20, h * 0.5, w * 0.5, Math.PI, WHT, 28); }],
      ['arrow_sr', 1.4, 3.0, (c, w, h) => { arrow(c, w / 2 - 20, h / 2, h - 30, -Math.PI / 2, WHT, 30); arrow(c, w / 2 + 20, h * 0.5, w * 0.5, 0, WHT, 28); }],
      ['arrow_lr', 1.6, 3.0, (c, w, h) => { c.fillStyle = WHT; c.fillRect(w / 2 - 15, h * 0.45, 30, h * 0.55 - 10); arrow(c, w / 2 - 10, h * 0.42, w * 0.5, Math.PI, WHT, 28); arrow(c, w / 2 + 10, h * 0.42, w * 0.5, 0, WHT, 28); }],
      ['ONLY', 2.6, 1.6, (c, w, h) => txt(c, 'ONLY', w / 2, h / 2, 120, WHT)],
      ['BIKE', 1.4, 2.0, (c, w, h) => { c.strokeStyle = WHT; c.lineWidth = 12; c.beginPath(); c.arc(w * 0.3, h * 0.6, 40, 0, Math.PI * 2); c.arc(w * 0.7, h * 0.6, 40, 0, Math.PI * 2); c.stroke(); c.beginPath(); c.moveTo(w * 0.3, h * 0.6); c.lineTo(w * 0.5, h * 0.35); c.lineTo(w * 0.7, h * 0.6); c.stroke(); c.fillStyle = WHT; c.beginPath(); c.arc(w * 0.5, h * 0.2, 18, 0, Math.PI * 2); c.fill(); }],
    ];
    defs.forEach(([key, ww, wh, draw], i) => {
      const x = (i % 4) * cell, y = Math.floor(i / 4) * cell;
      c.save(); c.translate(x, y); c.beginPath(); c.rect(0, 0, cell, cell); c.clip();
      // keep aspect: draw in a w×h box scaled into the cell
      const aspect = ww / wh;
      const pw = aspect >= 1 ? cell : cell * aspect, ph = aspect >= 1 ? cell / aspect : cell;
      c.translate((cell - pw) / 2, (cell - ph) / 2);
      draw(c, pw, ph);
      c.restore();
      const u0 = (x + (cell - pw) / 2) / size, u1 = (x + (cell + pw) / 2) / size;
      const v1 = 1 - (y + (cell - ph) / 2) / size, v0 = 1 - (y + (cell + ph) / 2) / size;
      this.entries.set(key, { u0, v0, u1, v1, ww, wh });
    });
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 8;
  }
}
