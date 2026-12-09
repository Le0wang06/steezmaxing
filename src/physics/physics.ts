// steezmaxing rider physics: a snowboard and ski model on a heightfield,
// grounded in measured snow and body mechanics and tuned for play. Pure
// TypeScript, no rendering, no allocation in a step, deterministic for a given
// input sequence and time step, so it runs the same in the browser, in tests and
// in scripts. docs/PHYSICS.md has every rule, the number we use, its source and
// the test that checks it.
//
// Conventions: x east, z south, y up (metres). Heading is the board's nose
// direction in radians measured from +x towards +z, so the nose points along
// (cos heading, 0, sin heading). Steering +1 (D / right arrow) turns the rider
// to their right as seen by the chase camera. The rider rides regular (left
// foot towards the nose) and faces the toe edge, which is on the nose's right.
//
// Carving: an edged board bends into an arc of radius R = sidecut radius x
// cos(edge) (Jentschura & Fahrbach 2004), the tightest arc it can carve. The
// rider balances the sideways push by leaning, a = g cos(slope) tan(edge), so at
// speed the arc they can hold is the wider v^2 / a. The board carves the wider of
// the two. The snow can only push sideways so hard (the grip limit, set by the
// snow type); past it the board skids, the turn widens and speed scrubs.
//
// Skis use the same model with their own numbers (PHYS_BY_DISCIPLINE): both
// skis edge together and carve on a 15 m sidecut, hold more grip, tuck lower,
// and the brake is a snowplough at low speed and a hockey stop at speed. For
// skis the heading is where the ski tips point and the skier faces; the edge is
// + when the skis tip onto their right edges (a right turn), like the board's toe edge.
//
// How arcade or realistic the riding is (ollie height, landing tolerance, grip,
// edge response, a speed governor) is one number, the realism, turned into a
// Tuning by tuningFor(). GameSim holds one; the default is DEFAULT_REALISM.

import type { Vec3Like } from '../terrain/heightmap.ts';
import type { Discipline } from '../core/discipline.ts';
import type { SurfaceType } from '../core/interfaces.ts';

export interface Ground {
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number, out: Vec3Like): Vec3Like;
  /** True while (x, z) is inside the ridable area. */
  inBounds(x: number, z: number): boolean;
  /**
   * What the snow is like at (x, z), as TerrainProvider.getSurfaceType reports it.
   * Optional: a ground without it is 'packed' everywhere. Must not allocate.
   */
  getSurfaceType?(x: number, z: number): SurfaceType;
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
  /**
   * Flip input, -1..1: +1 = front flip (the head goes forward over the chest side: towards the toe edge on a board,
   * the ski tips on skis), -1 = back flip. It drives the body's somersault (`flip`) in the air;
   * on the ground while charging an ollie it winds one up. Optional so older input sources keep working.
   * Phase 2 contract (docs/INTERFACES.md, "Tricks"): physics (04) gives it meaning.
   */
  pitch?: number;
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
      /** Speed into the slope at touchdown, m/s. The equivalent fall height is impact^2 / 2g. */
      impact: number;
      /**
       * The impact was more than the legs absorb cleanly (Tuning.softImpact): speed lost, a wobble.
       * The physics always sets it; optional so events built elsewhere (tests, replays) stay valid.
       */
      hard?: boolean;
      /**
       * Phase 2 tricks contract. Signed flip (the body's somersault, + = front) rounded to the nearest 180 degrees,
       * signed roll (the cartwheel: on a board + = tamedog, - = wildcat; on skis + = to the right) the same way,
       * how many times the rider went upside down, and whether a spin and a flip ran together (a cork, rodeo or
       * misty). Optional so events built elsewhere stay valid; physics (04) sets them.
       */
      flipDeg?: number;
      rollDeg?: number;
      inversions?: number;
      offAxis?: boolean;
      /** Signed spin, degrees rounded to 180: + = frontside for the rider's stance at take-off. */
      spinSignedDeg?: number;
      /** The rider's stance at take-off: +1 natural (riding forwards), -1 switch. */
      takeoffStance?: number;
    }
  | {
      type: 'crash';
      /** 'under-rotated': a flip that came down short of upright (or head first on the way round). */
      reason: 'misaligned' | 'under-rotated' | 'impact' | 'tree';
      airTime: number;
      spinDeg: number;
      flipDeg?: number;
    }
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
  /** 0..1 smoothed tuck and brake (the board's heelside hockey stop, or the skis' hockey stop), for the animation. */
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
  /** 0..1, how far the rider is crouched (tuck, ollie charge, a landing soaked up). */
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
  /**
   * Phase 2 tricks contract (docs/INTERFACES.md, "Tricks"). All zero / identity on the ground.
   * Both rotations are about the rider's body axes, whatever the stance (riding switch flips about the same axes).
   * `flip`: the somersault accumulated this air, radians, about the body's shoulder-to-shoulder axis: on a board the
   *   board's length (nose-tail) axis, on skis the skis' width axis. + = front flip: the head goes forward over the
   *   chest side, towards the toe edge on a board, towards the ski tips on skis. `pitch` drives it.
   * `roll`: the cartwheel accumulated this air, radians, about the body's chest-to-back axis: on a board the board's
   *   width axis (+ = the nose goes down, a tamedog; - = a wildcat), on skis their length axis (a side flip,
   *   + = towards the rider's right).
   * `airTilt`: the whole rider's rotation about its centre of mass in the heading frame, applied after the heading:
   *   drawn rotation = yaw(heading) * airTilt. It is composed from the flip and then the roll for the discipline
   *   (setAirTilt), and so carries corks, rodeos and misties; the yaw spin stays in `heading` and `spin` as before.
   * `tight`: 0..1, how compact the body is in the air (tucked or grabbing). Tighter spins and flips faster,
   *   because the angular momentum set at take-off is kept.
   */
  flip: number;
  flipRate: number;
  roll: number;
  rollRate: number;
  airTilt: { x: number; y: number; z: number; w: number };
  tight: number;
  /**
   * 0..1 how far the arms are pulled in to the body (a grab), which is what slows or speeds a spin: a tuck or a
   * flip's pull folds the hips and knees, which changes the somersault and cartwheel inertia but hardly the twist.
   */
  armsIn: number;
  /** -1..1 flip wind-up built while charging (pitch held); thrown as flip at take-off. + = front flip. */
  flipWindup: number;
  /** Times the rider's head went below the board this air (the land event's `inversions`). 0 on the ground. */
  inversions: number;
  /** Seconds this air that a spin and a flip (or roll) both turned at PHYS.offAxisRate or more at once. 0 on the ground. */
  offAxisTime: number;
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
  /** The snow under the rider (the last ground contact): what grips and slows them. */
  surface: SurfaceType;
}

