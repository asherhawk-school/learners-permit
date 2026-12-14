import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../util/math';

export type Weather = 'clear' | 'rain' | 'fog';

const SKY_DAY = new THREE.Color(0xb4cde6), SKY_DUSK = new THREE.Color(0xe8a87c), SKY_NIGHT = new THREE.Color(0x0b1222);
const FOG_RAIN = new THREE.Color(0x8d969e), FOG_FOG = new THREE.Color(0xb9bec2);

/** Time of day (sun, sky, lights) and weather (rain particles, fog, road grip). */
export class Environment {
  hour = 10;
  autoCycle = false;
  cycleSpeed = 1 / 60;   // in-game hours per real second when cycling (1 h per minute)
  weather: Weather = 'clear';
  rain: THREE.LineSegments;
  private rainPos: Float32Array;
  headlight: THREE.SpotLight;
  private sky = new THREE.Color();

  constructor(private scene: THREE.Scene, private sun: THREE.DirectionalLight, private hemi: THREE.HemisphereLight) {
    const N = 2600;
    this.rainPos = new Float32Array(N * 6);
    for (let i = 0; i < N; i++) this.resetDrop(i, 0, 0, 0, true);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rain = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xaab4c0, transparent: true, opacity: 0.45 }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);
    this.headlight = new THREE.SpotLight(0xfff4d6, 0, 90, 0.55, 0.45, 1.2);
    this.headlight.castShadow = false;
    scene.add(this.headlight, this.headlight.target);
  }

  private resetDrop(i: number, cx: number, cy: number, cz: number, anyY = false) {
    const x = cx + (Math.random() - 0.5) * 70, z = cz + (Math.random() - 0.5) * 70;
    const y = cy + (anyY ? Math.random() * 30 : 25 + Math.random() * 5);
    const p = this.rainPos;
    p[i * 6] = x; p[i * 6 + 1] = y; p[i * 6 + 2] = z;
    p[i * 6 + 3] = x + 0.05; p[i * 6 + 4] = y - 0.7; p[i * 6 + 5] = z + 0.08;
  }

  /** Civil-twilight style test: headlights required from 30 min after sunset (19:30) to 30 min before sunrise (6:00). */
  get isNight() { return this.hour >= 19.5 || this.hour < 6.0; }
  get darkness() {
    const h = this.hour;
    const day = smoothstep(5.2, 7.2, h) * (1 - smoothstep(18.3, 20.2, h));
    return 1 - day;
  }
  get grip() { return this.weather === 'rain' ? 0.68 : 1; }

  update(dt: number, cx: number, cy: number, cz: number, carH: number, headlightsOn: boolean, buildingMat: THREE.MeshLambertMaterial, lampHeads: THREE.InstancedMesh) {
    if (this.autoCycle) this.hour = (this.hour + dt * this.cycleSpeed) % 24;
    const d = this.darkness;
    const h = this.hour;
    const dusk = clamp(1 - Math.abs(h - 19) / 1.4, 0, 1) + clamp(1 - Math.abs(h - 6.3) / 1.2, 0, 1);
    this.sky.copy(SKY_DAY).lerp(SKY_DUSK, clamp(dusk, 0, 1) * 0.55).lerp(SKY_NIGHT, d);
    const fog = this.scene.fog as THREE.Fog;
    let near = 180, far = 720;
    if (this.weather === 'rain') { this.sky.lerp(FOG_RAIN, 0.65 * (1 - d * 0.7)); near = 60; far = 380; }
    if (this.weather === 'fog') { this.sky.lerp(FOG_FOG, 0.85 * (1 - d * 0.7)); near = 8; far = 150; }
    if (d > 0.5 && this.weather === 'clear') { far = 620; }
    (this.scene.background as THREE.Color).copy(this.sky);
    fog.color.copy(this.sky); fog.near = near; fog.far = far;
    // sun position follows the hour (east → south → west)
    const ang = ((h - 6) / 12) * Math.PI;
    const elev = Math.max(0.12, Math.sin(ang));
    const overcast = this.weather === 'clear' ? 1 : 0.45;
    this.sun.intensity = lerp(2.3, 0.0, d) * overcast;
    this.sun.color.setHSL(0.1, 0.5, lerp(0.92, 0.7, dusk * 0.6));
    this.sun.position.set(cx + Math.cos(ang) * 160 * 0.8, cy + elev * 190 + 20, cz + 90);
    this.sun.target.position.set(cx, cy, cz);
    this.sun.castShadow = d < 0.85 && this.weather === 'clear';
    this.hemi.intensity = lerp(1.25, 0.32, d) * (this.weather === 'clear' ? 1 : 0.85);
    this.hemi.color.setHex(d > 0.5 ? 0x5a6a99 : 0xdbe9ff);
    // night lighting: windows, street lamps, headlights
    const night = smoothstep(0.35, 0.8, d);
    buildingMat.emissive.setRGB(night * 0.9, night * 0.78, night * 0.5);
    (lampHeads.material as THREE.MeshBasicMaterial).color.setHex(night > 0.3 ? 0xffe2a8 : 0x5a5a5a);
    this.headlight.intensity = headlightsOn ? (night > 0.2 ? 60 : 8) : 0;
    const fx = Math.cos(carH), fz = Math.sin(carH);
    this.headlight.position.set(cx + fx * 2.4, cy + 0.8, cz + fz * 2.4);
    this.headlight.target.position.set(cx + fx * 30, cy - 1.5, cz + fz * 30);
    // rain
    this.rain.visible = this.weather === 'rain';
    if (this.rain.visible) {
      const p = this.rainPos, N = p.length / 6;
      const fall = 22 * dt;
      for (let i = 0; i < N; i++) {
        p[i * 6 + 1] -= fall; p[i * 6 + 4] -= fall;
        p[i * 6] += 0.6 * dt; p[i * 6 + 3] += 0.6 * dt;
        if (p[i * 6 + 4] < cy - 2 || Math.abs(p[i * 6] - cx) > 40 || Math.abs(p[i * 6 + 2] - cz) > 40) this.resetDrop(i, cx, cy, cz);
      }
      (this.rain.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  label(): string {
    const hh = Math.floor(this.hour), mm = Math.floor((this.hour - hh) * 60);
    const ap = hh >= 12 ? 'PM' : 'AM';
    const h12 = hh % 12 === 0 ? 12 : hh % 12;
    return `${h12}:${String(mm).padStart(2, '0')} ${ap}`;
  }
}
