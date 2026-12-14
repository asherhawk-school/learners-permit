import { clamp, lerp, smoothstep, approach } from '../util/math';

export type Gear = 'P' | 'R' | 'N' | 'D';
export const GEARS: Gear[] = ['P', 'R', 'N', 'D'];

export interface CarControls { throttle: number; brake: number; steer: number; handbrake: boolean; }

const G = 9.81;
const RATIOS = [3.6, 2.2, 1.5, 1.15, 0.9, 0.75];
const FINAL = 3.6, RW = 0.32, EFF = 0.88, IDLE = 750, REDLINE = 6300;

function torque(rpm: number) {
  const x = clamp((rpm - 1000) / 5000, 0, 1);
  return 230 * (0.62 + 0.38 * Math.sin(Math.PI * Math.min(1, x * 1.15)));
}

/** Bicycle-model car: kinematic at walking speed, dynamic with saturating tyres above. */
export class CarBody {
  // pose
  x = 0; z = 0; y = 0; h = 0;
  // body-frame velocities (m/s) and yaw rate (rad/s, + = turning right)
  u = 0; v = 0; r = 0;
  vy = 0;
  delta = 0;               // front wheel angle (rad, + right)
  gear: Gear = 'P';
  autoGear = 1;
  rpm = IDLE;
  shiftT = 0;
  thr = 0; brk = 0;        // smoothed pedal positions
  ax = 0; ay = 0;          // body accelerations for visuals / g-force
  pitch = 0; roll = 0; grade = 0;
  wheelSpin = 0;
  skid = 0;                // 0..1 tyre squeal intensity
  mu = 1;
  // parameters
  m = 1450; L = 2.7; a = 1.1; b = 1.6; Iz = 2300; Cf = 85000; Cr = 95000; hcg = 0.55;
  halfLen = 2.3; halfWid = 0.92;
  maxReverse = 7;

  get speed() { return Math.abs(this.u); }
  get fwdX() { return Math.cos(this.h); }
  get fwdZ() { return Math.sin(this.h); }

  steerMax(u = this.u) { const s = Math.max(Math.abs(u), 1); return Math.min(0.6, 21 / (s * s)); }

  setPose(x: number, z: number, y: number, h: number) {
    this.x = x; this.z = z; this.y = y; this.h = h; this.u = this.v = this.r = this.vy = 0; this.delta = 0;
    this.autoGear = 1; this.rpm = IDLE;
  }

  /** Try to change gear; returns an error message when not allowed. */
  shift(dir: 1 | -1): string | null {
    const i = GEARS.indexOf(this.gear);
    const ni = clamp(i + dir, 0, GEARS.length - 1);
    const target = GEARS[ni];
    if (target === this.gear) return null;
    if ((target === 'P' || target === 'R' || this.gear === 'R' || this.gear === 'P') && Math.abs(this.u) > 1.0)
      return 'Stop the car before shifting into ' + target;
    this.gear = target;
    if (target === 'D') this.autoGear = 1;
    return null;
  }

