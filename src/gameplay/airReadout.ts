// The live view of a trick while it is happening: what the rider is doing in the air right now, the name it
// would land as, what it would pay, and whether the rotation is in a place the rider can land from. Pure:
// it reads the rider and fills one reused object, so the HUD can draw it every frame without allocating.
//
// Names and points are the landing's own (tricks.ts nameTrick and scoreTrick), run on the rotation so far
// rounded to the nearest half turn, as the physics rounds at touchdown. Under a trick assist it also says the
// tier being wound up while the ollie charges, and in the air the tier the rotation is going for
// (docs/PHYSICS.md, "Trick control").

import type { Discipline } from '../core/discipline.ts';
import { flipTierOf, PHYS, spinTierOf, type GrabName, type RiderState } from '../physics/physics.ts';
import { nameTrick, scoreTrick, SCORING, type LandEvent } from './tricks.ts';

const RAD = 180 / Math.PI;

/**
 * The rider fields the readout reads (a subset of RiderState, so tests build them by hand); the trick-control
 * fields are optional (absent: no wind-up and no plan shown).
 */
export type AirRider = Pick<
  RiderState,
  'mode' | 'airTime' | 'spin' | 'flip' | 'roll' | 'inversions' | 'grab' | 'grabTime' | 'bestGrab' | 'bestGrabTime' | 'takeoffStance' | 'offAxisTime' | 'spinRate' | 'flipRate' | 'rollRate'
> &
  Partial<Pick<RiderState, 'charge' | 'windup' | 'flipWindup' | 'assist' | 'spinTarget' | 'flipTarget'>>;

export interface AirReadout {
  /** In the air for long enough to be a jump (PHYS.minTrickAir), not a bump. */
  active: boolean;
  airTime: number;
  /** Absolute rotation so far, degrees (not rounded). */
  spinDeg: number;
  flipDeg: number;
  rollDeg: number;
  inversions: number;
  grab: GrabName | null;
  /** How long the grab has been held, seconds. */
  grabTime: number;
  /** 0..1: how far the hold is toward the grab's next +SCORING.grabTick (it fills every SCORING.grabTickS, then starts again). */
  grabShare: number;
  /** The trick as it would be called if landed now. */
  title: string;
  /** What it would pay at a clean landing, before the combo. */
  points: number;
  /** The spin and flip are near whole turns, so the rider can come down from here. */
  landable: boolean;
  /** Still turning fast enough that a landing now would be off: a flip or spin that needs finishing. */
  turning: boolean;
  /** On the snow charging an ollie with a spin or flip wound up: what it will throw ("720 + backflip"), else ''. */
  wind: string;
  /** In the air under Auto or Assisted: the tier the rotation is going for ("720 + backflip"), else ''. */
  plan: string;
}

export function createAirReadout(): AirReadout {
  return { active: false, airTime: 0, spinDeg: 0, flipDeg: 0, rollDeg: 0, inversions: 0, grab: null, grabTime: 0, grabShare: 0, title: '', points: 0, landable: true, turning: false, wind: '', plan: '' };
}

/** "720", "backflip", "540 + double frontflip": a spin tier (half turns) and flips (signed: + front, - back). */
export function tierLabel(halfTurns: number, flips: number): string {
  const parts: string[] = [];
  if (halfTurns > 0) parts.push(String(halfTurns * 180));
  const n = Math.min(2, Math.abs(flips));
  if (n > 0) parts.push(n === 1 ? (flips > 0 ? 'frontflip' : 'backflip') : flips > 0 ? 'double frontflip' : 'double backflip');
  return parts.join(' + ');
}

/** The wind-up's label while an ollie charges (spin and flip tiers), '' when nothing is wound. */
function windLabel(r: AirRider): string {
  if (r.mode !== 'ground' || !((r.charge ?? 0) > 0)) return '';
  const w = r.windup ?? 0;
  const f = r.flipWindup ?? 0;
  return tierLabel(spinTierOf(w), Math.sign(f) * flipTierOf(f));
}

