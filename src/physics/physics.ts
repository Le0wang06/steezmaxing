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
  /**
   * The trick assist the player rides with (docs/PHYSICS.md, "Trick control"): 'auto', 'assisted' or 'manual'.
   * Absent, the air is the raw momentum model (the autopilot and the tools, which control every rotation
   * themselves). Present, the wind-up picks a rotation tier and the take-off plans the rate that lands it.
   */
  assist?: LandingMode;
}

/**
 * How much the game helps a trick land (a player setting). Auto: the rider manages the rotation and alignment so
 * every intended trick lands. Assisted (the default): the player commits the rotation, the rider lands what was
 * committed and eases small errors. Manual: the take-off throws the committed rotation, then the air is the
 * player's alone, no correction (and the trick scores more).
 */
export type LandingMode = 'auto' | 'assisted' | 'manual';
export const LANDING_MODES: readonly LandingMode[] = ['auto', 'assisted', 'manual'];

export type RiderMode = 'ground' | 'air' | 'crashed';

/** A trick on the snow: weight on one end of the board ('press'), or a press the board pivots round on ('butter'). */
export type GroundTrick = 'press' | 'butter';

/** Board grabs: indy, melon, method. Ski grabs: safety, mute, tail. */
export type GrabName = 'indy' | 'melon' | 'method' | 'safety' | 'mute' | 'tail';

export type RiderEvent =
  | {
      type: 'takeoff';
      ollie: boolean;
      speed: number;
      /** The pop came off the nose (a nollie) rather than the tail. Only meaningful when `ollie`. */
      nollie?: boolean;
      /** Ollie charge at the pop, 0..1 (0 when the rider rode off without popping). */
      charge?: number;
      /** Speed (m/s) the legs added by pumping since the last landing or take-off (negative if badly timed). */
      pumped?: number;
    }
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
      /** Fraction of slope-tangent momentum carried through contact. */
      retained?: number;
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
      /** The trick assist this air was ridden with (absent: the raw model). */
      assist?: LandingMode;
      /**
       * Style, 0..1, for the scorer. `smooth`: 1 when the rotation ran at the rate the take-off set, falling with every
       * correction made in the air (1 for an air with no rotation). `timing`: the pop's timing, 1 for an ollie let go
       * on the lip (or on the flat), TRICK.latePopTiming for one caught by the late-pop buffer, TRICK.rollOffTiming for
       * riding off with no pop.
       */
      smooth?: number;
      timing?: number;
      /**
       * Set by the trick scorer (game systems, src/gameplay/tricks.ts) as GameSim.step hands the event on, for the HUD
       * and the game feel; the physics never sets them. `grade`: perfect, clean or sketchy. `perfectChain`: perfect
       * landings in a row this run, this one included, 1 to 5 (held at 5), 0 when this one was not perfect. `isNew`:
       * the first landing of this trick's name this run (it paid SCORING.newTrickBonus). Absent when the landing was
       * no trick (a bump with no rotation or grab).
       */
      grade?: 'perfect' | 'clean' | 'sketchy';
      perfectChain?: number;
      isNew?: boolean;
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
  /**
   * A press or butter on the snow ended (held at least PHYS.groundTrickMinS). `angleDeg` is the signed pivot the board
   * made on the snow during it (+ = to the right); `clean` when the board finished within Tuning.cleanLandingDeg of the
   * travel line, forwards or switch.
   */
  | {
      type: 'groundTrick';
      kind: GroundTrick;
      nose: boolean;
      durationS: number;
      angleDeg: number;
      clean: boolean;
      endedBy: 'release' | 'takeoff' | 'crash';
    }
  /** A hockey stop or skid turn bit in at speed (m/s, horizontal), swinging the gear to `side` (+1 right, -1 left): a slash of spray. */
  | { type: 'slash'; speed: number; side: number }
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
  /**
   * Movement (docs/PHYSICS.md, "Pop, pump, press and butter"). All optional for readers; the physics always sets them.
   * `press`: -1..1 weight shifted onto one end of the board on the snow, + = the nose, - = the tail (RiderInput.pitch
   *   on the ground). 0 in the air.
   * `butter`: signed radians the board has pivoted on the snow during the current press (+ = to the right).
   * `groundTrick` and `groundTrickTime`: the press or butter being held now and for how long (s), or null and 0.
   * `pumped`: m/s the legs have added by pumping since the last landing or take-off (negative if timed badly).
   * `popEnd`: while an ollie charges, the end it will pop off: +1 the nose (a nollie), -1 the tail; 0 otherwise.
   * `chargePress`: the press held when the current charge began (it picks the pop's end, not a flip wind-up).
   */
  press: number;
  butter: number;
  groundTrick: GroundTrick | null;
  groundTrickTime: number;
  pumped: number;
  popEnd: number;
  chargePress: number;
  /**
   * Landings and sliding, for the renderer and the camera (docs/PHYSICS.md, "Landings"). The speed into the slope at
   * the last touchdown is `landImpact` (above).
   * `wobble`: 0..1, how unsteady the rider is after a sketchy or hard landing; it dies away over PHYS.wobbleS.
   * `absorb`: metres the centre of mass has sunk into the legs (the landing spring; + = lower), and `absorbVel` its
   *   rate (m/s). Draw the body this far down; it settles back to 0 in about half a second.
   * `slipSpeed`: m/s the board is sliding sideways across its own line on the snow (0 in the air): drift and spray.
   * `landSnap`: seconds left of a clean landing's snap onto the travel line.
   */
  wobble: number;
  absorb: number;
  absorbVel: number;
  slipSpeed: number;
  landSnap: number;
  /**
   * A lip pop waiting for its lip: seconds until the edge the ollie was let go before (0 when none), the pop speed it
   * will throw (m/s along the normal, the lip bonus included) and the charge it was let go at.
   */
  popHold: number;
  popSpeed: number;
  popCharge: number;
  /**
   * Trick control (docs/PHYSICS.md, "Trick control"); all zero or null on the ground.
   * `assist`: the trick assist this air runs under (null: the raw momentum model).
   * `spinTarget`: signed yaw (radians, a whole number of half turns) the spin is landing; `flipTarget` the signed
   *   somersault (whole turns). `spinAlign`: how far the heading sat off the travel line at take-off (folded to
   *   -90..90 degrees), so the spin lands the board on the line.
   * `trickSteer`, `trickPitch`: the side the steer and pitch were held last step in the air (-1, 0, +1): a fresh press
   *   is a change of side.
   * `popLate`: seconds left in which a let-go ollie still pops after riding off a lip while charging.
   * `rotEffort`: corrections made in the air so far, for the style score. Under Auto and Assisted it is radians: what
   *   the landing magnetism eased, what a counter took off a committed target, and the rate a held check removed (the
   *   plan's own speeding up and stopping is not a correction); under Manual and the raw model, rad/s of rate changed.
   *   `popTiming`: the pop's timing for the style score (the land event's `timing`).
   * `shifty`: radians the board is twisted off the spin right now (a shifty: legs against shoulders, no spin of its
   *   own; it is in the heading, not in `spin`); `tweakSpin`, `tweakFlip`: the side of a shifty or a poke under way
   *   (-1, 0, +1) and `tweakSpinLeft`, `tweakFlipLeft` the seconds it is held for at least.
   */
  assist: LandingMode | null;
  spinTarget: number;
  flipTarget: number;
  spinAlign: number;
  trickSteer: number;
  trickPitch: number;
  popLate: number;
  /** Seconds to the predicted touchdown, kept from step to step under a trick assist (0 when none). */
  landEta: number;
  rotEffort: number;
  popTiming: number;
  shifty: number;
  tweakSpin: number;
  tweakFlip: number;
  tweakSpinLeft: number;
  tweakFlipLeft: number;
  /**
   * For the animator (docs/PHYSICS.md, "Trick control"). `spinDone`: in the air, the spin has stopped (under Auto and
   * Assisted, on the half turn it was committed to; false while it still turns, and on the snow). `spotting`: 0..1, how
   * far the rider has opened up to spot the landing: it rises once every rotation has stopped and no grab is held
   * (Auto and Assisted let a grab go TRICK.grabReleaseS before touchdown), at TRICK.spottingRate. 0 on the snow.
   */
  spinDone: boolean;
  spotting: number;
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
  /** A let-go flip settles on the next whole turn (see stepAir) once it carries this share of the momentum cap. */
  flipSettleShare: 0.5,
  /** ...and aims to come round this long before the touchdown it predicts (s). */
  flipSettleLeadS: 0.12,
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
  /**
   * Drag area CdA (m^2) standing and in a tuck. Lowered from 0.62 / 0.38 (realism pass, 2026-12-09): the rider
   * carries speed the way a real one does, and the realism's speed governor holds the default near 31 m/s.
   */
  cdaUpright: 0.5,
  cdaTuck: 0.25,

  /** Sidecut radius of the board (m). Tightest carve = sidecutRadius x cos(edge). */
  sidecutRadius: 7.6,
  /** Largest edge angle the rider can put the board on (rad, 65 degrees). */
  maxEdge: 1.13,
  /** Edge angle below which the board runs on its base and does not carve (rad, 5 degrees). */
  edgeEngage: 0.087,
  /** Rate the edge angle builds while steering, and relaxes when released (rad/s), at Tuning.edgeResponse 1. */
  edgeRate: 4.2,
  edgeRelease: 4.36,
  /**
   * Fastest the edge angle ever changes, building or relaxing, whatever the realism (rad/s, 250 degrees per second):
   * a rider rolls the board from edge to edge, the knees and ankles do not snap it over.
   */
  maxEdgeRate: 4.36,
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
  /**
   * Rate the edge removes sideways velocity while it holds (1/s). At 9 a carve drifts a few degrees (the slip
   * settles near the turn rate / edgeGrip: 6 degrees at 15 m/s on a 15 m arc), as a real board does; at 30 it ran on rails.
   */
  edgeGrip: 9,
  /**
   * The edge also holds like static friction: on top of edgeGrip it removes up to edgeHoldG g of sideways speed
   * outright (times how far the board is on edge), so a board stood across a slope up to about 48 degrees stays put
   * instead of creeping down it at g sin(slope) / edgeGrip, and a gentle carve does not drift at all.
   */
  edgeHoldG: 0.75,
  /** Share of the kinetic energy kept when sideways speed is redirected: carving vs skidding. */
  carveEfficiency: 0.99,
  skidEfficiency: 0.55,
  /** Extra deceleration while skidding, in g at full skid. */
  skidDrag: 0.18,
  /** When over the grip limit, how much faster than the travel line the board keeps turning (0..1). */
  skidPivot: 0.6,
  /** Slip angle at which an over-steered skid stops growing (rad, 17 degrees). */
  maxSkidSlip: 0.3,
  /**
   * A board sliding sideways (past maxSkidSlip, as after a sketchy landing) is no longer gripping on its edge: the
   * sideways speed is shed by sliding friction, skidMu x g x cos(slope) x the snow's grip, reached over slideSpan
   * radians of slip past maxSkidSlip (a tyre's peak grip and its slide, in one smooth step).
   */
  skidMu: 0.4,
  slideSpan: 0.35,
  /** Low-speed pivot steering (rad/s), fading out between pivotFadeStart and pivotFadeEnd m/s. Was 2.7: it spun the board on the spot. */
  pivotRate: 1.6,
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
  ollieChargeTime: 0.4,
  /**
   * Lip pop: an ollie let go up to lipPopWindowS before the snow would throw the rider off a lip (or a roller's crest)
   * waits for that edge and pops there, lipPopBonus m/s harder (m/s along the normal).
   */
  lipPopWindowS: 0.15,
  lipPopBonus: 1,
  /**
   * Fastest air spin (rad/s, about 690 degrees per second), arms pulled in. The spin's angular momentum is set at
   * take-off and capped at spinRate / spinInertiaRatio open (8 rad/s, 460 degrees per second); a grab turns that cap
   * into this rate.
   */
  spinRate: 12,
  /** Share of the momentum cap a full spin wind-up throws at a full pop (a tap throws 0.7 of it). */
  windupShare: 1,
  windupRate: 4,
  /** Share of the momentum cap a steer held at take-off throws, wound up or not (the shoulders turning off the lip). */
  spinSteerShare: 0.35,
  /**
   * In-air spin torque: momentum (rad/s at open inertia) a full steer adds per second, times Tuning.airControl, up to
   * the momentum cap the way it pushes. The same budget checks a let-go spin onto a landable half turn (the settle).
   */
  spinAirAccel: 4,
  /** Below this spin rate (rad/s) a let-go spin is left alone by the settle (the landing assist lines it up). */
  settleMinRate: 0.3,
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
  /**
   * Landing speed (docs/PHYSICS.md, Landings). The legs absorb an impact up to half of Tuning.softImpact for free; from
   * there to Tuning.crashImpact the speed along the slope loses up to landImpactLoss of itself. A sketchy landing
   * loses sketchyLossMin to sketchyLossMax more, by how far into the sketchy band it came down.
   */
  landImpactLoss: 0.25,
  sketchyLossMin: 0.15,
  sketchyLossMax: 0.3,
  /** A clean landing snaps the board onto the travel line over this long (s). */
  landSnapS: 0.1,
  /** A sketchy or hard landing's wobble (0..1) dies away with this time constant (s). */
  wobbleS: 0.6,
  /**
   * The body's landing spring: the centre of mass sinks into the legs and comes back up as a damped spring of
   * absorbHz and damping ratio absorbZeta, kicked at touchdown by the speed into the slope. Clamped to the legs' travel.
   */
  absorbHz: 3,
  absorbZeta: 0.6,

  /** How far the centre of mass drops from standing tall (crouch 0) to a full crouch (crouch 1), m. */
  legTravel: 0.45,
  /** Most extra load (in g, over the static g cos(slope)) the legs can push against while extending in a pump. */
  pumpMaxG: 1.5,
  /** How fast the weight moves onto the nose or tail (1/s). */
  pressRate: 7,
  /** A press counts as a press (and a ground trick) above this much of the way onto the end; it ends below 0.6 of it. */
  pressMin: 0.5,
  /** Butter: how fast a full steer pivots the board round its pressed end (rad/s, about 200 degrees per second). */
  butterRate: 3.5,
  /** The butter's pivot fades from full below butterFadeStart m/s to butterFadeShare of it at butterFadeEnd and above. */
  butterFadeStart: 8,
  butterFadeEnd: 18,
  butterFadeShare: 0.4,
  /** On a pressed end the edge barely holds: share of the edge grip left at a full press. */
  pressGrip: 0.12,
  /** A pivot past this (rad, 30 degrees) makes a press a butter. */
  butterMinAngle: 0.52,
  /** A press or butter shorter than this (s) is not a trick. */
  groundTrickMinS: 0.25,
  /** A brake swing starting faster than this (m/s) is a slash (the event). */
  slashMinSpeed: 7,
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
  edgeRate: 4.36,
  edgeRelease: 4.36,
  // Longer and heavier than the board, further from the centre of mass when laid out (our estimate: 23 against 10).
  flipInertiaRatio: 2.25,
  gripG: 2.9,
  flatGrip: 0.5,
  edgeGrip: 10,
  skidPivot: 0.5,
  maxSkidSlip: 0.26,
  pivotRate: 1.3,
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
  /** Board within this angle of the travel line (forwards or switch) lands clean (degrees); past it, sketchy. */
  readonly cleanLandingDeg: number;
  /** Board further than this off the travel line at touchdown is a wipeout (degrees, of 90: sideways). */
  readonly crashYawDeg: number;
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
  /** Most the landing assist eases the board's yaw onto the travel line (forwards or switch) in the same window (degrees). */
  readonly spinAssistDeg: number;
  /** How far holding a flip input in the air pulls the body in on its own (0..1 of a full tuck). */
  readonly autoTuck: number;
  /** Share of the snow's rotation under the board at take-off (the lip curling up or rolling away) the rider carries into the air. */
  readonly lipShare: number;
  /** Multiplies the speed a pump gains or loses (1 = the legs' honest work; more is play). */
  readonly pumpGain: number;
}

