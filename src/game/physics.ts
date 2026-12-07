// steezmaxing rider physics: an arcade snowboard model on a heightfield.
// Pure TypeScript, no rendering, deterministic for a given input sequence and
// time step, so it runs the same in the browser, in tests and in scripts.
//
// Conventions: x east, z south, y up (metres). Heading is the board's nose
// direction in radians measured from +x towards +z, so the nose points along
// (cos heading, 0, sin heading). Steering +1 (D / right arrow) increases the
// heading, which turns the rider to their right as seen by the chase camera.

import type { Vec3Like } from '../terrain/heightmap.ts';

export interface Ground {
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number, out: Vec3Like): Vec3Like;
  /** True while (x, z) is inside the ridable area. */
  inBounds(x: number, z: number): boolean;
}

export interface RiderInput {
  /** -1 = left, +1 = right. */
  steer: number;
  tuck: boolean;
  brake: boolean;
  /** Ollie button held (charges); releasing it on the ground pops. */
  jump: boolean;
}

export type RiderMode = 'ground' | 'air' | 'crashed';

export type RiderEvent =
  | { type: 'takeoff'; ollie: boolean; speed: number }
  | {
      type: 'land';
      /** Board lined up with the direction of travel at touchdown. */
      clean: boolean;
      /** Absolute spin rounded to the nearest 180 degrees. */
      spinDeg: number;
      airTime: number;
      /** Landed riding the other way round from take-off. */
      switched: boolean;
      /** Angle between the board and the travel line at touchdown, degrees (0..90). */
      offsetDeg: number;
    }
  | { type: 'crash'; reason: 'misaligned' | 'impact' | 'tree'; airTime: number; spinDeg: number }
  | { type: 'recovered' }
  | { type: 'boundary' };

export interface RiderState {
  pos: Vec3Like;
  vel: Vec3Like;
  heading: number;
  mode: RiderMode;
  /** Smoothed bank angle in radians (positive = leaning right). */
  lean: number;
  /** 0..1, how far the rider is crouched (tuck or ollie charge). */
  crouch: number;
  /** 0..1 ollie charge. */
  charge: number;
  airTime: number;
  /** Signed yaw accumulated since take-off, radians. */
  spin: number;
  spinRate: number;
  /** Direction of travel relative to the nose at take-off: +1 forwards, -1 switch. */
  takeoffStance: number;
  crashTime: number;
  /** Surface normal under the rider (smoothed). */
  normal: Vec3Like;
  /** Seconds since the run started. */
  time: number;
}

export const PHYS = {
  gravity: 9.81,
  /** About 100 km/h. */
  maxSpeed: 27.8,
  /** Extra deceleration per m/s above maxSpeed. */
  overspeedDrag: 9,
  snowFriction: 0.045,
  brakeFriction: 0.42,
  /** Quadratic air drag coefficients (per metre). */
  dragUpright: 0.006,
  dragTuck: 0.0035,
  /** Heading turn rate (rad/s) at low and high speed. */
  turnRateSlow: 2.7,
  turnRateFast: 1.25,
  /** Rate at which edge grip removes sideways velocity (1/s). */
  edgeGrip: 9,
  skidGrip: 2.6,
  /** Share of the sideways speed a carve redirects into the board direction. */
  carveEfficiency: 0.9,
  ollieBase: 3.2,
  ollieCharge: 2.8,
  ollieChargeTime: 0.5,
  /** Max air spin rate (rad/s), about 545 degrees per second. */
  spinRate: 9.5,
  spinResponse: 14,
  /** Board within this angle of the travel line lands clean (degrees). */
  cleanLandingDeg: 32,
  /** Hardest survivable impact speed into the slope (m/s). */
  maxImpact: 15,
  crashDuration: 1.8,
  /** Air time below this is a bump, not a jump (no tricks, no callouts). */
  minTrickAir: 0.35,
} as const;

export function createRider(x: number, y: number, z: number, heading: number): RiderState {
  return {
    pos: { x, y, z },
    vel: { x: 0, y: 0, z: 0 },
    heading,
    mode: 'ground',
    lean: 0,
    crouch: 0,
    charge: 0,
    airTime: 0,
    spin: 0,
    spinRate: 0,
    takeoffStance: 1,
    crashTime: 0,
    normal: { x: 0, y: 1, z: 0 },
    time: 0,
  };
}

export function speedOf(s: RiderState): number {
  return Math.hypot(s.vel.x, s.vel.y, s.vel.z);
}

/** Absolute spin in degrees rounded to the nearest 180. */
export function countSpinDeg(spinRad: number): number {
  return Math.round(Math.abs(spinRad) / Math.PI) * 180;
}

