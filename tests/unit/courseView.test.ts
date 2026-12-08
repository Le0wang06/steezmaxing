import { describe, expect, it } from 'vitest';
import { GATE_DRAW_M, gateDrawn } from '../../src/render/course.ts';

describe('gate draw distance', () => {
  it('draws gates up to GATE_DRAW_M from the rider in any direction and hides those beyond', () => {
    expect(gateDrawn(0, 0)).toBe(true);
    expect(gateDrawn(GATE_DRAW_M, 0)).toBe(true);
    expect(gateDrawn(0, -GATE_DRAW_M)).toBe(true);
    const d = GATE_DRAW_M / Math.SQRT2;
    expect(gateDrawn(d * 0.999, -d * 0.999)).toBe(true);
    expect(gateDrawn(d * 1.001, d * 1.001)).toBe(false);
    expect(gateDrawn(-GATE_DRAW_M - 1, 0)).toBe(false);
  });

  it('keeps the gates a rider can see coming (the next few, 40 to 120 m apart) drawn', () => {
    expect(GATE_DRAW_M).toBeGreaterThanOrEqual(500);
  });
});
