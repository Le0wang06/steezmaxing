// Turns rider events into trick callouts and score: the real name of every
// landed trick (snowboard or freeski naming), its points broken into rotation,
// grab, air, landing, style and variety, and the crash calls. Naming rules and
// the sources behind them: docs/GAMEPLAY.md, "Trick names"; the score:
// docs/GAMEPLAY.md, "Style scoring".

import type { Discipline } from '../core/discipline.ts';
import { PHYS, type GrabName, type RiderEvent } from '../physics/physics.ts';
import { groundTrickName, groundTrickPoints, isGroundTrickEvent, type GroundTrickEvent } from './groundTricks.ts';

export interface Callout {
  /** The headline: for an air trick the compact line "PERFECT · BS 720 INDY +4,850 · STYLE ×2.4". */
  readonly text: string;
  readonly detail: string;
  /** The trick's full name, kept as the run's best trick (absent on crashes and notices). */
  readonly trick?: string;
  readonly points: number;
  readonly tone: 'good' | 'bad' | 'info';
  /** How the landing went (an air trick), for the feed's colour; absent on crashes and ground tricks. */
  readonly grade?: LandingGrade;
  /**
   * An air trick only: perfect landings in a row this run, this one included, 1 to SCORING.perfectChainMax (held
   * there); 0 when this landing was not perfect. A sketchy or clean landing, or a wipeout, starts it again.
   */
  readonly perfectChain?: number;
  /** An air trick only: the first landing of this trick's name this run; it paid SCORING.newTrickBonus and the line says NEW. */
  readonly isNew?: boolean;
  /**
   * An air trick landed perfectly only: the chain bonus the landing paid, SCORING.perfectBonus x perfectChain (x the trick's variety factor, so 1 for a fresh trick). It is
   * already in `points`; the HUD shows it as "PERFECT LANDING xn +bonus". Absent on any other landing.
   */
  readonly perfectBonus?: number;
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
  /** Points before the factors: rotation + grab + air. */
  readonly base: number;
  /** Spin and inversion points. */
  readonly rotation: number;
  /** Grab quality: the hold's length (a longer hold is a tweak). */
  readonly grab: number;
  readonly air: number;
  /** Off-axis and switch. */
  readonly difficulty: number;
  readonly landing: number;
  /** Smooth rotation, the pop's timing and a grab held through the air (1 when the event carries no style). */
  readonly style: number;
  /** Repeats in the last few tricks earn less, a new trick more (1 outside a scorer's history). */
  readonly variety: number;
  /** The landing mode: Manual scores SCORING.manualFactor. */
  readonly mode: number;
  /** Every factor together: points = base x multiplier. */
  readonly multiplier: number;
  readonly grade: LandingGrade;
}

export const SCORING = {
  /** Points for n inversions: perInversion x n(n+1)/2, so a double is worth three singles and a triple six. */
  perInversion: 800,
  /** A spin and a flip together (cork, rodeo, misty). */
  offAxisFactor: 1.25,
  /** Taking off switch. */
  switchFactor: 1.2,
  /**
   * A perfect landing: clean, the board within perfectOffsetDeg of the travel line, and no harder than perfectMaxImpact
   * (m/s into the slope; the physics calls a landing hard from Tuning.softImpact, 6.95 m/s at the default, which a big
   * kicker's ordinary landing passes, so only a really hard one costs the perfect).
   */
  perfectLanding: 1.75,
  perfectOffsetDeg: 8,
  perfectMaxImpact: 10.2,
  /** The perfect-landing streak shown to the player counts up to this (x1 to x5). */
  perfectChainMax: 5,
  /** Each perfect landing in a row pays this x its place in the streak (+500, +1,000 ... +2,500 for a fresh trick), after every factor but variety. */
  perfectBonus: 500,
  /** Landing factors: clean and soft, clean but hard, sketchy, sketchy and hard. */
  cleanLanding: 1.5,
  hardCleanLanding: 1.2,
  sketchyLanding: 1,
  hardSketchyLanding: 0.8,
  /**
   * Style: styleBase, plus up to styleSmooth for a rotation never corrected in the air, up to styleTiming for a pop
   * let go on the lip, and styleTweak for a grab held through at least styleTweakShare of the air. 0.85..1.25.
   */
  styleBase: 0.85,
  /** Clean exits retaining 94–100% of momentum earn up to eight percent. */
  exitBonus: 0.08,
  styleSmooth: 0.2,
  styleTiming: 0.1,
  styleTweak: 0.1,
  styleTweakShare: 0.5,
  /**
   * Variety: each landing of the same trick (spin, flips, stance and direction; the grab aside) in the last
   * varietyWindow tricks multiplies by repeatFactor, down to varietyFloor. The first landing of a trick's name (grab
   * included) this run pays newTrickBonus on top, after every factor, and is tagged NEW; a Straight Air never is.
   */
  varietyWindow: 8,
  repeatFactor: 0.7,
  varietyFloor: 0.15,
  newTrickBonus: 300,
  /** Grabs: grabBase for a grab held the minimum (PHYS.minGrabTime), and grabTick more for every grabTickS it is held. */
  grabBase: 100,
  grabTick: 150,
  grabTickS: 0.4,
  /** Manual landing mode: no correction, so its landings pay this much more. */
  manualFactor: 1.2,
} as const;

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

