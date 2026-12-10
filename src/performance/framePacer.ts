// Frame pacing: advance the game by the display's beat, not by the wobble in the frame stamps.
//
// requestAnimationFrame stamps each frame when its work begins. On the studio's 120 Hz Mac (Chrome,
// Metal) the stamps wobble by up to a millisecond round a steady 8.333 ms refresh: about one frame in
// nine comes 7.4 ms after the last and the next 9.3 ms after it, the pair summing to two refreshes.
// The screen still shows every frame on its vsync tick, so a game advanced by the raw gaps puts the
// world a millisecond early on one frame and late on the next: 26 mm of judder at 94 km/h, the
// largest motion error measured on a ride (docs/PERFORMANCE_BUDGET.md, "Smoothness").
//
// The pacer learns the refresh period from gaps near one refresh, rounds each gap that sits close
// to a whole number of refreshes onto it, and books the rounding in a debt it pays back a tenth at a
// time, so game time never strays from wall time by more than a few refreshes. A gap far from the
// beat (a real hitch, a variable-refresh display) passes through untouched; a long one (a pause, a
// background tab) clears the debt. Pure and allocation-free: one call per frame.

/** Seconds of game time per frame for a raw rAF gap, snapped to the display's refresh where it fits. */
export class FramePacer {
  /** The learnt refresh period (s), or 0 while learning. */
  period = 0;
  /** Game time owed to (positive) or taken from (negative) the wall clock by rounding (s). */
  debt = 0;
  private learnSum = 0;
  private learnCount = 0;
  private offBeat = 0;

  /** `raw` is the wall-clock gap since the last frame (s); returns the gap the game should advance by. */
  pace(raw: number): number {
    if (!(raw > 0) || !Number.isFinite(raw)) return raw;
    if (raw > PACING.passThrough) {
      // A pause or a long hitch: show it as it was, owe nothing.
      this.debt = 0;
      return raw;
    }
    if (this.period === 0) {
      this.learn(raw);
      return raw;
    }
    const beats = Math.round(raw / this.period);
    const tolerance = Math.min(PACING.maxTolerance, PACING.tolerance * this.period);
    let paced = raw;
    if (beats >= 1 && beats <= PACING.maxBeats && Math.abs(raw - beats * this.period) <= tolerance) {
      paced = beats * this.period;
      this.offBeat = 0;
      // Only single-refresh gaps refine the period; the mean of the raw gaps is the true refresh.
      if (beats === 1) this.period += (raw - this.period) * PACING.periodRate;
    } else if (++this.offBeat >= PACING.relearnAfter) {
      // The refresh rate changed (a window moved to another display): learn it again.
      this.relearn();
    }
    this.debt += raw - paced;
    if (Math.abs(this.debt) > PACING.maxDebtBeats * (this.period || raw)) {
      paced += this.debt;
      this.debt = 0;
    } else {
      const pay = this.debt * PACING.payRate;
      paced += pay;
      this.debt -= pay;
    }
    return paced;
  }

  /** Forget the period and the debt (a new ride, a resumed tab). */
  reset(): void {
    this.relearn();
    this.debt = 0;
  }

  private relearn(): void {
    this.period = 0;
    this.learnSum = 0;
    this.learnCount = 0;
    this.offBeat = 0;
  }

  private learn(raw: number): void {
    if (raw > PACING.learnMax) return;
    this.learnSum += raw;
    this.learnCount++;
    if (this.learnCount < PACING.learnFrames) return;
    const mean = this.learnSum / this.learnCount;
    this.learnSum = 0;
    this.learnCount = 0;
    this.period = mean;
  }
}

export const PACING = {
  /** Gaps longer than this (s) pass straight through and clear the debt. */
  passThrough: 0.1,
  /** Gaps longer than this (s) are not used to learn the period (a 30 Hz display is the slowest learnt). */
  learnMax: 0.04,
  /** Frames averaged for a first estimate of the period. */
  learnFrames: 12,
  /** How fast a single-refresh gap pulls the period estimate (per frame). */
  periodRate: 1 / 64,
  /** A gap snaps when within this share of a period of a whole number of periods... */
  tolerance: 0.2,
  /** ...and within this many seconds of it. */
  maxTolerance: 0.0015,
  /** Gaps of up to this many refreshes snap (a dropped frame or three). */
  maxBeats: 4,
  /** Share of the debt paid back each frame: a lone late stamp is repaid over about 20 frames. */
  payRate: 0.1,
  /** Debt over this many periods is paid at once. */
  maxDebtBeats: 2,
  /** Consecutive gaps off the beat before the period is learnt again. */
  relearnAfter: 30,
} as const;