/** The two ends of the realism setting. Heights in metres, impacts in m/s into the slope. */
export const REALISM_ENDS = {
  arcade: {
    ollieTapM: 0.24,
    ollieFullM: 0.8,
    softImpact: 8.5,
    crashImpact: 15,
    cleanLandingDeg: 20,
    crashYawDeg: 85,
    gripScale: 1.15,
    edgeResponse: 1.15,
    airControl: 1.5,
    uprightCleanDeg: 25,
    uprightCrashMarginDeg: 35,
    landAssistDeg: 45,
    spinAssistDeg: 70,
    autoTuck: 0.7,
    lipShare: 0.1,
    pumpGain: 2,
  },
  /**
   * Realistic: an ollie of 0.17 to 0.45 m (skaters' countermovement jump 44 cm, da Silva et al. 2007);
   * the legs absorb up to an equivalent fall height of 1.5 m (5.4 m/s, Minetti via Petrone et al. 2017),
   * and 4.1 m (9 m/s) is inside the 3 to 10 m where Petrone et al. place severe injuries.
   * The default (0.5) sits at the realism pass's targets: an ollie popping at 2.0 to 3.5 m/s, a clean landing
   * within 15 degrees of the travel line and 20 of upright, a crash past 45 of upright or 12 m/s into the slope.
   */
  realistic: {
    ollieTapM: 0.17,
    ollieFullM: 0.45,
    softImpact: 5.4,
    crashImpact: 9,
    cleanLandingDeg: 10,
    crashYawDeg: 65,
    gripScale: 0.85,
    edgeResponse: 0.85,
    airControl: 0.5,
    uprightCleanDeg: 15,
    uprightCrashMarginDeg: 15,
    landAssistDeg: 8,
    spinAssistDeg: 15,
    autoTuck: 0,
    lipShare: 0.3,
    pumpGain: 1,
  },
  /**
   * The speed governor: above capSpeed an extra drag of capDrag (1/s) per m/s over it. Arcade holds
   * 110 km/h firmly (capDrag 9); the default leans on speed past 30.6 m/s gently (capDrag 2.25), so a tuck
   * tops out at 31 to 33 m/s (112 to 117 km/h, 20 to 45 degree slopes); realistic has none.
   */
  capSpeedArcade: 30.6,
  capSpeedRealistic: 30.6,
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
    crashYawDeg: mix(a.crashYawDeg, b.crashYawDeg),
    gripScale: mix(a.gripScale, b.gripScale),
    edgeResponse: mix(a.edgeResponse, b.edgeResponse),
    capSpeed: mix(REALISM_ENDS.capSpeedArcade, REALISM_ENDS.capSpeedRealistic),
    capDrag: REALISM_ENDS.capDragArcade * (1 - r) * (1 - r),
    airControl: mix(a.airControl, b.airControl),
    uprightCleanDeg: mix(a.uprightCleanDeg, b.uprightCleanDeg),
    uprightCrashDeg: mix(a.uprightCleanDeg, b.uprightCleanDeg) + mix(a.uprightCrashMarginDeg, b.uprightCrashMarginDeg),
    landAssistDeg: mix(a.landAssistDeg, b.landAssistDeg),
    spinAssistDeg: mix(a.spinAssistDeg, b.spinAssistDeg),
    autoTuck: mix(a.autoTuck, b.autoTuck),
    lipShare: mix(a.lipShare, b.lipShare),
    pumpGain: mix(a.pumpGain, b.pumpGain),
  };
}

export const DEFAULT_TUNING: Tuning = tuningFor(DEFAULT_REALISM);

/**
 * Trick control under a trick assist (docs/PHYSICS.md, "Trick control"). The raw model (no assist) does not read these.
 */
export const TRICK = {
  /** Spin tiers a wind-up can ask for: 1 to 6 half turns (180 to 1080 degrees). */
  spinTiers: 6,
  /** Seconds of full steer, held while the ollie charges, that wind up all six spin tiers (a stick half over takes twice as long). */
  spinWindS: 0.75,
  /** Seconds of full pitch, held while charging, that wind a flip up all the way; past half way it asks for a double. */
  flipWindS: 0.5,
  /** Flip wind-up past this asks for two flips, any less for one. */
  doubleFlipWindup: 0.5,
  /** A steer at least this firm held at a take-off with no wind-up commits a half turn (the shoulders turning off the lip). */
  lipSteerMin: 0.5,
  /** A steer or pitch past this in the air is a held direction. */
  intentMin: 0.15,
  /**
   * How fast the rider can change a rotation in the air under Auto and Assisted (rad/s^2, times Tuning.airControl):
   * throwing the shoulders into a spin, then opening up to stop it. The spin starts and stops in about an eighth of a
   * second, the flip in about a quarter. Auto gets autoAuthority times as much. Manual's steer and pitch push the rate
   * directly, at manualAccel. In the landing magnetism's window (the last magnetS) the plan only brakes at full
   * authority; starting, speeding up or turning back a rotation there is a trim, at windowTrimAccel (the old in-air trim).
   */
  spinAccel: 80,
  flipAccel: 30,
  manualAccel: 9,
  windowTrimAccel: 9,
  autoAuthority: 1.5,
  /**
   * Front-loaded rotation (the Riders Republic study: about 420 degrees a second, done 0.35 to 0.8 s before touchdown,
   * then the rider floats and spots the landing). A committed spin turns at least spinMinRate (7.33 rad/s, 420 degrees
   * a second) and at most PHYS.spinRate (690); each rotation is planned to stop spotLeadS before the predicted touchdown
   * (a wound tier too big for that spins flat out and lands late), and a held key only carries a spin on to a tier it
   * can still stop spotLeadMinS before touchdown.
   */
  spinMinRate: (420 * Math.PI) / 180,
  spotLeadS: 0.45,
  spotLeadMinS: 0.35,
  /**
   * A spin held in the air turns at holdSpinRate at least (573 degrees a second), and the hold carries it on to the next
   * half turn only while that pace can still stop there spotLeadMinS before touchdown: held from the take-off, a 360 on
   * 1.2 s of air and a 540 on 1.5 s.
   */
  holdSpinRate: 10,
  /** A tier counts as reachable only within this share of the most the rotation could still turn (the plan's margin). */
  reachMargin: 0.85,
  /** A held spin keeps its target at least this far (rad) ahead of the board; a held flip half a turn ahead. */
  spinHoldAhead: Math.PI / 2,
  flipHoldAhead: Math.PI,
  /**
   * A direction held with no tier left in reach still does something: a shifty (the board twisted this far off the
   * spin, legs against shoulders) or a poke (the flip leaned on by this much), held at least tweakMinS, eased out
   * before the landing (degrees); the shifty moves at shiftyRate (1/s).
   */
  shiftyDeg: 30,
  pokeDeg: 15,
  tweakMinS: 0.25,
  shiftyRate: 10,
  /**
   * Landing magnetism: over the last magnetS (s) before touchdown the rotation eases onto the nearest landable angle,
   * by at most magnetDeg in all and only when it is within magnetDeg of it (degrees, per landing mode). It leaves an
   * error under magnetMinDeg alone: the plan is already tracking it, and the two would fight.
   */
  magnetS: 0.4,
  magnetDeg: { auto: 90, assisted: 45, manual: 0 } as Readonly<Record<LandingMode, number>>,
  magnetMinDeg: 3,
  /** Auto: a flip or roll this close to a whole turn at touchdown (degrees, short or over) lands sketchy, never a crash. */
  autoSaveDeg: 90,
  /** Auto and Assisted let go of a held grab this long before the predicted touchdown (s), and hold none after it. */
  grabReleaseS: 0.4,
  /** How fast `spotting` follows the rider opening up (1/s). */
  spottingRate: 8,
  /** A rotation slower than this (rad/s) has stopped (`spinDone`, `spotting`). */
  doneRate: 0.5,
  /** Manual: the air a wind-up's tiers are thrown for (s); longer or shorter air is the rider's to make up. */
  manualAirS: 1.2,
  /** A grab pressed in the air holds at least this long (s), so a tap is still a grab. */
  grabMinHoldS: 0.2,
  /** Let go of a charging ollie this soon after riding off a lip (s), it still pops: the input buffer for a late pop. */
  popBufferS: 0.12,
  /** The style timing of a pop caught by the late-pop buffer, and of riding off a lip with no pop (a lip pop is 1). */
  latePopTiming: 0.75,
  rollOffTiming: 0.5,
} as const;

