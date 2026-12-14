import type { World } from '../world/world';
import { rightN } from '../util/math';

const MIN = -1900, SIZE = 3800, PPM = 0.6;

/** Pre-rendered road map; draws a rotating minimap and a full-screen map. */
export class MiniMap {
  base: HTMLCanvasElement;
  constructor(private w: World) {
    const c = document.createElement('canvas');
    c.width = c.height = Math.round(SIZE * PPM);
    const g = c.getContext('2d')!;
    g.fillStyle = '#26351f';
    g.fillRect(0, 0, c.width, c.height);
    const X = (x: number) => (x - MIN) * PPM, Z = (z: number) => (z - MIN) * PPM;
    // terrain shading for hills
    const T = w.terrain;
    for (let iz = 0; iz < T.n; iz += 2) for (let ix = 0; ix < T.n; ix += 2) {
      const h = T.h[iz * T.n + ix];
      if (h < 3) continue;
      g.fillStyle = `rgba(120,110,70,${Math.min(0.55, h / 120)})`;
      g.fillRect(X(T.vx(ix)) - 6, Z(T.vx(iz)) - 6, 13, 13);
    }
    for (const lot of w.lots) {
      g.fillStyle = '#5a5c60';
      g.beginPath();
      lot.poly.forEach((p, i) => (i ? g.lineTo(X(p.x), Z(p.z)) : g.moveTo(X(p.x), Z(p.z))));
      g.fill();
    }
    if (w.railroad) {
      g.strokeStyle = '#8a7a66'; g.lineWidth = 2; g.setLineDash([4, 3]);
      g.beginPath();
      w.railroad.forEach((p, i) => (i ? g.lineTo(X(p.x), Z(p.z)) : g.moveTo(X(p.x), Z(p.z))));
      g.stroke(); g.setLineDash([]);
    }
    const order = [...w.roads].sort((a, b) => (a.def.freeway ? 1 : 0) - (b.def.freeway ? 1 : 0) || a.maxY - b.maxY);
    for (const road of order) {
      const nI = road.items.length;
      g.fillStyle = road.def.freeway || road.def.ramp ? '#d9a54a' : road.speed >= 40 ? '#c9c4b4' : '#9a9a96';
      g.beginPath();
      for (let i = 0; i < road.pts.length; i++) {
        const p = road.pts[i], n = rightN(road.dirs[i]);
        const o = road.edges[0][i];
        const x = p.x + n.x * o, z = p.z + n.z * o;
        i ? g.lineTo(X(x), Z(z)) : g.moveTo(X(x), Z(z));
      }
      for (let i = road.pts.length - 1; i >= 0; i--) {
        const p = road.pts[i], n = rightN(road.dirs[i]);
        const o = road.edges[nI][i];
        g.lineTo(X(p.x + n.x * o), Z(p.z + n.z * o));
      }
      g.closePath();
      g.fill();
    }
    for (const J of w.junctions) {
      g.fillStyle = '#9a9a96';
      g.beginPath();
      J.poly.forEach((p, i) => (i ? g.lineTo(X(p.x), Z(p.z)) : g.moveTo(X(p.x), Z(p.z))));
      g.closePath(); g.fill();
      if (J.control === 'signal') { g.fillStyle = '#3fbf6f'; g.fillRect(X(J.p.x) - 1.5, Z(J.p.z) - 1.5, 3, 3); }
      else if (J.control === 'stop') { g.fillStyle = '#d24a3a'; g.fillRect(X(J.p.x) - 1.5, Z(J.p.z) - 1.5, 3, 3); }
    }
    this.base = c;
  }

