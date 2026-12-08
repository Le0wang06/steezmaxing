// steezmaxing rider physics: an arcade snowboard and ski model on a heightfield.
// Pure TypeScript, no rendering, deterministic for a given input sequence and
// time step, so it runs the same in the browser, in tests and in scripts.
//
// Conventions: x east, z south, y up (metres). Heading is the board's nose
// direction in radians measured from +x towards +z, so the nose points along
// (cos heading, 0, sin heading). Steering +1 (D / right arrow) turns the rider
// to their right as seen by the chase camera. The rider rides regular (left
// foot towards the nose) and faces the toe edge, which is on the nose's right.
//
// Carving follows the board's sidecut: an edged board bends into an arc of
// radius R = sidecut radius x cos(edge angle) and the board turns along it.
// The snow can only push sideways so hard (the grip limit); past it the board
// skids, the turn widens and speed scrubs. docs/MOVEMENT.md has every formula.
//
// Skis use the same model with their own numbers (PHYS_BY_DISCIPLINE): both
// skis edge together and carve on a 15 m sidecut, hold more grip, and the
// brake is a snowplough at low speed and a hockey stop at speed. For skis the
// heading is where the ski tips point and the skier faces; the edge is + when
// the skis tip onto their right edges (a right turn), like the board's toe edge.

import type { Vec3Like } from '../terrain/heightmap.ts';
import type { Discipline } from '../core/discipline.ts';

export interface Ground {
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number, out: Vec3Like): Vec3Like;
  /** True while (x, z) is inside the ridable area. */
  inBounds(x: number, z: number): boolean;
}

/** One physics step of input: a plain serialisable struct, so runs can be recorded and replayed. */
export interface RiderInput {
  /** -1 = left, +1 = right. Fractions (autopilot, gamepads) edge proportionally. */
  steer: number;
  tuck: boolean;
  brake: boolean;
  /** Ollie button held (charges); releasing it on the ground pops. */
  jump: boolean;
  /** Grab button held (in the air). Optional so older input sources keep working. */
  grab?: boolean;
}

export type RiderMode = 'ground' | 'air' | 'crashed';

/** Board grabs: indy, melon, method. Ski grabs: safety, mute, tail. */
export type GrabName = 'indy' | 'melon' | 'method' | 'safety' | 'mute' | 'tail';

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
      /** The grab held longest in this air (at least PHYS.minGrabTime), or null. */
      grab: GrabName | null;
      grabTime: number;
      /** Speed into the slope at touchdown, m/s. */
      impact: number;
    }
  | { type: 'crash'; reason: 'misaligned' | 'impact' | 'tree'; airTime: number; spinDeg: number }
  | { type: 'recovered' }
  | { type: 'boundary' }
  /** Skis: a pole tip touched the snow at (x, z), on the inside of the turn starting now (+1 = right). */
  | { type: 'polePlant'; side: number; x: number; z: number };

