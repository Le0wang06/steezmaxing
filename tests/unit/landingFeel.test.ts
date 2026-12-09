// The landing moment's rules (src/effects/landingFeel.ts): the time warp never stalls the game for more than
// FEEL.maxStall (0.4 s), the slow-motion is 0.35 speed for 0.25 s easing back, the plan puts the reward on good
// landings only, reduced motion bends no time, the grade words sit on their thresholds, and the sting grows
// with the points.

import { describe, expect, it } from 'vitest';
import { crashTrauma, FEEL, GRADE_WORDS, gradeWord, landingPlan, stingFor, TimeWarp, trickSize, type WarpKind } from '../../src/effects/landingFeel.ts';

/** Runs `warp` frame by frame and returns the game time lost against real time while it was warping. */
function stallOf(warp: TimeWarp, frame: number, seconds: number): { stall: number; minSpeedSeen: number } {
  let stall = 0;
  let minSpeedSeen = 1;
  for (let t = 0; t < seconds; t += frame) {
    minSpeedSeen = Math.min(minSpeedSeen, warp.speed);
    const game = warp.advance(frame);
    expect(game).toBeGreaterThanOrEqual(0);
    expect(game).toBeLessThanOrEqual(frame + 1e-12);
    stall += frame - game;
  }
  return { stall, minSpeedSeen };
}

