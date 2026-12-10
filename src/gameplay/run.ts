// The rules of one run: race timer, gates passed and missed, time penalties,
// trick score with a combo multiplier, and the finish. Free ride uses the same
// score and combo rules with no course and no clock to beat.
//
// Pure and deterministic: it only sees fixed time steps, rider positions and
// what the trick scorer awarded, so tests drive it exactly as the game does.

import { crossLine, type Course } from './course.ts';

export type RunMode = 'race' | 'free';
export type GateState = 'pending' | 'passed' | 'missed';

export const RULES = {
  /** Seconds added to the race time for each missed gate. */
  missPenaltyS: 5,
  /** Seconds taken off the race time for each clean landing of a kicker jump that stayed in the air at least kickerMinAirS. */
  kickerBonusS: 0.5,
  kickerMinAirS: 0.6,
  /** Each trick landed in a chain adds this much to the multiplier. */
  comboStep: 0.5,
  maxMultiplier: 4,
  /** A chain ends this long after its last trick, clean landing or gate: a long pause breaks it. */
  comboWindowS: 14,
  /** Crossings further than this from a gate's centre are not that gate (somewhere else on the mountain). */
  gateCaptureM: 120,
  finishCaptureM: 150,
  /** Further than this from the course line counts as off course (a warning, not a rule). */
  offCourseM: 90,
} as const;

export type RunEvent =
  | { readonly type: 'gate'; readonly index: number; readonly passed: boolean; readonly lateral: number }
  | { readonly type: 'finish' }
  | { readonly type: 'combo-lost'; readonly chain: number; readonly points: number };

export interface TrickAward {
  readonly base: number;
  readonly multiplier: number;
  readonly points: number;
  /** Tricks in the chain including this one. */
  readonly chain: number;
  /** Points the whole chain has made so far, this trick included. */
  readonly chainPoints: number;
}

export interface RunResult {
  readonly mode: RunMode;
  /** Seconds on the clock, without penalties. */
  readonly rawTime: number;
  readonly penaltyTime: number;
  /** Seconds taken off for clean kicker landings (0 without any). */
  readonly bonusTime: number;
  /** rawTime + penaltyTime - bonusTime: the time that ranks. */
  readonly time: number;
  readonly score: number;
  readonly gatesPassed: number;
  readonly gatesMissed: number;
  readonly gateCount: number;
  readonly bestChain: number;
  readonly tricks: number;
  /** Fastest speed reached, m/s. */
  readonly topSpeed: number;
  /** Seconds spent in the air on jumps that counted. */
  readonly airTime: number;
  /** Biggest landed spin, degrees (0 if none). */
  readonly biggestSpin: number;
  /** The trick that scored most (after the multiplier), or null. */
  readonly bestTrick: { readonly name: string; readonly points: number } | null;
}

/** Combo multiplier for the n-th trick in a chain (n starts at 1). */
export function comboMultiplier(chain: number): number {
  if (chain <= 1) return 1;
  return Math.min(RULES.maxMultiplier, 1 + RULES.comboStep * (chain - 1));
}

export class RaceRun {
  readonly mode: RunMode;
  readonly course: Course | null;
  readonly gates: GateState[];
  /** Seconds since the run started (paused time does not count: the game stops stepping). */
  time = 0;
  score = 0;
  tricks = 0;
  chain = 0;
  /** Points made by the chain running now (after the multiplier). */
  chainPoints = 0;
  bestChain = 0;
  topSpeed = 0;
  airTime = 0;
  biggestSpin = 0;
  /** Seconds off the final time for clean kicker landings. */
  bonusTime = 0;
  /** Clean kicker landings that earned the bonus. */
  kickerLandings = 0;
  bestTrick: { name: string; points: number } | null = null;
  /** Seconds left before the chain ends; 0 when there is no chain. */
  comboLeft = 0;
  finished = false;
  /** Index of the next gate to ride through (gates.length when all are behind). */
  nextGate = 0;
  /** Index into course.line nearest the rider, for progress and the off-course warning. */
  private cursor = 0;
  private distanceFromLine = 0;
  private readonly events: RunEvent[] = [];

