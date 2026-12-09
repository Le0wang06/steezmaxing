// The landing moment's feel, as pure rules: how a landed trick bends time (a hit-stop freeze, or a short
// slow-motion on a big perfect landing), how hard the camera shakes, how big the snow burst is, which
// sound plays (a rising sting scaled by the points, or a scrape on a sketchy landing), and the grade word
// shown after the callout. The game (src/core/game.ts) applies the plan; the HUD (src/ui/hud.ts) shows the
// word. Nothing here touches the DOM, Web Audio or three.js, so the timing is unit-tested exactly.
//
// Reference: the Riders Republic landing study in the fun/juice brief (a pill per perfect landing whose
// multiplier grows with the chain, and a grade word half a second to a second after touchdown), and the
// usual game-feel toolkit of hit-stop, slow-motion and trauma shake (Vlambeer's "The art of screenshake",
// 2013; Squirrel Eiserloh, "Juicing your cameras with math", GDC 2016).

/** What the landing feel reads from a trick callout (src/gameplay/tricks.ts Callout, a subset). */
export interface LandedCallout {
  readonly points: number;
  readonly tone: 'good' | 'bad' | 'info';
  /** Present on air-trick landings only. */
  readonly grade?: 'perfect' | 'clean' | 'sketchy';
}

export const FEEL = {
  /** A perfect landing worth more than this many points slows the game. */
  slowMinPoints: 1500,
  /** Slow-motion: game speed, how long it holds (real seconds), then how long it eases back to full speed. */
  slowScale: 0.35,
  slowHold: 0.25,
  slowEase: 0.15,
  /** The freeze that opens a slow-motion (real seconds). */
  slowFreeze: 0.04,
  /** A good landing under the slow-motion bar freezes for hitStopMin..hitStopMax by size (real seconds). */
  hitStopMin: 0.03,
  hitStopMax: 0.07,
  /** Landings worth less than this get no freeze at all (a bump with a grab is not a moment). */
  hitStopMinPoints: 150,
  /** Hard ceiling: one warp never costs the game more than this much time (seconds). */
  maxStall: 0.4,
  /** After a warp, real seconds before another may start, so landings in a row never chain into a long stall. */
  cooldown: 1,
  /** Camera trauma (0..1, shake is trauma squared): a good landing, by size; a sketchy one; a crash. */
  traumaGood: 0.1,
  traumaGoodPerSize: 0.22,
  traumaSketchy: 0.34,
  traumaCrash: 0.75,
  /** Under reduced motion, shake is scaled by this and time never bends. */
  reducedShake: 0.4,
  /** Points that count as size 0 and size 1 (log scale between). */
  sizeFrom: 250,
  sizeTo: 10_000,
} as const;

/** 0..1: how big a trick is, on a log scale from FEEL.sizeFrom to FEEL.sizeTo points. */
export function trickSize(points: number): number {
  if (!(points > FEEL.sizeFrom)) return 0;
  return Math.min(1, Math.log(points / FEEL.sizeFrom) / Math.log(FEEL.sizeTo / FEEL.sizeFrom));
}

export type WarpKind = 'none' | 'hitstop' | 'slowmo';

export interface LandingPlan {
  readonly warp: WarpKind;
  /** Freeze at the start of the warp, real seconds (0 with no warp). */
  readonly freeze: number;
  /** Camera trauma to add (0..1). */
  readonly trauma: number;
  /** Snow burst strength (0..1), 0 for none. */
  readonly burst: number;
  /** Play the rising sting for this many points, or 0 for none. */
  readonly sting: number;
  /** Play the scrape (a sketchy landing). */
  readonly scrape: boolean;
}

const NOTHING: LandingPlan = { warp: 'none', freeze: 0, trauma: 0, burst: 0, sting: 0, scrape: false };

/**
 * The feel of a landed trick callout. Good landings (perfect or clean) get the reward: a freeze or, for a
 * perfect one over FEEL.slowMinPoints, slow-motion; a sting; a snow burst; a light shake by size. Sketchy
 * landings get a scrape and a stagger shake, nothing that holds the game up. Anything without a grade (a
 * ground trick, a notice) gets nothing here. Reduced motion: no warp, lighter shake.
 */
