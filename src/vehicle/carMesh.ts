import * as THREE from 'three';
import { ChunkGeo, type P3 } from '../render/geo';

export type VehicleType = 'sedan' | 'hatch' | 'suv' | 'pickup' | 'police' | 'bus' | 'ambulance' | 'tow' | 'van';

export interface VehicleKit {
  type: VehicleType;
  paint: THREE.BufferGeometry;   // tinted per instance
  trim: THREE.BufferGeometry;    // fixed colours (glass, tyres, bumpers)
  len: number; wid: number; height: number;
  head: P3[]; tail: P3[]; bar: P3[];
  eye: P3;                        // driver eye (local)
}

const GLASS = 0x2a3440, TYRE = 0x1b1b1b, RIM = 0xa0a4a8, BUMPER = 0x2c2d30, WHITE = 0xffffff;

/** Box in local car space: x forward, y up, z right. */
function box(g: ChunkGeo, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, color: number, taperTop = 0) {
  const a: P3 = [x0, y0, z0], b: P3 = [x1, y0, z0], c: P3 = [x1, y0, z1], d: P3 = [x0, y0, z1];
  const t = taperTop;
  const e: P3 = [x0 + t, y1, z0 + t * 0.4], f: P3 = [x1 - t, y1, z0 + t * 0.4], gg: P3 = [x1 - t, y1, z1 - t * 0.4], h: P3 = [x0 + t, y1, z1 - t * 0.4];
  // sides (outward CCW)
  g.quad(a, b, f, e, color);
  g.quad(b, c, gg, f, color);
  g.quad(c, d, h, gg, color);
  g.quad(d, a, e, h, color);
  g.quad(e, f, gg, h, color);
  g.quad(d, c, b, a, color);
}

function wheel(g: ChunkGeo, x: number, z: number, r: number, w: number) {
  const n = 8;
  const zi = z - w / 2, zo = z + w / 2;
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
    const p0x = x + Math.cos(a0) * r, p0y = r + Math.sin(a0) * r, p1x = x + Math.cos(a1) * r, p1y = r + Math.sin(a1) * r;
    g.quad([p0x, p0y, zi], [p1x, p1y, zi], [p1x, p1y, zo], [p0x, p0y, zo], TYRE);
    const out = z > 0 ? zo : zi;
    g.tri([x, r, out], z > 0 ? [p0x, p0y, out] : [p1x, p1y, out], z > 0 ? [p1x, p1y, out] : [p0x, p0y, out], i % 2 ? RIM : 0x6c7074);
  }
}

