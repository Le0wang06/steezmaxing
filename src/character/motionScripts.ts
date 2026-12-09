// Scripted rides for the animation's smoothness checks: the same five motions
// feed the studio's sequence sheets (studio.html?motion=<name>&seq=8) and the
// unit tests that measure each joint's rotation across every pose transition
// (tests/unit/smoothMotion.test.ts). Dev and test only: nothing in the game
// imports it.
//
// Four of them are ridden by the real physics (GameSim at its fixed 120 Hz
// step) on a plain slope, from a script of inputs: a carved S-turn, an ollie
// into an indy and the landing, a frontside 360, and a crash and the get-up.
// The backflip and the grabbed backflip are scripted tricks from trickDriver.ts,
// since a flip needs a kicker's air.

import { Heightmap } from '../terrain/heightmap.ts';
import { GameSim, SIM_DT } from '../physics/sim.ts';
import { timeToLand } from '../physics/autopilot.ts';
import { crashRider, createRider, type RiderInput, type RiderState } from '../physics/physics.ts';
import type { StartSpot } from '../geospatial/startPoint.ts';
import { slopeHeight, TRICKS, trickState, trickTimeToLand, type TrickSpec } from './trickDriver.ts';

/** Slope of the motion hill (rad), falling towards +x: the studio's own. */
export const MOTION_SLOPE = 0.3;

export type MotionName = 'carve' | 'ollieGrab' | 'spin360' | 'backflip' | 'flipGrab' | 'crash';

export const MOTION_NAMES: readonly MotionName[] = ['carve', 'ollieGrab', 'spin360', 'backflip', 'flipGrab', 'crash'];

export interface MotionSpec {
  readonly label: string;
  /** Seconds the motion runs. */
  readonly seconds: number;
  /** Times (s) of the moments a sheet shows, in order. */
  readonly sheet: readonly number[];
}

export const MOTIONS: Readonly<Record<MotionName, MotionSpec>> = {
  carve: { label: 'Carved S-turn', seconds: 4.2, sheet: [0.9, 1.3, 1.6, 1.9, 2.25, 2.6, 2.95, 3.3] },
  ollieGrab: { label: 'Ollie, indy, landing', seconds: 4.2, sheet: [1.2, 1.45, 1.62, 1.8, 2.0, 2.2, 2.42, 2.65] },
  spin360: { label: 'Frontside 360', seconds: 4.2, sheet: [1.2, 1.45, 1.6, 1.75, 1.9, 2.05, 2.25, 2.5] },
  backflip: { label: 'Backflip', seconds: 3.2, sheet: [0.45, 0.62, 0.8, 1.0, 1.2, 1.45, 1.75, 2.05] },
  flipGrab: { label: 'Backflip, method grab handed over to the tuck', seconds: 3.2, sheet: [0.5, 0.7, 0.9, 1.1, 1.3, 1.45, 1.6, 1.85] },
  crash: { label: 'Crash and get-up', seconds: 5.2, sheet: [0.95, 1.1, 1.35, 1.8, 2.4, 2.75, 3.0, 3.4] },
};

/** When the motion's own transitions happen (s): the tests look hardest at these moments. */
export interface MotionMark {
  readonly t: number;
  readonly what: string;
}

/** Ollie timing: ride, hold the jump this long, then let go (s). */
const RIDE_IN = 1.0;
const CHARGE = 0.42;
/**
 * The scripted (trickDriver) motions. flipGrab holds a method through the tight part of a backflip
 * and lets go while still tucked: the grab-to-tuck handover that once popped the head 13 cm in a frame.
 */
const SCRIPTED: Partial<Record<MotionName, TrickSpec | undefined>> = {
  backflip: TRICKS['backflip'],
  flipGrab: TRICKS['backflip'] ? { ...TRICKS['backflip'], label: 'Backflip with a method', grab: 'method' } : undefined,
};

/** The backflip's run-in before the lip (s). */
const LIP = 0.4;
/** The crash's tree, this long into the ride (s). */
const CRASH_AT = 1.0;

function plainSlope(): Heightmap {
  const size = 241;
  const spacing = 5;
  const h = new Float32Array(size * size);
  const c = (size - 1) / 2;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) h[j * size + i] = slopeHeight(MOTION_SLOPE, (i - c) * spacing);
  return new Heightmap(size, spacing, h);
}

const NO_INPUT: RiderInput = { steer: 0, tuck: false, brake: false, jump: false, grab: false, pitch: 0 };

/**
 * Plays one scripted motion. `advance(dt)` moves it on by a rendered frame and
 * returns the state the frame draws (the physics' latest step, or the scripted
 * trick at that moment), with `timeToLand` for it.
 */
export class MotionPlayer {
  readonly name: MotionName;
  readonly spec: MotionSpec;
  readonly ground: { heightAt(x: number, z: number): number };
  readonly marks: MotionMark[] = [];
  t = 0;
  timeToLand = 3;
  private readonly sim: GameSim | null = null;
  private readonly trickRider: RiderState | null = null;
  private acc = 0;
  private lastMode = 'ground';
  private lastGrab: string | null = null;
  private crashed = false;
  private letGo = false;
  private lastSide = 0;