/** A planned rotation this close to its target (rad, a quarter of a degree) has arrived: the plan stops asking for more. */
const ROTATION_DONE = (0.25 * Math.PI) / 180;
/** "Up to" a magnetism or save limit includes the limit itself: half a degree of slack for the arithmetic (degrees, rad). */
const LIMIT_SLACK_DEG = 0.5;
const MAGNET_SLACK = (LIMIT_SLACK_DEG * Math.PI) / 180;

/** The spin tier (half turns, 0 to TRICK.spinTiers) a spin wind-up (-1..1) asks for: any wind-up at all is a 180. */
export function spinTierOf(windup: number): number {
  const w = Math.abs(Number.isFinite(windup) ? windup : 0);
  if (w < 1e-6) return 0;
  return Math.max(1, Math.min(TRICK.spinTiers, Math.ceil(w * TRICK.spinTiers - 1e-9)));
}

/** The flip tier (whole turns, 0 to 2) a flip wind-up (-1..1) asks for. */
export function flipTierOf(flipWindup: number): number {
  const w = Math.abs(Number.isFinite(flipWindup) ? flipWindup : 0);
  if (w < 1e-6) return 0;
  return w > TRICK.doubleFlipWindup ? 2 : 1;
}

/**
 * The furthest a rotation can still turn (rad) in `time` seconds from the rate `rate` (along the way it turns),
 * speeding up at `accel` to at most `maxRate`.
 */
export function maxTravel(rate: number, time: number, accel: number, maxRate: number): number {
  if (!(time > 0)) return 0;
  const v0 = Math.max(0, Math.min(maxRate, rate));
  const tUp = accel > 0 ? (maxRate - v0) / accel : Infinity;
  if (tUp >= time) return v0 * time + 0.5 * accel * time * time;
  return v0 * tUp + 0.5 * accel * tUp * tUp + maxRate * (time - tUp);
}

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
    press: 0,
    butter: 0,
    groundTrick: null,
    groundTrickTime: 0,
    pumped: 0,
    popEnd: 0,
    chargePress: 0,
    wobble: 0,
    absorb: 0,
    absorbVel: 0,
    slipSpeed: 0,
    landSnap: 0,
    popHold: 0,
    popSpeed: 0,
    popCharge: 0,
    assist: null,
    spinTarget: 0,
    flipTarget: 0,
    spinAlign: 0,
    trickSteer: 0,
    trickPitch: 0,
    popLate: 0,
    landEta: 0,
    rotEffort: 0,
    popTiming: 0,
    shifty: 0,
    tweakSpin: 0,
    tweakFlip: 0,
    tweakSpinLeft: 0,
    tweakFlipLeft: 0,
    spinDone: false,
    spotting: 0,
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
 * The let-go spin's settle: the spin rate after one step in which the rider spends up to `accel` (rad/s^2) of torque
 * so the board touches down, `toLand` seconds from now, on the half turn (forwards or switch on the travel line)
 * nearest to where the spin as it is would leave it. The settle never turns a spin round, and leaves a spin slower
 * than PHYS.settleMinRate alone (the landing assist lines that up).
 */
function settledSpin(s: RiderState, accel: number, toLand: number, dt: number): number {
  const v = s.spinRate;
  if (Math.abs(v) <= PHYS.settleMinRate || !(accel > 0) || !(toLand > dt)) return v;
  const plain = s.heading - Math.atan2(s.vel.z, s.vel.x) + v * toLand;
  const turn = Math.PI * Math.round(plain / Math.PI);
  const a = Math.max(-accel, Math.min(accel, (2 * (turn - plain)) / (toLand * toLand)));
  const next = v + a * dt;
  return next * v < 0 ? 0 : next;
}

/**
 * Seconds until a ballistic point at height y over (x, z) with velocity v meets the ground (drag ignored): the
 * fall to the ground below, refined against the ground where the flight would be by then until it settles (to a
 * millisecond, at most 12 times: over a slope falling away the first guesses come up well short). Capped at 5 s.
 */
