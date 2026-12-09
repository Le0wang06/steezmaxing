// How big the rider is drawn: a measurement of the camera's framing, independent of how far away the
// camera is. The chase camera records it every frame (cameraFraming), so tests, the ride harness and
// the recording specs read the same number the player sees. (The boom is a fixed length; the rider's
// size follows the field of view.)
//
// The rider is measured as a slim box over the board: up the body from the board to the top of the
// helmet in a riding stance (lower as the rider crouches), and the boots' footprint around it. The
// body's up is between plumb and the slope's normal, as the character stands. The share is the box's
// vertical extent on screen over the frame height: 0.25 is a rider a quarter of the frame tall, 270 px
// at 1080p.
//
// Calibrated against the rendered rider: on six 1080p stills of the real game (30 to 130 km/h, in the
// air, on a landing) the rider's own pixels, found by colour inside the box, measured 0.94 to 1.0 of
// the box on the snow and 1.1 in the air (a grab spreads the body).

import { Vector3, type PerspectiveCamera } from 'three';
import { PHYS, type RiderState } from '../physics/physics.ts';

/** The parts of the rider the measurement reads. */
export type RiderBody = Pick<RiderState, 'pos' | 'normal' | 'crouch' | 'heading'>;

export const RIDER_BOX = {
  /** Head height over the board in a riding stance, and how much a full crouch takes off it (m). */
  height: 1.5,
  crouch: 0.45,
  /** The footprint: along the heading and across it (m). */
  length: 0.35,
  width: 0.3,
} as const;

/** One frame's framing, as the chase or first-person camera drew it. */
export interface Framing {
  /** The rider's height on screen over the frame height (0 when the rider is behind the camera). */
  share: number;
  /** Eye to the point the camera frames, the rider's centre of mass PHYS.comHeight above the feet (m). */
  distance: number;
  /** The chase boom's length before collision (m; 0 in first person): `distance` beyond it is the eye lifted clear of the snow. */
  boom: number;
  /** Eye height over the rider's board (m). */
  above: number;
  /** Rider speed (m/s). */
  speed: number;
  /** Vertical field of view (degrees). */
  fov: number;
  /** The rider's crouch (0..1). */
  crouch: number;
  mode: string;
  view: string;
  /** The rider's box on screen, in normalised device coordinates (-1..1, y up). */
  left: number;
  right: number;
  bottom: number;
  top: number;
  /**
   * In the air, the landing spot the chase view keeps in frame, in normalised device coordinates (NaN when the
   * camera is not framing one: on the snow, or with no touchdown within its horizon).
   */
  landX: number;
  landY: number;
}

const last: Framing = { share: 0, distance: 0, boom: 0, above: 0, speed: 0, fov: 0, crouch: 0, mode: 'ground', view: 'chase', left: 0, right: 0, bottom: 0, top: 0, landX: Number.NaN, landY: Number.NaN };
/** Scratch for projecting the landing spot. */
const spot = new Vector3();
/** Scratch for the box's screen rectangle. */
const rect = { left: 0, right: 0, bottom: 0, top: 0 };

/** The framing of the last frame drawn. Read-only; the object is reused. */
export function cameraFraming(): Readonly<Framing> {
  return last;
}

/**
 * Records this frame's framing (the camera calls this once per frame, after placing itself). `landing` is the
 * spot the chase view keeps in frame in the air, or null.
 */
export function recordFraming(camera: PerspectiveCamera, s: RiderState, speed: number, view: string, boom: number, landing: Readonly<{ spotX: number; spotY: number; spotZ: number }> | null = null): void {
  camera.updateMatrixWorld();
  last.share = riderScreenShare(camera, s, rect);
  last.left = rect.left;
  last.right = rect.right;
  last.bottom = rect.bottom;
  last.top = rect.top;
  last.distance = Math.hypot(camera.position.x - s.pos.x, camera.position.y - (s.pos.y + PHYS.comHeight), camera.position.z - s.pos.z);
  last.boom = boom;
  last.above = camera.position.y - s.pos.y;
  last.speed = speed;
  last.fov = camera.fov;
  last.crouch = s.crouch;
  last.mode = s.mode;
  last.view = view;
  if (landing) {
    spot.set(landing.spotX, landing.spotY, landing.spotZ).project(camera);
    last.landX = spot.x;
    last.landY = spot.y;
  } else {
    last.landX = Number.NaN;
    last.landY = Number.NaN;
  }
}

/**
 * The rider's height on screen as a share of the frame height: the vertical extent of the rider's box
 * projected through `camera` (whose world matrix must be current). Corners behind the eye are skipped;
 * 0 when the whole box is behind it. `out`, if given, receives the box's screen rectangle in normalised
 * device coordinates.
 */
export function riderScreenShare(camera: PerspectiveCamera, s: RiderBody, out?: { left: number; right: number; bottom: number; top: number }): number {
  const n = s.normal;
  // The body's up: between plumb and the slope's normal.
  let ux = n.x * 0.4;
  let uy = 0.6 + n.y * 0.4;
  let uz = n.z * 0.4;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  const h = RIDER_BOX.height - RIDER_BOX.crouch * Math.min(1, Math.max(0, s.crouch));
  // Along the board: its heading, flattened.
  const fx = Math.cos(s.heading);
  const fz = Math.sin(s.heading);
  const half = RIDER_BOX.length / 2;
  const side = RIDER_BOX.width / 2;
  const e = camera.matrixWorldInverse.elements;
  const p = camera.projectionMatrix.elements;
  let lo = Infinity;
  let hi = -Infinity;
  let left = Infinity;
  let right = -Infinity;
  for (let k = 0; k < 8; k++) {
    const a = k & 1 ? half : -half;
    const b = k & 2 ? side : -side;
    const c = k & 4 ? h : 0;
    const x = s.pos.x + fx * a - fz * b + ux * c;
    const y = s.pos.y + uy * c;
    const z = s.pos.z + fz * a + fx * b + uz * c;
    // To camera space, then the projection's y and w (three.js matrices are column-major).
    const cx = (e[0] as number) * x + (e[4] as number) * y + (e[8] as number) * z + (e[12] as number);
    const cy = (e[1] as number) * x + (e[5] as number) * y + (e[9] as number) * z + (e[13] as number);
    const cz = (e[2] as number) * x + (e[6] as number) * y + (e[10] as number) * z + (e[14] as number);
    if (cz > -1e-3) continue;
    const qx = (p[0] as number) * cx + (p[4] as number) * cy + (p[8] as number) * cz + (p[12] as number);
    const qy = (p[1] as number) * cx + (p[5] as number) * cy + (p[9] as number) * cz + (p[13] as number);
    const qw = (p[3] as number) * cx + (p[7] as number) * cy + (p[11] as number) * cz + (p[15] as number);
    lo = Math.min(lo, qy / qw);
    hi = Math.max(hi, qy / qw);
    left = Math.min(left, qx / qw);
    right = Math.max(right, qx / qw);
  }
  if (!(hi > lo)) {
    if (out) out.left = out.right = out.bottom = out.top = 0;
    return 0;
  }
  if (out) {
    out.left = left;
    out.right = right;
    out.bottom = lo;
    out.top = hi;
  }
  return (hi - lo) / 2;
}
