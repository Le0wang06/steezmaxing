import { describe, expect, it } from 'vitest';
import { FramePacer, PACING } from '../../src/performance/framePacer.ts';
import { displayBeat, pathDeviation } from '../../src/performance/jitter.ts';

const P120 = 1 / 120;

/** rAF stamps (s) on a steady refresh, with the studio Mac's wobble: one frame in nine early by `w` and the next late by as much, rounded to 0.1 ms. */
function wobblyStamps(frames: number, period = P120, w = 0.00095): number[] {
  const out: number[] = [];
  for (let i = 0; i < frames; i++) {
    let t = 1 + i * period;
    if (i % 9 === 4) t -= w;
    out.push(Math.round(t * 1e4) / 1e4);
  }
  return out;
}

function paceAll(stamps: number[], pacer = new FramePacer()): { paced: number[]; raw: number[]; pacer: FramePacer } {
  const paced: number[] = [];
  const raw: number[] = [];
  for (let i = 1; i < stamps.length; i++) {
    const r = (stamps[i] as number) - (stamps[i - 1] as number);
    raw.push(r);
    paced.push(pacer.pace(r));
  }
  return { paced, raw, pacer };
}

describe('FramePacer', () => {
  it('advances by the steady refresh under wobbling stamps, so a world moving at 26 m/s lands on its beat', () => {
    const stamps = wobblyStamps(2400);
    const { paced, raw, pacer } = paceAll(stamps);
    expect(pacer.period).toBeCloseTo(P120, 5);
    // The raw gaps are a millisecond off the beat on one frame in nine; paced ones stay within 0.12 ms.
    const settled = paced.slice(120);
    expect(Math.max(...raw.slice(120).map((g) => Math.abs(g - P120)))).toBeGreaterThan(0.0009);
    expect(Math.max(...settled.map((g) => Math.abs(g - P120)))).toBeLessThan(0.00012);
    // Positions of a world moving at 26 m/s, judged on the display's beat: millimetres of judder become a fraction.
    const beat = Array.from(displayBeat(stamps));
    const judder = (gaps: number[]): number => {
      let x = 0;
      const xs = [0, ...gaps.map((g) => (x += 26 * g))];
      const dev = pathDeviation({ t: beat, x: xs, y: xs.map(() => 0), z: xs.map(() => 0) }, (i) => i > 120);
      return Math.max(...Array.from(dev).filter(Number.isFinite)) * 1000;
    };
    expect(judder(raw)).toBeGreaterThan(20);
    expect(judder(paced)).toBeLessThan(3);
  });

  it('keeps game time with wall time: the debt never passes two refreshes, whatever the gaps', () => {
    const pacer = new FramePacer();
    let seed = 7;
    const rand = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let wall = 0;
    let game = 0;
    for (let i = 0; i < 20000; i++) {
      // A mix of steady frames, wobble, dropped frames, a variable-refresh stretch and the odd pause.
      const phase = Math.floor(i / 2000) % 4;
      let r = P120 + (rand() - 0.5) * 0.002;
      if (phase === 1 && rand() < 0.1) r = 2 * P120 + (rand() - 0.5) * 0.001;
      if (phase === 2) r = 0.006 + rand() * 0.012;
      if (rand() < 0.001) r = 0.2 + rand();
      wall += r;
      game += pacer.pace(r);
      expect(Math.abs(wall - game)).toBeLessThanOrEqual(PACING.maxDebtBeats * Math.max(pacer.period, 0.04) + 1e-9);
    }
  });

  it('counts a dropped frame as two refreshes', () => {
    const pacer = new FramePacer();
    for (let i = 0; i < 200; i++) pacer.pace(P120);
    expect(pacer.pace(2 * P120 + 0.0004)).toBeCloseTo(2 * P120, 4);
  });

  it('passes a long gap straight through and forgets the debt', () => {
    const pacer = new FramePacer();
    for (let i = 0; i < 200; i++) pacer.pace(P120);
    pacer.pace(P120 - 0.001);
    expect(pacer.debt).not.toBe(0);
    expect(pacer.pace(0.5)).toBe(0.5);
    expect(pacer.debt).toBe(0);
  });

  it('learns a new refresh rate when the window moves from a 60 Hz to a 120 Hz display', () => {
    const pacer = new FramePacer();
    for (let i = 0; i < 300; i++) pacer.pace(1 / 60);
    expect(pacer.period).toBeCloseTo(1 / 60, 5);
    for (let i = 0; i < PACING.relearnAfter + PACING.learnFrames + 2; i++) pacer.pace(P120);
    expect(pacer.period).toBeCloseTo(P120, 5);
  });

  it('runs a 60 Hz display learnt at 120 Hz as two refreshes a frame', () => {
    const pacer = new FramePacer();
    for (let i = 0; i < 300; i++) pacer.pace(P120);
    for (let i = 0; i < 50; i++) expect(pacer.pace(1 / 60)).toBeCloseTo(1 / 60, 6);
  });

  it('passes zero, negative and non-finite gaps through', () => {
    const pacer = new FramePacer();
    expect(pacer.pace(0)).toBe(0);
    expect(pacer.pace(-1)).toBe(-1);
    expect(pacer.pace(Number.NaN)).toBeNaN();
  });
});

describe('displayBeat', () => {
  it('puts wobbling stamps back on the steady refresh, and starts a new fit after a pause', () => {
    const a = wobblyStamps(600);
    const b = wobblyStamps(600, 1 / 60).map((t) => t + 20);
    const beat = displayBeat([...a, ...b]);
    for (let i = 0; i < 600; i++) expect(Math.abs((beat[i] as number) - (1 + i * P120))).toBeLessThan(0.0002);
    for (let i = 0; i < 600; i++) expect(Math.abs((beat[600 + i] as number) - (21 + i / 60))).toBeLessThan(0.0002);
  });

  it('counts a dropped frame as two ticks', () => {
    const t = [0, P120, 2 * P120, 4 * P120 + 0.0003, 5 * P120, 6 * P120];
    const beat = displayBeat(t);
    expect((beat[3] as number) - (beat[2] as number)).toBeCloseTo(2 * P120, 4);
  });
});
