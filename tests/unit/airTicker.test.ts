// Live earning pills (src/ui/airTicker.ts): one pill per completed half turn and per inversion, with the
// scorer's own base points, grab steps while a grab is held, spinDone used when the physics gives it, and a
// clean slate for the next jump.

import { describe, expect, it } from 'vitest';
import { createAirReadout, type AirReadout } from '../../src/gameplay/airReadout.ts';
import { grabPoints, inversionPoints, spinPoints } from '../../src/gameplay/tricks.ts';
import { AirTicker, GRAB_STEP_S, halfTurns } from '../../src/ui/airTicker.ts';

function air(patch: Partial<AirReadout>): AirReadout {
  return { ...createAirReadout(), active: true, ...patch };
}

describe('AirTicker', () => {
  it('ticks each completed 180 once, with the points that half turn adds', () => {
    const t = new AirTicker();
    expect(t.observe(air({ spinDeg: 170 }))).toHaveLength(0);
    const first = [...t.observe(air({ spinDeg: 185 }))];
    expect(first).toEqual([{ kind: 'spin', label: '180', points: spinPoints(180), count: 1 }]);
    expect(t.observe(air({ spinDeg: 300 }))).toHaveLength(0);
    // A fast frame that crosses two half turns gives both pills.
    const two = [...t.observe(air({ spinDeg: 545 }))];
    expect(two.map((x) => x.label)).toEqual(['360', '540']);
    expect(two[1]?.points).toBe(spinPoints(540) - spinPoints(360));
  });

  it('ticks inversions with the inversion points', () => {
    const t = new AirTicker();
    const ticks = [...t.observe(air({ inversions: 2 }))];
    expect(ticks.map((x) => x.label)).toEqual(['FLIP', 'DOUBLE']);
    expect(ticks[1]?.points).toBe(inversionPoints(2) - inversionPoints(1));
  });

  it('ticks a held grab every step with its points so far', () => {
    const t = new AirTicker();
    const a = [...t.observe(air({ grab: 'indy', grabTime: 0.12 }))];
    expect(a).toEqual([{ kind: 'grab', label: 'INDY', points: grabPoints(0.12), count: 1 }]);
    expect(t.observe(air({ grab: 'indy', grabTime: 0.15 }))).toHaveLength(0);
    const b = [...t.observe(air({ grab: 'indy', grabTime: GRAB_STEP_S + 0.01 }))];
    expect(b[0]?.count).toBe(2);
    expect(t.liveGrab(air({ grab: 'indy', grabTime: 0.5 }))).toEqual({ label: 'INDY', points: grabPoints(0.5) });
  });

  it('starts over after a landing', () => {
    const t = new AirTicker();
    t.observe(air({ spinDeg: 400 }));
    t.observe(createAirReadout());
    expect([...t.observe(air({ spinDeg: 190 }))].map((x) => x.label)).toEqual(['180']);
  });

  it('uses spinDone from the physics when present: a settled spin counts to the nearest half turn', () => {
    expect(halfTurns(350)).toBe(1);
    expect(halfTurns(-370)).toBe(2);
    // Still turning (false) or no flag: the half turns passed so far. Stopped (true): the half turn it settled on.
    expect(halfTurns(350, false)).toBe(1);
    expect(halfTurns(350, true)).toBe(2);
    expect(halfTurns(-350, true)).toBe(2);
    expect(halfTurns(80, true)).toBe(0);
    expect(halfTurns(0, true)).toBe(0);
    // Anything that is not the physics' boolean is ignored.
    expect(halfTurns(350, 'x')).toBe(1);
    expect(halfTurns(350, 2)).toBe(1);
    expect(halfTurns(Number.NaN, true)).toBe(0);
    const t = new AirTicker();
    expect([...t.observe(air({ spinDeg: 350 }), false)].map((x) => x.label)).toEqual(['180']);
    expect([...t.observe(air({ spinDeg: 352 }), true)].map((x) => x.label)).toEqual(['360']);
  });
});