  step(dt: number, c: CarControls, groundY: number, groundGrade: number) {
    // ----- pedals & steering (smoothed so keyboard input feels analog)
    this.thr = approach(this.thr, c.throttle, (c.throttle > this.thr ? 1.6 : 4) * dt);
    this.brk = approach(this.brk, c.brake, (c.brake > this.brk ? 2.2 : 5) * dt);
    const dmax = this.steerMax();
    const target = c.steer * dmax;
    const rate = (c.steer === 0 ? 3.2 : 2.0) * Math.max(dmax, 0.06);
    this.delta = approach(this.delta, target, rate * dt);
    this.delta = clamp(this.delta, -dmax * 1.05, dmax * 1.05);

    const u = this.u, m = this.m;
    // ----- powertrain
    let drive = 0;
    const wheelRpm = (Math.abs(u) / RW) * 60 / (2 * Math.PI);
    if (this.gear === 'D') {
      if (this.shiftT > 0) this.shiftT -= dt;
      let ratio = RATIOS[this.autoGear - 1] * FINAL;
      const rpmNow = wheelRpm * ratio;
      const up = 2100 + 3600 * this.thr;
      if (rpmNow > up && this.autoGear < RATIOS.length) { this.autoGear++; this.shiftT = 0.25; }
      else if (this.autoGear > 1) {
        const lower = wheelRpm * RATIOS[this.autoGear - 2] * FINAL;
        if (rpmNow < 1150 || (this.thr > 0.9 && lower < 4800 && rpmNow < 2400)) { this.autoGear--; this.shiftT = 0.2; }
      }
      ratio = RATIOS[this.autoGear - 1] * FINAL;
      const stall = IDLE + this.thr * 1900;
      const engRpm = Math.max(wheelRpm * ratio, stall * (1 - smoothstep(4, 10, Math.abs(u)) * 0.6));
      this.rpm = lerp(this.rpm, clamp(engRpm, IDLE, REDLINE), 1 - Math.exp(-dt * 10));
      const tq = torque(this.rpm) * this.thr * (this.shiftT > 0 ? 0.55 : 1) * (this.rpm > REDLINE - 50 ? 0 : 1);
      // torque converter multiplication at low speed
      const tc = 1 + 0.8 * (1 - smoothstep(0, 6, Math.abs(u)));
      drive = (tq * ratio * EFF * tc) / RW;
      // idle creep (~3-4 mph)
      if (this.thr < 0.05) drive += 1500 * Math.max(0, 1 - u / 1.8);
      if (u < -0.3) drive += 2500; // rolling back while in D: drive pushes forward
    } else if (this.gear === 'R') {
      const ratio = 3.3 * FINAL;
      this.rpm = lerp(this.rpm, clamp(Math.max(wheelRpm * ratio, IDLE + this.thr * 1500), IDLE, 4500), 1 - Math.exp(-dt * 10));
      drive = -(torque(this.rpm) * this.thr * ratio * EFF * 1.4) / RW;
      if (this.thr < 0.05) drive -= 1300 * Math.max(0, 1 + u / 1.4);
      if (u < -this.maxReverse) drive = Math.max(drive, 0);
    } else {
      this.rpm = lerp(this.rpm, IDLE + this.thr * 4500, 1 - Math.exp(-dt * 6));
    }
    // traction limit (front-wheel drive)
    const fzF = m * G * (this.b / this.L) - (m * this.ax * this.hcg) / this.L;
    const tract = this.mu * Math.max(fzF, 0.3 * m * G);
    drive = clamp(drive, -tract, tract);

    // ----- resistive forces
    const sgn = u > 0.02 ? 1 : u < -0.02 ? -1 : 0;
    const roll = 0.012 * m * G * sgn;
    const drag = 0.42 * u * Math.abs(u);
    const gradeF = m * G * groundGrade; // groundGrade = dy/ds along heading
    let brakeF = this.brk * 0.92 * this.mu * m * G;
    if (c.handbrake) brakeF += 0.35 * this.mu * m * G;
    if (this.gear === 'P') brakeF += 0.6 * m * G;

    let fx = drive - roll - drag - gradeF;
    // brakes oppose motion but never reverse it
    const du0 = (fx / m) * dt;
    const bDv = (brakeF / m) * dt;
    let newU: number;
    if (Math.abs(u + du0) <= bDv && (sgn === 0 || Math.sign(u + du0) === sgn || Math.abs(u) < 0.3)) {
      newU = 0;
      fx = -u * m / dt;
    } else {
      const bs = sgn !== 0 ? sgn : Math.sign(u + du0);
      fx -= brakeF * bs;
      newU = u + (fx / m) * dt;
    }

    // ----- lateral dynamics
    const delta = this.delta;
    const kDyn = u > 0 ? smoothstep(2.5, 6, u) : 0;
    let vDyn = this.v, rDyn = this.r, fyf = 0, fyr = 0;
    if (kDyn > 0) {
      const uu = Math.max(u, 0.5);
      const af = Math.atan2(this.v + this.a * this.r, uu) - delta;
      const ar = Math.atan2(this.v - this.b * this.r, uu);
      const fzf = Math.max(500, m * G * this.b / this.L - (m * this.ax * this.hcg) / this.L);
      const fzr = Math.max(500, m * G * this.a / this.L + (m * this.ax * this.hcg) / this.L);
      const brakeShare = clamp(this.brk * 0.55, 0, 0.6);
      const capF = this.mu * fzf * (1 - brakeShare * 0.5);
      const capR = this.mu * fzr * (c.handbrake ? 0.3 : 1 - brakeShare * 0.3);
      fyf = -capF * Math.tanh((this.Cf * af) / capF);
      fyr = -capR * Math.tanh((this.Cr * ar) / capR);
      const dv = (fyf * Math.cos(delta) + fyr) / m - uu * this.r;
      const dr = (this.a * fyf * Math.cos(delta) - this.b * fyr) / this.Iz;
      vDyn = this.v + dv * dt;
      rDyn = this.r + dr * dt;
      newU += ((-fyf * Math.sin(delta)) / m + this.v * this.r) * dt * kDyn;
      this.skid = clamp((Math.max(Math.abs(af), Math.abs(ar)) - 0.08) * 6, 0, 1) * smoothstep(5, 9, u);
    } else this.skid = 0;
    if (this.brk > 0.85 && Math.abs(u) > 12 && this.mu < 0.8) this.skid = Math.max(this.skid, 0.4);
    const rKin = (newU * Math.tan(delta)) / this.L;
    const vKin = rKin * this.b;
    this.r = lerp(rKin, rDyn, kDyn);
    this.v = lerp(vKin, vDyn, kDyn);
    this.ax = lerp(this.ax, (newU - u) / dt, 1 - Math.exp(-dt * 8));
    this.ay = lerp(this.ay, newU * this.r, 1 - Math.exp(-dt * 8));
    this.u = newU;
    if (this.gear === 'P' && Math.abs(this.u) < 0.05) { this.u = 0; this.v = 0; this.r = 0; }

    // ----- integrate pose
    this.h += this.r * dt;
    if (this.h > Math.PI) this.h -= Math.PI * 2; else if (this.h < -Math.PI) this.h += Math.PI * 2;
    const ch = Math.cos(this.h), sh = Math.sin(this.h);
    this.x += (this.u * ch - this.v * sh) * dt;
    this.z += (this.u * sh + this.v * ch) * dt;
    // vertical: follow the ground (step up curbs quickly, fall with gravity)
    if (groundY > this.y) {
      const up = groundY - this.y;
      this.y = up > 0.6 ? groundY : approach(this.y, groundY, Math.max(2.5, Math.abs(this.u) * 0.6) * dt);
      this.vy = 0;
    } else {
      this.vy -= G * dt;
      this.y += this.vy * dt;
      if (this.y <= groundY) { this.y = groundY; this.vy = 0; }
      if (groundY - this.y > -0.25 && groundY - this.y < 0) { this.y = approach(this.y, groundY, 3 * dt); }
    }
    this.grade = groundGrade;
    this.pitch = lerp(this.pitch, clamp(this.ax * 0.008, -0.06, 0.05) + Math.atan(groundGrade), 1 - Math.exp(-dt * 6));
    this.roll = lerp(this.roll, clamp(this.ay * 0.012, -0.08, 0.08), 1 - Math.exp(-dt * 6));
    this.wheelSpin += (this.u / 0.32) * dt;
  }

  /** Push the car out of a collision along normal (nx,nz) and remove the approaching velocity. */
  resolve(nx: number, nz: number, depth: number, restitution = 0.15): number {
    this.x += nx * depth; this.z += nz * depth;
    const ch = Math.cos(this.h), sh = Math.sin(this.h);
    const vx = this.u * ch - this.v * sh, vz = this.u * sh + this.v * ch;
    const vn = vx * nx + vz * nz;
    if (vn >= 0) return 0;
    const nvx = vx - (1 + restitution) * vn * nx, nvz = vz - (1 + restitution) * vn * nz;
    this.u = nvx * ch + nvz * sh;
    this.v = (-nvx * sh + nvz * ch) * 0.5;
    this.r *= 0.6;
    return -vn;
  }
}