export interface RiderState {
  /** What the rider is on. Set when the rider is created; the physics and the animation key off it. */
  readonly discipline: Discipline;
  pos: Vec3Like;
  vel: Vec3Like;
  heading: number;
  mode: RiderMode;
  /** Edge angle of the board against the snow, radians: + = toe edge, - = heel edge. */
  edge: number;
  /** Smoothed bank angle of the whole rider, radians: + = leaning towards the toe side. */
  lean: number;
  /** Sideways acceleration the edge is giving, in g: + = towards the toe side. */
  carveG: number;
  /** 0..1, how much the board is skidding rather than carving. */
  skid: number;
  /** Direction of travel relative to the nose on the ground: +1 forwards, -1 switch. */
  stance: number;
  /** 0..1 smoothed tuck and brake (the hockey stop), for the animation. */
  tuck: number;
  brake: number;
  /** Skis: 0..1 smoothed snowplough. Always 0 on a board. */
  plough: number;
  /** Which way the brake swings the gear across the travel line: +1 right, -1 left, 0 when not braking or ploughing. */
  brakeSide: number;
  /** Skis: the side of the turn being made (+1 right, -1 left, 0 straight), for pole plants. */
  turnSide: number;
  /** Skis: the pole being planted (+1 right, -1 left, 0 none), seconds since the plant began, and where its tip touches the snow. */
  poleSide: number;
  poleTime: number;
  poleX: number;
  poleZ: number;
  /** True on the one step the pole tip touches the snow. */
  poleTouch: boolean;
  /** 0..1, how far the rider is crouched (tuck or ollie charge). */
  crouch: number;
  /** 0..1 ollie charge. */
  charge: number;
  /** -1..1 spin wind-up built while charging (steer held); released as spin at the pop. */
  windup: number;
  airTime: number;
  /** Signed yaw accumulated since take-off, radians. */
  spin: number;
  spinRate: number;
  /** Direction of travel relative to the nose at take-off: +1 forwards, -1 switch. */
  takeoffStance: number;
  /** Grab being held now, or null. */
  grab: GrabName | null;
  /** Seconds the current grab has been held. */
  grabTime: number;
  /** Longest grab this air. */
  bestGrab: GrabName | null;
  bestGrabTime: number;
  /** Speed into the slope at the last touchdown (m/s) and seconds since it. */
  landImpact: number;
  sinceLand: number;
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

  /** Sidecut radius of the board (m). Carve radius = sidecutRadius x cos(edge). */
  sidecutRadius: 7.6,
  /** Largest edge angle the rider can put the board on (rad, 65 degrees). */
  maxEdge: 1.13,
  /** Edge angle below which the board runs on its base and does not carve (rad, 5 degrees). */
  edgeEngage: 0.087,
  /** Rate the edge angle builds while steering, and relaxes when released (rad/s). */
  edgeRate: 2.6,
  edgeRelease: 4.5,
  /** Lateral grip limit of an edged board, in g (scaled by the slope's normal load). */
  gripG: 2.4,
  /** Share of the grip available with the board flat on its base. */
  flatGrip: 0.55,
  /** Rate the edge removes sideways velocity while it holds (1/s): high, so a clean carve barely slips. */
  edgeGrip: 30,
  /** Share of the kinetic energy kept when sideways speed is redirected: carving vs skidding. */
  carveEfficiency: 0.95,
  skidEfficiency: 0.55,
  /** Extra deceleration while skidding, in g at full skid. */
  skidDrag: 0.18,
  /** When over the grip limit, how much faster than the travel line the board keeps turning (0..1). */
  skidPivot: 0.6,
  /** Slip angle at which an over-steered skid stops growing (rad, 17 degrees). */
  maxSkidSlip: 0.3,
  /** Low-speed pivot steering (rad/s), fading out between pivotFadeStart and pivotFadeEnd m/s. */
  pivotRate: 2.7,
  pivotFadeStart: 2,
  pivotFadeEnd: 8,
  /** Rate the board straightens towards the travel line after a skid or sketchy landing (1/s). */
  alignRate: 4,

  /** Heelside hockey stop: board yaw from the travel line (rad), edge (rad) and pivot rate (1/s). */
  brakeYaw: 1.25,
  brakeEdge: 0.45,
  brakePivot: 7,
  /** Hardest the skid of a hockey stop can decelerate, in g. */
  brakeG: 1.1,

  ollieBase: 3.2,
  ollieCharge: 2.8,
  ollieChargeTime: 0.5,
  /** Max air spin rate (rad/s), about 545 degrees per second. */
  spinRate: 9.5,
  /** Rate the spin builds towards the steered rate, and decays once steering stops (1/s). */
  spinResponse: 12,
  spinDecay: 2.6,
  /** Share of the max spin rate a full wind-up throws at the pop. */
  windupShare: 0.55,
  windupRate: 4,
  /** A grab counts once held this long (s). */
  minGrabTime: 0.2,
  /** Board within this angle of the travel line lands clean (degrees); halved when still grabbing. */
  cleanLandingDeg: 32,
  /** Hardest survivable impact speed into the slope (m/s). */
  maxImpact: 15,
  crashDuration: 1.8,
  /** Air time below this is a bump, not a jump (no tricks, no callouts). */
  minTrickAir: 0.35,
} as const;

