import { describe, expect, it } from 'vitest';
import { buildGroomMask, GROOM_CELL_M, GROOM_MAX_DIST_M, sampleGroomMask } from '../../src/environment/groomed.ts';

/** A line from (x0, z0) heading `ang` radians, `n` points 5 m apart. */
function straight(x0: number, z0: number, ang: number, n: number): Array<{ x: number; z: number }> {
  return Array.from({ length: n }, (_, i) => ({ x: x0 + Math.cos(ang) * i * 5, z: z0 + Math.sin(ang) * i * 5 }));
}

/** Smallest difference between two directions taken mod pi (a line and its reverse are the same). */
function lineAngleDiff(a: number, b: number): number {
  const d = Math.abs((((a - b) % Math.PI) + Math.PI) % Math.PI);
  return Math.min(d, Math.PI - d);
}

describe('groomed corridor mask', () => {
  it('needs at least two points', () => {
    expect(buildGroomMask([])).toBeNull();
    expect(buildGroomMask([{ x: 0, z: 0 }])).toBeNull();
  });

  it('covers the line with a margin and stores distance to it', () => {
    const line = straight(100, -40, 0, 41); // 200 m along +x
    const m = buildGroomMask(line);
    expect(m).not.toBeNull();
    if (!m) return;
    expect(m.originX).toBeLessThan(100 - GROOM_MAX_DIST_M);
    expect(m.originX + m.width * m.cell).toBeGreaterThan(300 + GROOM_MAX_DIST_M);
    // On the line: about zero (within one texel's half diagonal).
    const on = sampleGroomMask(m, 200, -40);
    expect(on?.dist ?? 99).toBeLessThan(GROOM_CELL_M);
    // 12 m to the side: about 12 m.
    expect(sampleGroomMask(m, 200, -28)?.dist ?? 0).toBeCloseTo(12, -0.5);
    // Beyond the stored range it saturates at the maximum.
    expect(sampleGroomMask(m, 200, 5)?.dist).toBeCloseTo(GROOM_MAX_DIST_M, 0);
    // Outside the mask entirely there is nothing.
    expect(sampleGroomMask(m, -500, 0)).toBeNull();
  });

  it('stores the line direction, the same for a line and its reverse', () => {
    for (const ang of [0, 0.4, 1.2, 2.0, -0.9]) {
      const line = straight(0, 0, ang, 30);
      const fwd = buildGroomMask(line);
      const rev = buildGroomMask([...line].reverse());
      const mx = Math.cos(ang) * 70;
      const mz = Math.sin(ang) * 70;
      const a = fwd ? sampleGroomMask(fwd, mx, mz) : null;
      const b = rev ? sampleGroomMask(rev, mx, mz) : null;
      expect(lineAngleDiff(a?.dir ?? 99, ang)).toBeLessThan(0.03);
      expect(lineAngleDiff(b?.dir ?? 99, ang)).toBeLessThan(0.03);
    }
  });

  it('follows a bend: each side of the bend takes its own direction', () => {
    const first = straight(0, 0, 0, 21); // to (100, 0)
    const second = straight(100, 0, Math.PI / 2, 21).slice(1); // then to (100, 100)
    const m = buildGroomMask([...first, ...second]);
    expect(m).not.toBeNull();
    if (!m) return;
    expect(lineAngleDiff(sampleGroomMask(m, 40, 3)?.dir ?? 99, 0)).toBeLessThan(0.05);
    expect(lineAngleDiff(sampleGroomMask(m, 103, 60)?.dir ?? 99, Math.PI / 2)).toBeLessThan(0.05);
  });
});
