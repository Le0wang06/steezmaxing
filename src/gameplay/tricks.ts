// Turns rider events into trick callouts and score: the real name of every
// landed trick (snowboard or freeski naming), its points, and the crash calls.
// Naming rules and the sources behind them: docs/GAMEPLAY.md, "Trick names".

import type { Discipline } from '../core/discipline.ts';
import { PHYS, type GrabName, type RiderEvent } from '../physics/physics.ts';
import { groundTrickName, groundTrickPoints, isGroundTrickEvent, type GroundTrickEvent } from './groundTricks.ts';

export interface Callout {
  readonly text: string;
  readonly detail: string;
  readonly points: number;
  readonly tone: 'good' | 'bad' | 'info';
  /** How the landing went (an air trick), for the feed's colour; absent on crashes and ground tricks. */
  readonly grade?: LandingGrade;
}

/** Perfect: lined up and soft. Clean: a safe landing. Sketchy: the board was across the line or the body off. */
export type LandingGrade = 'perfect' | 'clean' | 'sketchy';

export type LandEvent = Extract<RiderEvent, { type: 'land' }>;

/** What the land event does not carry: who is riding, and which way round they took off. */
export interface TrickContext {
  readonly discipline: Discipline;
  /** +1 = took off riding the natural way, -1 = took off switch (RiderState.takeoffStance). */
  readonly takeoffStance: number;
}

export type TrickFamily = 'air' | 'spin' | 'flip' | 'roll' | 'cork' | 'rodeo' | 'misty';

export interface Trick {
  /** The full name, as called out and kept as the run's best trick: "Cab Double Cork 1080 Melon". */
  readonly name: string;
  readonly family: TrickFamily;
  /** Yaw spin, degrees (0, 180, 360, ...). */
  readonly spinDeg: number;
  /** Times upside down. */
  readonly inversions: number;
  /** Took off riding switch. */
  readonly switchTakeoff: boolean;
}

export interface TrickScore {
  readonly points: number;
  /** Points before the difficulty and landing factors: spin + inversions + air + grab. */
  readonly base: number;
  readonly difficulty: number;
  readonly landing: number;
  readonly grade: LandingGrade;
}

export const SCORING = {
  /** Points for n inversions: perInversion x n(n+1)/2, so a double is worth three singles and a triple six. */
  perInversion: 800,
  /** A spin and a flip together (cork, rodeo, misty). */
  offAxisFactor: 1.25,
  /** Taking off switch. */
  switchFactor: 1.2,
  /** A perfect landing: clean, soft and the board within perfectOffsetDeg of the travel line. */
  perfectLanding: 1.75,
  perfectOffsetDeg: 8,
  /** Landing factors: clean and soft, clean but hard, sketchy, sketchy and hard. */
  cleanLanding: 1.5,
  hardCleanLanding: 1.2,
  sketchyLanding: 1,
  hardSketchyLanding: 0.8,
} as const;

const GRADE_LABEL: Readonly<Record<LandingGrade, string>> = { perfect: 'Perfect landing', clean: 'Clean', sketchy: 'Sketchy' };

const isSkiGrab = (g: GrabName): boolean => g === 'safety' || g === 'mute' || g === 'tail';
/** "melon" -> "Melon": every grab's trick name is its id, capitalised. */
const grabName = (g: GrabName): string => g.charAt(0).toUpperCase() + g.slice(1);
const MULTIPLES = ['', '', 'Double ', 'Triple ', 'Quad '] as const;