describe('TimeWarp', () => {
  it('is a no-op with no warp', () => {
    const w = new TimeWarp();
    expect(w.advance(1 / 60)).toBeCloseTo(1 / 60, 12);
    expect(w.frozen).toBe(false);
    expect(w.speed).toBe(1);
  });

  it('slow-motion: frozen for the freeze, 0.35 speed through the hold, back to 1 after the ease', () => {
    const w = new TimeWarp();
    w.trigger('slowmo', FEEL.slowFreeze);
    expect(w.frozen).toBe(true);
    expect(w.advance(FEEL.slowFreeze)).toBe(0);
    // Mid-hold: game time runs at slowScale.
    const dt = 0.1;
    expect(w.advance(dt)).toBeCloseTo(FEEL.slowScale * dt, 9);
    expect(w.speed).toBeCloseTo(FEEL.slowScale, 9);
    // Through the rest of the hold and the ease.
    w.advance(FEEL.slowHold - dt + FEEL.slowEase);
    expect(w.warping).toBe(false);
    expect(w.speed).toBe(1);
    expect(w.advance(0.05)).toBeCloseTo(0.05, 12);
  });

  it('the slow-motion stall is exactly freeze + hold x (1 - s) + ease x (1 - s) / 2, and under 0.4 s', () => {
    const w = new TimeWarp();
    w.trigger('slowmo', FEEL.slowFreeze);
    const { stall } = stallOf(w, 1 / 240, 2);
    const s = FEEL.slowScale;
    const expected = FEEL.slowFreeze + FEEL.slowHold * (1 - s) + (FEEL.slowEase * (1 - s)) / 2;
    expect(stall).toBeCloseTo(expected, 6);
    expect(stall).toBeLessThanOrEqual(FEEL.maxStall);
  });

  it('gives the same game time at any frame rate (exact integration across phases)', () => {
    const totals = [1 / 30, 1 / 60, 1 / 144, 0.1].map((frame) => {
      const w = new TimeWarp();
      w.trigger('slowmo', FEEL.slowFreeze);
      let game = 0;
      let real = 0;
      while (real < 1 - 1e-9) {
        const step = Math.min(frame, 1 - real);
        game += w.advance(step);
        real += step;
      }
      return game;
    });
    for (const g of totals) expect(g).toBeCloseTo(totals[0] ?? 0, 9);
  });

  it('never stalls game time more than 0.4 s per warp, however landings and frames fall', () => {
    // A deterministic storm: random frame lengths up to the game's 0.1 s clamp, and a landing of a random kind
    // on a fifth of the frames. Each run of warping frames is one stall and must stay under the ceiling.
    let seed = 7;
    const rand = (): number => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const kinds: WarpKind[] = ['none', 'hitstop', 'slowmo'];
    const w = new TimeWarp();
    let current = 0;
    let worst = 0;
    let warps = 0;
    const frames: { real: number; stall: number }[] = [];
    for (let k = 0; k < 20_000; k++) {
      if (rand() < 0.2) {
        const kind = kinds[Math.floor(rand() * 3)] ?? 'none';
        const before = w.warping;
        w.trigger(kind, kind === 'slowmo' ? FEEL.slowFreeze : FEEL.hitStopMax * rand());
        if (!before && w.warping) warps++;
      }
      const was = w.warping;
      const frame = 0.001 + rand() * 0.099;
      const game = w.advance(frame);
      frames.push({ real: frame, stall: frame - game });
      if (was) current += frame - game;
      if (!w.warping) {
        worst = Math.max(worst, current);
        current = 0;
      }
    }
    expect(warps).toBeGreaterThan(100);
    expect(worst).toBeLessThanOrEqual(FEEL.maxStall + 1e-9);
    // And across warps: no one second of real time loses more than the ceiling either.
    let lo = 0;
    let real = 0;
    let stall = 0;
    let worstWindow = 0;
    for (const f of frames) {
      real += f.real;
      stall += f.stall;
      while (real > 1 && lo < frames.length) {
        const old = frames[lo++] as { real: number; stall: number };
        real -= old.real;
        stall -= old.stall;
      }
      worstWindow = Math.max(worstWindow, stall);
    }
    expect(worstWindow).toBeLessThanOrEqual(FEEL.maxStall + 1e-9);
  });

  it('a landing during a warp does not stretch it', () => {
    const w = new TimeWarp();
    w.trigger('slowmo', FEEL.slowFreeze);
    let stall = 0;
    for (let k = 0; k < 120; k++) {
      w.trigger('slowmo', FEEL.slowFreeze);
      const game = w.advance(1 / 120);
      stall += 1 / 120 - game;
    }
    expect(stall).toBeLessThan(0.3);
  });

  it('caps a warp whose numbers would cost more than the ceiling', () => {
    const w = new TimeWarp();
    w.trigger('hitstop', 2);
    const { stall } = stallOf(w, 1 / 60, 3);
    expect(stall).toBeLessThanOrEqual(FEEL.maxStall + 1e-9);
  });

  it('rejects a freeze that is not a number', () => {
    expect(() => new TimeWarp().trigger('hitstop', Number.NaN)).toThrow();
  });

  it('reset ends a warp at once', () => {
    const w = new TimeWarp();
    w.trigger('slowmo', FEEL.slowFreeze);
    w.reset();
    expect(w.warping).toBe(false);
    expect(w.advance(0.02)).toBeCloseTo(0.02, 12);
  });
});