function fallTime(ground: Ground, x: number, y: number, z: number, vx: number, vy: number, vz: number, g: number): number {
  let t = 0;
  for (let k = 0; k < 12; k++) {
    const h = y - ground.heightAt(x + vx * t, z + vz * t);
    if (h <= 0) return t;
    const next = Math.min(5, (vy + Math.sqrt(vy * vy + 2 * g * h)) / g);
    if (Math.abs(next - t) < 1e-3) return next;
    t = next;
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
 * Seconds until a rider riding straight on at (vx, vz) reaches a lip or a roller's crest that would throw them off,
 * within PHYS.lipPopWindowS; -1 when there is none. The edge is found by the take-off rule's curvature test (the
 * surface curving away faster than gravity holds them to it, read over the `look` distance ahead), sampled every dt.
 * That test first fires with the edge up to `look` ahead of the sample, so the edge is counted at the far end of the
 * look: a release is never credited with a lip further than the window away. Allocation-free.
 */
function lipAhead(ground: Ground, x: number, z: number, vx: number, vz: number, speed: number, g: number, dt: number): number {
  const horiz = Math.hypot(vx, vz);
  if (horiz <= 3 || !(dt > 0)) return -1;
  const dx = vx / horiz;
  const dz = vz / horiz;
  const look = Math.max(PHYS.takeoffLookM, horiz * dt * 1.5);
  const lead = look / horiz;
  for (let k = 0; k * dt + lead <= PHYS.lipPopWindowS + 1e-9; k++) {
    const px = x + vx * k * dt;
    const pz = z + vz * k * dt;
    const here = pitchAlong(ground.normalAt(px, pz, scratchLipA), dx, dz);
    const ahead = pitchAlong(ground.normalAt(px + dx * look, pz + dz * look, scratchLipB), dx, dz);
    const curvature = (here - ahead) / look;
    if (curvature > 0 && speed * speed * curvature > g * Math.cos(here)) return k * dt + lead;
  }
  return -1;
}

const scratchLipA: Vec3Like = { x: 0, y: 1, z: 0 };
const scratchLipB: Vec3Like = { x: 0, y: 1, z: 0 };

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
  const sideBefore = s.brakeSide;
  if (!braking) s.brakeSide = 0;
  else if (s.brakeSide === 0 && s.plough < 0.01) s.brakeSide = brakeSideFor(s, steer, ground, p);
  else if (s.brakeSide !== 0 && steer * s.brakeSide < -0.5) s.brakeSide = Math.sign(steer);
  if (s.brakeSide !== 0 && s.brakeSide !== sideBefore) {
    // The gear swings across the travel line (a fresh brake, or a pivot through to the other side): at speed, a slash.
    const horiz = Math.hypot(s.vel.x, s.vel.z);
    if (horiz > PHYS.slashMinSpeed) events.push({ type: 'slash', speed: horiz, side: s.brakeSide });
  }
  const ploughing = braking && s.brakeSide === 0 ? 1 : 0;
  // The board's hockey-stop pose is heelside only: a toeside skid shows as a skidding carve instead.
  const brakePose = braking && !ploughing && (p.discipline === 'ski' || s.brakeSide === -s.stance) ? 1 : 0;
  s.tuck = approach(s.tuck, input.tuck ? 1 : 0, 8, dt);
  s.brake = approach(s.brake, brakePose, 8, dt);
  s.plough = approach(s.plough, ploughing, 8, dt);
  if (s.mode === 'crashed') stepCrashed(s, ground, dt, events);
  else if (s.mode === 'air') stepAir(s, steer, input, ground, dt, events, p, tuning);
  else stepGround(s, steer, input, ground, dt, events, p, tuning);
  if (s.mode !== 'ground') {
    // Presses, butters, the pop's end, a waiting lip pop, the slide and the landing snap live on the snow only (a
    // take-off or crash has already ended them).
    s.press = 0;
    s.butter = 0;
    s.popEnd = 0;
    s.chargePress = 0;
    s.popHold = 0;
    s.slipSpeed = 0;
    s.landSnap = 0;
  }
  stepAbsorb(s, dt);
  s.wobble = s.wobble > 1e-4 ? s.wobble * Math.exp(-dt / PHYS.wobbleS) : 0;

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

/**
 * Keeps the press or butter going (`on`), starting it or ending it: `yawRate` is the board's yaw on the snow this
 * step, (vx, vz) the travel; a trick that ends by release is clean when the board is back on the travel line.
 */
function groundTrickStep(s: RiderState, on: boolean, yawRate: number, vx: number, vz: number, dt: number, events: RiderEvent[], t: Tuning): void {
  if (!on) {
    if (s.groundTrick !== null) endGroundTrick(s, 'release', events, t, vx, vz);
    return;
  }
  if (s.groundTrick === null) {
    s.groundTrick = 'press';
    s.groundTrickTime = 0;
    s.butter = 0;
  }
  s.groundTrickTime += dt;
  s.butter += yawRate * dt;
  if (Math.abs(s.butter) >= PHYS.butterMinAngle) s.groundTrick = 'butter';
}

/**
 * Ends the press or butter being held, if any, with an event when it lasted PHYS.groundTrickMinS. On release the
 * board must be within the clean-landing angle of the travel line (forwards or switch); a take-off out of one is
 * clean; a crash is not (`t` is null then).
 */
function endGroundTrick(s: RiderState, endedBy: 'release' | 'takeoff' | 'crash', events: RiderEvent[], t: Tuning | null, vx = s.vel.x, vz = s.vel.z): void {
  const kind = s.groundTrick;
  if (kind === null) return;
  if (s.groundTrickTime >= PHYS.groundTrickMinS) {
    const clean = t === null ? false : endedBy === 'takeoff' || boardOffsetDeg(s.heading, vx, vz) <= t.cleanLandingDeg;
    events.push({
      type: 'groundTrick',
      kind,
      nose: s.press > 0,
      durationS: s.groundTrickTime,
      angleDeg: (s.butter * 180) / Math.PI,
      clean,
      endedBy,
    });
  }
  s.groundTrick = null;
  s.groundTrickTime = 0;
  s.butter = 0;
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
  // Under a trick assist the steer held while charging is a spin wind-up, not a turn: it barely edges the board.
  // Open the tuck into a stronger carve at speed. Keep the shallow edge for fine
  // steering and on ice, where a deeper edge would just overload the snow.
  const charging = input.jump || s.popHold > 0;
  const drive = input.tuck && !charging && p.discipline === 'snowboard'
    ? smoothstep(9, 24, speed) * smoothstep(0.35, 1, Math.abs(steer)) * smoothstep(0.45, 0.95, grip)
    : 0;
  const edgeScale = (input.tuck ? 0.6 + 0.265 * drive : 1) * (charging ? (input.assist !== undefined ? 0.08 : 0.25) : 1);
  // Press: the pitch on the snow shifts the weight onto the nose (+) or the tail (-). On a pressed end the edge
  // barely holds, so the board runs straight, and a steer pivots it round that end instead of carving: a butter.
  // A press begun while an ollie charges only picks the end the pop comes off.
  const pitch = Number.isFinite(input.pitch) ? Math.max(-1, Math.min(1, input.pitch ?? 0)) : 0;
  const pressBefore = s.press;
  s.press = moveTowards(s.press, pitch, PHYS.pressRate, dt);
  const pressShare = smoothstep(0.3, 0.8, Math.abs(s.press));
  const pressed = Math.abs(s.press) > PHYS.pressMin * (s.groundTrick !== null ? 0.6 : 1);
  const trickOn = pressed && !braking && !ploughing && speed > 1 && (s.groundTrick !== null || !input.jump);
  const buttering = trickOn && !input.jump;
  const edgeTarget = (braking ? brakeEdge : ploughing ? 0 : steer * s.stance * p.maxEdge * edgeScale) * (buttering ? 1 - pressShare : 1);
  const building = Math.abs(edgeTarget) > Math.abs(s.edge) && Math.sign(edgeTarget) !== -Math.sign(s.edge);
  // Never faster than maxEdgeRate (250 degrees per second), and edge to edge the board rolls through its flat
  // base: a step that would cross over stops flat, and the next one starts the new edge from there.
  const edgeSpeed = Math.min(PHYS.maxEdgeRate, (building ? p.edgeRate : p.edgeRelease) * t.edgeResponse);
  const crossing = s.edge !== 0 && edgeTarget * s.edge < 0;
  s.edge = moveTowards(s.edge, crossing ? 0 : edgeTarget, edgeSpeed, dt);

  // Board yaw. A carving board turns along its arc at |vf| / R: the sidecut's
  // arc at low speed, the arc the rider's lean balances at speed. Over the grip
  // limit the travel line can only bend at aGrip / v; the board turns a little
  // faster than that (a skid) until the slip angle reaches maxSkidSlip.
  const radius = carveRadiusAt(s.edge, Math.abs(vf), n.y, p);
  const kappa = Number.isFinite(radius) ? Math.sign(s.edge) / radius : 0;
  // A scraping edge pushes as hard as the rider leans against it (brakeG body weights), whatever the
  // slope, up to what the set edge holds: so a rider can check their speed on a steep face too.
  const aGrip =
    (braking ? Math.min(p.brakeG * G, gripLimit(brakeEdge, n.y, p)) * grip : gripLimit(s.edge, n.y, p, grip)) *
    (buttering ? 1 - (1 - PHYS.pressGrip) * pressShare : 1);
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
  if (buttering) {
    // The board pivots round its pressed end: the steer sets the rate, fading at speed (butters are a slow-speed trick).
    const fade = 1 - (1 - PHYS.butterFadeShare) * smoothstep(PHYS.butterFadeStart, PHYS.butterFadeEnd, speed);
    yawRate = yawRate * (1 - pressShare) + steer * PHYS.butterRate * pressShare * fade;
  } else {
    // Pivot steering at walking pace, where the sidecut alone barely turns the board.
    const pivot = steer * p.pivotRate * (1 - smoothstep(p.pivotFadeStart, p.pivotFadeEnd, speed));
    // At walking pace a pivot still needs weight on the new edge. Avoid
    // reversing the nose instantly while the feet are rolling through flat.
    const pressure = p.discipline === 'snowboard' && !braking && !charging
      ? smoothstep(0, 0.22, s.edge * s.stance * Math.sign(steer))
      : 1;
    yawRate += pivot * edgeScale * pressure;
  }
  // A steered snowplough turns slowly, by weighting one ski, at any speed.
  if (ploughing) yawRate += steer * s.stance * p.ploughTurn * s.plough;
  if (braking && speed > 0.5) {
    // Hockey stop or skid turn: swing across the travel line to the side picked at the press.
    const travel = Math.atan2(vz, vx) + (s.stance < 0 ? Math.PI : 0);
    const target = travel + s.brakeSide * swingYaw;
    yawRate += wrapAngle(target - s.heading) * p.brakePivot;
  } else if (!buttering && slipNow > p.maxSkidSlip + 0.05 && speed > 1) {
    // Straighten the board after a hockey stop or a sketchy landing (not while a butter holds it round).
    const sign = Math.sign(vsNow * vf) || 1;
    yawRate += sign * p.alignRate * (slipNow - p.maxSkidSlip);
  }
  if (braking || buttering) s.landSnap = 0;
  if (s.landSnap > 0) {
    // Let the legs finish a clean alignment as they compress. The fraction
    // remaining follows smoothstep, so neither endpoint kicks the nose.
    if (speed > 1) {
      const off = wrapAngle(2 * (Math.atan2(vz, vx) - s.heading)) / 2;
      const remaining = smoothstep(0, PHYS.landSnapS, s.landSnap);
      const next = smoothstep(0, PHYS.landSnapS, s.landSnap - dt);
      yawRate += (off / dt) * (1 - next / remaining);
    }
    s.landSnap = s.landSnap > dt + 1e-9 ? s.landSnap - dt : 0;
  }
  s.heading += yawRate * dt;
  groundTrickStep(s, trickOn, yawRate, vx, vz, dt, events, t);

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
  // Past maxSkidSlip the board is sliding, not gripping: over slideSpan more of slip the sideways push falls from
  // the edge's grip to sliding friction (skidMu), so a board landed across the line slides out and slows.
  let aSide = aGrip;
  if (!braking && !buttering) {
    const slide = smoothstep(p.maxSkidSlip, p.maxSkidSlip + PHYS.slideSpan, slip);
    if (slide > 0) aSide += (Math.min(aGrip, PHYS.skidMu * G * n.y * grip) - aGrip) * slide;
  }
  const hold = PHYS.edgeHoldG * G * smoothstep(0, 0.25, Math.abs(s.edge));
  const wanted = Math.min(Math.abs(vs), Math.abs(vs) * (1 - Math.exp(-p.edgeGrip * dt)) + hold * dt);
  const removed = Math.min(wanted, aSide * dt);
  const saturated = wanted > aSide * dt * 0.999;
  const newVs = vs - Math.sign(vs) * removed;
  const removedSq = vs * vs - newVs * newVs;
  // A butter scrapes its sideways speed off without turning it along the board: the travel line holds while the board pivots.
  const efficiency = braking || buttering ? 0 : saturated || slip > 0.9 ? p.skidEfficiency : p.carveEfficiency;
  const dir = vf >= 0 ? 1 : -1;
  vf = dir * Math.sqrt(vf * vf + removedSq * efficiency);
  // Sideways acceleration the edge gave, towards the toe side when positive.
  const aLat = (-Math.sign(vs) * removed) / dt;
  vs = newVs;
  s.slipSpeed = Math.abs(vs);
  s.carveG = approach(s.carveG, aLat / G, 20, dt);
  // Skid: how far the board slips sideways past the drift a carve turning this fast has anyway (its yaw rate over
  // edgeGrip), or how far the carve asks past the grip limit.
  const overGrip = aGrip > 0 && !braking ? smoothstep(1, 1.5, aReq / aGrip) : 0;
  const drift = Math.abs(yawRate) / p.edgeGrip;
  const skidTarget = Math.max(smoothstep(0.08, 0.3, slip - drift), overGrip) * (speed > 1 ? 1 : speed);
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
  const crouchBefore = s.crouch;
  s.crouch = approach(s.crouch, input.tuck ? 1 : input.jump || s.popHold > 0 ? 0.8 : input.brake ? 0.35 : 0.15, 10, dt);
  const load = Math.hypot(1, s.carveG / Math.max(0.2, n.y));
  let decel = snowFriction(s.surface, speed, p) * G * n.y * load;
  decel += airDrag(s, speed, p);
  // Snowplough: the inside edges scrape across the travel line.
  if (ploughing) decel += s.plough * (p.ploughFriction * G * n.y * grip + p.ploughDrag * speed);
  // A butter pivots on the pressed end rather than scraping the whole edge across: less of the skid's drag.
  decel += p.skidDrag * G * s.skid * (braking ? 0 : 1) * (buttering ? 1 - 0.6 * pressShare : 1);
  if (t.capDrag > 0 && speed > t.capSpeed) decel += t.capDrag * (speed - t.capSpeed);
  if (speed > 1e-6) {
    const newSpeed = Math.max(0, speed - decel * dt);
    const k = newSpeed / speed;
    vx *= k;
    vy *= k;
    vz *= k;
    speed = newSpeed;
  }

  // Pumping (docs/PHYSICS.md, "Pump"): legs that extend against more than the static load add speed, legs that fold
  // under it give some back. Per unit mass, d(v^2 / 2) = (N/m - g ny) x d(extension), where the load N/m is
  // g ny + v^2 x (how fast the travel line curves up: + in a dip, - over a crest), plus the carve's sideways push.
  // So stand up out of a dip or through a carve, fold over a crest or at the edge change, and the rider flows faster.
  // An ollie's charge is left out: it is a load for the pop, and kicker approaches stay as they were.
  if (!input.jump && s.charge === 0 && s.popHold === 0 && speed > 2) {
    const extend = (crouchBefore - s.crouch) * PHYS.legTravel;
    if (extend !== 0) {
      const horiz = Math.hypot(vx, vz);
      let bend = 0;
      if (horiz > 1) {
        const dx = vx / horiz;
        const dz = vz / horiz;
        const look = Math.max(PHYS.takeoffLookM, horiz * dt * 1.5);
        const ahead = ground.normalAt(s.pos.x + dx * look, s.pos.z + dz * look, scratchAhead);
        bend = (pitchAlong(ahead, dx, dz) - pitchAlong(n, dx, dz)) / look;
      }
      const gN = G * n.y;
      const aLat = s.carveG * G;
      const load = Math.max(-gN, Math.min(PHYS.pumpMaxG * G, speed * speed * bend + Math.hypot(gN, aLat) - gN));
      const newSpeed = Math.sqrt(Math.max(0, speed * speed + 2 * load * extend * t.pumpGain));
      const k = newSpeed / speed;
      vx *= k;
      vy *= k;
      vz *= k;
      s.pumped += newSpeed - speed;
      speed = newSpeed;
    }
  }

  // Ollie: charge while held (a held steer winds up a spin, a held pitch a flip), pop on release.
  // `throwShare` is how hard the wind-ups are thrown if the rider leaves the snow this step: a full pop
  // throws them whole, a tap 0.7 of them; riding off a lip while still charging throws them at the charge so far.
  // The pop comes off the end the weight is on: the end pressed when the charge began, kept for the whole charge,
  // else the end pressed now; the tail by default. A nose pop is a nollie. The pitch held while charging still winds
  // a flip up, as the tricks contract says: let it go before the pop for a nollie without one.
  //
  // Lip pop (docs/PHYSICS.md, "Ollie"): let go up to PHYS.lipPopWindowS before the snow would throw the rider off a
  // lip or a roller's crest, the pop waits for that edge and goes off there, PHYS.lipPopBonus harder. While it waits
  // the legs stay loaded and the wind-ups stay wound; the take-off below fires it if the lip throws the rider first,
  // else it fires once the time is up (the rider is at the crest), or at a fresh press.
  let popped = false;
  let pop = 0;
  let throwShare = 0;
  let chargeAtPop = 0;
  if (s.popHold > 0) {
    throwShare = 0.7 + 0.3 * s.popCharge;
    chargeAtPop = s.popCharge;
    s.popHold -= dt;
    if (s.popHold <= 0 || input.jump) {
      pop = s.popSpeed;
      popped = true;
      s.popHold = 0;
    }
  } else if (input.jump) {
    if (s.charge === 0) s.chargePress = pressBefore;
    s.charge = Math.min(1, s.charge + dt / p.ollieChargeTime);
    if (input.assist !== undefined) {
      // Trick control: the wind-up builds with the time held (a stick part way over builds it slower), and its size is
      // the rotation tier the take-off commits to (spinTierOf, flipTierOf). Let go, it stays wound until the pop.
      s.windup = Math.max(-1, Math.min(1, s.windup + (steer * dt) / TRICK.spinWindS));
      s.flipWindup = Math.max(-1, Math.min(1, s.flipWindup + (pitch * dt) / TRICK.flipWindS));
    } else {
      s.windup = moveTowards(s.windup, steer, p.windupRate, dt);
      s.flipWindup = moveTowards(s.flipWindup, pitch, p.windupRate, dt);
    }
    const end = Math.abs(s.chargePress) > 0.3 ? s.chargePress : s.press;
    s.popEnd = Math.abs(end) > 0.3 ? Math.sign(end) : -1;
    throwShare = 0.7 + 0.3 * s.charge;
    chargeAtPop = s.charge;
  } else if (s.charge > 0) {
    const full = t.ollieBase + t.ollieCharge * s.charge;
    throwShare = 0.7 + 0.3 * s.charge;
    chargeAtPop = s.charge;
    const lip = lipAhead(ground, s.pos.x, s.pos.z, vx, vz, speed, G, dt);
    if (lip >= 0) {
      // Two steps of slack, so the take-off rule (which reads half a metre ahead) gets to fire it at the lip.
      s.popHold = lip + 2 * dt;
      s.popSpeed = full + PHYS.lipPopBonus;
      s.popCharge = s.charge;
    } else {
      pop = full;
      popped = true;
    }
    s.charge = 0;
  } else {
    s.windup = moveTowards(s.windup, 0, p.windupRate * 1.5, dt);
    s.flipWindup = moveTowards(s.flipWindup, 0, p.windupRate * 1.5, dt);
    s.popEnd = 0;
    s.chargePress = 0;
  }

  // Skis: as a turn starts (the steer commits to the other side), the pole on
  // the inside of it reaches forward; its tip touches the snow poleLead later,
  // beside the ski tips, about when the edges change over.
  if (popped) {
    vx += n.x * pop;
    vy += n.y * pop;
    vz += n.z * pop;
  }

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
    beginAir(s, f, n, steer, pitch, ground, events, true, throwShare, chargeAtPop, p, t, input.assist, false);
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
      // A lip pop waiting for this lip goes off now.
      const lipPop = s.popHold > 0;
      if (lipPop) {
        s.vel.x += n.x * s.popSpeed;
        s.vel.y += n.y * s.popSpeed;
        s.vel.z += n.z * s.popSpeed;
        s.popHold = 0;
      }
      // Still charging as the lip throws the rider: the pop may yet come (TRICK.popBufferS).
      beginAir(s, f, n, steer, pitch, ground, events, lipPop, throwShare, chargeAtPop, p, t, input.assist, !lipPop && input.jump);
      return;
    }
  }

  // On the snow: the rider sits on the drawn triangles.
  s.pos.x = nx;
  s.pos.z = nz;
  s.pos.y = groundY;
}