export function buildKit(type: VehicleType, withWheels = true): VehicleKit {
  const P = new ChunkGeo(1e6), T = new ChunkGeo(1e6);
  let len = 4.6, wid = 1.82, height = 1.5;
  const head: P3[] = [], tail: P3[] = [], bar: P3[] = [];
  let eye: P3 = [0.05, 1.18, -0.38];
  let wheelR = 0.34, wb = 2.7;
  const glassStrip = (x0: number, x1: number, y0: number, y1: number, hw: number) => {
    box(T, x0, x1, y0, y1, -hw - 0.01, hw + 0.01, GLASS);
  };
  switch (type) {
    case 'sedan': case 'police': case 'hatch': {
      const L = type === 'hatch' ? 4.1 : 4.7; len = L; wid = 1.82; height = 1.48;
      const hw = wid / 2;
      box(P, -L / 2, L / 2, 0.32, 0.98, -hw, hw, WHITE);
      // hood slope / trunk
      const cab0 = type === 'hatch' ? -L / 2 + 0.15 : -L / 2 + 0.95, cab1 = L / 2 - 1.35;
      box(T, cab0, cab1, 0.98, 1.45, -hw + 0.08, hw - 0.08, GLASS, 0.32);
      box(P, cab0 + 0.4, cab1 - 0.45, 1.44, 1.48, -hw + 0.22, hw - 0.22, WHITE);
      box(T, L / 2 - 0.05, L / 2 + 0.05, 0.3, 0.55, -hw + 0.05, hw - 0.05, BUMPER);
      box(T, -L / 2 - 0.05, -L / 2 + 0.05, 0.3, 0.55, -hw + 0.05, hw - 0.05, BUMPER);
      if (type === 'police') {
        box(T, -0.4, 0.85, 0.5, 0.95, -hw - 0.01, hw + 0.01, 0x101418); // black doors
        box(T, L / 2 - 0.9, L / 2, 0.55, 0.99, -hw - 0.005, hw + 0.005, 0x101418);
        box(T, -0.15, 0.15, 1.48, 1.6, -0.62, 0.62, 0x222222);
        bar.push([0, 1.62, -0.38], [0, 1.62, 0.38]);
      }
      head.push([L / 2 + 0.03, 0.78, -hw + 0.3], [L / 2 + 0.03, 0.78, hw - 0.3]);
      tail.push([-L / 2 - 0.03, 0.82, -hw + 0.25], [-L / 2 - 0.03, 0.82, hw - 0.25]);
      wb = L * 0.58;
      break;
    }
    case 'suv': case 'van': {
      const L = type === 'van' ? 5.1 : 4.85; len = L; wid = 1.95; height = type === 'van' ? 2.05 : 1.78;
      const hw = wid / 2;
      box(P, -L / 2, L / 2, 0.38, 1.12, -hw, hw, WHITE);
      const c0 = -L / 2 + 0.1, c1 = L / 2 - (type === 'van' ? 1.0 : 1.3);
      box(P, c0, c1, 1.12, height - 0.05, -hw + 0.04, hw - 0.04, WHITE, 0.08);
      glassStrip(c0 + 0.25, c1 - 0.05, 1.2, height - 0.3, hw - 0.04);
      box(T, c1 - 0.1, c1 + 0.25, 1.12, height - 0.25, -hw + 0.1, hw - 0.1, GLASS, 0.2);
      head.push([L / 2 + 0.03, 0.9, -hw + 0.3], [L / 2 + 0.03, 0.9, hw - 0.3]);
      tail.push([-L / 2 - 0.03, 1.0, -hw + 0.2], [-L / 2 - 0.03, 1.0, hw - 0.2]);
      wheelR = 0.38; wb = L * 0.6; eye = [0.0, 1.45, -0.4];
      break;
    }
    case 'pickup': case 'tow': {
      const L = type === 'tow' ? 6.6 : 5.5; len = L; wid = 2.0; height = 1.9;
      const hw = wid / 2;
      box(P, L / 2 - 3.1, L / 2, 0.45, 1.15, -hw, hw, WHITE);
      box(P, L / 2 - 3.0, L / 2 - 1.4, 1.15, 1.9, -hw + 0.05, hw - 0.05, WHITE, 0.06);
      glassStrip(L / 2 - 2.8, L / 2 - 1.5, 1.25, 1.72, hw - 0.05);
      box(T, L / 2 - 1.5, L / 2 - 1.3, 1.15, 1.75, -hw + 0.12, hw - 0.12, GLASS);
      if (type === 'tow') {
        box(T, -L / 2, L / 2 - 3.1, 0.9, 1.1, -hw, hw, 0x5a5d62);
        box(T, -L / 2 + 0.2, -L / 2 + 0.6, 1.1, 1.6, -0.2, 0.2, 0x3a3c40);
        box(T, L / 2 - 2.2, L / 2 - 1.9, 1.9, 2.0, -0.6, 0.6, 0x222222);
        bar.push([L / 2 - 2.05, 2.03, -0.4], [L / 2 - 2.05, 2.03, 0.4]);
      } else {
        box(P, -L / 2, L / 2 - 3.1, 0.45, 0.75, -hw, hw, WHITE);
        box(P, -L / 2, L / 2 - 3.1, 0.75, 1.15, -hw, -hw + 0.1, WHITE);
        box(P, -L / 2, L / 2 - 3.1, 0.75, 1.15, hw - 0.1, hw, WHITE);
        box(P, -L / 2, -L / 2 + 0.1, 0.75, 1.15, -hw, hw, WHITE);
      }
      head.push([L / 2 + 0.03, 0.95, -hw + 0.3], [L / 2 + 0.03, 0.95, hw - 0.3]);
      tail.push([-L / 2 - 0.03, 0.95, -hw + 0.15], [-L / 2 - 0.03, 0.95, hw - 0.15]);
      wheelR = 0.4; wb = L * 0.62; eye = [L / 2 - 2.4, 1.6, -0.42];
      break;
    }
    case 'bus': {
      const L = 11.5; len = L; wid = 2.5; height = 3.1;
      const hw = wid / 2;
      box(P, -L / 2, L / 2 - 1.6, 0.5, 3.1, -hw, hw, WHITE);
      box(P, L / 2 - 1.6, L / 2, 0.5, 1.6, -hw + 0.05, hw - 0.05, WHITE);
      box(T, L / 2 - 1.65, L / 2 - 1.55, 1.6, 2.9, -hw + 0.1, hw - 0.1, GLASS);
      glassStrip(-L / 2 + 0.4, L / 2 - 1.8, 1.9, 2.6, hw);
      box(T, -L / 2, L / 2, 1.2, 1.32, -hw - 0.02, hw + 0.02, 0x111111);
      box(T, L / 2 - 2.2, L / 2 - 1.8, 0.5, 2.6, hw - 0.01, hw + 0.03, 0x1e2a33); // door
      head.push([L / 2 + 0.03, 0.95, -hw + 0.35], [L / 2 + 0.03, 0.95, hw - 0.35]);
      tail.push([-L / 2 - 0.03, 1.0, -hw + 0.3], [-L / 2 - 0.03, 1.0, hw - 0.3]);
      // flashing red lamps on top corners (front + back)
      bar.push([L / 2 - 1.7, 2.95, -hw + 0.35], [L / 2 - 1.7, 2.95, hw - 0.35], [-L / 2 - 0.02, 2.95, -hw + 0.35], [-L / 2 - 0.02, 2.95, hw - 0.35]);
      wheelR = 0.5; wb = 6.4; eye = [L / 2 - 2.0, 2.2, -0.6];
      break;
    }
    case 'ambulance': {
      const L = 6.4; len = L; wid = 2.2; height = 2.9;
      const hw = wid / 2;
      box(P, L / 2 - 1.8, L / 2, 0.45, 1.25, -hw + 0.05, hw - 0.05, WHITE);
      box(P, L / 2 - 1.9, L / 2 - 1.2, 1.25, 2.1, -hw + 0.08, hw - 0.08, WHITE);
      box(T, L / 2 - 1.25, L / 2 - 1.15, 1.3, 2.0, -hw + 0.15, hw - 0.15, GLASS);
      box(P, -L / 2, L / 2 - 1.9, 0.45, 2.85, -hw, hw, WHITE);
      box(T, -L / 2, L / 2 - 1.9, 1.3, 1.55, -hw - 0.02, hw + 0.02, 0xd32f2f);
      box(T, L / 2 - 1.75, L / 2 - 1.55, 2.1, 2.22, -0.7, 0.7, 0x222222);
      head.push([L / 2 + 0.03, 0.95, -hw + 0.3], [L / 2 + 0.03, 0.95, hw - 0.3]);
      tail.push([-L / 2 - 0.03, 1.0, -hw + 0.2], [-L / 2 - 0.03, 1.0, hw - 0.2]);
      bar.push([L / 2 - 1.65, 2.25, -0.45], [L / 2 - 1.65, 2.25, 0.45], [-L / 2 - 0.02, 2.75, -hw + 0.2], [-L / 2 - 0.02, 2.75, hw - 0.2]);
      wheelR = 0.42; wb = 3.8; eye = [L / 2 - 1.5, 1.9, -0.45];
      break;
    }
  }
  if (withWheels) {
    const hw = wid / 2 - 0.12;
    for (const x of [wb / 2, -wb / 2]) for (const z of [-hw, hw]) wheel(T, x + (type === 'bus' ? 1 : 0), z, wheelR, 0.24);
    if (type === 'tow' || type === 'bus') for (const z of [-hw, hw]) wheel(T, -wb / 2 - (type === 'bus' ? 0 : 1.2) + (type === 'bus' ? 2.2 : 0), z, wheelR, 0.24);
  }
  return { type, paint: P.single(), trim: T.single(), len, wid, height, head, tail, bar, eye };
}