export function landingPlan(c: LandedCallout, reducedMotion: boolean): LandingPlan {
  if (c.grade === undefined || !(c.points > 0)) return NOTHING;
  const shake = reducedMotion ? FEEL.reducedShake : 1;
  if (c.grade === 'sketchy') return { ...NOTHING, trauma: FEEL.traumaSketchy * shake, scrape: true };
  const size = trickSize(c.points);
  const trauma = (FEEL.traumaGood + FEEL.traumaGoodPerSize * size) * shake;
  const burst = 0.35 + 0.65 * size;
  if (reducedMotion) return { warp: 'none', freeze: 0, trauma, burst, sting: c.points, scrape: false };
  if (c.grade === 'perfect' && c.points > FEEL.slowMinPoints) return { warp: 'slowmo', freeze: FEEL.slowFreeze, trauma, burst, sting: c.points, scrape: false };
  if (c.points < FEEL.hitStopMinPoints) return { warp: 'none', freeze: 0, trauma, burst, sting: c.points, scrape: false };
  const freeze = FEEL.hitStopMin + (FEEL.hitStopMax - FEEL.hitStopMin) * size;
  return { warp: 'hitstop', freeze, trauma, burst, sting: c.points, scrape: false };
}

/** Camera trauma for a crash (no freeze: a bail never holds the game up). */
export function crashTrauma(reducedMotion: boolean): number {
  return FEEL.traumaCrash * (reducedMotion ? FEEL.reducedShake : 1);
}

// ---------------------------------------------------------------------------
// Time warp: the game clock's speed through a hit-stop or a slow-motion.
// ---------------------------------------------------------------------------

/** ∫0..u of smoothstep(x) dx = u³ - u⁴/2. */
function smoothstepIntegral(u: number): number {
  return u * u * u - (u * u * u * u) / 2;
}

/**
 * Bends game time against real time. A warp is a freeze (game speed 0), then for a slow-motion a hold at
 * FEEL.slowScale and an ease back to 1 along a smoothstep. `advance(real)` returns how much game time the
 * real time is worth, integrating exactly across phase changes, so the result does not depend on frame rate.
 *
 * Guarantees (tests/unit/landingFeel.test.ts): one warp costs at most FEEL.maxStall seconds of game time; a
 * landing during a warp or its cooldown never stretches it or starts another; game time never runs backwards
 * or faster than real time.
 */
export class TimeWarp {
  private active = false;
  /** Real seconds since the warp began. */
  private t = 0;
  private freeze = 0;
  private hold = 0;
  private ease = 0;
  private scale = 1;
  /** Real seconds left before another warp may start. */
  private cool = 0;

  /** True while the game is held still (the freeze at the start of a warp). */
  get frozen(): boolean {
    return this.active && this.t < this.freeze;
  }

  /** True from the start of a warp until game speed is back to 1. */
  get warping(): boolean {
    return this.active;
  }

  /** The game speed right now (0 frozen, 1 normal). */
  get speed(): number {
    if (!this.active) return 1;
    const t = this.t;
    if (t < this.freeze) return 0;
    if (t < this.freeze + this.hold) return this.scale;
    if (t < this.freeze + this.hold + this.ease) {
      const u = (t - this.freeze - this.hold) / this.ease;
      return this.scale + (1 - this.scale) * u * u * (3 - 2 * u);
    }
    return 1;
  }

  /**
   * Starts a warp. Ignored while one runs and for FEEL.cooldown after it: back-to-back landings never stack into
   * a longer stall.
   */
  trigger(kind: WarpKind, freeze: number): void {
    if (!(freeze >= 0) || !Number.isFinite(freeze)) throw new Error(`TimeWarp freeze must be a finite number >= 0, got ${freeze}`);
    if (kind === 'none' || this.active || this.cool > 0) return;
    this.active = true;
    this.t = 0;
    this.freeze = freeze;
    if (kind === 'slowmo') {
      this.hold = FEEL.slowHold;
      this.ease = FEEL.slowEase;
      this.scale = FEEL.slowScale;
    } else {
      this.hold = 0;
      this.ease = 0;
      this.scale = 1;
    }
    // The ceiling holds whatever the constants say: shorten the freeze, then the hold, to fit it.
    const cost = (): number => this.freeze + this.hold * (1 - this.scale) + (this.ease * (1 - this.scale)) / 2;
    if (cost() > FEEL.maxStall) this.freeze = Math.max(0, FEEL.maxStall - (cost() - this.freeze));
    if (cost() > FEEL.maxStall) this.hold = Math.max(0, (FEEL.maxStall - this.freeze - (this.ease * (1 - this.scale)) / 2) / (1 - this.scale));
  }

