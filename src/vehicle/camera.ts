import * as THREE from 'three';
import { wrapAngle, lerp } from '../util/math';

export type CamMode = 'chase' | 'hood' | 'cockpit';

/** Smoothed chase / hood / cockpit camera plus a rear-view mirror camera. */
export class CarCamera {
  cam: THREE.PerspectiveCamera;
  mirror: THREE.PerspectiveCamera;
  mode: CamMode = 'chase';
  private yaw = 0;
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3();
  private init = false;
  lookBack = 0; // -1 look left, 1 right (cockpit glance)

  constructor(aspect: number) {
    this.cam = new THREE.PerspectiveCamera(62, aspect, 0.1, 900);
    this.mirror = new THREE.PerspectiveCamera(42, 3.2, 0.5, 260);
  }

  cycle() {
    this.mode = this.mode === 'chase' ? 'cockpit' : this.mode === 'cockpit' ? 'hood' : 'chase';
    this.init = false;
  }

  update(dt: number, x: number, y: number, z: number, h: number, pitch: number, roll: number, speed: number, eye: [number, number, number]) {
    const fx = Math.cos(h), fz = Math.sin(h);
    const rx = -fz, rz = fx;
    if (this.mode === 'chase') {
      if (!this.init) { this.yaw = h; }
      // yaw lags the car a little; faster when moving fast
      const k = 1 - Math.exp(-dt * (3.2 + Math.min(speed, 30) * 0.08));
      this.yaw += wrapAngle(h - this.yaw) * k;
      const cfx = Math.cos(this.yaw), cfz = Math.sin(this.yaw);
      const dist = 6.8 + Math.min(speed, 35) * 0.05;
      const tx = x - cfx * dist, tz = z - cfz * dist, ty = y + 2.6 + Math.min(speed, 35) * 0.01;
      if (!this.init) this.pos.set(tx, ty, tz);
      const kp = 1 - Math.exp(-dt * 10);
      this.pos.x = lerp(this.pos.x, tx, kp); this.pos.z = lerp(this.pos.z, tz, kp);
      this.pos.y = lerp(this.pos.y, ty, 1 - Math.exp(-dt * 5));
      this.look.set(x + cfx * 4, y + 1.2, z + cfz * 4);
      this.cam.position.copy(this.pos);
      this.cam.up.set(0, 1, 0);
      this.cam.lookAt(this.look);
      this.cam.fov = 62 + Math.min(speed, 35) * 0.15;
    } else {
      const [ex, ey, ez] = this.mode === 'hood' ? [0.9, 1.32, 0] : eye;
      const cp = Math.cos(pitch);
      const px = x + fx * ex * cp + rx * ez, pz = z + fz * ex * cp + rz * ez, py = y + ey + Math.sin(pitch) * ex;
      this.cam.position.set(px, py, pz);
      const glance = this.lookBack * 1.25;
      const lh = h + glance;
      const lx = Math.cos(lh), lz = Math.sin(lh);
      this.cam.up.set(-rx * roll * 0.5, 1, -rz * roll * 0.5);
      this.cam.lookAt(px + lx * 10, py + Math.sin(pitch) * 10 - 0.6, pz + lz * 10);
      this.cam.fov = this.mode === 'cockpit' ? 68 : 66;
    }
    this.cam.updateProjectionMatrix();
    this.init = true;
    // mirror: looks backward from the windscreen top
    const mx = x + fx * 0.4, mz = z + fz * 0.4, my = y + 1.3;
    this.mirror.position.set(mx, my, mz);
    this.mirror.up.set(0, 1, 0);
    this.mirror.lookAt(mx - fx * 10, my - 0.5, mz - fz * 10);
  }

  resize(aspect: number) { this.cam.aspect = aspect; this.cam.updateProjectionMatrix(); }
}