  constructor(mode: RunMode, course: Course | null) {
    if (mode === 'race' && !course) throw new Error('A race needs a course');
    this.mode = mode;
    this.course = mode === 'race' ? course : null;
    this.gates = this.course ? this.course.gates.map(() => 'pending') : [];
  }

  reset(): void {
    this.time = 0;
    this.score = 0;
    this.tricks = 0;
    this.chain = 0;
    this.chainPoints = 0;
    this.bestChain = 0;
    this.topSpeed = 0;
    this.airTime = 0;
    this.biggestSpin = 0;
    this.bonusTime = 0;
    this.kickerLandings = 0;
    this.bestTrick = null;
    this.comboLeft = 0;
    this.finished = false;
    this.nextGate = 0;
    this.cursor = 0;
    this.distanceFromLine = 0;
    this.gates.fill('pending');
  }

  get gatesPassed(): number {
    return this.gates.filter((g) => g === 'passed').length;
  }

  get gatesMissed(): number {
    return this.gates.filter((g) => g === 'missed').length;
  }

  get penaltyTime(): number {
    return this.gatesMissed * RULES.missPenaltyS;
  }

  get multiplier(): number {
    return this.chain === 0 ? 1 : comboMultiplier(this.chain);
  }

  /** Share of the course behind the rider, 0..1 (0 in free ride). */
  get progress(): number {
    const c = this.course;
    if (!c) return 0;
    if (this.finished) return 1;
    return Math.min(1, (c.line[this.cursor]?.s ?? 0) / c.length);
  }

  /** True when the rider has strayed well away from the course line. */
  get offCourse(): boolean {
    return this.course !== null && !this.finished && this.distanceFromLine > RULES.offCourseM;
  }

  /**
   * Advances the clock by dt and checks the move from (x0, z0) to (x1, z1)
   * against the next gates and the finish. Returns this step's events (the
   * array is reused).
   */
  step(dt: number, x0: number, z0: number, x1: number, z1: number): readonly RunEvent[] {
    this.events.length = 0;
    if (this.finished) return this.events;
    this.time += dt;
    if (this.chain > 0) {
      this.comboLeft = Math.max(0, this.comboLeft - dt);
      if (this.comboLeft === 0) this.endChain();
    }
    const c = this.course;
    if (!c) return this.events;

    this.track(x1, z1);
    // Any later gate crossed first means the earlier ones were missed.
    for (let k = this.nextGate; k < c.gates.length; k++) {
      const gate = c.gates[k];
      if (!gate) continue;
      const hit = crossLine(gate, x0, z0, x1, z1, RULES.gateCaptureM);
      if (!hit) continue;
      for (let m = this.nextGate; m < k; m++) this.resolveGate(m, false, Number.NaN);
      this.resolveGate(k, Math.abs(hit.lateral) <= gate.halfWidth, hit.lateral);
      this.nextGate = k + 1;
      break;
    }
    if (crossLine(c.finish, x0, z0, x1, z1, RULES.finishCaptureM)) {
      for (let m = this.nextGate; m < c.gates.length; m++) this.resolveGate(m, false, Number.NaN);
      this.nextGate = c.gates.length;
      this.finished = true;
      this.events.push({ type: 'finish' });
    }
    return this.events;
  }

  /** Notes the rider's speed for the run's stats (m/s). */
  observeSpeed(speed: number): void {
    if (!this.finished && speed > this.topSpeed) this.topSpeed = speed;
  }

