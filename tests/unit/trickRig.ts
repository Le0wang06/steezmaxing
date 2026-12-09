// A synthetic kicker and a scripted player for the trick-control tests (tests/unit/trickControl.test.ts): an approach
// slope that curls up into a lip, a step down behind it and a steep landing slope, ridden at a set speed with the
// inputs a player would give (keys through the controls' steer ramp). The three sizes give about 0.94, 1.37 and
// 1.97 s of air (measured: small, medium and big park kickers); the two ROLL_OFF kickers give 1.2 and 1.5 s of air
// ridden straight off with no pop (the air a fresh player gets, the Riders Republic study's reference jumps).

import { SteerRamp } from '../../src/camera/devices.ts';
import {
  createRider,
  DEFAULT_TUNING,
  stepRider,
  TRICK,
  type Ground,
  type LandingMode,
  type RiderEvent,
  type RiderInput,
  type RiderState,
  type Tuning,
} from '../../src/physics/physics.ts';

export const DT = 1 / 120;
const DEG = Math.PI / 180;

export interface KickerSpec {
  readonly name: string;
  /** Speed at the start of the ramp (m/s). */
  readonly speed: number;
  /** Pitch of the lip, degrees up from level. */
  readonly lipDeg: number;
  /** Landing slope, degrees down. */
  readonly landDeg: number;
}

export const KICKERS: readonly KickerSpec[] = [
  { name: 'small', speed: 3.5, lipDeg: 20, landDeg: 14 },
  { name: 'medium', speed: 5.5, lipDeg: 20, landDeg: 14 },
  { name: 'big', speed: 9.5, lipDeg: 20, landDeg: 20 },
];

/** Ridden off with no pop: 1.21 s and 1.50 s of air (speeds found by bisection on this shape). */
export const ROLL_OFF: readonly KickerSpec[] = [
  { name: '1.2 s', speed: 8.942, lipDeg: 20, landDeg: 20 },
  { name: '1.5 s', speed: 11.291, lipDeg: 20, landDeg: 20 },
];

const APPROACH_DEG = 12;
const RAMP_LEN = 8;
const DROP = 0.6;

/**
 * The kicker as ground: x < -RAMP_LEN the approach (falling at APPROACH_DEG), then a ramp whose pitch rises linearly to
 * +lipDeg at x = 0, then a DROP-metre step to a landing slope falling at landDeg. Uniform across z.
 */
export function kickerGround(k: KickerSpec): Ground {
  const a0 = -APPROACH_DEG * DEG;
  const a1 = k.lipDeg * DEG;
  const b = (a1 - a0) / RAMP_LEN;
  // Height along the ramp: integral of tan(a0 + b (x + L)) = -ln cos(...) / b.
  const ramp = (x: number): number => (-Math.log(Math.cos(a0 + b * (x + RAMP_LEN))) + Math.log(Math.cos(a0))) / b;
  const lipH = 100 + ramp(0);
  const height = (x: number): number => {
    if (x < -RAMP_LEN) return 100 + (x + RAMP_LEN) * Math.tan(a0);
    if (x <= 0) return 100 + ramp(x);
    return lipH - DROP - x * Math.tan(k.landDeg * DEG);
  };
  const pitch = (x: number): number => (x < -RAMP_LEN ? a0 : x <= 0 ? a0 + b * (x + RAMP_LEN) : -k.landDeg * DEG);
  return {
    heightAt: (x) => height(x),
    normalAt: (x, _z, out) => {
      const p = pitch(x);
      out.x = -Math.sin(p);
      out.y = Math.cos(p);
      out.z = 0;
      return out;
    },
    inBounds: () => true,
  };
}

/** What the scripted player holds at one moment: keys as -1/0/+1 (the steer goes through the keyboard ramp). */
export interface Held {
  steer: number;
  pitch: number;
  jump: boolean;
  grab: boolean;
}

export interface RideResult {
  readonly land: Extract<RiderEvent, { type: 'land' }> | null;
  readonly crash: Extract<RiderEvent, { type: 'crash' }> | null;
  readonly airTime: number;
  /** The tier the take-off committed (degrees of spin, whole flips). */
  readonly plannedSpinDeg: number;
  readonly plannedFlips: number;
  /** Largest |spin| (degrees) reached in the air. */
  readonly maxSpinDeg: number;
  /** Largest |shifty| (degrees) shown in the air. */
  readonly maxShiftyDeg: number;
  /** Largest change of heading or flip in one step (degrees), over the whole air. */
  readonly maxStepDeg: number;
  /** Fastest |spin rate| in the air (degrees a second). */
  readonly peakSpinDps: number;
  /** Air time (s) at the last step the spin still turned (|spinRate| over TRICK.doneRate); 0 if it never did. */
  readonly spinEndS: number;
  /** Air time (s) at the last step a grab was held; 0 if none was. */
  readonly grabEndS: number;
  /** The rider's `spinDone` and `spotting` on the last step in the air. */
  readonly spinDoneAtTouchdown: boolean;
  readonly spottingAtTouchdown: number;
  readonly takeoffs: number;
  readonly rider: RiderState;
}