  draw(cv: HTMLCanvasElement, x: number, z: number, h: number, dots: { x: number; z: number; c: string }[], route: { x: number; z: number }[] | null) {
    const g = cv.getContext('2d')!;
    const W = cv.width, R = W / 2, zoom = 1.25;
    g.save();
    g.clearRect(0, 0, W, W);
    g.beginPath(); g.arc(R, R, R - 2, 0, Math.PI * 2); g.clip();
    g.fillStyle = '#1c2818'; g.fillRect(0, 0, W, W);
    g.translate(R, R);
    g.rotate(-h - Math.PI / 2);
    g.scale(zoom, zoom);
    g.translate(-(x - MIN) * PPM, -(z - MIN) * PPM);
    g.drawImage(this.base, 0, 0);
    if (route && route.length > 1) {
      g.strokeStyle = 'rgba(80,170,255,0.9)'; g.lineWidth = 3 / zoom;
      g.beginPath();
      route.forEach((p, i) => (i ? g.lineTo((p.x - MIN) * PPM, (p.z - MIN) * PPM) : g.moveTo((p.x - MIN) * PPM, (p.z - MIN) * PPM)));
      g.stroke();
    }
    for (const d of dots) {
      g.fillStyle = d.c;
      g.fillRect((d.x - MIN) * PPM - 1.5, (d.z - MIN) * PPM - 1.5, 3, 3);
    }
    g.restore();
    // player arrow (always points up)
    g.fillStyle = '#4fc3ff'; g.strokeStyle = '#0b1a24'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(R, R - 9); g.lineTo(R + 6, R + 7); g.lineTo(R, R + 3); g.lineTo(R - 6, R + 7); g.closePath(); g.fill(); g.stroke();
    // north marker
    const na = -h - Math.PI / 2 - Math.PI / 2;
    g.fillStyle = '#fff'; g.font = 'bold 12px system-ui';
    g.fillText('N', R + Math.cos(na) * (R - 12) - 4, R + Math.sin(na) * (R - 12) + 4);
    g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 2;
    g.beginPath(); g.arc(R, R, R - 2, 0, Math.PI * 2); g.stroke();
  }

  drawFull(cv: HTMLCanvasElement, x: number, z: number, h: number, labels: { x: number; z: number; t: string }[], route: { x: number; z: number }[] | null) {
    const g = cv.getContext('2d')!;
    const W = cv.width, H = cv.height;
    const s = Math.min(W, H) / this.base.width;
    g.fillStyle = '#111'; g.fillRect(0, 0, W, H);
    const ox = (W - this.base.width * s) / 2, oy = (H - this.base.height * s) / 2;
    g.drawImage(this.base, ox, oy, this.base.width * s, this.base.height * s);
    const P = (px: number, pz: number) => [ox + (px - MIN) * PPM * s, oy + (pz - MIN) * PPM * s];
    if (route && route.length > 1) {
      g.strokeStyle = 'rgba(80,170,255,0.9)'; g.lineWidth = 3;
      g.beginPath();
      route.forEach((p, i) => { const [a, b] = P(p.x, p.z); i ? g.lineTo(a, b) : g.moveTo(a, b); });
      g.stroke();
    }
    g.font = '12px system-ui'; g.textAlign = 'center';
    for (const l of labels) {
      const [a, b] = P(l.x, l.z);
      g.fillStyle = 'rgba(0,0,0,0.6)';
      const tw = g.measureText(l.t).width + 8;
      g.fillRect(a - tw / 2, b - 20, tw, 16);
      g.fillStyle = '#fff'; g.fillText(l.t, a, b - 8);
      g.fillStyle = '#ffd54f'; g.beginPath(); g.arc(a, b, 3, 0, Math.PI * 2); g.fill();
    }
    const [px, pz] = P(x, z);
    g.save(); g.translate(px, pz); g.rotate(h + Math.PI / 2);
    g.fillStyle = '#4fc3ff'; g.strokeStyle = '#000';
    g.beginPath(); g.moveTo(0, -11); g.lineTo(7, 8); g.lineTo(0, 4); g.lineTo(-7, 8); g.closePath(); g.fill(); g.stroke();
    g.restore();
    void this.w;
  }
}