/**
 * The landing spring: the centre of mass sunk `absorb` metres into the legs, a damped spring of PHYS.absorbHz and
 * PHYS.absorbZeta back to 0 (semi-implicit Euler, stable at the 120 Hz step), held to the legs' travel.
 */
function stepAbsorb(s: RiderState, dt: number): void {
  if (s.absorb === 0 && s.absorbVel === 0) return;
  const w = 2 * Math.PI * PHYS.absorbHz;
  s.absorbVel += (-w * w * s.absorb - 2 * PHYS.absorbZeta * w * s.absorbVel) * dt;
  s.absorb += s.absorbVel * dt;
  if (s.absorb > PHYS.legTravel) {
    s.absorb = PHYS.legTravel;
    s.absorbVel = Math.min(0, s.absorbVel);
  } else if (s.absorb < -0.1) {
    s.absorb = -0.1;
    s.absorbVel = Math.max(0, s.absorbVel);
  }
  if (Math.abs(s.absorb) < 1e-5 && Math.abs(s.absorbVel) < 1e-4) {
    s.absorb = 0;
    s.absorbVel = 0;
  }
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
 * while charging) are thrown by `throwShare` (0 when the rider was not charging), a `steer` held at the take-off adds
 * to the spin, and the rider carries `lipShare` of the snow's own rotation under them about the body's somersault
 * axis: on skis a ramp curling up throws a back flip and a roll falling away a front flip; on a board (standing
 * sideways) it is a lip twisted across the board that throws a somersault. The legs soak up most of the part about the cartwheel axis (the curl of a straight
 * kicker, for a board): PHYS.lipCartwheelShare of it is thrown as roll. `f` is the board's nose in the snow's plane,
 * `n` the snow's normal under the rider.
 */
function beginAir(
  s: RiderState,
  f: Vec3Like,
  n: Vec3Like,
  steer: number,
  pitch: number,
  ground: Ground,
  events: RiderEvent[],
  ollie: boolean,
  throwShare: number,
  charge: number,
  p: Phys,
  t: Tuning,
  assist: LandingMode | undefined,
  chargingOff: boolean,
): void {
  endGroundTrick(s, 'takeoff', events, t);
  const windup = s.windup;
  const flipWindup = s.flipWindup;
  const nollie = ollie && s.popEnd > 0;
  s.mode = 'air';
  s.airTime = 0;
  s.spin = 0;
  s.turnSide = 0;
  // The spin is set here, as a rider sets it on the lip: the wind-up (a steer held while charging) is thrown by
  // throwShare, and a steer held now turns the shoulders off the lip as well (PHYS.spinSteerShare), together up to
  // the momentum cap. In the air only a small torque can add to it (stepAir).
  const thrown = (throwShare > 0 ? s.windup * PHYS.windupShare * throwShare : 0) + steer * PHYS.spinSteerShare;
  s.spinRate = Math.max(-1, Math.min(1, thrown)) * (PHYS.spinRate / PHYS.spinInertiaRatio);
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
  s.assist = assist ?? null;
  s.spinTarget = 0;
  s.flipTarget = 0;
  s.spinAlign = 0;
  s.rotEffort = 0;
  s.popTiming = ollie ? 1 : TRICK.rollOffTiming;
  s.trickSteer = Math.abs(steer) > TRICK.intentMin ? Math.sign(steer) : 0;
  s.trickPitch = Math.abs(pitch) > TRICK.intentMin ? Math.sign(pitch) : 0;
  s.popLate = s.assist !== null && chargingOff ? TRICK.popBufferS : 0;
  if (s.popLate > 0) s.popCharge = charge;
  s.spinDone = false;
  s.spotting = 0;
  if (s.assist !== null) planTakeoff(s, windup, flipWindup, steer, ground, p, t);
  events.push({ type: 'takeoff', ollie, speed: speedOf(s), nollie, charge, pumped: s.pumped });
  s.pumped = 0;
}

/**
 * Seconds until a ballistic point at (x, y, z) with velocity v meets the drawn ground (drag ignored), refined by
 * Newton's method from `guess` (the last step's answer, a step on): a trick plan needs the touchdown to a few
 * milliseconds, which fallTime's fixed iteration does not reach over a slope falling away. Falls back to fallTime when
 * the guess is not usable.
 */
function landingIn(ground: Ground, x: number, y: number, z: number, vx: number, vy: number, vz: number, g: number, guess: number): number {
  const gap = (t: number): number => y + vy * t - 0.5 * g * t * t - ground.heightAt(x + vx * t, z + vz * t);
  let t = guess;
  if (!(t > 0) || !(t < 5)) return fallTime(ground, x, y, z, vx, vy, vz, g);
  for (let k = 0; k < 4; k++) {
    const h = 1e-3;
    const f = gap(t);
    const d = (gap(t + h) - gap(t - h)) / (2 * h);
    if (!(d < -1e-3)) return fallTime(ground, x, y, z, vx, vy, vz, g);
    const next = t - f / d;
    if (Math.abs(next - t) < 1e-5) return Math.max(0, next);
    t = Math.max(0, next);
  }
  return t;
}

/**
 * Seconds a ballistic point leaving (x, y, z) at v stays above the drawn ground (drag ignored), sampled every 1/120 s
 * from 0.05 s on and refined between the last two samples; 5 s at most. Unlike fallTime it starts at the snow.
 */
function airTimeAhead(ground: Ground, x: number, y: number, z: number, vx: number, vy: number, vz: number, g: number): number {
  const step = 1 / 120;
  let prevT = 0.05;
  let prevH = y + vy * prevT - 0.5 * g * prevT * prevT - ground.heightAt(x + vx * prevT, z + vz * prevT);
  if (prevH <= 0) return prevT;
  for (let k = 1; prevT + step <= 5; k++) {
    const tk = 0.05 + k * step;
    const h = y + vy * tk - 0.5 * g * tk * tk - ground.heightAt(x + vx * tk, z + vz * tk);
    if (h <= 0) return prevT + (step * prevH) / (prevH - h);
    prevT = tk;
    prevH = h;
  }
  return 5;
}

/**
 * The take-off under a trick assist (docs/PHYSICS.md, "Trick control"): the wind-up's tier, or a half turn for a firm
 * steer at the lip with none, cut to the largest tier the predicted air can turn at the fastest rate; the rotation is
 * thrown at the rate that lands it at the predicted touchdown, with the board on the travel line. The rider takes the
 * lip's own rotation into the legs. Manual plans nothing: the wind-up throws a rate in proportion (a full one the
 * fastest), and the rider has to have judged the air.
 */
function planTakeoff(s: RiderState, windup: number, flipWindup: number, steer: number, ground: Ground, p: Phys, t: Tuning): void {
  const air = airTimeAhead(ground, s.pos.x, s.pos.y, s.pos.z, s.vel.x, s.vel.y, s.vel.z, p.gravity);
  s.landEta = air;
  s.rollRate = 0;
  if (s.assist === 'manual') {
    // The wind-up's tiers turn in TRICK.manualAirS (a lip steer with none, a half turn): air longer or shorter than that
    // is the rider's to make up in the air.
    const spinTurns = windup !== 0 ? Math.sign(windup) * Math.max(1, Math.abs(windup) * TRICK.spinTiers) : Math.abs(steer) >= TRICK.lipSteerMin ? Math.sign(steer) : 0;
    s.spinRate = Math.max(-PHYS.spinRate, Math.min(PHYS.spinRate, (spinTurns * Math.PI) / TRICK.manualAirS));
    const flips = flipWindup !== 0 ? Math.sign(flipWindup) * Math.max(1, Math.abs(flipWindup) / TRICK.doubleFlipWindup) : 0;
    s.flipRate = Math.max(-PHYS.flipRate, Math.min(PHYS.flipRate, (flips * 2 * Math.PI) / TRICK.manualAirS));
    return;
  }
  const te = air;
  let tier = spinTierOf(windup);
  let dir = Math.sign(windup);
  if (tier === 0 && Math.abs(steer) >= TRICK.lipSteerMin) {
    tier = 1;
    dir = Math.sign(steer);
  }
  // The wind-up is the skilled path: it may commit anything the fastest spin can turn by touchdown. A tier that leaves
  // time to stop TRICK.spotLeadS early is front-loaded (rotationRate); a bigger one spins flat out and lands late.
  while (tier > 0 && tier * Math.PI > PHYS.spinRate * te) tier--;
  const travel = Math.atan2(s.vel.z, s.vel.x);
  s.spinAlign = Math.hypot(s.vel.x, s.vel.z) > 1 ? wrapAngle(2 * (s.heading - travel)) / 2 : 0;
  s.spinTarget = tier > 0 ? dir * tier * Math.PI : 0;
  // The lip throws the spin at its cruising rate at once (no spin-up): front-loaded, it stops TRICK.spotLeadS early.
  const spinAccel = TRICK.spinAccel * t.airControl;
  s.spinRate = tier > 0 ? rotationRate(s.spinTarget - s.spinAlign, te, TRICK.spinMinRate, PHYS.spinRate, spinAccel, 0) : 0;
  let flips = flipTierOf(flipWindup);
  while (flips > 0 && flips * 2 * Math.PI > PHYS.flipRate * te) flips--;
  s.flipTarget = flips > 0 ? Math.sign(flipWindup) * flips * 2 * Math.PI : 0;
  s.flipRate = flips > 0 ? rotationRate(s.flipTarget, te, 0, PHYS.flipRate, TRICK.flipAccel * t.airControl, 0) : 0;
}

/**
 * The rate (rad/s, signed) a front-loaded rotation wants with `remaining` radians still to turn and `time` seconds to
 * touchdown: the steady rate that covers it and stops (at `accel`) TRICK.spotLeadS before touchdown, at least `minRate`
 * and at most `maxRate`, never faster than it can still stop on the target from; but at least what reaching the target
 * by touchdown needs, so a rotation short of time lands still turning rather than short. In the air the stop is taken
 * in steps of `dt` (it never asks for more than the rest in one step; 0 at the take-off: no step cap), and the last
 * ROTATION_DONE radians are left alone.
 */