/** Constants that differ between a board and skis. */
export type GearPhys = Pick<
  typeof PHYS,
  | 'sidecutRadius'
  | 'maxEdge'
  | 'edgeRate'
  | 'edgeRelease'
  | 'gripG'
  | 'flatGrip'
  | 'edgeGrip'
  | 'skidPivot'
  | 'maxSkidSlip'
  | 'pivotRate'
  | 'dragUpright'
  | 'dragTuck'
  | 'brakeYaw'
  | 'brakeEdge'
  | 'brakePivot'
  | 'brakeG'
>;

type Widen<T> = { readonly [K in keyof T]: T[K] extends number ? number : T[K] };

/** Everything the physics reads: the shared constants, the gear's own, and the snowplough and poles (skis only). */
export interface Phys extends Widen<typeof PHYS> {
  readonly discipline: Discipline;
  /** Skis: below this speed (m/s) the brake is a snowplough; above it, a hockey stop. 0 = never plough. */
  readonly ploughMaxSpeed: number;
  /** Snowplough friction (x g) and extra deceleration per m/s of speed (1/s). */
  readonly ploughFriction: number;
  readonly ploughDrag: number;
  /** Turning rate of a steered snowplough (rad/s). */
  readonly ploughTurn: number;
  /** Pole plant: seconds from the plant starting to the tip touching, least gap between plants (s), least speed (m/s). */
  readonly poleLead: number;
  readonly poleGap: number;
  readonly poleMinSpeed: number;
  /** Where the tip touches: ahead of the feet and out to the side of the turn (m). */
  readonly poleAhead: number;
  readonly poleOut: number;
}

/** The board: PHYS as it is, no snowplough and no poles. */
export const BOARD_PHYS: Phys = {
  ...PHYS,
  discipline: 'snowboard',
  ploughMaxSpeed: 0,
  ploughFriction: 0,
  ploughDrag: 0,
  ploughTurn: 0,
  poleLead: 0,
  poleGap: 0,
  poleMinSpeed: Number.POSITIVE_INFINITY,
  poleAhead: 0,
  poleOut: 0,
};

/**
 * Skis (about 1.7 m, 15 m sidecut): a longer carve than the board, more edge
 * grip before they skid, a lower top edge angle, a slipperier tuck, and a
 * snowplough for slow speeds.
 */
export const SKI_PHYS: Phys = {
  ...BOARD_PHYS,
  discipline: 'ski',
  sidecutRadius: 15,
  maxEdge: 1.05,
  edgeRate: 3.0,
  edgeRelease: 5.0,
  gripG: 2.9,
  flatGrip: 0.5,
  edgeGrip: 34,
  skidPivot: 0.5,
  maxSkidSlip: 0.26,
  pivotRate: 2.2,
  dragUpright: 0.0062,
  dragTuck: 0.003,
  brakeYaw: 1.3,
  brakeEdge: 0.55,
  brakePivot: 7.5,
  brakeG: 1.25,
  ploughMaxSpeed: 9,
  ploughFriction: 0.42,
  ploughDrag: 0.25,
  ploughTurn: 1.1,
  poleLead: 0.12,
  poleGap: 0.45,
  poleMinSpeed: 3,
  poleAhead: 0.35,
  poleOut: 0.45,
};

export const PHYS_BY_DISCIPLINE: Readonly<Record<Discipline, Phys>> = { snowboard: BOARD_PHYS, ski: SKI_PHYS };