/** A field that may be missing on older events (or not a number) reads as 0. */
function num(v: number | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** Rounded to the nearest 180 degrees. */
function round180(deg: number): number {
  return Math.round(deg / 180) * 180;
}

function multiple(n: number): string {
  return n < MULTIPLES.length ? (MULTIPLES[n] ?? '') : `${n}x `;
}

/** Points for a landed spin: 180 = 100, 360 = 250, 540 = 450, 720 = 700, ... */
export function spinPoints(spinDeg: number): number {
  const halves = Math.round(spinDeg / 180);
  return halves <= 0 ? 0 : 25 * halves * (halves + 3);
}

/** Points for n inversions: 800, 2,400, 4,800, ... */
export function inversionPoints(inversions: number): number {
  const n = Math.max(0, Math.round(inversions));
  return (SCORING.perInversion * n * (n + 1)) / 2;
}

export function airPoints(airTime: number): number {
  return airTime < PHYS.minTrickAir ? 0 : Math.round(60 * airTime);
}

/** Points for a held grab: 100 for the minimum hold, up to 280 for a second or more. */
export function grabPoints(grabTime: number): number {
  return grabTime < PHYS.minGrabTime ? 0 : Math.round(100 + 180 * Math.min(1, (grabTime - PHYS.minGrabTime) / 0.8));
}

/**
 * Names a landed trick. Snowboards: Frontside / Backside for the spin direction, Cab for a switch
 * frontside spin (Half Cab for a 180), Switch Backside, Wildcat / Tamedog for a flip about the board's
 * length. Skis: freeski naming, Switch only (no direction), Lincoln Loop for the side flip. Rodeo and
 * Misty count the flip in their number (a back flip with a 180 is a Rodeo 540); corks count the spin.
 */
export function nameTrick(e: LandEvent, ctx: TrickContext): Trick {
  const ski = ctx.discipline === 'ski';
  const switchTakeoff = ctx.takeoffStance < 0;
  const spin = Math.abs(round180(num(e.spinDeg)));
  const signed = round180(num(e.spinSignedDeg));
  // Frontside (+1), backside (-1), or not known (an older event, or a spin under 180).
  const side = spin >= 180 && signed !== 0 ? Math.sign(signed) : 0;
  const flip = round180(num(e.flipDeg));
  const roll = round180(num(e.rollDeg));
  const rollDominant = Math.abs(roll) > Math.abs(flip);
  const axis = rollDominant ? roll : flip;
  const inversions = Math.max(0, Math.round(num(e.inversions)), Math.round(Math.abs(axis) / 360));
  // Nose down (front flip) or toe edge down (Tamedog); a back flip, a heel roll or an unknown axis reads as backwards.
  const forward = axis > 0;

  let family: TrickFamily;
  let core: string;
  if (inversions === 0) {
    family = spin >= 180 ? 'spin' : 'air';
    core = spin >= 180 ? String(spin) : '';
  } else if (spin < 180) {
    family = rollDominant ? 'roll' : 'flip';
    const flipName = rollDominant ? (ski ? 'Lincoln Loop' : forward ? 'Tamedog' : 'Wildcat') : forward ? 'Frontflip' : 'Backflip';
    core = `${multiple(inversions)}${flipName}`;
  } else if (forward) {
    family = 'misty';
    core = `${multiple(inversions)}Misty ${spin + 360 * inversions}`;
  } else if (spin <= 360) {
    family = 'rodeo';
    core = `${multiple(inversions)}Rodeo ${spin + 360 * inversions}`;
  } else {
    family = 'cork';
    core = `${multiple(inversions)}Cork ${spin}`;
  }

  // Stance and direction in front of the trick.
  const spins = family !== 'air' && family !== 'flip' && family !== 'roll';
  let prefix = '';
  if (ski || !spins) {
    prefix = switchTakeoff ? 'Switch' : '';
  } else if (switchTakeoff) {
    if (side > 0 && family === 'spin' && spin === 180) {
      prefix = 'Half Cab';
      core = '';
    } else prefix = side > 0 ? 'Cab' : side < 0 ? 'Switch Backside' : 'Switch';
  } else {
    prefix = side > 0 ? 'Frontside' : side < 0 ? 'Backside' : '';
  }

  const grab = e.grab ? grabName(e.grab) : '';
  // A plain air with no grab still has a name.
  if (family === 'air' && grab === '') core = 'Straight Air';
  const name = [prefix, core, grab].filter((w) => w !== '').join(' ');
  return { name, family, spinDeg: spin, inversions, switchTakeoff };
}

/** Perfect, clean or sketchy: a clean landing that is soft and within perfectOffsetDeg of the travel line is perfect. */
export function landingGrade(e: LandEvent): LandingGrade {
  if (!e.clean) return 'sketchy';
  if (e.hard !== true && num(e.offsetDeg) <= SCORING.perfectOffsetDeg) return 'perfect';
  return 'clean';
}

/** Points for a landed trick: base x difficulty (off-axis, switch) x landing (clean or sketchy, soft or hard). */
export function scoreTrick(e: LandEvent, trick: Trick): TrickScore {
  const grab = e.grab ? grabPoints(e.grabTime) : 0;
  const base = spinPoints(trick.spinDeg) + inversionPoints(trick.inversions) + airPoints(e.airTime) + grab;
  const offAxis = trick.family === 'cork' || trick.family === 'rodeo' || trick.family === 'misty';
  const difficulty = (offAxis ? SCORING.offAxisFactor : 1) * (trick.switchTakeoff ? SCORING.switchFactor : 1);
  const hard = e.hard === true;
  const grade = landingGrade(e);
  const landing =
    grade === 'perfect'
      ? SCORING.perfectLanding
      : e.clean
        ? hard
          ? SCORING.hardCleanLanding
          : SCORING.cleanLanding
        : hard
          ? SCORING.hardSketchyLanding
          : SCORING.sketchyLanding;
  return { points: Math.round(base * difficulty * landing), base, difficulty, landing, grade };
}

/** "backflip", "double front flip": what a crash's flip was meant to be. */
function flipWords(flipDeg: number): string {
  const turns = Math.max(1, Math.round(Math.abs(flipDeg) / 360));
  return `${multiple(turns).toLowerCase()}${flipDeg > 0 ? 'front flip' : 'backflip'}`;
}

export class TrickScorer {
  score = 0;
  best = 0;
  /**
   * Where the discipline and the take-off stance come from (the land event does not carry them).
   * The play session points this at the sim's rider; without it the discipline is read from the
   * grab (a ski grab means skis) and the take-off counts as the natural stance.
   */
  rider: (() => TrickContext | null) | null = null;

  reset(): void {
    this.score = 0;
  }

  private context(e: LandEvent): TrickContext {
    const r = this.rider?.() ?? null;
    const fromEvent = typeof e.takeoffStance === 'number' && e.takeoffStance !== 0 ? Math.sign(e.takeoffStance) : null;
    if (r) return { discipline: r.discipline, takeoffStance: fromEvent ?? r.takeoffStance };
    return { discipline: e.grab && isSkiGrab(e.grab) ? 'ski' : 'snowboard', takeoffStance: fromEvent ?? 1 };
  }

  /** Returns a callout for events worth showing, or null. */
  handle(event: RiderEvent | GroundTrickEvent): Callout | null {
    if (isGroundTrickEvent(event)) {
      const points = groundTrickPoints(event);
      if (points <= 0) return null;
      this.score += points;
      this.best = Math.max(this.best, this.score);
      return {
        text: groundTrickName(event),
        detail: `${event.durationS.toFixed(1)} s · +${points.toLocaleString('en-US')}`,
        points,
        tone: event.clean ? 'good' : 'info',
      };
    }
    switch (event.type) {
      case 'land': {
        const trick = nameTrick(event, this.context(event));
        if (event.airTime < PHYS.minTrickAir && trick.spinDeg < 180 && trick.inversions === 0 && !event.grab) return null;
        const { points, grade } = scoreTrick(event, trick);
        this.score += points;
        this.best = Math.max(this.best, this.score);
        const hard = event.hard === true ? ' · hard' : '';
        return {
          text: trick.name,
          detail: `${GRADE_LABEL[grade]}${hard} · ${event.airTime.toFixed(1)} s · +${points.toLocaleString('en-US')}`,
          points,
          tone: event.clean ? 'good' : 'info',
          grade,
        };
      }
      case 'crash': {
        const raw = num(event.flipDeg);
        const flip = round180(raw);
        if (event.reason === 'under-rotated' || (event.reason !== 'tree' && Math.abs(flip) >= 180)) {
          const words = flipWords(Math.abs(flip) >= 180 ? flip : Math.sign(raw) * 360 || -360);
          return { text: 'Under-rotated', detail: `the ${words} came round short`, points: 0, tone: 'bad' };
        }
        const why = event.reason === 'impact' ? 'landed too hard' : event.reason === 'tree' ? 'met a tree' : 'board not lined up';
        // Say what was being tried, so a bail teaches: "board not lined up · the 360 came round to 270".
        const tried = Math.abs(round180(num(event.spinDeg)));
        return {
          text: 'Wipeout',
          detail: tried >= 180 && event.reason !== 'tree' ? `${why} · going for a ${tried}` : why,
          points: 0,
          tone: 'bad',
        };
      }
      case 'boundary':
        return { text: 'Edge of the map', detail: 'press R to ride again', points: 0, tone: 'info' };
      default:
        // takeoff, recovered, polePlant and slash score nothing: a slash is a skid turn or hockey stop, which
        // any carve can spam and which only scrubs speed, so it neither pays nor extends a combo.
        return null;
    }
  }
}