describe('landingPlan', () => {
  it('slows the game on a perfect landing over 1,500 points, not at or under it', () => {
    expect(landingPlan({ points: 1501, tone: 'good', grade: 'perfect' }, false).warp).toBe('slowmo');
    expect(landingPlan({ points: 1500, tone: 'good', grade: 'perfect' }, false).warp).toBe('hitstop');
    expect(landingPlan({ points: 4000, tone: 'good', grade: 'clean' }, false).warp).toBe('hitstop');
  });

  it('puts the hit-stop, sting and burst on good landings; a sketchy one gets a scrape and a stagger, no freeze', () => {
    const good = landingPlan({ points: 800, tone: 'good', grade: 'clean' }, false);
    expect(good.freeze).toBeGreaterThan(0);
    expect(good.sting).toBe(800);
    expect(good.burst).toBeGreaterThan(0);
    expect(good.scrape).toBe(false);
    const bad = landingPlan({ points: 800, tone: 'info', grade: 'sketchy' }, false);
    expect(bad.warp).toBe('none');
    expect(bad.freeze).toBe(0);
    expect(bad.sting).toBe(0);
    expect(bad.scrape).toBe(true);
    expect(bad.trauma).toBeGreaterThan(good.trauma);
  });

  it('gives nothing to callouts without a grade (crashes, ground tricks, notices)', () => {
    expect(landingPlan({ points: 0, tone: 'bad' }, false).warp).toBe('none');
    expect(landingPlan({ points: 300, tone: 'good' }, false).trauma).toBe(0);
  });

  it('shakes more for bigger tricks', () => {
    const small = landingPlan({ points: 400, tone: 'good', grade: 'clean' }, false);
    const big = landingPlan({ points: 8000, tone: 'good', grade: 'clean' }, false);
    expect(big.trauma).toBeGreaterThan(small.trauma);
    expect(big.freeze).toBeGreaterThan(small.freeze);
    expect(big.freeze).toBeLessThanOrEqual(FEEL.hitStopMax);
  });

  it('reduced motion: no slow-motion or freeze, a lighter shake, the sound and burst stay', () => {
    const full = landingPlan({ points: 6000, tone: 'good', grade: 'perfect' }, false);
    const calm = landingPlan({ points: 6000, tone: 'good', grade: 'perfect' }, true);
    expect(calm.warp).toBe('none');
    expect(calm.freeze).toBe(0);
    expect(calm.trauma).toBeLessThan(full.trauma);
    expect(calm.sting).toBe(full.sting);
    expect(crashTrauma(true)).toBeLessThan(crashTrauma(false));
  });

  it('sizes tricks on a log scale from 250 to 10,000 points', () => {
    expect(trickSize(100)).toBe(0);
    expect(trickSize(250)).toBe(0);
    expect(trickSize(10_000)).toBe(1);
    expect(trickSize(50_000)).toBe(1);
    expect(trickSize(Number.NaN)).toBe(0);
    expect(trickSize(1581)).toBeCloseTo(0.5, 2);
  });
});

describe('gradeWord', () => {
  it('names each band from its threshold', () => {
    expect(gradeWord(0)).toBeNull();
    expect(gradeWord(Number.NaN)).toBeNull();
    expect(gradeWord(1)).toBe('GOOD');
    expect(gradeWord(1199)).toBe('GOOD');
    expect(gradeWord(1200)).toBe('GREAT');
    expect(gradeWord(2499)).toBe('GREAT');
    expect(gradeWord(2500)).toBe('SICK');
    expect(gradeWord(4999)).toBe('SICK');
    expect(gradeWord(5000)).toBe('INSANE');
    expect(gradeWord(8999)).toBe('INSANE');
    expect(gradeWord(9000)).toBe('LEGENDARY');
    expect(gradeWord(1e6)).toBe('LEGENDARY');
  });

  it('the thresholds rise strictly from GOOD to LEGENDARY', () => {
    const mins = [...GRADE_WORDS].reverse().map((g) => g.min);
    for (let k = 1; k < mins.length; k++) expect(mins[k]).toBeGreaterThan(mins[k - 1] ?? 0);
  });
});

describe('stingFor', () => {
  it('rises: more notes, a higher root and a longer ring for bigger tricks', () => {
    let last = stingFor(100);
    for (const p of [500, 1500, 4000, 9000, 20000]) {
      const s = stingFor(p);
      expect(s.notes.length).toBeGreaterThanOrEqual(last.notes.length);
      expect(s.notes[0]).toBeGreaterThanOrEqual(last.notes[0] ?? 0);
      expect(s.length).toBeGreaterThanOrEqual(last.length);
      for (let k = 1; k < s.notes.length; k++) expect(s.notes[k]).toBeGreaterThan(s.notes[k - 1] ?? 0);
      last = s;
    }
    expect(stingFor(100).notes).toHaveLength(2);
    expect(stingFor(20000).notes).toHaveLength(7);
  });
});