export function createRider(x: number, y: number, z: number, heading: number, discipline: Discipline = 'snowboard'): RiderState {
  return {
    discipline,
    pos: { x, y, z },
    vel: { x: 0, y: 0, z: 0 },
    heading,
    mode: 'ground',
    edge: 0,
    lean: 0,
    carveG: 0,
    skid: 0,
    stance: 1,
    tuck: 0,
    brake: 0,
    plough: 0,
    brakeSide: 0,
    turnSide: 0,
    poleSide: 0,
    poleTime: 10,
    poleX: x,
    poleZ: z,
    poleTouch: false,
    crouch: 0,
    charge: 0,
    windup: 0,
    airTime: 0,
    spin: 0,
    spinRate: 0,
    takeoffStance: 1,
    grab: null,
    grabTime: 0,
    bestGrab: null,
    bestGrabTime: 0,
    landImpact: 0,
    sinceLand: 10,
    crashTime: 0,
    normal: { x: 0, y: 1, z: 0 },
    time: 0,
  };
}

export function speedOf(s: RiderState): number {
  return Math.hypot(s.vel.x, s.vel.y, s.vel.z);
}

/** Carve radius (m) of the gear on its edge: R = sidecut x cos(edge). Infinite below the engage angle. */
export function carveRadius(edge: number, p: Phys = BOARD_PHYS): number {
  const a = Math.abs(edge);
  return a < p.edgeEngage ? Number.POSITIVE_INFINITY : p.sidecutRadius * Math.cos(a);
}