  /**
   * Notes a landing for the run's stats, trick or not: seconds in the air and the spin (degrees). A clean landing
   * while a chain is alive refreshes its window (RULES.comboWindowS), as a trick or a clean gate does.
   */
  landed(airTime: number, spinDeg: number, clean = false): void {
    if (this.finished) return;
    if (clean && this.chain > 0) this.comboLeft = RULES.comboWindowS;
    if (Number.isFinite(airTime) && airTime > 0) this.airTime += airTime;
    if (Number.isFinite(spinDeg)) this.biggestSpin = Math.max(this.biggestSpin, Math.abs(spinDeg));
  }

  /**
   * A landing after a jump off a kicker: a clean one that stayed in the air long enough takes
   * RULES.kickerBonusS off the final time. Returns the seconds taken off (0 when it earns none).
   */
  kickerLanding(clean: boolean, airTime: number): number {
    if (this.finished || this.mode !== 'race' || !clean || !(airTime >= RULES.kickerMinAirS)) return 0;
    this.bonusTime += RULES.kickerBonusS;
    this.kickerLandings += 1;
    return RULES.kickerBonusS;
  }

  /**
   * Scores a landed trick worth `base` points through the combo; `name` feeds
   * the best-trick stat. Returns what was awarded.
   */
  trick(base: number, name = 'trick'): TrickAward {
    if (this.finished || base <= 0) return { base, multiplier: 1, points: 0, chain: this.chain, chainPoints: this.chainPoints };
    this.chain += 1;
    this.tricks += 1;
    this.bestChain = Math.max(this.bestChain, this.chain);
    const multiplier = comboMultiplier(this.chain);
    const points = Math.round(base * multiplier);
    this.score += points;
    this.chainPoints += points;
    this.comboLeft = RULES.comboWindowS;
    if (!this.bestTrick || points > this.bestTrick.points) this.bestTrick = { name, points };
    return { base, multiplier, points, chain: this.chain, chainPoints: this.chainPoints };
  }

  /** A wipeout ends the chain. */
  crash(): void {
    if (this.chain > 0) this.endChain();
  }

  /** Test hook and debug aid: ends the run where it stands, missing every gate left. */
  forceFinish(): void {
    if (this.finished || !this.course) return;
    for (let m = this.nextGate; m < this.course.gates.length; m++) this.gates[m] = 'missed';
    this.nextGate = this.course.gates.length;
    this.finished = true;
  }

  result(): RunResult {
    return {
      mode: this.mode,
      rawTime: this.time,
      penaltyTime: this.penaltyTime,
      bonusTime: this.bonusTime,
      time: this.time + this.penaltyTime - this.bonusTime,
      score: this.score,
      gatesPassed: this.gatesPassed,
      gatesMissed: this.gatesMissed,
      gateCount: this.gates.length,
      bestChain: this.bestChain,
      tricks: this.tricks,
      topSpeed: this.topSpeed,
      airTime: this.airTime,
      biggestSpin: this.biggestSpin,
      bestTrick: this.bestTrick,
    };
  }

  private resolveGate(index: number, passed: boolean, lateral: number): void {
    if (this.gates[index] !== 'pending') return;
    this.gates[index] = passed ? 'passed' : 'missed';
    // A clean gate keeps a trick chain alive.
    if (passed && this.chain > 0) this.comboLeft = RULES.comboWindowS;
    this.events.push({ type: 'gate', index, passed, lateral });
  }

  private endChain(): void {
    if (this.chain >= 2) this.events.push({ type: 'combo-lost', chain: this.chain, points: this.chainPoints });
    this.chain = 0;
    this.chainPoints = 0;
    this.comboLeft = 0;
  }

  /** Moves the nearest-point cursor along the line (searching a window around it). */
  private track(x: number, z: number): void {
    const line = this.course?.line;
    if (!line || line.length === 0) return;
    const from = Math.max(0, this.cursor - 20);
    const to = Math.min(line.length - 1, this.cursor + 40);
    let best = this.cursor;
    let bestD = Infinity;
    for (let k = from; k <= to; k++) {
      const p = line[k];
      if (!p) continue;
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    this.cursor = best;
    this.distanceFromLine = Math.sqrt(bestD);
  }
}
