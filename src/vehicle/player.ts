import { CarBody, type CarControls } from './carPhysics';
import { collideStatic, obbVsObb, type Contact, type OBB } from './collide';
import { locate, type Loc } from '../world/locator';
import type { World } from '../world/world';
import { wrapAngle } from '../util/math';

export interface CrashEvent { tag: string; impact: number; ref?: unknown; }

/** The player's car: physics plus driver controls (signals, lights, belt...). */
export class Player {
  car = new CarBody();
  blinker: -1 | 0 | 1 = 0;
  blinkerOnAt = 0;            // sim time the blinker was switched on
  blinkerHeading = 0;
  blinkerTurned = 0;          // max heading change since the blinker went on
  headlights = false;
  belt = false;
  wipers = false;
  horn = false;
  loc!: Loc;
  prev = { x: 0, y: 0, z: 0, h: 0 };
  crashes: CrashEvent[] = [];
  contactCooldown = 0;
  odometer = 0;
  stoppedFor = 0;
  others: (() => OBB[]) | null = null;

  constructor(private w: World) {}

  spawn(x: number, z: number, h: number) {
    const l = locate(this.w, x, z, 50);
    const l2 = locate(this.w, x, z, l.y + 0.5);
    this.car.setPose(x, z, l2.y, h);
    this.car.gear = 'P';
    this.loc = l2;
    this.prev = { x, y: l2.y, z, h };
    this.blinker = 0;
  }

  setBlinker(side: -1 | 1, t: number) {
    this.blinker = this.blinker === side ? 0 : side;
    this.blinkerOnAt = t;
    this.blinkerHeading = this.car.h;
    this.blinkerTurned = 0;
  }

  step(dt: number, ctl: CarControls, t: number) {
    const c = this.car;
    // ground under front & rear axle for grade
    const fx = Math.cos(c.h), fz = Math.sin(c.h);
    const lf = locate(this.w, c.x + fx * 1.35, c.z + fz * 1.35, c.y + 0.6);
    const lr = locate(this.w, c.x - fx * 1.35, c.z - fz * 1.35, c.y + 0.6);
    const grade = (lf.y - lr.y) / 2.7;
    const gy = Math.max((lf.y + lr.y) / 2, Math.min(lf.y, lr.y));
    const x0 = c.x, z0 = c.z;
    c.step(dt, ctl, gy, Math.max(-0.3, Math.min(0.3, grade)));
    this.odometer += Math.hypot(c.x - x0, c.z - z0);
    // collisions
    const contacts: Contact[] = [];
    const box: OBB = { x: c.x, z: c.z, h: c.h, hl: c.halfLen, hw: c.halfWid };
    collideStatic(this.w, box, c.y, contacts);
    if (this.others) {
      for (const o of this.others()) {
        const ct = obbVsObb(box, o);
        if (ct) { ct.tag = (o as OBB & { tag?: string }).tag ?? 'vehicle'; ct.ref = o; contacts.push(ct); }
      }
    }
    this.contactCooldown -= dt;
    for (const ct of contacts) {
      const impact = c.resolve(ct.nx, ct.nz, Math.min(ct.depth, 0.5), ct.tag === 'vehicle' ? 0.12 : 0.1);
      if (impact > 0.6 && this.contactCooldown <= 0) {
        this.crashes.push({ tag: ct.tag, impact, ref: ct.ref });
        this.contactCooldown = 1.0;
      }
    }
    this.loc = locate(this.w, c.x, c.z, c.y + 0.6);
    // blinker auto-cancel after the wheel unwinds from a turn
    if (this.blinker !== 0) {
      const turned = Math.abs(wrapAngle(c.h - this.blinkerHeading));
      this.blinkerTurned = Math.max(this.blinkerTurned, turned);
      if (this.blinkerTurned > 0.85 && Math.abs(c.delta) < 0.04 && turned > 0.85) this.blinker = 0;
    }
    this.stoppedFor = c.speed < 0.2 ? this.stoppedFor + dt : 0;
  }
}