/** Lateral grip limit in m/s^2 for an edge angle on a slope whose normal has vertical component ny. */
export function gripLimit(edge: number, ny: number, p: Phys = BOARD_PHYS): number {
  const hold = p.flatGrip + (1 - p.flatGrip) * smoothstep(0, 0.25, Math.abs(edge));
  return p.gripG * p.gravity * ny * hold;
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

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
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

/** Moves `current` towards `target` by at most rate * dt. */
function moveTowards(current: number, target: number, rate: number, dt: number): number {
  const d = target - current;
  const max = rate * dt;
  return Math.abs(d) <= max ? target : current + Math.sign(d) * max;
}

/**
 * Advances the rider by dt seconds. Events that happened during the step are
 * pushed onto `events`.
 */
export function stepRider(s: RiderState, input: RiderInput, ground: Ground, dt: number, events: RiderEvent[]): void {
  s.time += dt;
  const p = PHYS_BY_DISCIPLINE[s.discipline];
  const steer = Number.isFinite(input.steer) ? Math.max(-1, Math.min(1, input.steer)) : 0;
  s.poleTouch = false;
  s.poleTime += dt;
  // Brake: a board always hockey-stops; skis plough when slow and hockey-stop
  // when fast, chosen when S goes down and kept while it is held.
  const braking = input.brake && s.mode === 'ground';
  if (!braking) s.brakeSide = 0;
  else if (s.brakeSide === 0 && s.plough < 0.01) s.brakeSide = brakeSideFor(s, steer, ground, p);
  const ploughing = braking && s.brakeSide === 0 ? 1 : 0;
  s.tuck = approach(s.tuck, input.tuck ? 1 : 0, 8, dt);
  s.brake = approach(s.brake, braking && !ploughing ? 1 : 0, 8, dt);
  s.plough = approach(s.plough, ploughing, 8, dt);
  if (s.mode === 'crashed') stepCrashed(s, ground, dt, events);
  else if (s.mode === 'air') stepAir(s, steer, input, ground, dt, events, p);
  else stepGround(s, steer, input, ground, dt, events, p);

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

const scratchFall: Vec3Like = { x: 0, y: 1, z: 0 };

/**
 * Which way a brake swings the gear across the travel line. A board always
 * stops on its heel edge (-stance: swinging left when riding forwards). Skis
 * below ploughMaxSpeed plough (0); faster they swing to the steered side, or
 * else uphill, so the stop also turns out of the fall line.
 */
function brakeSideFor(s: RiderState, steer: number, ground: Ground, p: Phys): number {
  if (p.ploughMaxSpeed <= 0) return -s.stance || -1;
  if (Math.hypot(s.vel.x, s.vel.z) < p.ploughMaxSpeed) return 0;
  if (steer !== 0) return Math.sign(steer);
  const n = ground.normalAt(s.pos.x, s.pos.z, scratchFall);
  // Downhill is along (n.x, n.z); the heading's right is (-sin h, cos h).
  const downhillRight = -Math.sin(s.heading) * n.x + Math.cos(s.heading) * n.z;
  return downhillRight > 0 ? -1 : 1;
}

function stepGround(
  s: RiderState,
  steer: number,
  input: RiderInput,
  ground: Ground,
  dt: number,
  events: RiderEvent[],
  p: Phys,
): void {
  const G = p.gravity;
  const n = ground.normalAt(s.pos.x, s.pos.z, scratchN);
  s.normal.x = n.x;
  s.normal.y = n.y;
  s.normal.z = n.z;
  s.sinceLand += dt;
  s.grab = null;

  // Keep velocity in the tangent plane.
  const vn = dot(s.vel, n);
  let vx = s.vel.x - n.x * vn;
  let vy = s.vel.y - n.y * vn;
  let vz = s.vel.z - n.z * vn;
  let speed = Math.hypot(vx, vy, vz);

  let f = boardForward(s.heading, n);
  let vf = vx * f.x + vy * f.y + vz * f.z;
  if (Math.abs(vf) > 0.5) s.stance = vf >= 0 ? 1 : -1;
  // A hockey stop (board or skis); a snowplough is handled on its own below.
  const ploughing = input.brake && s.brakeSide === 0;
  const braking = input.brake && !ploughing;
  // Board: the heel edge, whatever the stance. Skis: the edge on the side they swing to.
  const brakeEdge = p.discipline === 'ski' ? s.brakeSide * p.brakeEdge : -p.brakeEdge;

  // Edge angle: builds while steering towards the edge that turns the rider the
  // way they steer (toe edge for right when riding forwards), relaxes when released.
  // A tuck holds a lower edge; while charging an ollie, steering winds up a spin instead.
  // A snowplough holds the skis' inside edges against each other: no carve.
  const edgeScale = (input.tuck ? 0.6 : 1) * (input.jump ? 0.25 : 1);
  const edgeTarget = braking ? brakeEdge : ploughing ? 0 : steer * s.stance * p.maxEdge * edgeScale;
  const rate = Math.abs(edgeTarget) > Math.abs(s.edge) && Math.sign(edgeTarget) !== -Math.sign(s.edge) ? p.edgeRate : p.edgeRelease;
  s.edge = moveTowards(s.edge, edgeTarget, rate, dt);

  // Board yaw. A carving board turns along its sidecut arc at |vf| / R. Over the
  // grip limit the travel line can only bend at aGrip / v; the board turns a
  // little faster than that (a skid) until the slip angle reaches maxSkidSlip.
  const radius = carveRadius(s.edge, p);
  const kappa = Number.isFinite(radius) ? Math.sign(s.edge) / radius : 0;
  const aGrip = braking ? p.brakeG * G * n.y : gripLimit(s.edge, n.y, p);
  const omegaCarve = vf * kappa;
  const aReq = Math.abs(vf * omegaCarve);
  // side = f x n, towards the toe edge (the nose's right).
  const sideX = f.y * n.z - f.z * n.y;
  const sideY = f.z * n.x - f.x * n.z;
  const sideZ = f.x * n.y - f.y * n.x;
  const vsNow = vx * sideX + vy * sideY + vz * sideZ;
  const slipNow = Math.atan2(Math.abs(vsNow), Math.abs(vf));
  let yawRate = omegaCarve;
  if (aReq > aGrip && Math.abs(vf) > 0.5) {
    const omegaTravel = aGrip / Math.abs(vf);
    const excess = Math.abs(omegaCarve) - omegaTravel;
    const room = Math.max(0, 1 - slipNow / p.maxSkidSlip);
    yawRate = Math.sign(omegaCarve) * (omegaTravel + p.skidPivot * excess * room);
  }
  // Pivot steering at walking pace, where the sidecut alone barely turns the board.
  const pivot = steer * p.pivotRate * (1 - smoothstep(p.pivotFadeStart, p.pivotFadeEnd, speed));
  yawRate += pivot * edgeScale;
  // A steered snowplough turns slowly, by weighting one ski, at any speed.
  if (ploughing) yawRate += steer * s.stance * p.ploughTurn * s.plough;
  if (braking && speed > 0.5) {
    // Hockey stop: swing across the travel line onto the braking edge (a
    // board: the heel edge, swinging left when riding forwards; skis: the side picked at the press).
    const travel = Math.atan2(vz, vx) + (s.stance < 0 ? Math.PI : 0);
    const swing = p.discipline === 'ski' ? s.brakeSide : -s.stance;
    const target = travel + swing * p.brakeYaw;
    yawRate += wrapAngle(target - s.heading) * p.brakePivot;
  } else if (slipNow > p.maxSkidSlip + 0.05 && speed > 1) {
    // Straighten the board after a hockey stop or a sketchy landing.
    const sign = Math.sign(vsNow * vf) || 1;
    yawRate += sign * p.alignRate * (slipNow - p.maxSkidSlip);
  }
  s.heading += yawRate * dt;

  f = boardForward(s.heading, n);
  // side = f x n, towards the toe edge.
  const sx = f.y * n.z - f.z * n.y;
  const sy = f.z * n.x - f.x * n.z;
  const sz = f.x * n.y - f.y * n.x;
  vf = vx * f.x + vy * f.y + vz * f.z;
  let vs = vx * sx + vy * sy + vz * sz;

  // Edge grip removes sideways speed, at most aGrip * dt per step. A clean
  // carve redirects nearly all of it along the board; a skid keeps less.
  const slip = Math.atan2(Math.abs(vs), Math.abs(vf));
  const wanted = Math.abs(vs) * (1 - Math.exp(-p.edgeGrip * dt));
  const removed = Math.min(wanted, aGrip * dt);
  const saturated = wanted > aGrip * dt * 0.999;
  const newVs = vs - Math.sign(vs) * removed;
  const removedSq = vs * vs - newVs * newVs;
  const efficiency = braking ? 0 : saturated || slip > 0.9 ? p.skidEfficiency : p.carveEfficiency;
  const dir = vf >= 0 ? 1 : -1;
  vf = dir * Math.sqrt(vf * vf + removedSq * efficiency);
  // Sideways acceleration the edge gave, towards the toe side when positive.
  const aLat = (-Math.sign(vs) * removed) / dt;
  vs = newVs;
  s.carveG = approach(s.carveG, aLat / G, 20, dt);
  // Skid: how far the board slips sideways, or how far the carve asks past the grip limit.
  const overGrip = aGrip > 0 && !braking ? smoothstep(1, 1.5, aReq / aGrip) : 0;
  const skidTarget = Math.max(smoothstep(0.08, 0.3, slip), overGrip) * (speed > 1 ? 1 : speed);
  s.skid = approach(s.skid, skidTarget, 14, dt);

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
  const drag = p.dragUpright + (p.dragTuck - p.dragUpright) * (input.tuck ? 1 : 0);
  let decel = (p.snowFriction + (braking ? p.brakeFriction : 0)) * G * n.y + drag * speed * speed;
  // Snowplough: the inside edges scrape across the travel line.
  if (ploughing) decel += s.plough * (p.ploughFriction * G * n.y + p.ploughDrag * speed);
  decel += p.skidDrag * G * s.skid * (braking ? 0 : 1);
  if (speed > p.maxSpeed) decel += p.overspeedDrag * (speed - p.maxSpeed);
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
    vx += f.x * 1.6 * dt * dir;
    vy += f.y * 1.6 * dt * dir;
    vz += f.z * 1.6 * dt * dir;
  }

  // Ollie: charge while held (a held steer winds up a spin), pop on release.
  let popped = false;
  if (input.jump) {
    s.charge = Math.min(1, s.charge + dt / p.ollieChargeTime);
    s.windup = moveTowards(s.windup, steer, p.windupRate, dt);
  } else if (s.charge > 0) {
    const pop = p.ollieBase + p.ollieCharge * s.charge;
    vx += n.x * pop;
    vy += n.y * pop;
    vz += n.z * pop;
    s.charge = 0;
    popped = true;
  } else {
    s.windup = moveTowards(s.windup, 0, p.windupRate * 1.5, dt);
  }

  // Skis: as a turn starts (the steer commits to the other side), the pole on
  // the inside of it reaches forward; its tip touches the snow poleLead later,
  // beside the ski tips, about when the edges change over.
  if (p.discipline === 'ski') polePlant(s, edgeTarget, input, vx, vz, speed, dt, events, p);

  // Bank: the body leans so gravity balances the sideways push of the edge.
  s.lean = approach(s.lean, Math.max(-1.1, Math.min(1.1, Math.atan(s.carveG))), 8, dt);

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

function polePlant(s: RiderState, edgeTarget: number, input: RiderInput, vx: number, vz: number, speed: number, dt: number, events: RiderEvent[], p: Phys): void {
  const side = Math.abs(edgeTarget) > 0.25 * p.maxEdge && !input.jump ? Math.sign(edgeTarget) : 0;
  // Running straight again (no edge asked for, skis flat): the next turn either way starts fresh.
  if (side === 0 && Math.abs(s.edge) < p.edgeEngage) s.turnSide = 0;
  if (side !== 0 && side !== s.turnSide) {
    s.turnSide = side;
    // Only a real change of edges gets a plant: a steering correction that asks
    // for the edge the skis are already on is not a new turn.
    const changeover = Math.abs(s.edge) < p.edgeEngage || Math.sign(s.edge) !== side;
    if (changeover && !input.brake && speed > p.poleMinSpeed && s.poleTime > p.poleGap) {
      s.poleSide = side;
      s.poleTime = 0;
      // Where the skier will be at touchdown, a little ahead of the feet and out on the inside.
      const h = Math.hypot(vx, vz) || 1;
      const dx = vx / h;
      const dz = vz / h;
      // The travel line's right is (-dz, dx).
      s.poleX = s.pos.x + vx * p.poleLead + dx * p.poleAhead - dz * side * p.poleOut;
      s.poleZ = s.pos.z + vz * p.poleLead + dz * p.poleAhead + dx * side * p.poleOut;
    }
  }
  if (s.poleSide !== 0 && s.poleTime >= p.poleLead && s.poleTime - dt < p.poleLead) {
    s.poleTouch = true;
    events.push({ type: 'polePlant', side: s.poleSide, x: s.poleX, z: s.poleZ });
  }
}

function beginAir(s: RiderState, f: Vec3Like, events: RiderEvent[], ollie: boolean): void {
  s.mode = 'air';
  s.airTime = 0;
  s.spin = 0;
  s.turnSide = 0;
  // A wound-up ollie leaves the ground already turning.
  s.spinRate = ollie ? s.windup * PHYS.spinRate * PHYS.windupShare : 0;
  s.windup = 0;
  s.grab = null;
  s.grabTime = 0;
  s.bestGrab = null;
  s.bestGrabTime = 0;
  s.takeoffStance = dot(s.vel, f) >= 0 ? 1 : -1;
  events.push({ type: 'takeoff', ollie, speed: speedOf(s) });
}

/**
 * Which grab a press starts. Board: plain = indy, with tuck = method, with
 * brake = melon. Skis: plain = safety, with tuck = tail, with brake = mute.
 */
export function grabFor(input: RiderInput, discipline: Discipline = 'snowboard'): GrabName {
  if (discipline === 'ski') return input.tuck ? 'tail' : input.brake ? 'mute' : 'safety';
  if (input.tuck) return 'method';
  if (input.brake) return 'melon';
  return 'indy';
}

function stepAir(
  s: RiderState,
  steer: number,
  input: RiderInput,
  ground: Ground,
  dt: number,
  events: RiderEvent[],
  p: Phys,
): void {
  const G = p.gravity;
  s.airTime += dt;
  s.vel.y -= G * dt;
  const speed = speedOf(s);
  const drag = (input.tuck ? p.dragTuck : p.dragUpright) * speed;
  s.vel.x -= s.vel.x * drag * dt;
  s.vel.y -= s.vel.y * drag * dt;
  s.vel.z -= s.vel.z * drag * dt;

  // Grabs: held from the press until release; holding one steadies the spin.
  if (input.grab) {
    if (s.grab === null) {
      s.grab = grabFor(input, s.discipline);
      s.grabTime = 0;
    }
    s.grabTime += dt;
    if (s.grabTime > s.bestGrabTime) {
      s.bestGrabTime = s.grabTime;
      s.bestGrab = s.grab;
    }
  } else {
    s.grab = null;
    s.grabTime = 0;
  }

  // Spin: builds towards the steered rate, coasts on its momentum when released.
  if (s.grab === null) {
    if (steer !== 0) s.spinRate = approach(s.spinRate, steer * PHYS.spinRate, PHYS.spinResponse, dt);
    else s.spinRate = approach(s.spinRate, 0, PHYS.spinDecay, dt);
  }
  s.heading += s.spinRate * dt;
  s.spin += s.spinRate * dt;
  s.charge = 0;
  s.edge = moveTowards(s.edge, 0, p.edgeRelease, dt);
  s.carveG = approach(s.carveG, 0, 10, dt);
  s.skid = approach(s.skid, 0, 10, dt);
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
  const grab = s.bestGrabTime >= PHYS.minGrabTime ? s.bestGrab : null;
  const grabTime = grab ? s.bestGrabTime : 0;
  const stillGrabbing = s.grab !== null;
  s.grab = null;
  s.grabTime = 0;
  s.landImpact = impact;
  s.sinceLand = 0;

  if (impact > PHYS.maxImpact || offset > PHYS.cleanLandingDeg + 20) {
    s.mode = 'crashed';
    s.crashTime = 0;
    s.edge = 0;
    s.spinRate = 0;
    s.vel.x = tx * 0.5;
    s.vel.y = ty * 0.5;
    s.vel.z = tz * 0.5;
    events.push({ type: 'crash', reason: impact > PHYS.maxImpact ? 'impact' : 'misaligned', airTime, spinDeg });
    return;
  }

  // Still holding the grab at touchdown makes for a sketchier landing.
  const clean = offset <= PHYS.cleanLandingDeg * (stillGrabbing ? 0.5 : 1);
  // Absorb the impact; a sketchy landing scrubs more speed.
  const keep = clean ? 0.97 - impact * 0.008 : 0.7;
  s.vel.x = tx * keep;
  s.vel.y = ty * keep;
  s.vel.z = tz * keep;
  const f = boardForward(s.heading, n);
  const stanceNow = dot(s.vel, f) >= 0 ? 1 : -1;
  s.stance = stanceNow;
  s.mode = 'ground';
  s.spinRate = 0;
  events.push({
    type: 'land',
    clean,
    spinDeg,
    airTime,
    switched: stanceNow !== s.takeoffStance,
    offsetDeg: offset,
    grab,
    grabTime,
    impact,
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
  s.edge = 0;
  s.spinRate = 0;
  s.grab = null;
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
  s.carveG = approach(s.carveG, 0, 6, dt);
  s.skid = approach(s.skid, 0, 6, dt);
  s.charge = 0;
  s.windup = 0;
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
    s.stance = 1;
    events.push({ type: 'recovered' });
  }
}
