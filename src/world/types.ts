import type { V2 } from '../util/math';

export type ItemKind = 'drive' | 'hov' | 'exit' | 'accel' | 'bike' | 'parking' | 'shoulder' | 'twltl' | 'median';
export type Dir = 1 | -1 | 0;
export type Move = 'L' | 'S' | 'R' | 'U';
export type Control = 'signal' | 'stop' | 'yield' | 'none';
export type District = 'business' | 'residential' | 'suburban' | 'rural' | 'freeway' | 'mountain' | 'lot';

/** One lane-ish strip of a road cross-section, listed left→right in the road's reference direction. */
export interface Item {
  kind: ItemKind;
  dir: Dir;
  w: number;
  taperIn?: number;   // width ramps 0→w over first N metres
  taperOut?: number;  // width ramps w→0 over last N metres
  turn?: Move[];      // forced allowed movements at the junction (e.g. ['L'] turn pocket)
}

export interface Stripe { c: 'w' | 'y'; solid: boolean; }
/** Stripes ordered left→right in road reference orientation. */
export interface Boundary { stripes: Stripe[]; curb?: boolean; edge?: boolean; }

export interface Profile {
  items: Item[];
  left: number;                // offset of the first item's left edge from the reference line
  sidewalkL: number;           // sidewalk widths (0 = none)
  sidewalkR: number;
  curb: boolean;               // curbed urban street (no painted edge lines)
  center: 'double' | 'dashed' | 'pass_fwd' | 'pass_bwd' | 'none' | 'double_double';
  hovAccess?: boolean;         // HOV boundary dashed (access zone)
  speed: number;               // posted mph
}

export interface RoadFeature {
  kind: 'xwalk' | 'meter' | 'keepclear' | 'turnout' | 'firestation' | 'closure';
  s: number; // along the road reference (untrimmed)
  len?: number;
  school?: boolean;
  item?: number;
}

export interface RoadDef {
  id: number;
  name: string;
  ctrl: V2[];          // control points incl. endpoints (endpoints at junction centres when attached)
  smooth: boolean;
  a: number | null;    // junction node at start
  b: number | null;    // junction node at end
  profile: Profile;
  elev?: 'terrain' | number | ((p: V2, s: number, L: number) => number);
  district: District;
  noUturn?: boolean;   // sight distance / posted
  freeway?: boolean;
  ramp?: boolean;
  bridge?: boolean;    // draw as elevated deck with pillars
  features: RoadFeature[];
  barrier?: 'both' | 'left' | 'right';
  oneWayName?: boolean;
  culdesac?: 'a' | 'b';
}

export interface JunctionDef {
  id: number;
  name: string;
  p: V2;
  control: Control | 'roundabout';
  /** per-leg overrides keyed by road id */
  legControl?: Record<number, Control>;
  ntor?: boolean;           // NO TURN ON RED on all approaches
  ntorRoads?: number[];
  noUturn?: boolean;
  flash?: boolean;          // signal in flashing-red mode
  curbR?: number;
  crosswalks?: boolean;
  schoolXing?: boolean;
  district: District;
  elev?: number;
  meter?: boolean;
  medianOpening?: boolean;
}

export interface ZoneDef {
  kind: 'school' | 'construction' | 'business' | 'residential' | 'firestation' | 'parking_red' | 'hydrant' | 'disabled' | 'lot';
  poly: V2[];
  speed?: number;
  name?: string;
}

export interface SignDef {
  type: string;        // atlas key, e.g. 'stop', 'speed:25'
  p: V2;
  h: number;           // heading the sign FACES (drivers approach travelling opposite)
  y?: number;
  height?: number;
  overhead?: boolean;
  scale?: number;
}