/** Angle in degrees (0..90) between the board line and a horizontal-ish travel direction. */
export function boardOffsetDeg(heading: number, dirX: number, dirZ: number): number {
  const len = Math.hypot(dirX, dirZ);
  if (len < 1e-6) return 0;
  const dot = Math.abs((Math.cos(heading) * dirX + Math.sin(heading) * dirZ) / len);
  return (Math.acos(Math.min(1, dot)) * 180) / Math.PI;
}

const scratchN: Vec3Like = { x: 0, y: 1, z: 0 };
const scratchAhead: Vec3Like = { x: 0, y: 1, z: 0 };

function dot(a: Vec3Like, b: Vec3Like): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** Board nose direction projected into the plane with normal n, normalised. */
function boardForward(heading: number, n: Vec3Like): Vec3Like {
  const fx = Math.cos(heading);
  const fz = Math.sin(heading);
  const d = fx * n.x + fz * n.z;
  const x = fx - n.x * d;
  const y = -n.y * d;
  const z = fz - n.z * d;
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

/** Pitch of the smoothed surface along a horizontal direction (radians, negative = downhill). */
function pitchAlong(n: Vec3Like, dx: number, dz: number): number {
  return Math.atan(-(n.x * dx + n.z * dz) / Math.max(1e-6, n.y));
}

function approach(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

/**
 * Advances the rider by dt seconds. Events that happened during the step are
 * pushed onto `events`.
 */
export function stepRider(s: RiderState, input: RiderInput, ground: Ground, dt: number, events: RiderEvent[]): void {
  s.time += dt;
  const steer = Math.max(-1, Math.min(1, input.steer));
  if (s.mode === 'crashed') stepCrashed(s, ground, dt, events);
  else if (s.mode === 'air') stepAir(s, steer, input, ground, dt, events);
  else stepGround(s, steer, input, ground, dt, events);

  if (!ground.inBounds(s.pos.x, s.pos.z)) {
    // Push back inside and stop: the mapped area ends here.
    s.pos.x -= s.vel.x * dt;
    s.pos.z -= s.vel.z * dt;
    s.vel.x = 0;
    s.vel.z = 0;
    if (s.mode === 'air') s.vel.y = Math.min(0, s.vel.y);
    events.push({ type: 'boundary' });
  }
}

function stepGround(
  s: RiderState,
  steer: number,
  input: RiderInput,
  ground: Ground,
  dt: number,
  events: RiderEvent[],
): void {
  const G = PHYS.gravity;
  const n = ground.normalAt(s.pos.x, s.pos.z, scratchN);
  s.normal.x = n.x;
  s.normal.y = n.y;
  s.normal.z = n.z;

  // Keep velocity in the tangent plane.
  const vn = dot(s.vel, n);
  let vx = s.vel.x - n.x * vn;
  let vy = s.vel.y - n.y * vn;
  let vz = s.vel.z - n.z * vn;
  let speed = Math.hypot(vx, vy, vz);

  // Steering turns the board. Slower turning when tucked.
  const speedT = Math.min(1, speed / 25);
  let turnRate = steer * (PHYS.turnRateSlow + (PHYS.turnRateFast - PHYS.turnRateSlow) * speedT);
  if (input.tuck) turnRate *= 0.55;
  s.heading += turnRate * dt;

  const f = boardForward(s.heading, n);
  // side = n x f
  const sx = n.y * f.z - n.z * f.y;
  const sy = n.z * f.x - n.x * f.z;
  const sz = n.x * f.y - n.y * f.x;

  let vf = vx * f.x + vy * f.y + vz * f.z;
  let vs = vx * sx + vy * sy + vz * sz;

  // Edge grip: sideways speed bleeds away; carving redirects most of it along the board.
  const slip = Math.atan2(Math.abs(vs), Math.abs(vf));
  const grip = input.brake ? PHYS.skidGrip * 1.4 : slip < 0.9 ? PHYS.edgeGrip : PHYS.skidGrip;
  // Energy-based: the redirected share keeps (efficiency x) its kinetic energy.
  const newVs = vs * Math.exp(-grip * dt);
  const removedSq = vs * vs - newVs * newVs;
  const efficiency = input.brake ? 0 : PHYS.carveEfficiency * (slip < 0.9 ? 1 : 0.5);
  const dir = vf >= 0 ? 1 : -1;
  vf = dir * Math.sqrt(vf * vf + removedSq * efficiency);
  vs = newVs;

  vx = f.x * vf + sx * vs;
  vy = f.y * vf + sy * vs;
  vz = f.z * vf + sz * vs;

  // Gravity along the slope.
  const gN = -G * n.y;
  vx += -n.x * gN * dt;
  vy += (-G - n.y * gN) * dt;
  vz += -n.z * gN * dt;

  // Friction and drag, opposite to the direction of travel.
  speed = Math.hypot(vx, vy, vz);
  s.crouch = approach(s.crouch, input.tuck ? 1 : input.jump ? 0.8 : input.brake ? 0.35 : 0.15, 10, dt);
  const drag = PHYS.dragUpright + (PHYS.dragTuck - PHYS.dragUpright) * (input.tuck ? 1 : 0);
  let decel = (PHYS.snowFriction + (input.brake ? PHYS.brakeFriction : 0)) * G * n.y + drag * speed * speed;
  if (speed > PHYS.maxSpeed) decel += PHYS.overspeedDrag * (speed - PHYS.maxSpeed);
  if (speed > 1e-6) {
    const newSpeed = Math.max(0, speed - decel * dt);
    const k = newSpeed / speed;
    vx *= k;
    vy *= k;
    vz *= k;
    speed = newSpeed;
  }

  // Skating push on near-flat ground so the rider never gets stranded.
  if (input.tuck && speed < 4 && n.y > 0.99) {
    vx += f.x * 1.6 * dt * (vf >= 0 ? 1 : -1);
    vy += f.y * 1.6 * dt * (vf >= 0 ? 1 : -1);
    vz += f.z * 1.6 * dt * (vf >= 0 ? 1 : -1);
  }

  // Ollie: charge while held, pop on release.
  let popped = false;
  if (input.jump) {
    s.charge = Math.min(1, s.charge + dt / PHYS.ollieChargeTime);
  } else if (s.charge > 0) {
    const pop = PHYS.ollieBase + PHYS.ollieCharge * s.charge;
    vx += n.x * pop;
    vy += n.y * pop;
    vz += n.z * pop;
    s.charge = 0;
    popped = true;
  }

  // Lean into the turn: the physical bank angle for this speed and turn rate.
  const targetLean = Math.atan((speed * turnRate) / G);
  s.lean = approach(s.lean, Math.max(-1, Math.min(1, targetLean)), 8, dt);

  s.vel.x = vx;
  s.vel.y = vy;
  s.vel.z = vz;
  const nx = s.pos.x + vx * dt;
  const nz = s.pos.z + vz * dt;
  const tangentY = s.pos.y + vy * dt;
  const ballisticY = tangentY - 0.5 * G * dt * dt;
  const groundY = ground.heightAt(nx, nz);

  if (popped) {
    s.pos.x = nx;
    s.pos.z = nz;
    s.pos.y = Math.max(groundY, tangentY);
    beginAir(s, f, events, true);
    return;
  }

  // Take-off when the ground curves away faster than gravity can hold the
  // rider to it: speed^2 * curvature > g * cos(pitch), and the real surface
  // drops below the ballistic path this step. Curvature comes from the
  // smoothed surface a short way ahead, so facet edges do not launch the rider.
  const horiz = Math.hypot(vx, vz);
  if (horiz > 4) {
    const dx = vx / horiz;
    const dz = vz / horiz;
    const look = Math.max(4, horiz * 0.25);
    const ahead = ground.normalAt(s.pos.x + dx * look, s.pos.z + dz * look, scratchAhead);
    const pitchNow = pitchAlong(n, dx, dz);
    const pitchAhead = pitchAlong(ahead, dx, dz);
    const curvature = (pitchNow - pitchAhead) / look;
    if (curvature > 0 && speed * speed * curvature > G * Math.cos(pitchNow) && groundY < ballisticY) {
      s.pos.x = nx;
      s.pos.z = nz;
      s.pos.y = ballisticY;
      beginAir(s, f, events, false);
      return;
    }
  }

  s.pos.x = nx;
  s.pos.z = nz;
  s.pos.y = groundY;
}

function beginAir(s: RiderState, f: Vec3Like, events: RiderEvent[], ollie: boolean): void {
  s.mode = 'air';
  s.airTime = 0;
  s.spin = 0;
  s.spinRate = 0;
  s.takeoffStance = dot(s.vel, f) >= 0 ? 1 : -1;
  events.push({ type: 'takeoff', ollie, speed: speedOf(s) });
}

function stepAir(
  s: RiderState,
  steer: number,
  input: RiderInput,
  ground: Ground,
  dt: number,
  events: RiderEvent[],
): void {
  const G = PHYS.gravity;
  s.airTime += dt;
  s.vel.y -= G * dt;
  const speed = speedOf(s);
  const drag = (input.tuck ? PHYS.dragTuck : PHYS.dragUpright) * speed;
  s.vel.x -= s.vel.x * drag * dt;
  s.vel.y -= s.vel.y * drag * dt;
  s.vel.z -= s.vel.z * drag * dt;

  // Spin: yaw rate eases towards the steer input.
  s.spinRate = approach(s.spinRate, steer * PHYS.spinRate, PHYS.spinResponse, dt);
  s.heading += s.spinRate * dt;
  s.spin += s.spinRate * dt;
  s.charge = 0;
  s.crouch = approach(s.crouch, 0.55, 6, dt);
  s.lean = approach(s.lean, 0, 4, dt);

  s.pos.x += s.vel.x * dt;
  s.pos.y += s.vel.y * dt;
  s.pos.z += s.vel.z * dt;

  const groundY = ground.heightAt(s.pos.x, s.pos.z);
  if (s.pos.y > groundY) return;

  // Touchdown.
  s.pos.y = groundY;
  const n = ground.normalAt(s.pos.x, s.pos.z, scratchN);
  s.normal.x = n.x;
  s.normal.y = n.y;
  s.normal.z = n.z;
  const vn = dot(s.vel, n);
  const impact = Math.max(0, -vn);
  const tx = s.vel.x - n.x * vn;
  const ty = s.vel.y - n.y * vn;
  const tz = s.vel.z - n.z * vn;
  const tSpeed = Math.hypot(tx, ty, tz);
  const offset = tSpeed > 1 ? boardOffsetDeg(s.heading, tx, tz) : 0;
  const spinDeg = countSpinDeg(s.spin);
  const airTime = s.airTime;

  if (impact > PHYS.maxImpact || offset > PHYS.cleanLandingDeg + 20) {
    s.mode = 'crashed';
    s.crashTime = 0;
    s.vel.x = tx * 0.5;
    s.vel.y = ty * 0.5;
    s.vel.z = tz * 0.5;
    events.push({ type: 'crash', reason: impact > PHYS.maxImpact ? 'impact' : 'misaligned', airTime, spinDeg });
    return;
  }

  const clean = offset <= PHYS.cleanLandingDeg;
  // Absorb the impact; a sketchy landing scrubs more speed.
  const keep = clean ? 0.97 - impact * 0.008 : 0.7;
  s.vel.x = tx * keep;
  s.vel.y = ty * keep;
  s.vel.z = tz * keep;
  const f = boardForward(s.heading, n);
  const stanceNow = dot(s.vel, f) >= 0 ? 1 : -1;
  s.mode = 'ground';
  s.spinRate = 0;
  events.push({
    type: 'land',
    clean,
    spinDeg,
    airTime,
    switched: stanceNow !== s.takeoffStance,
    offsetDeg: offset,
  });
  s.spin = 0;
  s.airTime = 0;
}

/** Ends the run of play in a wipeout (used for collisions the physics step does not know about). */
export function crashRider(s: RiderState, reason: 'tree', events: RiderEvent[]): void {
  if (s.mode === 'crashed') return;
  const airTime = s.mode === 'air' ? s.airTime : 0;
  const spinDeg = s.mode === 'air' ? countSpinDeg(s.spin) : 0;
  s.mode = 'crashed';
  s.crashTime = 0;
  s.vel.x *= -0.15;
  s.vel.z *= -0.15;
  s.vel.y = 0;
  events.push({ type: 'crash', reason, airTime, spinDeg });
}

function stepCrashed(s: RiderState, ground: Ground, dt: number, events: RiderEvent[]): void {
  s.crashTime += dt;
  const n = ground.normalAt(s.pos.x, s.pos.z, scratchN);
  s.normal.x = n.x;
  s.normal.y = n.y;
  s.normal.z = n.z;
  // Tumble to a stop.
  const k = Math.exp(-2.5 * dt);
  s.vel.x *= k;
  s.vel.z *= k;
  s.pos.x += s.vel.x * dt;
  s.pos.z += s.vel.z * dt;
  s.pos.y = ground.heightAt(s.pos.x, s.pos.z);
  s.vel.y = 0;
  s.lean = approach(s.lean, 0, 3, dt);
  if (s.crashTime >= PHYS.crashDuration) {
    // Back on the board, facing down the fall line.
    const len = Math.hypot(n.x, n.z);
    if (len > 1e-3) s.heading = Math.atan2(n.z / len, n.x / len);
    s.vel.x = 0;
    s.vel.y = 0;
    s.vel.z = 0;
    s.mode = 'ground';
    s.crashTime = 0;
    s.spin = 0;
    s.airTime = 0;
    events.push({ type: 'recovered' });
  }
}