export const PHYS = {
  /**
   * Height of the centre of mass above the feet (m): the pivot the air tilt turns the drawn rider about
   * (phase 2 tricks contract, docs/INTERFACES.md). Winter's segment tables put a standing adult's centre of
   * mass at 0.553 of the height (0.97 m at 1.75 m); bent knees in a riding stance take about 0.15 of that off,
   * and the boot sole and board add a few centimetres back: 0.85 m.
   */
  comHeight: 0.85,
  /** Head above the pivot (m), open and pulled in: the point that plants first when the rider comes down upside down. */
  headAbovePivot: 0.8,
  headAbovePivotTight: 0.45,
  /**
   * Fastest flip, fully pulled in (rad/s, 435 degrees per second: a tight back flip in 0.83 s). The angular
   * momentum is capped at flipRate / flipInertiaRatio open; pulling in turns it into this rate.
   */
  flipRate: 7.6,
  /** Share of the momentum cap a full flip wind-up throws at a full pop (a tap throws 0.7 of it). */
  flipWindupShare: 1,
  /** In-air flip torque: momentum (rad/s at open inertia) added per second of full pitch, times Tuning.airControl. */
  flipAirAccel: 4,
  /** How fast the body pulls in or opens up in the air (1/s). */
  tightRate: 8,
  /** Twist-axis inertia, open over pulled in: grabbing brings the arms in. The board is a fixed share of it. */
  spinInertiaRatio: 1.5,
  /** The landing assist works over the last this many seconds before touchdown. */
  landAssistS: 0.3,
  /** Of the lip's rotation about the body's cartwheel axis, the share thrown as roll (the legs soak up the rest). */
  lipCartwheelShare: 0.25,
  /** For this long after take-off, touchdown is judged at the feet, not the rotated board (s). */
  boardContactAfterS: 0.1,
  /**
   * In that time, how far the feet may sink into a ramp still rising under them (m), and how fast into it (m/s),
   * and still ride it rather than land.
   */
  hopSkimM: 0.03,
  hopSkimSpeed: 1,
  /**
   * A spin and a flip ran together (the land event's offAxis) when both turned at least this fast (rad/s, about
   * 115 degrees per second) at once for offAxisS seconds, and each came to at least a half turn.
   */
  offAxisRate: 2,
  offAxisS: 0.15,
  gravity: 9.81,
  /** Rider and gear (kg): what air drag pushes against. */
  mass: 80,
  /**
   * Snow friction is lowest at about this speed (m/s) and rises by frictionPerMps per m/s
   * above it (Wolfsperger et al. 2021: minimum at 3.3 to 7.9 m/s, then +0.001 to 0.002 per m/s on winter snow).
   */
  frictionMinSpeed: 7,
  frictionPerMps: 0.001,
  /** Board friction against the snow's ski friction (0.060 vs 0.054 on the same snow, Wolfsperger et al. 2021). */
  frictionScale: 1.11,
  /** Drag area CdA (m^2) standing and in a tuck. */
  cdaUpright: 0.62,
  cdaTuck: 0.38,

  /** Sidecut radius of the board (m). Tightest carve = sidecutRadius x cos(edge). */
  sidecutRadius: 7.6,
  /** Largest edge angle the rider can put the board on (rad, 65 degrees). */
  maxEdge: 1.13,
  /** Edge angle below which the board runs on its base and does not carve (rad, 5 degrees). */
  edgeEngage: 0.087,
  /** Rate the edge angle builds while steering, and relaxes when released (rad/s), at Tuning.edgeResponse 1. */
  edgeRate: 4.2,
  edgeRelease: 6.5,
  /**
   * Somersault-axis inertia, open over pulled in (a grab or a tuck), the board and boots included. A diver goes from
   * about 15 kg m^2 laid out to about 4 tucked (Hay, via Hamill 1986); a rider strapped to a board cannot fold as far
   * and carries the board's own inertia both ways (our estimate: about 20 open, 8.5 pulled in).
   */
  flipInertiaRatio: 2.35,
  /** Lateral grip limit of an edged board on packed snow, in g (scaled by the slope's normal load and the snow). */
  gripG: 2.4,
  /** Share of the grip available with the board flat on its base. */
  flatGrip: 0.55,
  /** Rate the edge removes sideways velocity while it holds (1/s): high, so a clean carve barely slips. */
  edgeGrip: 30,
  /** Share of the kinetic energy kept when sideways speed is redirected: carving vs skidding. */
  carveEfficiency: 0.99,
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

  /** Hockey stop: board yaw from the travel line (rad), edge (rad) and pivot rate (1/s). */
  brakeYaw: 1.25,
  /** Brake with a steer the same way: a skid turn, the gear less far across the travel line (rad). */
  skidTurnYaw: 0.6,
  brakeEdge: 0.45,
  brakePivot: 7,
  /** Hardest the scraping edge of a hockey stop pushes, in g on packed snow, on any slope (up to the edge's hold). */
  brakeG: 0.9,

  /** Seconds of holding the ollie for a full charge. */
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
  crashDuration: 1.8,
  /** Air time below this is a bump, not a jump (no tricks, no callouts). */
  minTrickAir: 0.35,
  /** Take-off: the legs soak up a dip whose flight would rise less than this above the snow (m), or land sooner than minAir (s). */
  absorbM: 0.12,
  minAir: 0.25,
  /** Take-off: the ground's curvature is read over at least this much of the travel line ahead (m). */
  takeoffLookM: 0.5,
  /** Landing: tangential speed lost per m/s of impact (the snow scraped while the legs absorb it). */
  landFriction: 0.1,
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
  | 'frictionScale'
  | 'cdaUpright'
  | 'cdaTuck'
  | 'brakeYaw'
  | 'skidTurnYaw'
  | 'brakeEdge'
  | 'brakePivot'
  | 'brakeG'
  | 'flipInertiaRatio'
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
 * grip before they skid, a lower top edge angle, a much lower tuck (a skier
 * folds forward, a snowboarder stands sideways), a little less snow friction,
 * and a snowplough for slow speeds.
 */
export const SKI_PHYS: Phys = {
  ...BOARD_PHYS,
  discipline: 'ski',
  frictionScale: 1,
  cdaUpright: 0.65,
  cdaTuck: 0.24,
  sidecutRadius: 15,
  maxEdge: 1.05,
  edgeRate: 4.6,
  edgeRelease: 7,
  // Longer and heavier than the board, further from the centre of mass when laid out (our estimate: 23 against 10).
  flipInertiaRatio: 2.25,
  gripG: 2.9,
  flatGrip: 0.5,
  edgeGrip: 34,
  skidPivot: 0.5,
  maxSkidSlip: 0.26,
  pivotRate: 2.2,
  brakeYaw: 1.3,
  skidTurnYaw: 0.6,
  brakeEdge: 0.55,
  brakePivot: 7.5,
  brakeG: 1,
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

/** How each kind of snow grips and slows: ski friction coefficient (the board's is frictionScale x this) and a grip multiplier. */
export interface SurfacePhys {
  /** Coefficient of sliding friction at its lowest (skis). */
  readonly friction: number;
  /** Multiplies the gear's edge grip and the brake's. */
  readonly grip: number;
}

/**
 * The snow table. Friction from Wolfsperger et al. 2021 (skiers' averages: mid-temperature winter
 * snow 0.042 to 0.045, cold winter snow 0.052 to 0.059, during a snowfall 0.079, dry spring snow
 * from 0.028). Grip is relative to packed snow; Mossner et al. 2013 measured the shear strength that
 * decides carve against skid from 0.04 N/mm^2 in fresh snow to 0.30 on a hard glacier slope.
 */
export const SURFACE_PHYS: Readonly<Record<SurfaceType, SurfacePhys>> = {
  groomed: { friction: 0.045, grip: 1.1 },
  packed: { friction: 0.052, grip: 1 },
  powder: { friction: 0.085, grip: 0.8 },
  ice: { friction: 0.03, grip: 0.45 },
  rock: { friction: 0.35, grip: 0.35 },
};

/** How realistic the riding is: 0 = arcade, 1 = realistic. The game's default. */
export const DEFAULT_REALISM = 0.5;

/** The parts of the riding that the realism setting moves. Precomputed: the step reads it, never builds it. */
export interface Tuning {
  /** 0 = arcade .. 1 = realistic. */
  readonly realism: number;
  /** Ollie pop speeds (m/s): a tap, and the extra a full charge adds. */
  readonly ollieBase: number;
  readonly ollieCharge: number;
  /** Speed into the slope (m/s) the legs absorb cleanly, and the most a rider lands without going down. */
  readonly softImpact: number;
  readonly crashImpact: number;
  /** Board within this angle of the travel line lands clean (degrees); 20 more is a wipeout. */
  readonly cleanLandingDeg: number;
  /** Multiplies the snow's edge grip and the brake. */
  readonly gripScale: number;
  /** Multiplies how fast the edge comes on and off. */
  readonly edgeResponse: number;
  /** Speed governor: above capSpeed (m/s) an extra capDrag (1/s) per m/s over it. capDrag 0 = none (realistic). */
  readonly capSpeed: number;
  readonly capDrag: number;
  /** In-air authority of steer and pitch: multiplies the spin's build and decay and the flip torque (1 = the default). */
  readonly airControl: number;
  /**
   * Body up within this angle (degrees) of an attitude the legs can set the board down from lands clean; past
   * uprightCrashDeg it is a crash. The legs set the board on the slope from any attitude between upright to gravity
   * and square to the slope, so the angle is measured to that arc.
   */
  readonly uprightCleanDeg: number;
  readonly uprightCrashDeg: number;
  /** Most the landing assist eases the flip and roll in the last PHYS.landAssistS before touchdown (degrees). */
  readonly landAssistDeg: number;
  /** How far holding a flip input in the air pulls the body in on its own (0..1 of a full tuck). */
  readonly autoTuck: number;
  /** Share of the snow's rotation under the board at take-off (the lip curling up or rolling away) the rider carries into the air. */
  readonly lipShare: number;
}

/** The two ends of the realism setting. Heights in metres, impacts in m/s into the slope. */
export const REALISM_ENDS = {
  arcade: {
    ollieTapM: 0.55,
    ollieFullM: 1.4,
    softImpact: 8.5,
    crashImpact: 15,
    cleanLandingDeg: 36,
    gripScale: 1.15,
    edgeResponse: 1.15,
    airControl: 1.5,
    uprightCleanDeg: 40,
    landAssistDeg: 25,
    autoTuck: 0.7,
    lipShare: 0.1,
  },
  /**
   * Realistic: an ollie of 0.2 to 0.45 m (skaters' countermovement jump 44 cm, da Silva et al. 2007);
   * the legs absorb up to an equivalent fall height of 1.5 m (5.4 m/s, Minetti via Petrone et al. 2017),
   * and 3.7 m (8.5 m/s) is inside the 3 to 10 m where Petrone et al. place severe injuries.
   */
  realistic: {
    ollieTapM: 0.2,
    ollieFullM: 0.45,
    softImpact: 5.4,
    crashImpact: 8.5,
    cleanLandingDeg: 22,
    gripScale: 0.85,
    edgeResponse: 0.85,
    airControl: 0.5,
    uprightCleanDeg: 20,
    landAssistDeg: 4,
    autoTuck: 0,
    lipShare: 0.3,
  },
  /** An upright landing this many degrees past the clean tolerance is a crash (as the yaw's cleanLandingDeg + 20). */
  uprightCrashMarginDeg: 20,
  /**
   * The speed governor: above capSpeed an extra drag of capDrag (1/s) per m/s over it. Arcade holds
   * 110 km/h firmly (capDrag 9); the default lets speed run to about 130 km/h and leans on it gently
   * (capDrag 2.25); realistic has none, so a tuck on a 30 degree slope runs on to about 150 km/h.
   */
  capSpeedArcade: 30.6,
  capSpeedRealistic: 41.6,
  capDragArcade: 9,
} as const;

/** The tuning for a realism from 0 (arcade) to 1 (realistic); anything else is clamped, NaN is the default. */
export function tuningFor(realism: number): Tuning {
  const r = Number.isFinite(realism) ? Math.max(0, Math.min(1, realism)) : DEFAULT_REALISM;
  const a = REALISM_ENDS.arcade;
  const b = REALISM_ENDS.realistic;
  const mix = (from: number, to: number): number => from + (to - from) * r;
  const g = PHYS.gravity;
  const ollieBase = Math.sqrt(2 * g * mix(a.ollieTapM, b.ollieTapM));
  return {
    realism: r,
    ollieBase,
    ollieCharge: Math.sqrt(2 * g * mix(a.ollieFullM, b.ollieFullM)) - ollieBase,
    softImpact: mix(a.softImpact, b.softImpact),
    crashImpact: mix(a.crashImpact, b.crashImpact),
    cleanLandingDeg: mix(a.cleanLandingDeg, b.cleanLandingDeg),
    gripScale: mix(a.gripScale, b.gripScale),
    edgeResponse: mix(a.edgeResponse, b.edgeResponse),
    capSpeed: mix(REALISM_ENDS.capSpeedArcade, REALISM_ENDS.capSpeedRealistic),
    capDrag: REALISM_ENDS.capDragArcade * (1 - r) * (1 - r),
    airControl: mix(a.airControl, b.airControl),
    uprightCleanDeg: mix(a.uprightCleanDeg, b.uprightCleanDeg),
    uprightCrashDeg: mix(a.uprightCleanDeg, b.uprightCleanDeg) + REALISM_ENDS.uprightCrashMarginDeg,
    landAssistDeg: mix(a.landAssistDeg, b.landAssistDeg),
    autoTuck: mix(a.autoTuck, b.autoTuck),
    lipShare: mix(a.lipShare, b.lipShare),
  };
}

export const DEFAULT_TUNING: Tuning = tuningFor(DEFAULT_REALISM);

/**
 * Air density (kg/m^3) at an altitude (m), from the NASA Glenn standard troposphere:
 * T = 15.04 - 0.00649 h (C), p = 101.29 [(T + 273.1) / 288.08]^5.256 (kPa), rho = p / (0.2869 (T + 273.1)).
 * About 1.22 at sea level, 1.0 at 2,000 m, 0.66 at 6,000 m. Clamped to the troposphere (0 to 11,000 m).
 */
export function airDensity(altitudeM: number): number {
  const h = Math.max(0, Math.min(11000, Number.isFinite(altitudeM) ? altitudeM : 0));
  const t = 15.04 - 0.00649 * h + 273.1;
  const p = 101.29 * Math.pow(t / 288.08, 5.256);
  return p / (0.2869 * t);
}

/** Snow friction coefficient for the gear on a surface at a speed. */
export function snowFriction(surface: SurfaceType, speed: number, p: Phys = BOARD_PHYS): number {
  return SURFACE_PHYS[surface].friction * p.frictionScale + PHYS.frictionPerMps * Math.max(0, speed - PHYS.frictionMinSpeed);
}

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
    flip: 0,
    flipRate: 0,
    roll: 0,
    rollRate: 0,
    airTilt: { x: 0, y: 0, z: 0, w: 1 },
    tight: 0,
    armsIn: 0,
    flipWindup: 0,
    inversions: 0,
    offAxisTime: 0,
    grab: null,
    grabTime: 0,
    bestGrab: null,
    bestGrabTime: 0,
    landImpact: 0,
    sinceLand: 10,
    crashTime: 0,
    normal: { x: 0, y: 1, z: 0 },
    time: 0,
    surface: 'packed',
  };
}