/** Points for a held grab: 100 for the minimum hold, and 150 more for every 0.4 s held (0.4 s 250, 0.8 s 400, 1.2 s 550). */
export function grabPoints(grabTime: number): number {
  if (!(grabTime >= PHYS.minGrabTime)) return 0;
  return SCORING.grabBase + SCORING.grabTick * Math.floor(grabTime / SCORING.grabTickS + 1e-9);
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

/**
 * Perfect, clean or sketchy: a clean landing within perfectOffsetDeg of the travel line and no harder than
 * perfectMaxImpact is perfect (an event with no impact reading falls back to its `hard` flag).
 */
export function landingGrade(e: LandEvent): LandingGrade {
  if (!e.clean) return 'sketchy';
  const impact = typeof e.impact === 'number' && Number.isFinite(e.impact) ? e.impact : null;
  const soft = impact !== null ? impact <= SCORING.perfectMaxImpact : e.hard !== true;
  if (soft && num(e.offsetDeg) <= SCORING.perfectOffsetDeg) return 'perfect';
  return 'clean';
}

/** The style factor (SCORING.styleBase..): smooth rotation, pop timing, a grab held through the air. 1 when the event has no style. */
export function styleFactor(e: LandEvent): number {
  if (e.smooth === undefined && e.timing === undefined) return 1;
  const smooth = Math.max(0, Math.min(1, num(e.smooth ?? 1)));
  const timing = Math.max(0, Math.min(1, num(e.timing ?? 1)));
  const tweak = e.grab && e.airTime > 0 && num(e.grabTime) >= SCORING.styleTweakShare * e.airTime ? SCORING.styleTweak : 0;
  return SCORING.styleBase + SCORING.styleSmooth * smooth + SCORING.styleTiming * timing + tweak;
}

/**
 * Points for a landed trick: (rotation + grab + air) x difficulty (off-axis, switch) x landing (clean or sketchy, soft
 * or hard) x style x variety (given: TrickScorer keeps the history) x the landing mode's factor.
 */
export function scoreTrick(e: LandEvent, trick: Trick, variety = 1): TrickScore {
  const grab = e.grab ? grabPoints(e.grabTime) : 0;
  const rotation = spinPoints(trick.spinDeg) + inversionPoints(trick.inversions);
  const air = airPoints(e.airTime);
  const base = rotation + grab + air;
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
  const exit = e.clean && e.retained !== undefined ? Math.max(0, Math.min(1, (num(e.retained) - 0.94) / 0.06)) : 0;
  const style = styleFactor(e) * (1 + SCORING.exitBonus * exit);
  const mode = e.assist === 'manual' ? SCORING.manualFactor : 1;
  const multiplier = difficulty * landing * style * variety * mode;
  return { points: Math.round(base * multiplier), base, rotation, grab, air, difficulty, landing, style, variety, mode, multiplier, grade };
}

/** The trick with its grab left off: what repeating it means for variety ("Backside 360 Indy" and "Backside 360 Melon" are one trick). */
export function varietyKey(trick: Trick, grab: GrabName | null): string {
  return grab ? trick.name.slice(0, Math.max(0, trick.name.length - grabName(grab).length)).trim() : trick.name;
}

/**
 * The variety factor for landing `key` after `history` (oldest first, keys): SCORING.repeatFactor per time it was
 * landed in the last SCORING.varietyWindow tricks, down to SCORING.varietyFloor.
 */
export function varietyFactor(key: string, history: readonly string[]): number {
  let repeats = 0;
  for (let k = Math.max(0, history.length - SCORING.varietyWindow); k < history.length; k++) if (history[k] === key) repeats++;
  return Math.max(SCORING.varietyFloor, SCORING.repeatFactor ** repeats);
}

/** True when a landed trick counts as new this run: its name (grab included) not landed yet, and not a Straight Air. */
export function isNewTrick(trick: Trick, seen: ReadonlySet<string>): boolean {
  return trick.name !== 'Straight Air' && !seen.has(trick.name);
}

const SHORT: Readonly<Record<string, string>> = { Frontside: 'FS', Backside: 'BS', Switch: 'SW' };

/** The trick's name for the compact popup: upper case, Frontside / Backside / Switch shortened ("BS 720 INDY"). */
export function shortName(name: string): string {
  return name
    .split(' ')
    .map((w) => SHORT[w] ?? w)
    .join(' ')
    .toUpperCase();
}

/** "×2.4": a multiplier to one decimal. */
function times(x: number): string {
  return `×${(Math.round(x * 10) / 10).toFixed(1)}`;
}

/**
 * The compact popup line: "PERFECT · BS 720 INDY +4,850 · STYLE ×2.4" (the multiplier is every factor together), with
 * " · NEW" after it and the new-trick bonus in the points for a trick's first landing this run.
 */
export function popupLine(grade: LandingGrade, name: string, score: TrickScore, isNew = false): string {
  const points = score.points + (isNew ? SCORING.newTrickBonus : 0);
  return `${grade.toUpperCase()} · ${shortName(name)} +${points.toLocaleString('en-US')} · STYLE ${times(score.multiplier)}${isNew ? ' · NEW' : ''}`;
}

/** The breakdown under it: "spin 700 · grab 250 · air 80 · landing ×1.8 · style ×1.1 · new +300 · 1.4 s". */
export function breakdownLine(score: TrickScore, airTime: number, hard: boolean, isNew = false, perfectBonus = 0): string {
  const parts: string[] = [];
  if (score.rotation > 0) parts.push(`spin ${score.rotation.toLocaleString('en-US')}`);
  if (score.grab > 0) parts.push(`grab ${score.grab}`);
  if (score.air > 0) parts.push(`air ${score.air}`);
  parts.push(`landing ${times(score.landing)}${hard ? ' hard' : ''}`);
  if (score.difficulty !== 1) parts.push(`difficulty ${times(score.difficulty)}`);
  if (score.style !== 1) parts.push(`style ${times(score.style)}`);
  if (score.variety !== 1) parts.push(`repeat ${times(score.variety)}`);
  if (score.mode !== 1) parts.push(`manual ${times(score.mode)}`);
  if (isNew) parts.push(`new +${SCORING.newTrickBonus}`);
  if (perfectBonus > 0) parts.push(`perfect +${perfectBonus.toLocaleString('en-US')}`);
  parts.push(`${airTime.toFixed(1)} s`);
  return parts.join(' · ');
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
  /** The last tricks' variety keys (oldest first, at most SCORING.varietyWindow), and every name landed this run. */
  private readonly history: string[] = [];
  private readonly seen = new Set<string>();
  /** Perfect landings in a row (an air trick each), held at SCORING.perfectChainMax. */
  private perfects = 0;

  reset(): void {
    this.score = 0;
    this.history.length = 0;
    this.seen.clear();
    this.perfects = 0;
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
      const name = groundTrickName(event);
      return {
        text: name,
        trick: name,
        detail: `${event.durationS.toFixed(1)} s · +${points.toLocaleString('en-US')}`,
        points,
        tone: event.clean ? 'good' : 'info',
      };
    }
    switch (event.type) {
      case 'land': {
        const trick = nameTrick(event, this.context(event));
        if (event.airTime < PHYS.minTrickAir && trick.spinDeg < 180 && trick.inversions === 0 && !event.grab) return null;
        const key = varietyKey(trick, event.grab);
        const score = scoreTrick(event, trick, varietyFactor(key, this.history));
        const isNew = isNewTrick(trick, this.seen);
        this.history.push(key);
        if (this.history.length > SCORING.varietyWindow) this.history.shift();
        this.seen.add(trick.name);
        const { grade } = score;
        this.perfects = grade === 'perfect' ? Math.min(SCORING.perfectChainMax, this.perfects + 1) : 0;
        const perfectChain = this.perfects;
        // A perfect landing pays perfectBonus x its place in the streak on top of the trick, after every factor but
        // variety: a repeated trick pays a smaller bonus too, so a perfect-landed spam still earns less than fresh tricks.
        const perfectBonus = grade === 'perfect' ? Math.round(SCORING.perfectBonus * perfectChain * score.variety) : 0;
        const points = score.points + (isNew ? SCORING.newTrickBonus : 0) + perfectBonus;
        this.score += points;
        this.best = Math.max(this.best, this.score);
        // The same facts on the event itself, for whatever reads the step's events after the scorer (docs/GAMEPLAY.md).
        event.grade = grade;
        event.perfectChain = perfectChain;
        event.isNew = isNew;
        return {
          text: popupLine(grade, trick.name, score, isNew),
          detail: breakdownLine(score, event.airTime, event.hard === true, isNew, perfectBonus),
          trick: trick.name,
          points,
          tone: event.clean ? 'good' : 'info',
          grade,
          perfectChain,
          isNew,
          ...(perfectBonus > 0 ? { perfectBonus } : {}),
        };
      }
      case 'crash': {
        this.perfects = 0;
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