/** The air plan's label (Auto and Assisted), '' with none. */
function planLabel(r: AirRider): string {
  if (r.assist !== 'auto' && r.assist !== 'assisted') return '';
  return tierLabel(Math.round(Math.abs(r.spinTarget ?? 0) / Math.PI), Math.round((r.flipTarget ?? 0) / (2 * Math.PI)));
}

/** Within this many degrees of a half turn (spin) or whole turn (flip, roll) counts as landable. */
export const LANDABLE_DEG = { spin: 32, flip: 40 } as const;

/** Distance in degrees from the nearest multiple of `step`. */
function offMultiple(deg: number, step: number): number {
  const r = Math.abs(deg) % step;
  return Math.min(r, step - r);
}

/** Longest grab so far this air: the one held now if it is the longest, else the best finished one. */
function grabNow(r: AirRider): { grab: GrabName | null; time: number } {
  if (r.grab !== null && (r.bestGrab === null || r.grabTime >= r.bestGrabTime)) return { grab: r.grab, time: r.grabTime };
  return { grab: r.bestGrab, time: r.bestGrabTime };
}

/** Fills `out` for this rider. Safe to call every frame; allocates only the name string and one event. */
export function airReadout(r: AirRider, discipline: Discipline, out: AirReadout = createAirReadout()): AirReadout {
  out.wind = windLabel(r);
  out.plan = r.mode === 'air' ? planLabel(r) : '';
  if (r.mode !== 'air' || r.airTime < PHYS.minTrickAir) {
    out.active = false;
    if (r.mode !== 'air') {
      out.airTime = 0;
      out.spinDeg = out.flipDeg = out.rollDeg = 0;
    }
    return out;
  }
  const spinDeg = Math.abs(r.spin) * RAD;
  const flipDeg = Math.abs(r.flip) * RAD;
  const rollDeg = Math.abs(r.roll) * RAD;
  const g = grabNow(r);
  const grab = g.time >= PHYS.minGrabTime ? g.grab : null;
  const round180 = (rad: number): number => Math.round(rad / Math.PI) * 180;
  const flipSigned = round180(r.flip);
  const rollSigned = round180(r.roll);
  const turned = Math.max(Math.abs(flipSigned), Math.abs(rollSigned));
  // Upside down so far, or the whole turns of the biggest flip: the physics' count, the same one the land event carries.
  const inversions = Math.max(r.inversions, Math.floor(turned / 360));
  const event: LandEvent = {
    type: 'land',
    clean: true,
    spinDeg: Math.abs(round180(r.spin)),
    airTime: r.airTime,
    switched: false,
    offsetDeg: 0,
    grab,
    grabTime: grab ? g.time : 0,
    impact: 0,
    hard: false,
    flipDeg: flipSigned,
    rollDeg: rollSigned,
    inversions,
    offAxis: r.offAxisTime >= PHYS.offAxisS,
    spinSignedDeg: round180(-r.spin * (r.takeoffStance || 1)),
    takeoffStance: r.takeoffStance || 1,
  };
  const trick = nameTrick(event, { discipline, takeoffStance: event.takeoffStance ?? 1 });
  const score = scoreTrick({ ...event, offsetDeg: SCORING.perfectOffsetDeg + 1 }, trick);
  out.active = true;
  out.airTime = r.airTime;
  out.spinDeg = spinDeg;
  out.flipDeg = flipDeg;
  out.rollDeg = rollDeg;
  out.inversions = inversions;
  out.grab = grab;
  out.grabTime = grab ? g.time : 0;
  out.grabShare = grab ? (g.time % SCORING.grabTickS) / SCORING.grabTickS : 0;
  out.title = trick.name;
  out.points = score.points;
  out.landable = offMultiple(spinDeg, 180) <= LANDABLE_DEG.spin && offMultiple(flipDeg, 360) <= LANDABLE_DEG.flip && offMultiple(rollDeg, 360) <= LANDABLE_DEG.flip;
  out.turning = Math.abs(r.spinRate) > 3 || Math.abs(r.flipRate) > 2.5 || Math.abs(r.rollRate) > 2.5;
  return out;
}