  /** Game time elapsed `t` real seconds into the warp. */
  private gameAt(t: number): number {
    const f = this.freeze;
    const h = this.hold;
    const e = this.ease;
    const s = this.scale;
    if (t <= f) return 0;
    if (t <= f + h) return s * (t - f);
    if (e > 0 && t <= f + h + e) {
      const u = (t - f - h) / e;
      return s * h + e * (s * u + (1 - s) * smoothstepIntegral(u));
    }
    return s * h + e * (s + (1 - s) / 2) + (t - f - h - e);
  }

  /** Moves the warp on by `real` seconds and returns the game time they are worth. */
  advance(real: number): number {
    if (!(real > 0)) return 0;
    if (!this.active) {
      this.cool = Math.max(0, this.cool - real);
      return real;
    }
    const from = this.t;
    const to = from + real;
    const game = this.gameAt(to) - this.gameAt(from);
    this.t = to;
    if (to >= this.freeze + this.hold + this.ease) {
      this.active = false;
      this.cool = FEEL.cooldown;
    }
    return Math.min(real, Math.max(0, game));
  }

  /** Ends any warp at once (a restart). */
  reset(): void {
    this.active = false;
    this.t = 0;
    this.cool = 0;
  }
}

// ---------------------------------------------------------------------------
// The grade word shown after a good landing's callout.
// ---------------------------------------------------------------------------

export type GradeWord = 'GOOD' | 'GREAT' | 'SICK' | 'INSANE' | 'LEGENDARY';

/** The lowest trick points (after the landing factors, before the combo) for each word, highest first. */
export const GRADE_WORDS: readonly { readonly word: GradeWord; readonly min: number }[] = [
  { word: 'LEGENDARY', min: 9_000 },
  { word: 'INSANE', min: 5_000 },
  { word: 'SICK', min: 2_500 },
  { word: 'GREAT', min: 1_200 },
  { word: 'GOOD', min: 1 },
];

/** Seconds of game time between the callout and its grade word. */
export const GRADE_DELAY_S = 0.5;

/** The grade word for a trick's points, or null for none (0 points or not a number). */
export function gradeWord(points: number): GradeWord | null {
  if (!(points >= 1)) return null;
  for (const g of GRADE_WORDS) if (points >= g.min) return g.word;
  return null;
}

// ---------------------------------------------------------------------------
// The sting: a rising arpeggio whose pitch, note count and tail grow with the points.
// ---------------------------------------------------------------------------

export interface Sting {
  /** Note frequencies (Hz), rising. */
  readonly notes: readonly number[];
  /** Seconds between note starts. */
  readonly step: number;
  /** Ring-out of the last note (s). */
  readonly tail: number;
  /** Seconds from the first note to the end of the last. */
  readonly length: number;
  /** 0..1 loudness. */
  readonly peak: number;
}

/** Major pentatonic steps over two octaves, in semitones. */
const PENTATONIC = [0, 4, 7, 12, 16, 19, 24] as const;

/** The sting for a trick worth `points`: 2 to 7 notes rising from a root that climbs a fifth with size. */
export function stingFor(points: number): Sting {
  const size = trickSize(points);
  const count = 2 + Math.round(5 * size);
  const root = 440 * 2 ** (Math.round(7 * size) / 12);
  const notes: number[] = [];
  for (let k = 0; k < count; k++) notes.push(root * 2 ** ((PENTATONIC[k] ?? 24) / 12));
  const step = 0.06 - 0.015 * size;
  const tail = 0.25 + 0.6 * size;
  return { notes, step, tail, length: step * (count - 1) + tail, peak: 0.14 + 0.08 * size };
}