/**
 * Rides the kicker from 4 m before the ramp with `script(phase, s, tLip)` deciding the held keys each step: `phase` is
 * 'approach' on the snow before the take-off and 'air' after it, `tLip` the seconds to the lip at the current speed.
 * `assist` is the landing mode the input carries ('raw': none, the raw momentum model). Returns the first landing or
 * crash.
 */
export function ride(k: KickerSpec, script: (phase: 'approach' | 'air', s: RiderState, tLip: number) => Held, assist: LandingMode | 'raw' = 'assisted', tuning: Tuning = DEFAULT_TUNING): RideResult {
  const ground = kickerGround(k);
  const x0 = -RAMP_LEN - 4;
  const s = createRider(x0, ground.heightAt(x0, 0), 0, 0);
  const a0 = -APPROACH_DEG * DEG;
  s.vel.x = k.speed * Math.cos(a0);
  s.vel.y = k.speed * Math.sin(a0);
  const ramp = new SteerRamp();
  const events: RiderEvent[] = [];
  let takeoffs = 0;
  let plannedSpinDeg = 0;
  let plannedFlips = 0;
  let maxSpinDeg = 0;
  let maxStepDeg = 0;
  let maxShiftyDeg = 0;
  let peakSpinDps = 0;
  let spinEndS = 0;
  let grabEndS = 0;
  let spinDoneAtTouchdown = false;
  let spottingAtTouchdown = 0;
  let land: RideResult['land'] = null;
  let crash: RideResult['crash'] = null;
  let airTime = 0;
  for (let step = 0; step < 120 * 12 && !land && !crash; step++) {
    const phase = s.mode === 'air' ? 'air' : 'approach';
    // Time to the lip at the current speed (the approach is nearly straight): what a player judges by eye.
    const tLip = s.mode === 'air' ? 0 : Math.max(0, -s.pos.x / Math.max(1, Math.hypot(s.vel.x, s.vel.z)));
    const held = script(phase, s, tLip);
    const input: RiderInput = {
      steer: ramp.next(held.steer, DT, s.mode === 'air'),
      tuck: false,
      brake: false,
      jump: held.jump,
      grab: held.grab,
      pitch: held.pitch,
    };
    if (assist !== 'raw') input.assist = assist;
    const heading = s.heading;
    const flip = s.flip;
    const wasAir = s.mode === 'air';
    events.length = 0;
    stepRider(s, input, ground, DT, events, tuning);
    if (wasAir && s.mode === 'air') maxStepDeg = Math.max(maxStepDeg, Math.abs(s.heading - heading) / DEG, Math.abs(s.flip - flip) / DEG);
    if (s.mode === 'air') {
      maxSpinDeg = Math.max(maxSpinDeg, Math.abs(s.spin) / DEG);
      maxShiftyDeg = Math.max(maxShiftyDeg, Math.abs(s.shifty) / DEG);
      peakSpinDps = Math.max(peakSpinDps, Math.abs(s.spinRate) / DEG);
      if (Math.abs(s.spinRate) > TRICK.doneRate) spinEndS = s.airTime;
      if (s.grab !== null) grabEndS = s.airTime;
      spinDoneAtTouchdown = s.spinDone;
      spottingAtTouchdown = s.spotting;
    }
    for (const e of events) {
      if (e.type === 'takeoff') {
        takeoffs++;
        plannedSpinDeg = Math.round(Math.abs(s.spinTarget) / Math.PI) * 180;
        plannedFlips = Math.round(s.flipTarget / (2 * Math.PI));
      } else if (e.type === 'land') {
        land = e;
        airTime = e.airTime;
      } else if (e.type === 'crash') {
        crash = e;
        airTime = e.airTime;
      }
    }
  }
  return {
    land,
    crash,
    airTime,
    plannedSpinDeg,
    plannedFlips,
    maxSpinDeg,
    maxShiftyDeg,
    maxStepDeg,
    peakSpinDps,
    spinEndS,
    grabEndS,
    spinDoneAtTouchdown,
    spottingAtTouchdown,
    takeoffs,
    rider: s,
  };
}

/** Seconds of the approach the ollie is charged for, and how long before the lip it is let go (the lip pop waits for it). */
export const CHARGE_FROM_S = 1.2;
export const RELEASE_BEFORE_S = 0.08;

/** Charge the ollie on the approach and let it go just before the lip; `wind(s)` gives the steer and pitch held while charging. */
export function charged(wind: (s: RiderState) => { steer: number; pitch: number }, air: (s: RiderState) => Held = () => NOTHING): (phase: 'approach' | 'air', s: RiderState, tLip: number) => Held {
  return (phase, s, tLip) => {
    if (phase === 'air') return air(s);
    const charging = tLip < CHARGE_FROM_S && tLip > RELEASE_BEFORE_S;
    if (!charging) return NOTHING;
    const w = wind(s);
    return { steer: w.steer, pitch: w.pitch, jump: true, grab: false };
  };
}

export const NOTHING: Held = { steer: 0, pitch: 0, jump: false, grab: false };