export const PAINTS = [0xd7d9dc, 0x1f2328, 0x8c949c, 0xf2f2f2, 0x9e1b1b, 0x1d3f7a, 0x2f5d3a, 0x6b5b45, 0xb8b2a2, 0x4b4f8a, 0x2b6e8f, 0xc9a227];

/** Player car: separate meshes so wheels can steer/spin and lamps can light up. */
export class PlayerCarModel {
  group = new THREE.Group();
  body = new THREE.Group();
  wheels: THREE.Object3D[] = [];
  frontWheels: THREE.Object3D[] = [];
  headMat = new THREE.MeshBasicMaterial({ color: 0x777766 });
  tailMat = new THREE.MeshBasicMaterial({ color: 0x551111 });
  blinkL = new THREE.MeshBasicMaterial({ color: 0x553300 });
  blinkR = new THREE.MeshBasicMaterial({ color: 0x553300 });
  revMat = new THREE.MeshBasicMaterial({ color: 0x666666 });
  cockpit = new THREE.Group();
  steeringWheel: THREE.Object3D;
  kit: VehicleKit;

  constructor(color = 0x2b6e8f) {
    const kit = buildKit('sedan', false);
    this.kit = kit;
    const paint = new THREE.Mesh(kit.paint, new THREE.MeshLambertMaterial({ color, vertexColors: true }));
    const trim = new THREE.Mesh(kit.trim, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    paint.castShadow = trim.castShadow = true;
    this.body.add(paint, trim);
    this.group.add(this.body);
    // wheels
    const wg = new ChunkGeo(1e6);
    wheel(wg, 0, 0, 0.34, 0.24);
    const wgeo = wg.single();
    wgeo.translate(0, -0.34, 0);
    const wmat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const wb = kit.len * 0.58, hw = kit.wid / 2 - 0.12;
    for (const x of [wb / 2, -wb / 2]) for (const z of [-hw, hw]) {
      const pivot = new THREE.Object3D();
      pivot.position.set(x, 0.34, z);
      const m = new THREE.Mesh(wgeo, wmat);
      m.castShadow = true;
      pivot.add(m);
      this.group.add(pivot);
      this.wheels.push(m);
      if (x > 0) this.frontWheels.push(pivot);
    }
    // lamps
    const lamp = (p: P3, w: number, h: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.06, h, w), mat);
      m.position.set(p[0], p[1], p[2]);
      this.body.add(m);
    };
    for (const p of kit.head) lamp(p, 0.4, 0.14, this.headMat);
    for (const p of kit.tail) lamp(p, 0.36, 0.14, this.tailMat);
    lamp([kit.head[0][0], kit.head[0][1] - 0.12, kit.head[0][2] - 0.05], 0.2, 0.06, this.blinkL);
    lamp([kit.head[1][0], kit.head[1][1] - 0.12, kit.head[1][2] + 0.05], 0.2, 0.06, this.blinkR);
    lamp([kit.tail[0][0], kit.tail[0][1] + 0.12, kit.tail[0][2]], 0.22, 0.07, this.blinkL);
    lamp([kit.tail[1][0], kit.tail[1][1] + 0.12, kit.tail[1][2]], 0.22, 0.07, this.blinkR);
    lamp([kit.tail[0][0], kit.tail[0][1] - 0.12, kit.tail[0][2] + 0.2], 0.14, 0.06, this.revMat);
    // cockpit (visible in interior view only)
    const dash = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.25, 1.7), new THREE.MeshLambertMaterial({ color: 0x232427 }));
    dash.position.set(0.75, 0.95, 0);
    this.cockpit.add(dash);
    const sw = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.025, 6, 18), new THREE.MeshLambertMaterial({ color: 0x111111 }));
    const swPivot = new THREE.Object3D();
    swPivot.position.set(0.48, 1.02, -0.38);
    swPivot.rotation.z = 0.45; // tilt toward driver
    const swInner = new THREE.Object3D();
    swInner.rotation.y = Math.PI / 2;
    swInner.add(sw);
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.03, 0.02), new THREE.MeshLambertMaterial({ color: 0x111111 }));
    swInner.add(spoke);
    swPivot.add(swInner);
    this.steeringWheel = swInner;
    this.cockpit.add(swPivot);
    const pillarMat = new THREE.MeshLambertMaterial({ color: 0x2a2b2e });
    for (const z of [-0.82, 0.82]) {
      const pl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.62, 0.06), pillarMat);
      pl.position.set(0.72, 1.22, z);
      pl.rotation.z = 0.75;
      this.cockpit.add(pl);
    }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.04, 1.6), pillarMat);
    roof.position.set(-0.1, 1.46, 0);
    this.cockpit.add(roof);
    this.cockpit.visible = false;
    this.group.add(this.cockpit);
  }

  update(x: number, y: number, z: number, h: number, pitch: number, roll: number, steer: number, spin: number) {
    this.group.position.set(x, y, z);
    this.group.rotation.set(-roll, -h, pitch, 'YZX');
    for (const w of this.frontWheels) w.rotation.y = -steer;
    for (const w of this.wheels) w.rotation.z = -spin;
    this.steeringWheel.rotation.x = steer * 14;
  }
}

export { wheel as wheelInto };