function rotationRate(remaining: number, time: number, minRate: number, maxRate: number, accel: number, dt: number): number {
  const d = Math.abs(remaining);
  if (d < ROTATION_DONE) return 0;
  const span = time - TRICK.spotLeadS;
  // Cover d in span with a stop at the end: d = v span - v^2 / (2 accel).
  const disc = span * span - (2 * d) / accel;
  let cruise = span > 1e-3 && disc >= 0 ? accel * (span - Math.sqrt(disc)) : maxRate;
  cruise = Math.max(minRate, Math.min(maxRate, cruise));
  const stopping = Math.min(Math.sqrt(2 * accel * d), dt > 0 ? d / dt : Infinity);
  const late = d / Math.max(dt > 0 ? dt : 1e-3, time);
  return Math.sign(remaining) * Math.min(maxRate, Math.max(Math.min(cruise, stopping), late));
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

  // A late pop (trick control's input buffer): a charging ollie let go within TRICK.popBufferS of riding off a lip
  // still pops, along the lip's normal, at the charge it had (no lip bonus). The plan re-aims on the longer air.
  if (s.popLate > 0) {
    if (!input.jump) {
      const pop = t.ollieBase + t.ollieCharge * s.popCharge;
      s.vel.x += s.normal.x * pop;
      s.vel.y += s.normal.y * pop;
      s.vel.z += s.normal.z * pop;
      s.popLate = 0;
      s.popTiming = TRICK.latePopTiming;
    } else s.popLate = Math.max(0, s.popLate - dt);
  }

  // Grabs: held from the press until release; holding one steadies the spin. Under a trick assist a grab shows at
  // once and holds at least TRICK.grabMinHoldS, so a tap of the key is still a grab. Auto and Assisted let it go
  // TRICK.grabReleaseS before the predicted touchdown (and take none after), so the rider opens up for the landing.
  const letGo = (s.assist === 'auto' || s.assist === 'assisted') && s.landEta > 0 && s.landEta < TRICK.grabReleaseS;
  const grabHeld = s.assist !== null && s.grab !== null && s.grabTime < TRICK.grabMinHoldS;
  if ((input.grab || grabHeld) && !letGo) {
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
  const spinGain0 = inertiaGain(s.armsIn, PHYS.spinInertiaRatio);
  const flipGain0 = inertiaGain(s.tight, p.flipInertiaRatio);
  // Time to touchdown, from where the body is now (the rotations below move it by a step at most).
  const upBefore = 1 - 2 * (s.airTilt.x * s.airTilt.x + s.airTilt.z * s.airTilt.z);
  const pivotY = s.pos.y + PHYS.comHeight * (1 - upBefore);
  const toLand =
    s.assist !== null
      ? // A plan aims at the touchdown of the upright rider it will land as (the board at pos), not the one turning now.
        (s.landEta = landingIn(ground, s.pos.x, s.pos.y, s.pos.z, s.vel.x, s.vel.y, s.vel.z, G, s.landEta - dt))
      : fallTime(ground, s.pos.x, pivotY, s.pos.z, s.vel.x, s.vel.y, s.vel.z, G);
  // The rotation this step: the raw momentum model, or the trick assist's plan (docs/PHYSICS.md, "Trick control").
  const spinBefore = s.spinRate;
  const flipBefore = s.flipRate;
  if (s.assist !== null) assistedAir(s, steer, pitch, input, toLand, dt, t, ground);
  else rawAir(s, steer, pitch, pushing, spinGain0, flipGain0, input, toLand, dt, p, t);
  // Style: with no plan (Manual, the raw model) every change of rate in the air is a correction; Auto and Assisted
  // count their corrections in assistedAir.
  if (s.assist === null || s.assist === 'manual') s.rotEffort += Math.abs(s.spinRate - spinBefore) + Math.abs(s.flipRate - flipBefore);
  // For the animator: the spin has stopped (on its target, under a plan), and the rider opens up to spot the landing
  // once every rotation has stopped and no grab is held.
  const planned = s.assist === 'auto' || s.assist === 'assisted';
  const spinStill = Math.abs(s.spinRate) < TRICK.doneRate;
  s.spinDone = planned ? spinStill && Math.abs(s.spinTarget - (s.spin + s.spinAlign)) < (TRICK.magnetMinDeg * Math.PI) / 180 : spinStill;
  const opened = s.spinDone && Math.abs(s.flipRate) < TRICK.doneRate && Math.abs(s.rollRate) < TRICK.doneRate && s.grab === null;
  s.spotting = approach(s.spotting, opened ? 1 : 0, TRICK.spottingRate, dt);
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
  // Auto saves a flip or roll that comes round within TRICK.autoSaveDeg of a whole turn: the rider gets the board under
  // them (sketchy at worst), so the head does not plant either.
  const autoSave = s.assist === 'auto' && offTurnDeg(s.flip) <= TRICK.autoSaveDeg + LIMIT_SLACK_DEG && offTurnDeg(s.roll) <= TRICK.autoSaveDeg + LIMIT_SLACK_DEG;
  const headDown = !autoSave && up.y < 0.2 && s.pos.y + c + headUp * up.y <= ground.heightAt(hx, hz);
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
    s.absorbVel = Math.max(s.absorbVel, s.landImpact);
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
  // Auto's save lands anything it covers no worse than the edge of sketchy: upright and across the line alike.
  const uprightRaw = uprightErrorDeg(up, n);
  const uprightErr = autoSave ? Math.min(uprightRaw, t.uprightCrashDeg) : uprightRaw;
  const vn = dot(s.vel, n);
  const impact = Math.max(0, -vn);
  const tx = s.vel.x - n.x * vn;
  const ty = s.vel.y - n.y * vn;
  const tz = s.vel.z - n.z * vn;
  const tSpeed = Math.hypot(tx, ty, tz);
  const offsetRaw = tSpeed > 1 ? boardOffsetDeg(s.heading, tx, tz) : 0;
  const offset = s.assist === 'auto' ? Math.min(offsetRaw, t.crashYawDeg) : offsetRaw;
  const grab = s.bestGrabTime >= PHYS.minGrabTime ? s.bestGrab : null;
  const grabTime = grab ? s.bestGrabTime : 0;
  const stillGrabbing = s.grab !== null;
  const inversions = s.inversions;
  const offAxisTime = s.offAxisTime;
  s.grab = null;
  s.grabTime = 0;
  s.landImpact = impact;
  s.sinceLand = 0;
  s.pumped = 0;
  // The legs take the impact: the body sinks and springs back (stepAbsorb), the harder the further.
  s.absorbVel = Math.max(s.absorbVel, impact);

  if (impact > t.crashImpact || offset > t.crashYawDeg || uprightErr > t.uprightCrashDeg) {
    // Over the crash impact is 'impact'; a flip that came down short of upright is 'under-rotated'; anything else
    // (over-rotated, sideways, the board across the travel line) is 'misaligned'.
    const reason = impact > t.crashImpact ? 'impact' : uprightErr > t.uprightCrashDeg && underRotated(s.flip) ? 'under-rotated' : 'misaligned';
    crashOut(s, tx * 0.5, ty * 0.5, tz * 0.5);
    events.push({ type: 'crash', reason, airTime, spinDeg, flipDeg });
    return;
  }

  // Lined up and upright to the slope is clean; between clean and a crash it is sketchy. Still holding the grab at
  // touchdown halves the yaw tolerance with no plan (Manual, the raw model); Auto and Assisted let go of it in time.
  const halveForGrab = stillGrabbing && s.assist !== 'auto' && s.assist !== 'assisted';
  const yawClean = t.cleanLandingDeg * (halveForGrab ? 0.5 : 1);
  const clean = offset <= yawClean && uprightErr <= t.uprightCleanDeg;
  // Past softImpact the landing is hard: the board wobbles.
  const hardness = Math.max(0, Math.min(1, (impact - t.softImpact) / Math.max(0.1, t.crashImpact - t.softImpact)));
  const hard = impact > t.softImpact;
  // Speed along the slope: the legs soak up half the soft limit for free, then the loss grows with the impact up to
  // PHYS.landImpactLoss at the crash limit; a sketchy landing loses 15 to 30 percent more, the further into the
  // sketchy band the worse. A clean, soft landing keeps all of it.
  const free = 0.5 * t.softImpact;
  const impactShare = Math.max(0, Math.min(1, (impact - free) / Math.max(0.1, t.crashImpact - free)));
  let keep = 1 - PHYS.landImpactLoss * impactShare;
  let sketch = 0;
  if (!clean) {
    const yawShare = (offset - yawClean) / Math.max(1, t.crashYawDeg - yawClean);
    const uprightShare = (uprightErr - t.uprightCleanDeg) / Math.max(1, t.uprightCrashDeg - t.uprightCleanDeg);
    sketch = Math.max(0, Math.min(1, Math.max(yawShare, uprightShare)));
    keep -= PHYS.sketchyLossMin + (PHYS.sketchyLossMax - PHYS.sketchyLossMin) * sketch;
  }
  keep = Math.max(0, keep);
  s.vel.x = tx * keep;
  s.vel.y = ty * keep;
  s.vel.z = tz * keep;
  if (hard) s.skid = Math.max(s.skid, 0.5 + 0.5 * hardness);
  s.wobble = Math.max(s.wobble, clean ? 0 : 0.5 + 0.5 * sketch, hard ? 0.4 + 0.6 * hardness : 0);
  s.landSnap = clean ? PHYS.landSnapS : 0;
  // The legs fold to soak it up, the more the harder the landing.
  s.crouch = Math.max(s.crouch, Math.min(1, 0.55 + impact / Math.max(1, t.crashImpact)));
  const f = boardForward(s.heading, n, scratchF);
  const stanceNow = dot(s.vel, f) >= 0 ? 1 : -1;
  s.stance = stanceNow;
  s.mode = 'ground';
  s.spinRate = 0;
  const spin = s.spin;
  const assist = s.assist;
  const turned = Math.abs(s.spin) + Math.abs(s.flip) + Math.abs(s.roll);
  const smooth = turned > 0.5 ? 1 / (1 + s.rotEffort / Math.max(2, turned)) : 1;
  const timing = s.popTiming;
  clearAirRotation(s);
  events.push({
    type: 'land',
    clean,
    spinDeg,
    airTime,
    switched: stanceNow !== s.takeoffStance,
    offsetDeg: offsetRaw,
    grab,
    grabTime,
    impact,
    retained: keep,
    hard,
    flipDeg,
    rollDeg,
    inversions,
    offAxis: offAxisTime >= PHYS.offAxisS && spinDeg >= 180 && (Math.abs(flipDeg) >= 180 || Math.abs(rollDeg) >= 180),
    takeoffStance: s.takeoffStance,
    // Frontside: a regular rider riding forwards turns the chest (the toe side) downhill first, so the heading falls.
    spinSignedDeg: signedHalfTurnsDeg(-spin * s.takeoffStance),
    ...(assist !== null ? { assist, smooth, timing } : {}),
  });
  s.spin = 0;
  s.airTime = 0;
}

/**
 * The raw momentum model's rotation for one air step (no trick assist): the take-off set the angular momentum, the
 * body's tightness turns it faster or slower, the steer and pitch add a small torque, a let-go spin or a thrown flip
 * settles, and the landing assist eases the last degrees by the realism's amounts.
 */
function rawAir(
  s: RiderState,
  steer: number,
  pitch: number,
  pushing: number,
  spinGain0: number,
  flipGain0: number,
  input: RiderInput,
  toLand: number,
  dt: number,
  p: Phys,
  t: Tuning,
): void {
  let tightTarget = Math.max(s.grab !== null ? 1 : input.tuck ? 0.75 : 0, t.autoTuck * pushing);
  // A thrown flip, let go or pushed on (no grab or tuck): the rider spots the landing and tucks just enough to
  // bring it round to the next whole turn by touchdown, if a full tuck can reach it (open, it would come up short).
  // Pushing on, they tuck at least that much, and all the way if even that falls short. A flip already past the
  // turn stays open. Only a deliberate flip counts (PHYS.flipSettleShare of the momentum cap).
  const flipOpen = s.flipRate / flipGain0;
  const flipCap0 = PHYS.flipRate / p.flipInertiaRatio;
  const along = pitch === 0 || pitch * flipOpen > 0;
  if (along && s.grab === null && !input.tuck && Math.abs(flipOpen) >= PHYS.flipSettleShare * flipCap0 && toLand > dt) {
    // Aimed a moment early: the tuck takes time to come in, and the board meets the snow before the pivot would.
    const left = Math.max(dt, toLand - PHYS.flipSettleLeadS);
    const loose = s.flip + flipOpen * left;
    const turns = loose / (2 * Math.PI);
    const next = 2 * Math.PI * (flipOpen > 0 ? Math.ceil(turns) : Math.floor(turns));
    const need = (next - s.flip) / (flipOpen * left);
    if (next !== 0 && need >= 1 && need <= p.flipInertiaRatio) {
      tightTarget = Math.max(tightTarget, (1 - 1 / need) / (1 - 1 / p.flipInertiaRatio));
    } else if (next !== 0 && need > p.flipInertiaRatio && pitch !== 0) {
      tightTarget = 1;
    }
  }
  s.tight = approach(s.tight, tightTarget, PHYS.tightRate, dt);
  s.armsIn = approach(s.armsIn, s.grab !== null ? 1 : 0, PHYS.tightRate, dt);
  const spinGain = inertiaGain(s.armsIn, PHYS.spinInertiaRatio);
  const flipGain = inertiaGain(s.tight, p.flipInertiaRatio);
  s.spinRate *= spinGain / spinGain0;
  s.flipRate *= flipGain / flipGain0;
  s.rollRate *= flipGain / flipGain0;

  // Spin: the take-off set its angular momentum (beginAir). In the air the steer adds only a small torque
  // (PHYS.spinAirAccel x Tuning.airControl), up to the momentum cap the way it pushes; against the spin it checks it.
  // Let go, the rider spends the same torque settling the spin on the half turn (board on the travel line, forwards
  // or switch) nearest to where it would touch down, so a let-go spin comes round to a landable angle when it can.
  // A grab locks the spin (the arms are busy) and pulls it in.
  if (s.grab === null) {
    const accel = PHYS.spinAirAccel * t.airControl * spinGain;
    if (steer !== 0) {
      const cap = (PHYS.spinRate / PHYS.spinInertiaRatio) * spinGain;
      let next = s.spinRate + steer * accel * dt;
      // Steering the way it already spins never slows a spin, nor takes it past the cap.
      if (Math.sign(next) === Math.sign(steer) && Math.abs(next) > cap) next = Math.sign(next) * Math.max(cap, Math.abs(s.spinRate));
      s.spinRate = next;
    } else {
      s.spinRate = settledSpin(s, accel, toLand, dt);
    }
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
  s.flip += s.flipRate * dt;
  s.roll += s.rollRate * dt;

  // The landing assist: in the last moments before touchdown the rider spots the landing and eases the last few
  // degrees of the flip and roll onto the nearest whole turn (Tuning.landAssistDeg at most), if that is near enough
  // to bring inside the crash tolerance.
  if (toLand < PHYS.landAssistS && t.landAssistDeg > 0) {
    const most = ((t.landAssistDeg * Math.PI) / 180) * (dt / PHYS.landAssistS);
    // Anything it can bring inside the crash tolerance: at the default a flip about 300 degrees round lands sketchy.
    const near = ((t.uprightCrashDeg + t.landAssistDeg) * Math.PI) / 180;
    const flipLeft = s.flip - 2 * Math.PI * Math.round(s.flip / (2 * Math.PI));
    const rollLeft = s.roll - 2 * Math.PI * Math.round(s.roll / (2 * Math.PI));
    if (Math.abs(flipLeft) < near) s.flip -= Math.sign(flipLeft) * Math.min(Math.abs(flipLeft), most);
    if (Math.abs(rollLeft) < near) s.roll -= Math.sign(rollLeft) * Math.min(Math.abs(rollLeft), most);
  }
  // The same for the spin: the rider spots the landing and sets the board on the travel line, forwards or switch
  // (Tuning.spinAssistDeg at most), if the spin as it is going would touch down within the crash tolerance of it. It
  // reads where the board will be at touchdown, so a spin passing through a lined-up angle on its way round is left
  // alone; a keyboard spin let go a little early or late still comes round; one far off is not saved.
  const horizV = Math.hypot(s.vel.x, s.vel.z);
  if (toLand < PHYS.landAssistS && t.spinAssistDeg > 0 && horizV > 1) {
    const most = ((t.spinAssistDeg * Math.PI) / 180) * (dt / PHYS.landAssistS);
    // Anything the assist can bring inside the clean tolerance.
    const near = ((t.spinAssistDeg + t.cleanLandingDeg) * Math.PI) / 180;
    // The yaw still to come: the spin keeps its momentum (a let-go spin's settle is already aiming it).
    const coming = s.spinRate * toLand;
    // How far the board will be off the travel line at touchdown, folded onto -90..90 degrees (forwards and switch
    // are both lined up).
    const off = wrapAngle(2 * (s.heading + coming - Math.atan2(s.vel.z, s.vel.x))) / 2;
    if (Math.abs(off) < near) {
      const ease = Math.sign(off) * Math.min(Math.abs(off), most);
      s.heading -= ease;
      s.spin -= ease;
    }
  }
}

/**
 * Where a held direction moves one rotation's target (trick control, docs/PHYSICS.md). Angles are in tier space (a
 * whole number of `step`s is landable). Held the way the rotation turns (or with nothing turning yet), the target goes
 * on to the tier at least `ahead` in front of the rotation while that tier is within `paced` of it (the spin's hold
 * pace; null: anything the rotation can still reach by touchdown). A fresh press asks for one tier more, anything it can
 * still reach by touchdown, so a tap always turns at least a half turn when there is air for one; in Auto (`auto`) a
 * fresh press asks straight away for the largest tier the hold pace allows. Held against the rotation, the target comes
 * back to the tier nearest to where the hardest check would stop it. `tweak` is the held side when the press could not
 * move the target (a shifty or a poke), else 0.
 */
function retarget(
  angle: number,
  rate: number,
  target: number,
  dir: number,
  fresh: boolean,
  time: number,
  accel: number,
  maxRate: number,
  step: number,
  ahead: number,
  paced: number | null,
  auto: boolean,
): { target: number; tweak: number } {
  if (dir === 0) return { target, tweak: 0 };
  const turning = target !== 0 ? Math.sign(target) : Math.abs(rate) > 0.5 ? Math.sign(rate) : dir;
  if (dir === turning) {
    const a = dir * angle;
    const g = dir * target;
    const fast = a + maxTravel(dir * rate, time, accel, maxRate) * TRICK.reachMargin;
    const held = paced === null ? fast : Math.min(fast, a + paced);
    let want = g;
    const next = step * Math.ceil((a + ahead) / step - 1e-9);
    if (next <= held) want = Math.max(want, next);
    if (fresh) {
      let more = auto ? Math.max(g + step, step * Math.floor(held / step + 1e-9)) : g + step;
      while (more > g && more > fast) more -= step;
      want = Math.max(want, more);
    }
    // A press that moved nothing shows as a shifty or a poke: a fresh one at once, a held one once the rotation has
    // nearly come round (a held key mid-spin is the hold pace, not a tweak).
    return want > g ? { target: dir * want, tweak: 0 } : { target, tweak: fresh || g - a < step / 4 ? dir : 0 };
  }
  const a = turning * angle;
  const g = turning * target;
  const v = Math.max(0, turning * rate);
  // The nearest tier the rotation can still stop on (braking as hard as it can, it ends at `stop`); a counter that
  // cannot take a tier off shows as a counter-shifty instead.
  const stop = a + Math.min(v * time, accel > 0 ? (v * v) / (2 * accel) : v * time);
  const lower = step * Math.ceil(stop / step - 0.02);
  return lower < g ? { target: turning * lower, tweak: 0 } : { target, tweak: dir };
}

/** Auto: a target the rotation can no longer reach comes back, tier by tier, to one it can (never behind the rotation's nearest tier). */
function reachableTarget(angle: number, rate: number, target: number, time: number, accel: number, maxRate: number, step: number): number {
  const side = Math.sign(target);
  if (side === 0) return target;
  const a = side * angle;
  const floor = step * Math.round(a / step);
  let g = side * target;
  const reach = maxTravel(side * rate, time, accel, maxRate);
  while (g - step >= floor && g - a > reach) g -= step;
  return side * g;
}

/**
 * Where a planned rotation (Auto, Assisted) will be at touchdown, `toLand` seconds away, inside the magnetism's window
 * (windowRate: it brakes at `brake`, speeds up or turns back only at `trim`). Held in a check it stops as hard as it
 * can; turning away from its target it stops, then trims back; otherwise it gets to its target or as far as the trim
 * carries it.
 */
function plannedEnd(angle: number, rate: number, target: number, checking: boolean, toLand: number, brake: number, trim: number, maxRate: number): number {
  const d = target - angle;
  const stopS = Math.abs(rate) / brake;
  const stopAt = angle + Math.sign(rate) * Math.min(Math.abs(rate) * toLand, (rate * rate) / (2 * brake));
  if (checking) return stopAt;
  if (rate !== 0 && Math.sign(d) !== Math.sign(rate)) {
    const back = target - stopAt;
    return stopAt + Math.sign(back) * Math.min(Math.abs(back), maxTravel(0, toLand - stopS, trim, maxRate));
  }
  return angle + Math.sign(d) * Math.min(Math.abs(d), maxTravel(Math.abs(rate), toLand, trim, maxRate));
}

/**
 * One step of a planned rate inside the magnetism's window: towards `want`, at `brake` while that only slows the
 * rotation the way it turns (or stops it before turning back), at `trim` for anything else (starting it, speeding it up).
 */
function windowRate(rate: number, want: number, brake: number, trim: number, dt: number): number {
  const slowing = rate !== 0 && (Math.sign(want) !== Math.sign(rate) || Math.abs(want) <= Math.abs(rate));
  if (!slowing) return moveTowards(rate, want, trim, dt);
  return moveTowards(rate, Math.sign(want) === Math.sign(rate) ? want : 0, brake, dt);
}

/** Radians a committed target came down by (a counter's cut, Auto stepping down): a correction for the style score. */
function targetCut(before: number, after: number): number {
  return Math.sign(before) === Math.sign(after) || after === 0 ? Math.max(0, Math.abs(before) - Math.abs(after)) : 0;
}

/**
 * The rotation for one air step under a trick assist (docs/PHYSICS.md, "Trick control"). Auto and Assisted track the
 * targets the take-off set and the held directions move, front-loaded: each rotation turns at the rate that finishes it
 * TRICK.spotLeadS before the predicted touchdown (rotationRate; a spin at TRICK.spinMinRate at least, TRICK.holdSpinRate
 * while held), speeding up and stopping at TRICK.spinAccel / flipAccel, then the rider floats and spots the landing.
 * Manual has no targets in the air: the steer and pitch turn the rate directly. Then the landing magnetism (Auto and
 * Assisted) eases the last degrees, and re-aims the plan at the landable angle it eases onto so the two never fight.
 */
function assistedAir(s: RiderState, steer: number, pitch: number, input: RiderInput, toLand: number, dt: number, t: Tuning, ground: Ground): void {
  const mode = s.assist ?? 'assisted';
  const time = Math.max(dt, toLand);
  const steerDir = Math.abs(steer) > TRICK.intentMin ? Math.sign(steer) : 0;
  const pitchDir = Math.abs(pitch) > TRICK.intentMin ? Math.sign(pitch) : 0;
  const freshSteer = steerDir !== 0 && steerDir !== s.trickSteer;
  const freshPitch = pitchDir !== 0 && pitchDir !== s.trickPitch;
  s.trickSteer = steerDir;
  s.trickPitch = pitchDir;
  const authority = t.airControl * (mode === 'auto' ? TRICK.autoAuthority : 1);
  const aSpin = TRICK.spinAccel * authority;
  const aFlip = TRICK.flipAccel * authority;
  // Assisted leaves the rotation to the rider: a counter too late to take a tier off checks the rotation for real
  // (the plan does not fight it while held), so a late check lands short. Auto turns it into a counter-shifty.
  let checkSpin = false;
  let checkFlip = false;
  if (mode === 'manual') {
    const accel = TRICK.manualAccel * t.airControl;
    s.spinRate = Math.max(-PHYS.spinRate, Math.min(PHYS.spinRate, s.spinRate + steer * accel * dt));
    s.flipRate = Math.max(-PHYS.flipRate, Math.min(PHYS.flipRate, s.flipRate + pitch * accel * dt));
  } else {
    // The spin works in tier space: the board is lined up with the travel line whenever spin + spinAlign is a half turn.
    const spinAngle = s.spin + s.spinAlign;
    // How far a held spin may still be carried: at the hold pace, stopping TRICK.spotLeadMinS before touchdown.
    const paced = TRICK.holdSpinRate * Math.max(0, time - TRICK.spotLeadMinS - TRICK.holdSpinRate / (2 * aSpin));
    const spin = retarget(spinAngle, s.spinRate, s.spinTarget, steerDir, freshSteer, time, aSpin, PHYS.spinRate, Math.PI, TRICK.spinHoldAhead, paced, mode === 'auto');
    const flip = retarget(s.flip, s.flipRate, s.flipTarget, pitchDir, freshPitch, time, aFlip, PHYS.flipRate, 2 * Math.PI, TRICK.flipHoldAhead, null, false);
    s.rotEffort += targetCut(s.spinTarget, spin.target) + targetCut(s.flipTarget, flip.target);
    s.spinTarget = spin.target;
    s.flipTarget = flip.target;
    const spinTurning = Math.sign(s.spinTarget || s.spinRate);
    const flipTurning = Math.sign(s.flipTarget || s.flipRate);
    checkSpin = mode === 'assisted' && spin.tweak !== 0 && spin.tweak === -spinTurning;
    checkFlip = mode === 'assisted' && flip.tweak !== 0 && flip.tweak === -flipTurning;
    if (spin.tweak !== 0 && !checkSpin) {
      s.tweakSpin = spin.tweak;
      s.tweakSpinLeft = Math.max(s.tweakSpinLeft, TRICK.tweakMinS);
    }
    if (flip.tweak !== 0 && !checkFlip) {
      s.tweakFlip = flip.tweak;
      s.tweakFlipLeft = Math.max(s.tweakFlipLeft, TRICK.tweakMinS);
    }
    s.tweakSpinLeft = Math.max(0, s.tweakSpinLeft - dt);
    s.tweakFlipLeft = Math.max(0, s.tweakFlipLeft - dt);
    if (s.tweakSpinLeft === 0) s.tweakSpin = 0;
    if (s.tweakFlipLeft === 0) s.tweakFlip = 0;
    if (mode === 'auto') {
      const spinReach = reachableTarget(spinAngle, s.spinRate, s.spinTarget, time, aSpin, PHYS.spinRate, Math.PI);
      const flipReach = reachableTarget(s.flip, s.flipRate, s.flipTarget, time, aFlip, PHYS.flipRate, 2 * Math.PI);
      s.rotEffort += targetCut(s.spinTarget, spinReach) + targetCut(s.flipTarget, flipReach);
      s.spinTarget = spinReach;
      s.flipTarget = flipReach;
    }
    // A press that moved no target still shows: a shifty or a poke, eased out before the magnetism's window. The
    // shifty twists the board without spinning the rider (the shoulders take the other way), so it is in the heading
    // only; the poke leans the flip on or off its plan.
    const ease = smoothstep(TRICK.magnetS, TRICK.magnetS + 0.3, toLand);
    const shifty = approach(s.shifty, (s.tweakSpin * TRICK.shiftyDeg * ease * Math.PI) / 180, TRICK.shiftyRate, dt);
    s.heading += shifty - s.shifty;
    s.shifty = shifty;
    const flipAim = s.flipTarget + (s.tweakFlip * TRICK.pokeDeg * ease * Math.PI) / 180;
    // Front-loaded: each rotation runs at the rate that stops it TRICK.spotLeadS before touchdown; a spin held the way
    // it turns runs at the hold pace at least.
    const spinHeld = steerDir !== 0 && steerDir === Math.sign(s.spinTarget);
    // In the magnetism's window the plan only lets a rotation still turning run out onto its target: it never starts,
    // speeds up or reverses one there, so a late miss is the magnetism's to ease, within its honest limit.
    const spinWant = checkSpin ? 0 : rotationRate(s.spinTarget - spinAngle, time, spinHeld ? TRICK.holdSpinRate : TRICK.spinMinRate, PHYS.spinRate, aSpin, dt);
    const flipWant = checkFlip ? 0 : rotationRate(flipAim - s.flip, time, 0, PHYS.flipRate, aFlip, dt);
    // A held check is a correction: the spin the rider is fighting this step.
    if (checkSpin) s.rotEffort += Math.abs(s.spinRate) * dt;
    if (checkFlip) s.rotEffort += Math.abs(s.flipRate) * dt;
    // In the magnetism's window the plan brakes at full authority but only trims otherwise (windowRate), so a late
    // miss is mostly the magnetism's to ease, within its honest limit.
    const trim = TRICK.windowTrimAccel * authority;
    const window = toLand < TRICK.magnetS;
    s.spinRate = window ? windowRate(s.spinRate, spinWant, aSpin, trim, dt) : moveTowards(s.spinRate, spinWant, aSpin, dt);
    s.flipRate = window ? windowRate(s.flipRate, flipWant, aFlip, trim, dt) : moveTowards(s.flipRate, flipWant, aFlip, dt);
    const rollNeed = (2 * Math.PI * Math.round(s.roll / (2 * Math.PI)) - s.roll) / time;
    s.rollRate = moveTowards(s.rollRate, Math.max(-PHYS.flipRate, Math.min(PHYS.flipRate, rollNeed)), aFlip, dt);
  }
  // The body follows the rotation for the drawing and the head's reach: the arms come in for a fast spin or a grab,
  // the knees for a fast flip, and the rider opens up for the landing.
  const openSpin = PHYS.spinRate / PHYS.spinInertiaRatio;
  const spinArms = Math.max(0, Math.min(1, (Math.abs(s.spinRate) - openSpin) / (PHYS.spinRate - openSpin)));
  s.armsIn = approach(s.armsIn, s.grab !== null ? 1 : spinArms, PHYS.tightRate, dt);
  const flipTuck = Math.min(1, (1.3 * Math.abs(s.flipRate)) / PHYS.flipRate) * smoothstep(0.1, 0.3, toLand);
  s.tight = approach(s.tight, Math.max(s.grab !== null ? 1 : input.tuck ? 0.75 : 0, flipTuck), PHYS.tightRate, dt);
  s.heading += s.spinRate * dt;
  s.spin += s.spinRate * dt;
  s.flip += s.flipRate * dt;
  s.roll += s.rollRate * dt;

  // Landing magnetism: over the last TRICK.magnetS the rotation eases onto the nearest landable angle (the board on the
  // travel line, forwards or switch; whole flips and rolls) where it will be at touchdown, by at most the mode's
  // magnetDeg, and only when it is within that of it. Anything further off lands as it is: sketchy or a crash. The plan
  // is re-aimed at the same angle, so it helps rather than pulls back; what the magnetism eases is a correction.
  const magnet = (TRICK.magnetDeg[mode] * Math.PI) / 180;
  if (magnet > 0 && toLand < TRICK.magnetS) {
    const most = magnet * (dt / TRICK.magnetS);
    const deadband = (TRICK.magnetMinDeg * Math.PI) / 180;
    const turn = 2 * Math.PI;
    const trim = TRICK.windowTrimAccel * authority;
    const flipEnd = plannedEnd(s.flip, s.flipRate, s.flipTarget, checkFlip, toLand, aFlip, trim, PHYS.flipRate);
    const flipNear = turn * Math.round(flipEnd / turn);
    const flipOff = flipEnd - flipNear;
    if (Math.abs(flipOff) <= magnet + MAGNET_SLACK) {
      const e = Math.sign(flipOff) * Math.min(Math.max(0, Math.abs(flipOff) - deadband), most);
      s.flip -= e;
      s.rotEffort += Math.abs(e);
      s.flipTarget = flipNear;
    }
    const rollEnd = s.roll + s.rollRate * toLand;
    const rollOff = rollEnd - turn * Math.round(rollEnd / turn);
    if (Math.abs(rollOff) <= magnet + MAGNET_SLACK) {
      const e = Math.sign(rollOff) * Math.min(Math.max(0, Math.abs(rollOff) - deadband), most);
      s.roll -= e;
      s.rotEffort += Math.abs(e);
    }
    if (Math.hypot(s.vel.x, s.vel.z) > 1) {
      // The board's angle off the travel line at touchdown, folded onto -90..90 degrees. Heading less shifty less the
      // travel line is the spin in tier space (spin + spinAlign), to a half turn, so a plan's end can stand in for it.
      const spinAngle = s.spin + s.spinAlign;
      const spinEnd = plannedEnd(spinAngle, s.spinRate, s.spinTarget, checkSpin, toLand, aSpin, trim, PHYS.spinRate);
      // A bank redirects the flight velocity when the legs absorb its normal
      // component. Spot that projected travel line, not the airborne bearing.
      // Aim the feet independently so this adjustment never earns extra spin.
      const travel = Math.atan2(s.vel.z, s.vel.x);
      const n = ground.normalAt(s.pos.x + s.vel.x * time, s.pos.z + s.vel.z * time, scratchAhead);
      const impact = Math.max(0, PHYS.gravity * time * n.y - dot(s.vel, n));
      const tx = s.vel.x + n.x * impact;
      const tz = s.vel.z + n.z * impact;
      const bank = Math.hypot(tx, tz) > 1 ? wrapAngle(Math.atan2(tz, tx) - travel) : 0;
      const aim = Math.max(-0.42, Math.min(0.42, bank)) * smoothstep(0, TRICK.magnetS, TRICK.magnetS - time);
      const feet = wrapAngle(2 * (s.heading - s.shifty - spinAngle - travel)) / 2;
      const adjust = moveTowards(feet, aim, 1.65, dt) - feet;
      s.heading += adjust;
      const off = wrapAngle(2 * spinEnd) / 2;
      if (Math.abs(off) <= magnet + MAGNET_SLACK) {
        const e = Math.sign(off) * Math.min(Math.max(0, Math.abs(off) - deadband), most);
        s.heading -= e;
        s.spin -= e;
        s.rotEffort += Math.abs(e);
        if (mode !== 'manual') s.spinTarget = Math.PI * Math.round((spinEnd - off) / Math.PI);
      }
    }
  }
}

/** Degrees from a rotation (radians) to the nearest whole turn, 0..180. */
function offTurnDeg(angle: number): number {
  const turn = 2 * Math.PI;
  return (Math.abs(angle - turn * Math.round(angle / turn)) * 180) / Math.PI;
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
  s.assist = null;
  s.spinTarget = 0;
  s.flipTarget = 0;
  s.spinAlign = 0;
  s.trickSteer = 0;
  s.trickPitch = 0;
  s.popLate = 0;
  s.landEta = 0;
  s.rotEffort = 0;
  s.popTiming = 0;
  s.shifty = 0;
  s.tweakSpin = 0;
  s.tweakFlip = 0;
  s.tweakSpinLeft = 0;
  s.tweakFlipLeft = 0;
  s.spinDone = false;
  s.spotting = 0;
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
  endGroundTrick(s, 'crash', events, null);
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