  /** `discipline`: whose physics rides the slope (the scripted tricks are the same for both). */
  constructor(name: MotionName, discipline: 'snowboard' | 'ski' = 'snowboard') {
    this.name = name;
    this.spec = MOTIONS[name];
    if (SCRIPTED[name]) {
      this.ground = { heightAt: (x: number) => slopeHeight(MOTION_SLOPE, x) };
      const s = createRider(0, 0, 0, 0);
      s.normal = { x: Math.sin(MOTION_SLOPE), y: Math.cos(MOTION_SLOPE), z: 0 };
      this.trickRider = s;
      this.write(0);
      return;
    }
    const hm = plainSlope();
    const x0 = -500;
    const start: StartSpot = { x: x0, z: 0, y: slopeHeight(MOTION_SLOPE, x0), heading: 0, slopeDeg: (MOTION_SLOPE * 180) / Math.PI, fallLine: { points: [], drop: 0, length: 0 } };
    const sim = new GameSim(hm, start, null);
    if (discipline === 'ski') {
      sim.discipline = 'ski';
      sim.restart();
    }
    // Start rolling at a steady riding speed, settled in a riding crouch.
    const v = name === 'carve' ? 11 : 10;
    sim.rider.vel.x = v * Math.cos(MOTION_SLOPE);
    sim.rider.vel.y = -v * Math.sin(MOTION_SLOPE);
    sim.rider.vel.z = 0;
    this.sim = sim;
    this.ground = { heightAt: (x: number, z: number) => hm.heightAt(x, z) };
  }

  /** The state the current frame draws. */
  get state(): RiderState {
    return (this.sim?.rider ?? this.trickRider) as RiderState;
  }

  advance(dt: number): RiderState {
    this.t += dt;
    if (this.trickRider) {
      this.write(this.t);
    } else if (this.sim) {
      this.acc += dt;
      while (this.acc >= SIM_DT - 1e-9) {
        this.acc -= SIM_DT;
        const r = this.sim.rider;
        if (this.name === 'crash' && !this.crashed && this.t >= CRASH_AT) {
          crashRider(r, 'tree', []);
          this.crashed = true;
        }
        this.sim.step(this.input(r));
      }
      const r = this.sim.rider;
      this.timeToLand = r.mode === 'air' ? timeToLand(r, this.sim.ground) : 3;
    }
    const s = this.state;
    if (s.mode !== this.lastMode) this.marks.push({ t: this.t, what: `${this.lastMode} to ${s.mode}` });
    if (s.grab !== this.lastGrab) this.marks.push({ t: this.t, what: `grab ${this.lastGrab ?? 'none'} to ${s.grab ?? 'none'}` });
    // An edge change: the edge crosses from one side to the other (through a flat base).
    const side = s.mode === 'ground' && Math.abs(s.edge) > 0.08 ? Math.sign(s.edge) : 0;
    if (side !== 0 && this.lastSide !== 0 && side !== this.lastSide) this.marks.push({ t: this.t, what: `edge to ${side > 0 ? 'toe' : 'heel'}` });
    if (side !== 0 || s.mode !== 'ground') this.lastSide = side;
    this.lastMode = s.mode;
    this.lastGrab = s.grab;
    return s;
  }

  private write(t: number): void {
    const s = this.trickRider as RiderState;
    const spec = SCRIPTED[this.name];
    if (!spec) throw new Error(`trickDriver has no trick for ${this.name}`);
    // Ride into the lip, then the trick from the pop (t - LIP after it).
    const since = t - LIP;
    trickState(spec, Math.max(0, since), MOTION_SLOPE, s);
    if (since <= 0) {
      s.mode = 'ground';
      s.pos.x = since * s.vel.x;
      s.pos.y = slopeHeight(MOTION_SLOPE, s.pos.x);
      s.vel.y = -Math.tan(MOTION_SLOPE) * s.vel.x;
      s.landImpact = 0;
      s.sinceLand = 5;
    }
    this.timeToLand = since > 0 ? trickTimeToLand(spec, since) : 3;
  }

  /** The script: what the rider presses at this moment. */
  private input(r: RiderState): RiderInput {
    const t = this.t;
    switch (this.name) {
      case 'carve': {
        // Link four carves: right, left, right, left (a full S and back).
        const phase = Math.floor((t - 0.6) / 0.85);
        const steer = t < 0.6 ? 0 : phase % 2 === 0 ? 1 : -1;
        return { ...NO_INPUT, steer: t > 4.0 ? 0 : steer };
      }
      case 'ollieGrab': {
        if (t < RIDE_IN) return NO_INPUT;
        if (t < RIDE_IN + CHARGE) return { ...NO_INPUT, jump: true };
        // Grab once clear of the snow, and let go a little before the touchdown.
        if (r.mode === 'air' && r.airTime > 0.12 && this.timeToLand > 0.28 && !this.letGo) return { ...NO_INPUT, grab: true };
        if (r.mode === 'air' && r.airTime > 0.12) this.letGo = true;
        return NO_INPUT;
      }
      case 'spin360': {
        if (t < RIDE_IN) return NO_INPUT;
        // Wind up while charging, then keep turning the same way through the air until about 330 degrees.
        if (t < RIDE_IN + CHARGE) return { ...NO_INPUT, jump: true, steer: 1 };
        if (r.mode === 'air' && Math.abs(r.spin) < 2 * Math.PI - 0.5) return { ...NO_INPUT, steer: 1 };
        return NO_INPUT;
      }
      case 'crash':
      case 'backflip':
      case 'flipGrab':
        return NO_INPUT;
    }
  }
}