export function speedOf(s: RiderState): number {
  return Math.hypot(s.vel.x, s.vel.y, s.vel.z);
}

/** Tightest carve radius (m) of the gear on its edge, set by the sidecut: R = sidecut x cos(edge). Infinite below the engage angle. */
export function carveRadius(edge: number, p: Phys = BOARD_PHYS): number {
  const a = Math.abs(edge);
  return a < p.edgeEngage ? Number.POSITIVE_INFINITY : p.sidecutRadius * Math.cos(a);
}

/**
 * Radius (m) the gear carves at a speed: the sidecut's arc, or the wider arc the rider's lean can
 * balance, v^2 / (g ny tan(edge)), whichever is wider. ny is the slope normal's vertical component.
 */
export function carveRadiusAt(edge: number, speed: number, ny = 1, p: Phys = BOARD_PHYS): number {
  const a = Math.abs(edge);
  if (a < p.edgeEngage) return Number.POSITIVE_INFINITY;
  const balance = (speed * speed) / (p.gravity * Math.max(0.05, ny) * Math.tan(Math.min(a, 1.45)));
  return Math.max(p.sidecutRadius * Math.cos(a), balance);
}

/** Lateral grip limit in m/s^2 for an edge angle on a slope whose normal has vertical component ny, on snow gripping `surfaceGrip` times packed. */
export function gripLimit(edge: number, ny: number, p: Phys = BOARD_PHYS, surfaceGrip = 1): number {
  const hold = p.flatGrip + (1 - p.flatGrip) * smoothstep(0, 0.25, Math.abs(edge));
  return p.gripG * p.gravity * ny * hold * surfaceGrip;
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

/** Signed rotation in degrees rounded to the nearest 180 (+ stays +). */
export function signedHalfTurnsDeg(rad: number): number {
  return Math.round(rad / Math.PI) * 180 + 0;
}

/**
 * How much faster a rotation runs pulled in to `tight` (0..1) than open, with the angular momentum kept:
 * I_open / I(tight), where I falls linearly from I_open to I_open / ratio.
 */
export function inertiaGain(tight: number, ratio: number): number {
  const t = Math.max(0, Math.min(1, tight));
  return 1 / (1 - t * (1 - 1 / ratio));
}

/**
 * Sets the air tilt from the body's somersault (flip) and cartwheel (roll), the flip applied after the roll. In the
 * heading frame x is the nose (or the ski tips), y up, z the toe side (the rider's chest on a board, their right on
 * skis). A rotation +a about +x takes the head towards +z; +a about +z lifts the nose.
 * - Board: the rider stands sideways, chest to the toe edge. Flip = +flip about x (a front flip takes the head over
 *   the toe edge); roll = -roll about z (+ drops the nose). airTilt = Rx(flip) * Rz(-roll).
 * - Skis: the rider faces the tips. Flip = -flip about z (a front flip takes the head over the tips); roll = +roll
 *   about x (+ to the right). airTilt = Rz(-flip) * Rx(roll).
 */
export function setAirTilt(s: RiderState): void {
  const q = s.airTilt;
  if (s.discipline === 'snowboard') {
    const s1 = Math.sin(s.flip / 2);
    const c1 = Math.cos(s.flip / 2);
    const s2 = Math.sin(-s.roll / 2);
    const c2 = Math.cos(-s.roll / 2);
    // (+ 0 turns a -0 into 0, so an untilted rider reads exactly identity.)
    q.x = s1 * c2 + 0;
    q.y = -s1 * s2 + 0;
    q.z = c1 * s2 + 0;
    q.w = c1 * c2;
    return;
  }
  const sz = Math.sin(-s.flip / 2);
  const cz = Math.cos(-s.flip / 2);
  const sx = Math.sin(s.roll / 2);
  const cx = Math.cos(s.roll / 2);
  q.x = cz * sx + 0;
  q.y = sz * sx + 0;
  q.z = cx * sz + 0;
  q.w = cz * cx;
}

/** The rider's up (feet to head) in world axes from the heading and the air tilt, written into out. */
export function bodyUp(s: RiderState, out: Vec3Like): Vec3Like {
  const q = s.airTilt;
  // The air tilt applied to (0, 1, 0), then the yaw: local x is the nose (cos h, sin h), local z the toe (-sin h, cos h).
  const lx = 2 * (q.x * q.y - q.w * q.z);
  const ly = 1 - 2 * (q.x * q.x + q.z * q.z);
  const lz = 2 * (q.y * q.z + q.w * q.x);
  const c = Math.cos(s.heading);
  const sn = Math.sin(s.heading);
  out.x = lx * c - lz * sn;
  out.y = ly;
  out.z = lx * sn + lz * c;
  return out;
}

/** The board's nose in world axes from the heading and the air tilt, written into out. */
function boardNose(s: RiderState, out: Vec3Like): Vec3Like {
  const q = s.airTilt;
  const lx = 1 - 2 * (q.y * q.y + q.z * q.z);
  const ly = 2 * (q.x * q.y + q.w * q.z);
  const lz = 2 * (q.x * q.z - q.w * q.y);
  const c = Math.cos(s.heading);
  const sn = Math.sin(s.heading);
  out.x = lx * c - lz * sn;
  out.y = ly;
  out.z = lx * sn + lz * c;
  return out;
}

function angleBetween(a: Vec3Like, b: Vec3Like): number {
  return Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
}

const WORLD_UP: Vec3Like = { x: 0, y: 1, z: 0 };
const scratchC: Vec3Like = { x: 0, y: 0, z: 0 };
const scratchP: Vec3Like = { x: 0, y: 0, z: 0 };

/**
 * How far (degrees) the body's up `up` is from an attitude the legs can set the board down from: anywhere on the
 * arc from upright to gravity (world up) to square to the slope (its normal n). 0 on the arc.
 */
export function uprightErrorDeg(up: Vec3Like, n: Vec3Like): number {
  const span = angleBetween(WORLD_UP, n);
  if (span < 1e-4) return (angleBetween(up, WORLD_UP) * 180) / Math.PI;
  // The great circle through world up and n has the pole c = up x n.
  const cx = WORLD_UP.y * n.z - WORLD_UP.z * n.y;
  const cy = WORLD_UP.z * n.x - WORLD_UP.x * n.z;
  const cz = WORLD_UP.x * n.y - WORLD_UP.y * n.x;
  const cl = Math.hypot(cx, cy, cz);
  scratchC.x = cx / cl;
  scratchC.y = cy / cl;
  scratchC.z = cz / cl;
  const d = dot(up, scratchC);
  scratchP.x = up.x - scratchC.x * d;
  scratchP.y = up.y - scratchC.y * d;
  scratchP.z = up.z - scratchC.z * d;
  const pl = Math.hypot(scratchP.x, scratchP.y, scratchP.z);
  const toEnds = Math.min(angleBetween(up, WORLD_UP), angleBetween(up, n));
  if (pl < 1e-6) return (toEnds * 180) / Math.PI;
  scratchP.x /= pl;
  scratchP.y /= pl;
  scratchP.z /= pl;
  // The foot of the perpendicular lies on the arc when it is within the arc's span of both ends.
  const onArc = angleBetween(scratchP, WORLD_UP) <= span + 1e-6 && angleBetween(scratchP, n) <= span + 1e-6;
  const rad = onArc ? Math.asin(Math.min(1, Math.abs(d))) : toEnds;
  return (rad * 180) / Math.PI;
}

/**
 * Seconds until a ballistic point at height y over (x, z) with velocity v meets the ground (drag ignored): the
 * fall to the ground below, refined twice against the ground where the flight would be by then. Capped at 5 s.
 */
function fallTime(ground: Ground, x: number, y: number, z: number, vx: number, vy: number, vz: number, g: number): number {
  let t = 0;
  for (let k = 0; k < 3; k++) {
    const h = y - ground.heightAt(x + vx * t, z + vz * t);
    if (h <= 0) return 0;
    t = Math.min(5, (vy + Math.sqrt(vy * vy + 2 * g * h)) / g);
  }
  return t;
}

const scratchN: Vec3Like = { x: 0, y: 1, z: 0 };
const scratchUp: Vec3Like = { x: 0, y: 1, z: 0 };
const scratchNose: Vec3Like = { x: 1, y: 0, z: 0 };
const scratchBehind: Vec3Like = { x: 0, y: 1, z: 0 };
const scratchAhead: Vec3Like = { x: 0, y: 1, z: 0 };
const scratchF: Vec3Like = { x: 1, y: 0, z: 0 };
const scratchFall: Vec3Like = { x: 0, y: 1, z: 0 };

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

/** Board nose direction projected into the plane with normal n, normalised, written into out. */
function boardForward(heading: number, n: Vec3Like, out: Vec3Like): Vec3Like {
  const fx = Math.cos(heading);
  const fz = Math.sin(heading);
  const d = fx * n.x + fz * n.z;
  const x = fx - n.x * d;
  const y = -n.y * d;
  const z = fz - n.z * d;
  const len = Math.hypot(x, y, z) || 1;
  out.x = x / len;
  out.y = y / len;
  out.z = z / len;
  return out;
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

function surfaceAt(ground: Ground, x: number, z: number): SurfaceType {
  return ground.getSurfaceType ? ground.getSurfaceType(x, z) : 'packed';
}

/**
 * Whether a ballistic path from (x, y, z) with velocity v makes a real air over the drawn ground
 * (drag ignored, sampled every 1/60 s for up to a second): it rises more than `rise` above the snow
 * and stays off it for at least `minAir` seconds. A path that comes back within 3 cm of the snow sooner
 * (a dip, or the ground rising to meet it) is not one: the legs soak it up.
 */
function makesAir(ground: Ground, x: number, y: number, z: number, vx: number, vy: number, vz: number, g: number, rise: number, minAir: number): boolean {
  let best = 0;
  for (let k = 1; k <= 60; k++) {
    const t = k / 60;
    const d = y + vy * t - 0.5 * g * t * t - ground.heightAt(x + vx * t, z + vz * t);
    if (d > best) best = d;
    if (best > rise && t >= minAir) return true;
    if (d < -0.03) return false;
  }
  return best > rise;
}

/**
 * Advances the rider by dt seconds. Events that happened during the step are
 * pushed onto `events`. `tuning` is the realism setting's numbers (tuningFor);
 * the same input, ground, dt and tuning always give the same result.
 */
export function stepRider(s: RiderState, input: RiderInput, ground: Ground, dt: number, events: RiderEvent[], tuning: Tuning = DEFAULT_TUNING): void {
  s.time += dt;
  const p = PHYS_BY_DISCIPLINE[s.discipline];
  const steer = Number.isFinite(input.steer) ? Math.max(-1, Math.min(1, input.steer)) : 0;
  s.poleTouch = false;
  s.poleTime += dt;
  // Brake: a board hockey-stops on its heel edge, or skids into a turn when steered;
  // skis plough when slow and hockey-stop when fast. The side is chosen when the
  // brake goes down and kept while it is held, until the steer is pushed firmly the
  // other way: then the gear pivots through to skid that way instead.
  const braking = input.brake && s.mode === 'ground';
  if (!braking) s.brakeSide = 0;
  else if (s.brakeSide === 0 && s.plough < 0.01) s.brakeSide = brakeSideFor(s, steer, ground, p);
  else if (s.brakeSide !== 0 && steer * s.brakeSide < -0.5) s.brakeSide = Math.sign(steer);
  const ploughing = braking && s.brakeSide === 0 ? 1 : 0;
  // The board's hockey-stop pose is heelside only: a toeside skid shows as a skidding carve instead.
  const brakePose = braking && !ploughing && (p.discipline === 'ski' || s.brakeSide === -s.stance) ? 1 : 0;
  s.tuck = approach(s.tuck, input.tuck ? 1 : 0, 8, dt);
  s.brake = approach(s.brake, brakePose, 8, dt);
  s.plough = approach(s.plough, ploughing, 8, dt);
  if (s.mode === 'crashed') stepCrashed(s, ground, dt, events);
  else if (s.mode === 'air') stepAir(s, steer, input, ground, dt, events, p, tuning);
  else stepGround(s, steer, input, ground, dt, events, p, tuning);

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

/**
 * Which way a brake swings the gear across the travel line. With a steer held it
 * swings that way (a skid turn). Otherwise a board stops on its heel edge
 * (-stance: swinging left when riding forwards); skis below ploughMaxSpeed
 * plough (0), and faster swing uphill, so the stop also turns out of the fall line.
 */
function brakeSideFor(s: RiderState, steer: number, ground: Ground, p: Phys): number {
  const slow = p.ploughMaxSpeed > 0 && Math.hypot(s.vel.x, s.vel.z) < p.ploughMaxSpeed;
  if (slow) return 0;
  if (Math.abs(steer) > 0.2) return Math.sign(steer);
  if (p.ploughMaxSpeed <= 0) return -s.stance || -1;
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
  t: Tuning,
): void {
  const G = p.gravity;
  const n = ground.normalAt(s.pos.x, s.pos.z, scratchN);
  s.normal.x = n.x;
  s.normal.y = n.y;
  s.normal.z = n.z;
  s.sinceLand += dt;
  s.grab = null;
  s.surface = surfaceAt(ground, s.pos.x, s.pos.z);
  const snow = SURFACE_PHYS[s.surface];
  const grip = snow.grip * t.gripScale;

  // Keep velocity in the tangent plane.
  const vn = dot(s.vel, n);
  let vx = s.vel.x - n.x * vn;
  let vy = s.vel.y - n.y * vn;
  let vz = s.vel.z - n.z * vn;
  let speed = Math.hypot(vx, vy, vz);

  let f = boardForward(s.heading, n, scratchF);
  let vf = vx * f.x + vy * f.y + vz * f.z;
  if (Math.abs(vf) > 0.5) s.stance = vf >= 0 ? 1 : -1;
  // A hockey stop or skid turn (board or skis); a snowplough is handled on its own below.
  const ploughing = input.brake && s.brakeSide === 0;
  const braking = input.brake && !ploughing;
  // The swing: right across the travel line for a hockey stop, less far (a skid turn) with a steer held the same way.
  const swingYaw = steer * s.brakeSide > 0.2 ? p.skidTurnYaw : p.brakeYaw;
  // The edge that trails the slide digs in: toe (+) when a forwards board swings right, heel when it swings left.
  const brakeEdge = s.brakeSide * s.stance * p.brakeEdge;

  // Edge angle: builds while steering towards the edge that turns the rider the
  // way they steer (toe edge for right when riding forwards), relaxes when released.
  // A tuck holds a lower edge; while charging an ollie, steering winds up a spin instead.
  // A snowplough holds the skis' inside edges against each other: no carve.
  const edgeScale = (input.tuck ? 0.6 : 1) * (input.jump ? 0.25 : 1);
  const edgeTarget = braking ? brakeEdge : ploughing ? 0 : steer * s.stance * p.maxEdge * edgeScale;
  const building = Math.abs(edgeTarget) > Math.abs(s.edge) && Math.sign(edgeTarget) !== -Math.sign(s.edge);
  s.edge = moveTowards(s.edge, edgeTarget, (building ? p.edgeRate : p.edgeRelease) * t.edgeResponse, dt);

  // Board yaw. A carving board turns along its arc at |vf| / R: the sidecut's
  // arc at low speed, the arc the rider's lean balances at speed. Over the grip
  // limit the travel line can only bend at aGrip / v; the board turns a little
  // faster than that (a skid) until the slip angle reaches maxSkidSlip.
  const radius = carveRadiusAt(s.edge, Math.abs(vf), n.y, p);
  const kappa = Number.isFinite(radius) ? Math.sign(s.edge) / radius : 0;
  // A scraping edge pushes as hard as the rider leans against it (brakeG body weights), whatever the
  // slope, up to what the set edge holds: so a rider can check their speed on a steep face too.
  const aGrip = braking ? Math.min(p.brakeG * G, gripLimit(brakeEdge, n.y, p)) * grip : gripLimit(s.edge, n.y, p, grip);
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
    // Hockey stop or skid turn: swing across the travel line to the side picked at the press.
    const travel = Math.atan2(vz, vx) + (s.stance < 0 ? Math.PI : 0);
    const target = travel + s.brakeSide * swingYaw;
    yawRate += wrapAngle(target - s.heading) * p.brakePivot;
  } else if (slipNow > p.maxSkidSlip + 0.05 && speed > 1) {
    // Straighten the board after a hockey stop or a sketchy landing.
    const sign = Math.sign(vsNow * vf) || 1;
    yawRate += sign * p.alignRate * (slipNow - p.maxSkidSlip);
  }
  s.heading += yawRate * dt;

  f = boardForward(s.heading, n, scratchF);
  // side = f x n, towards the toe edge.
  const sx = f.y * n.z - f.z * n.y;
  const sy = f.z * n.x - f.x * n.z;
  const sz = f.x * n.y - f.y * n.x;
  vf = vx * f.x + vy * f.y + vz * f.z;
  let vs = vx * sx + vy * sy + vz * sz;

  // Edge grip removes sideways speed, at most aGrip * dt per step. A clean
  // carve redirects nearly all of it along the board; a skid keeps less, a brake none.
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

  // Friction and drag, opposite to the direction of travel. Friction grows with the
  // load on the base: a hard carve presses the board into the snow (load = sqrt(1 + (a_lat / g ny)^2)).
  speed = Math.hypot(vx, vy, vz);
  s.crouch = approach(s.crouch, input.tuck ? 1 : input.jump ? 0.8 : input.brake ? 0.35 : 0.15, 10, dt);
  const load = Math.hypot(1, s.carveG / Math.max(0.2, n.y));
  let decel = snowFriction(s.surface, speed, p) * G * n.y * load;
  decel += airDrag(s, speed, p);
  // Snowplough: the inside edges scrape across the travel line.
  if (ploughing) decel += s.plough * (p.ploughFriction * G * n.y * grip + p.ploughDrag * speed);
  decel += p.skidDrag * G * s.skid * (braking ? 0 : 1);
  if (t.capDrag > 0 && speed > t.capSpeed) decel += t.capDrag * (speed - t.capSpeed);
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

  // Ollie: charge while held (a held steer winds up a spin, a held pitch a flip), pop on release.
  // `throwShare` is how hard the wind-ups are thrown if the rider leaves the snow this step: a full pop
  // throws them whole, a tap 0.7 of them; riding off a lip while still charging throws them at the charge so far.
  const pitch = Number.isFinite(input.pitch) ? Math.max(-1, Math.min(1, input.pitch ?? 0)) : 0;
  let popped = false;
  let throwShare = 0;
  if (input.jump) {
    s.charge = Math.min(1, s.charge + dt / p.ollieChargeTime);
    s.windup = moveTowards(s.windup, steer, p.windupRate, dt);
    s.flipWindup = moveTowards(s.flipWindup, pitch, p.windupRate, dt);
    throwShare = 0.7 + 0.3 * s.charge;
  } else if (s.charge > 0) {
    const pop = t.ollieBase + t.ollieCharge * s.charge;
    vx += n.x * pop;
    vy += n.y * pop;
    vz += n.z * pop;
    throwShare = 0.7 + 0.3 * s.charge;
    s.charge = 0;
    popped = true;
  } else {
    s.windup = moveTowards(s.windup, 0, p.windupRate * 1.5, dt);
    s.flipWindup = moveTowards(s.flipWindup, 0, p.windupRate * 1.5, dt);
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
    beginAir(s, f, n, ground, events, true, throwShare, p, t);
    return;
  }

  // Take-off (docs/PHYSICS.md, Take-off). The rider leaves the snow only where
  //  1. the smoothed surface curves away faster than gravity can hold them to it,
  //     v^2 x curvature > g cos(pitch), read over the next half metre or more of the travel line;
  //  2. the drawn ground drops below the ballistic path this step; and
  //  3. the flight would rise more than absorbM above the drawn ground and stay off it for at
  //     least minAir seconds (the legs soak up a smaller or shorter dip, as a rider absorbs a roller).
  // Facet edges of the terrain mesh fail 1 (the smoothed surface has no creases); a kicker
  // lip passes all three in the step that crosses it.
  const horiz = Math.hypot(vx, vz);
  if (horiz > 3 && groundY < ballisticY) {
    const dx = vx / horiz;
    const dz = vz / horiz;
    const look = Math.max(PHYS.takeoffLookM, horiz * dt * 1.5);
    const ahead = ground.normalAt(s.pos.x + dx * look, s.pos.z + dz * look, scratchAhead);
    const pitchNow = pitchAlong(n, dx, dz);
    const curvature = (pitchNow - pitchAlong(ahead, dx, dz)) / look;
    if (
      curvature > 0 &&
      speed * speed * curvature > G * Math.cos(pitchNow) &&
      makesAir(ground, s.pos.x, s.pos.y, s.pos.z, vx, vy, vz, G, PHYS.absorbM, PHYS.minAir)
    ) {
      s.pos.x = nx;
      s.pos.z = nz;
      s.pos.y = ballisticY;
      beginAir(s, f, n, ground, events, false, throwShare, p, t);
      return;
    }
  }

  // On the snow: the rider sits on the drawn triangles.
  s.pos.x = nx;
  s.pos.z = nz;
  s.pos.y = groundY;
}

/** Deceleration (m/s^2) from air drag: rho(altitude) CdA v^2 / 2m, CdA blended by the tuck. */
function airDrag(s: RiderState, speed: number, p: Phys): number {
  const cda = p.cdaUpright + (p.cdaTuck - p.cdaUpright) * s.tuck;
  return (airDensity(s.pos.y) * cda * speed * speed) / (2 * PHYS.mass);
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

/**
 * Leaves the snow. The rotation is set here, as a rider sets it on the lip: the wind-ups (a steer and a pitch held
 * while charging) are thrown by `throwShare` (0 when the rider was not charging), and the rider carries `lipShare`
 * of the snow's own rotation under them about the body's somersault axis: on skis a ramp curling up throws a back
 * flip and a roll falling away a front flip; on a board (standing sideways) it is a lip twisted across the board
 * that throws a somersault. The legs soak up most of the part about the cartwheel axis (the curl of a straight
 * kicker, for a board): PHYS.lipCartwheelShare of it is thrown as roll. `f` is the board's nose in the snow's plane,
 * `n` the snow's normal under the rider.
 */
function beginAir(s: RiderState, f: Vec3Like, n: Vec3Like, ground: Ground, events: RiderEvent[], ollie: boolean, throwShare: number, p: Phys, t: Tuning): void {
  s.mode = 'air';
  s.airTime = 0;
  s.spin = 0;
  s.turnSide = 0;
  // A wound-up take-off leaves the ground already turning.
  s.spinRate = throwShare > 0 ? s.windup * PHYS.spinRate * PHYS.windupShare : 0;
  s.windup = 0;
  // The snow's rotation per metre over the last metre ridden: the normal a metre back, crossed with the one here.
  const nx = n.x;
  const ny = n.y;
  const nz = n.z;
  const fx = f.x;
  const fy = f.y;
  const fz = f.z;
  const horiz = Math.hypot(s.vel.x, s.vel.z);
  let lipFlip = 0;
  let lipRoll = 0;
  if (horiz > 1) {
    const look = 1;
    const b = ground.normalAt(s.pos.x - (s.vel.x / horiz) * look, s.pos.z - (s.vel.z / horiz) * look, scratchBehind);
    // omega = v (b x n) / look: the axis the board turned about, at the rate it turned.
    const k = (speedOf(s) * t.lipShare) / look;
    const wx = (b.y * nz - b.z * ny) * k;
    const wy = (b.z * nx - b.x * nz) * k;
    const wz = (b.x * ny - b.y * nx) * k;
    // Toe side = f x n. Turning about +toe lifts the nose; about +nose takes the head towards the toe side.
    const toeX = fy * nz - fz * ny;
    const toeY = fz * nx - fx * nz;
    const toeZ = fx * ny - fy * nx;
    const noseUp = wx * toeX + wy * toeY + wz * toeZ;
    const headToToe = wx * fx + wy * fy + wz * fz;
    if (s.discipline === 'snowboard') {
      lipFlip = headToToe;
      lipRoll = -noseUp * PHYS.lipCartwheelShare;
    } else {
      lipFlip = -noseUp;
      lipRoll = headToToe * PHYS.lipCartwheelShare;
    }
  }
  const flipCap = PHYS.flipRate / p.flipInertiaRatio;
  s.flipRate = s.flipWindup * flipCap * PHYS.flipWindupShare * throwShare + lipFlip;
  s.rollRate = lipRoll;
  s.flipWindup = 0;
  s.flip = 0;
  s.roll = 0;
  s.tight = 0;
  s.armsIn = 0;
  s.inversions = 0;
  s.offAxisTime = 0;
  setAirTilt(s);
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
  t: Tuning,
): void {
  const G = p.gravity;
  s.airTime += dt;
  s.vel.y -= G * dt;
  const speed = speedOf(s);
  // Air drag on the whole velocity: a/v x v.
  const k = speed > 1e-6 ? (airDrag(s, speed, p) / speed) * dt : 0;
  s.vel.x -= s.vel.x * k;
  s.vel.y -= s.vel.y * k;
  s.vel.z -= s.vel.z * k;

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

  // How compact the body is: a grab pulls it right in, a tuck most of the way, a flip input held the way the
  // flip turns some way (Tuning.autoTuck). The angular momentum is kept, so every rotation speeds up by the
  // inertia it loses. The spin follows the arms alone (armsIn): only a grab brings them in.
  const pitch = Number.isFinite(input.pitch) ? Math.max(-1, Math.min(1, input.pitch ?? 0)) : 0;
  const pushing = pitch * s.flipRate >= 0 ? Math.abs(pitch) : 0;
  const tightTarget = Math.max(s.grab !== null ? 1 : input.tuck ? 0.75 : 0, t.autoTuck * pushing);
  const spinGain0 = inertiaGain(s.armsIn, PHYS.spinInertiaRatio);
  const flipGain0 = inertiaGain(s.tight, p.flipInertiaRatio);
  s.tight = approach(s.tight, tightTarget, PHYS.tightRate, dt);
  s.armsIn = approach(s.armsIn, s.grab !== null ? 1 : 0, PHYS.tightRate, dt);
  const spinGain = inertiaGain(s.armsIn, PHYS.spinInertiaRatio);
  const flipGain = inertiaGain(s.tight, p.flipInertiaRatio);
  s.spinRate *= spinGain / spinGain0;
  s.flipRate *= flipGain / flipGain0;
  s.rollRate *= flipGain / flipGain0;

  // Spin: steer builds it towards the steered rate (Tuning.airControl sets how fast, and how far past the
  // take-off's own spin it can go); released, the rider checks it and it decays. A grab locks it.
  if (s.grab === null) {
    const reach = PHYS.spinRate * Math.min(1, t.airControl) * spinGain;
    if (steer !== 0) {
      const target = steer * reach;
      // Steering the way it already spins never slows a spin the take-off threw faster than the air can add.
      const keep = Math.sign(steer) === Math.sign(s.spinRate) && Math.abs(s.spinRate) >= Math.abs(target);
      if (!keep) s.spinRate = approach(s.spinRate, target, PHYS.spinResponse * t.airControl, dt);
    } else s.spinRate = approach(s.spinRate, 0, PHYS.spinDecay * t.airControl, dt);
  }
  s.heading += s.spinRate * dt;
  s.spin += s.spinRate * dt;

  // Flip: the take-off set its momentum; in the air the pitch adds a limited torque (Tuning.airControl),
  // up to the momentum cap in the way it pushes. Nothing else slows it: open up to slow it down.
  if (pitch !== 0) {
    const cap = PHYS.flipRate / p.flipInertiaRatio;
    const open = s.flipRate / flipGain + pitch * PHYS.flipAirAccel * t.airControl * dt;
    const limited = Math.sign(open) === Math.sign(pitch) && Math.abs(open) > cap ? Math.sign(open) * Math.max(cap, Math.abs(s.flipRate / flipGain)) : open;
    s.flipRate = limited * flipGain;
  }
  const upBefore = 1 - 2 * (s.airTilt.x * s.airTilt.x + s.airTilt.z * s.airTilt.z);
  s.flip += s.flipRate * dt;
  s.roll += s.rollRate * dt;

  // The landing assist: in the last moments before touchdown the rider spots the landing and eases the last few
  // degrees of the flip and roll onto the nearest whole turn (Tuning.landAssistDeg at most), if that is near.
  const toLand = fallTime(ground, s.pos.x, s.pos.y + PHYS.comHeight * (1 - upBefore), s.pos.z, s.vel.x, s.vel.y, s.vel.z, G);
  if (toLand < PHYS.landAssistS && t.landAssistDeg > 0) {
    const most = ((t.landAssistDeg * Math.PI) / 180) * (dt / PHYS.landAssistS);
    const near = (t.uprightCrashDeg * Math.PI) / 180;
    const flipLeft = s.flip - 2 * Math.PI * Math.round(s.flip / (2 * Math.PI));
    const rollLeft = s.roll - 2 * Math.PI * Math.round(s.roll / (2 * Math.PI));
    if (Math.abs(flipLeft) < near) s.flip -= Math.sign(flipLeft) * Math.min(Math.abs(flipLeft), most);
    if (Math.abs(rollLeft) < near) s.roll -= Math.sign(rollLeft) * Math.min(Math.abs(rollLeft), most);
  }
  setAirTilt(s);
  const upAfter = 1 - 2 * (s.airTilt.x * s.airTilt.x + s.airTilt.z * s.airTilt.z);
  if (upBefore >= 0 && upAfter < 0) s.inversions++;
  if (Math.abs(s.spinRate) >= PHYS.offAxisRate && Math.max(Math.abs(s.flipRate), Math.abs(s.rollRate)) >= PHYS.offAxisRate) s.offAxisTime += dt;
  s.charge = 0;
  s.edge = moveTowards(s.edge, 0, p.edgeRelease, dt);
  s.carveG = approach(s.carveG, 0, 10, dt);
  s.skid = approach(s.skid, 0, 10, dt);
  s.crouch = approach(s.crouch, 0.55, 6, dt);
  s.lean = approach(s.lean, 0, 4, dt);

  s.pos.x += s.vel.x * dt;
  s.pos.y += s.vel.y * dt;
  s.pos.z += s.vel.z * dt;

  // Where the rotated rider meets the snow. The pivot (the centre of mass, PHYS.comHeight above pos) flies the
  // ballistic path; the board's centre hangs PHYS.comHeight down the body's own up from it, the head sits above it.
  const up = bodyUp(s, scratchUp);
  const c = PHYS.comHeight;
  const bx = s.pos.x - c * up.x;
  const by = s.pos.y + c - c * up.y;
  const bz = s.pos.z - c * up.z;
  const boardGround = ground.heightAt(bx, bz);
  // Upside down, the head (or the back, on the way round) can reach the snow before the board does.
  const headUp = PHYS.headAbovePivot + (PHYS.headAbovePivotTight - PHYS.headAbovePivot) * s.tight;
  const hx = s.pos.x + headUp * up.x;
  const hz = s.pos.z + headUp * up.z;
  const headDown = up.y < 0.2 && s.pos.y + c + headUp * up.y <= ground.heightAt(hx, hz);
  // In the first moments off the snow the board swings with the take-off's rotation close to the lip it left;
  // only the feet count then, so a flip thrown off the lip cannot touch the ramp behind it. A ramp still rising
  // under a rider who left it a step early (the take-off reads half a metre ahead) does not count as a landing
  // either: up to hopSkimM deep the legs ride it to the lip, lifted onto it and turned along it.
  let boardDown = by <= boardGround;
  if (s.airTime < PHYS.boardContactAfterS) {
    const feetGround = ground.heightAt(s.pos.x, s.pos.z);
    const depth = feetGround - s.pos.y;
    const ns = ground.normalAt(s.pos.x, s.pos.z, scratchN);
    const vns = dot(s.vel, ns);
    const skim = depth >= 0 && depth <= PHYS.hopSkimM && vns > -PHYS.hopSkimSpeed;
    boardDown = depth >= 0 && !skim;
    if (skim) {
      s.pos.y = feetGround;
      if (vns < 0) {
        s.vel.x -= ns.x * vns;
        s.vel.y -= ns.y * vns;
        s.vel.z -= ns.z * vns;
      }
    }
  }
  if (!headDown && !boardDown) return;

  const flipDeg = signedHalfTurnsDeg(s.flip);
  const rollDeg = signedHalfTurnsDeg(s.roll);
  const spinDeg = countSpinDeg(s.spin);
  const airTime = s.airTime;
  if (headDown) {
    // The head or body hits the snow first: a crash wherever the rotation was going.
    s.pos.y = ground.heightAt(s.pos.x, s.pos.z);
    const nh = ground.normalAt(s.pos.x, s.pos.z, scratchN);
    const vnh = dot(s.vel, nh);
    s.landImpact = Math.max(0, -vnh);
    s.sinceLand = 0;
    s.grab = null;
    s.grabTime = 0;
    const reason = underRotated(s.flip) ? 'under-rotated' : 'misaligned';
    crashOut(s, (s.vel.x - nh.x * vnh) * 0.5, (s.vel.y - nh.y * vnh) * 0.5, (s.vel.z - nh.z * vnh) * 0.5);
    events.push({ type: 'crash', reason, airTime, spinDeg, flipDeg });
    return;
  }

  // Touchdown on the board. The legs take the speed into the slope (the impact; its equivalent
  // fall height is impact^2 / 2g); the speed along it carries on.
  s.pos.x = bx;
  s.pos.z = bz;
  s.pos.y = boardGround;
  const n = ground.normalAt(s.pos.x, s.pos.z, scratchN);
  s.normal.x = n.x;
  s.normal.y = n.y;
  s.normal.z = n.z;
  s.surface = surfaceAt(ground, s.pos.x, s.pos.z);
  // The board's own nose decides the heading it lands on (a half-turn flip with a half-turn roll faces it round).
  const nose = boardNose(s, scratchNose);
  if (Math.hypot(nose.x, nose.z) > 0.3) s.heading = Math.atan2(nose.z, nose.x);
  const uprightErr = uprightErrorDeg(up, n);
  const vn = dot(s.vel, n);
  const impact = Math.max(0, -vn);
  const tx = s.vel.x - n.x * vn;
  const ty = s.vel.y - n.y * vn;
  const tz = s.vel.z - n.z * vn;
  const tSpeed = Math.hypot(tx, ty, tz);
  const offset = tSpeed > 1 ? boardOffsetDeg(s.heading, tx, tz) : 0;
  const grab = s.bestGrabTime >= PHYS.minGrabTime ? s.bestGrab : null;
  const grabTime = grab ? s.bestGrabTime : 0;
  const stillGrabbing = s.grab !== null;
  const inversions = s.inversions;
  const offAxisTime = s.offAxisTime;
  s.grab = null;
  s.grabTime = 0;
  s.landImpact = impact;
  s.sinceLand = 0;

  if (impact > t.crashImpact || offset > t.cleanLandingDeg + 20 || uprightErr > t.uprightCrashDeg) {
    // Over the crash impact is 'impact'; a flip that came down short of upright is 'under-rotated'; anything else
    // (over-rotated, sideways, the board across the travel line) is 'misaligned'.
    const reason = impact > t.crashImpact ? 'impact' : uprightErr > t.uprightCrashDeg && underRotated(s.flip) ? 'under-rotated' : 'misaligned';
    crashOut(s, tx * 0.5, ty * 0.5, tz * 0.5);
    events.push({ type: 'crash', reason, airTime, spinDeg, flipDeg });
    return;
  }

  // Lined up (still holding the grab at touchdown halves the tolerance) and upright to the slope is clean.
  const clean = offset <= t.cleanLandingDeg * (stillGrabbing ? 0.5 : 1) && uprightErr <= t.uprightCleanDeg;
  // Past softImpact the landing is hard: more of the speed goes, the board wobbles.
  const hardness = Math.max(0, Math.min(1, (impact - t.softImpact) / Math.max(0.1, t.crashImpact - t.softImpact)));
  const hard = impact > t.softImpact;
  let keep = tSpeed > 1e-6 ? Math.max(0, tSpeed - PHYS.landFriction * impact) / tSpeed : 0;
  keep *= (clean ? 1 : 0.72) * (1 - 0.3 * hardness);
  s.vel.x = tx * keep;
  s.vel.y = ty * keep;
  s.vel.z = tz * keep;
  if (hard) s.skid = Math.max(s.skid, 0.5 + 0.5 * hardness);
  // The legs fold to soak it up, the more the harder the landing.
  s.crouch = Math.max(s.crouch, Math.min(1, 0.55 + impact / Math.max(1, t.crashImpact)));
  const f = boardForward(s.heading, n, scratchF);
  const stanceNow = dot(s.vel, f) >= 0 ? 1 : -1;
  s.stance = stanceNow;
  s.mode = 'ground';
  s.spinRate = 0;
  const spin = s.spin;
  clearAirRotation(s);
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
    hard,
    flipDeg,
    rollDeg,
    inversions,
    offAxis: offAxisTime >= PHYS.offAxisS && spinDeg >= 180 && (Math.abs(flipDeg) >= 180 || Math.abs(rollDeg) >= 180),
    takeoffStance: s.takeoffStance,
    // Frontside: a regular rider riding forwards turns the chest (the toe side) downhill first, so the heading falls.
    spinSignedDeg: signedHalfTurnsDeg(-spin * s.takeoffStance),
  });
  s.spin = 0;
  s.airTime = 0;
}

/**
 * True when a flip came down short: it turned at least a quarter turn, and the next whole turn on its way round is
 * no further than the last one behind it (a half-way head plant counts as short).
 */
export function underRotated(flip: number): boolean {
  const a = Math.abs(flip);
  if (a < Math.PI / 2) return false;
  const turn = 2 * Math.PI;
  const behind = a - turn * Math.floor(a / turn);
  return turn - behind <= behind;
}

/** Zeroes the flip, roll and their rates, the tightness, the inversions and the flip wind-up; the air tilt goes back to identity. */
function clearAirRotation(s: RiderState): void {
  s.flip = 0;
  s.flipRate = 0;
  s.roll = 0;
  s.rollRate = 0;
  s.tight = 0;
  s.armsIn = 0;
  s.inversions = 0;
  s.offAxisTime = 0;
  s.flipWindup = 0;
  setAirTilt(s);
}

/** Puts the rider down in a wipeout, sliding at (vx, vy, vz). */
function crashOut(s: RiderState, vx: number, vy: number, vz: number): void {
  s.mode = 'crashed';
  s.crashTime = 0;
  s.edge = 0;
  s.spinRate = 0;
  s.vel.x = vx;
  s.vel.y = vy;
  s.vel.z = vz;
  clearAirRotation(s);
}

/** Ends the run of play in a wipeout (used for collisions the physics step does not know about). */
export function crashRider(s: RiderState, reason: 'tree', events: RiderEvent[]): void {
  if (s.mode === 'crashed') return;
  const airTime = s.mode === 'air' ? s.airTime : 0;
  const spinDeg = s.mode === 'air' ? countSpinDeg(s.spin) : 0;
  const flipDeg = s.mode === 'air' ? signedHalfTurnsDeg(s.flip) : 0;
  s.grab = null;
  crashOut(s, s.vel.x * -0.15, 0, s.vel.z * -0.15);
  events.push({ type: 'crash', reason, airTime, spinDeg, flipDeg });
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
  s.flipWindup = 0;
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
