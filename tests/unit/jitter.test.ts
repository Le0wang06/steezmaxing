import { describe, expect, it } from 'vitest';
import { countFiniteOver, pathDeviation, rotationDeviation, slerp } from '../../src/performance/jitter.ts';

const all = (): boolean => true;

/** Frame times of a display at `hz` with a little timing noise, seconds. */
function times(n: number, hz: number, wobble = 0): number[] {
  return Array.from({ length: n }, (_, i) => i / hz + (i % 3 === 1 ? wobble : 0));
}

describe('pathDeviation', () => {
  it('is zero for steady motion, whatever the frame times', () => {
    const t = times(50, 144, 0.0007);
    const x = t.map((s) => 30 * s);
    const z = t.map((s) => -4 * s + 2);
    const dev = pathDeviation({ t, x, y: t.map(() => 100), z }, all);
    expect(Number.isNaN(dev[0])).toBe(true);
    expect(Number.isNaN(dev[49])).toBe(true);
    for (let i = 1; i < 49; i++) expect(dev[i]).toBeLessThan(1e-9);
  });

  it('is tiny for a smooth curve and large for a rider drawn at the last physics step', () => {
    // 30 m/s with a 10 m/s^2 carve, drawn at 144 Hz.
    const t = times(200, 144);
    const smoothX = t.map((s) => 30 * s);
    const smoothZ = t.map((s) => 5 * s * s);
    const smooth = pathDeviation({ t, x: smoothX, y: t.map(() => 0), z: smoothZ }, all);
    expect(Math.max(...[...smooth].filter(Number.isFinite))).toBeLessThan(0.0005);
    // The same motion sampled at the latest 120 Hz physics step before each frame: 0, 1 or 2 steps a frame.
    const stepped = t.map((s) => Math.floor(s * 120) / 120);
    const stepX = stepped.map((s) => 30 * s);
    const stepZ = stepped.map((s) => 5 * s * s);
    const judder = pathDeviation({ t, x: stepX, y: t.map(() => 0), z: stepZ }, all);
    expect(Math.max(...[...judder].filter(Number.isFinite))).toBeGreaterThan(0.05);
  });

  it('skips frames ruled out and frames whose neighbours are', () => {
    const t = times(5, 60);
    const x = [0, 1, 50, 3, 4];
    const dev = pathDeviation({ t, x, y: [0, 0, 0, 0, 0], z: [0, 0, 0, 0, 0] }, (i) => i !== 2);
    expect([...dev].every((v) => Number.isNaN(v))).toBe(true);
  });

  it('finds a pop of one frame', () => {
    const t = times(5, 120);
    const dev = pathDeviation({ t, x: [0, 1, 2.3, 3, 4], y: [0, 0, 0, 0, 0], z: [0, 0, 0, 0, 0] }, all);
    expect(dev[2]).toBeCloseTo(0.3, 9);
    expect(dev[1]).toBeCloseTo(0.15, 9);
  });
});

describe('rotationDeviation', () => {
  it('is zero for a steady turn and sees a snapped frame', () => {
    const t = times(30, 120, 0.0005);
    const yaw = t.map((s) => 2 * s);
    const q = yaw.map((a) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)]);
    const track = { t, x: q.map((v) => v[0] ?? 0), y: q.map((v) => v[1] ?? 0), z: q.map((v) => v[2] ?? 0), w: q.map((v) => v[3] ?? 1) };
    const dev = rotationDeviation(track, all);
    for (let i = 1; i < 29; i++) expect(dev[i]).toBeLessThan(1e-6);
    // Frame 10 turned 0.01 rad too far, and given as -q (the same rotation).
    const a = (yaw[10] ?? 0) + 0.01;
    const y = [...track.y];
    const w = [...track.w];
    y[10] = -Math.sin(a / 2);
    w[10] = -Math.cos(a / 2);
    const popped = rotationDeviation({ ...track, y, w }, all);
    expect(popped[10]).toBeCloseTo(0.01, 6);
  });

  it('slerps along the shorter arc', () => {
    const half = slerp([0, 0, 0, 1], [0, -Math.SQRT1_2, 0, -Math.SQRT1_2], 0.5);
    // Half of a 90 degree turn about +y.
    expect(Math.abs(half[1])).toBeCloseTo(Math.sin(Math.PI / 8), 9);
    expect(Math.abs(half[3])).toBeCloseTo(Math.cos(Math.PI / 8), 9);
  });
});

describe('countFiniteOver', () => {
  it('ignores NaN', () => {
    expect(countFiniteOver([Number.NaN, 2, 0.5, 3], 1)).toBe(2);
  });
});
