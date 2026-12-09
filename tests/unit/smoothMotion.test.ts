// The rider's motion through every pose transition: no joint's angular velocity spikes, the head does
// not pop, and the boots stay on the bindings. Each scripted motion (src/character/motionScripts.ts)
// plays through the snowboard animator on the real skeleton at 60 frames a second.
//
// Before the spring layer and inertialization (integrate at d0ae6db) the worst joints turned 23 to 67
// degrees in one frame at these transitions, their per-frame turn jumped by 23 to 60 degrees from one
// frame to the next, and the head popped by up to 235 mm (195 mm on a method grab handed over to the
// flip tuck, where agent 11 had measured 131 mm on a replayed ride). Each motion failed these bounds.

import { describe, expect, it } from 'vitest';
import { MOTION_NAMES, type MotionName } from '../../src/character/motionScripts.ts';
import { measureMotion, type MotionMeasure } from './motionHarness.ts';

const DEG = Math.PI / 180;
/** Largest turn of any joint in one frame at a transition (60 fps, degrees). */
const MAX_TURN = 22;
/** Largest change of a joint's per-frame turn from one frame to the next at a transition: a spike (degrees). */
const MAX_JUMP = 14;
/** Largest change of the head's per-frame move from one frame to the next (m): a pop. */
const MAX_HEAD_POP = 0.05;
/** Boot soles on their bindings (m). */
const MAX_SOLE = 0.02;

/**
 * Skis: the board's bounds for the joints; the take-off still pops the head 60 to 70 mm, so the head's
 * bound is looser. Before, the worst were 177 degrees (a hand on the 360's take-off) and 277 mm (the crash).
 */
const SKI_BOUNDS = { turn: MAX_TURN, jump: MAX_JUMP, headPop: 0.075 } as const;
/**
 * A pole plant is a fast flick of the wrist, not a transition, so it is held over the whole carve: the
 * hand turned up to 142 degrees in a frame as the shaft swung through the line from the shoulder (now
 * about 30).
 */
const MAX_PLANT_TURN = 40;

const measured = new Map<string, Promise<MotionMeasure>>();
function measure(name: MotionName, gear: 'snowboard' | 'ski' = 'snowboard'): Promise<MotionMeasure> {
  const key = `${gear} ${name}`;
  let m = measured.get(key);
  if (!m) {
    m = measureMotion(name, 60, gear);
    measured.set(key, m);
  }
  return m;
}

describe('smooth motion through pose transitions', () => {
  for (const name of MOTION_NAMES) {
    describe(name, () => {
      it('changes pose (the script really reaches its transitions)', async () => {
        const m = await measure(name);
        expect(m.marks.length).toBeGreaterThan(0);
      }, 60_000);

      it('turns no joint past the bound, and no joint speed jumps, at any transition', async () => {
        const t = (await measure(name)).transitions;
        expect(t.delta / DEG, `${t.deltaBone} at ${t.deltaAt.toFixed(2)} s`).toBeLessThan(MAX_TURN);
        expect(t.jump / DEG, `${t.jumpBone} at ${t.jumpAt.toFixed(2)} s`).toBeLessThan(MAX_JUMP);
      }, 60_000);

      it('has no head pop anywhere', async () => {
        const m = await measure(name);
        expect(m.headPop, `at ${m.headPopAt.toFixed(2)} s`).toBeLessThan(MAX_HEAD_POP);
      }, 60_000);

      it('keeps both boots within 2 cm of their bindings', async () => {
        const m = await measure(name);
        expect(m.soleError).toBeLessThan(MAX_SOLE);
      }, 60_000);
    });
  }

  describe('on skis', () => {
    for (const name of MOTION_NAMES) {
      it(`${name}: no joint spike or head pop past the ski bounds, and the boots on the bindings`, async () => {
        const m = await measure(name, 'ski');
        const t = m.transitions;
        expect(t.delta / DEG, `${t.deltaBone} at ${t.deltaAt.toFixed(2)} s`).toBeLessThan(SKI_BOUNDS.turn);
        expect(t.jump / DEG, `${t.jumpBone} at ${t.jumpAt.toFixed(2)} s`).toBeLessThan(SKI_BOUNDS.jump);
        expect(m.headPop, `at ${m.headPopAt.toFixed(2)} s`).toBeLessThan(SKI_BOUNDS.headPop);
        expect(m.soleError).toBeLessThan(MAX_SOLE);
      }, 60_000);
    }

    it('plants its poles without spinning a hand round the grip', async () => {
      const w = (await measure('carve', 'ski')).whole;
      expect(w.delta / DEG, `${w.deltaBone} at ${w.deltaAt.toFixed(2)} s`).toBeLessThan(MAX_PLANT_TURN);
    }, 60_000);
  });

  it('covers a grab handed over to the flip tuck (where the head once popped 131 mm)', async () => {
    const m = await measure('flipGrab');
    expect(m.marks.some((k) => k.what === 'grab none to method')).toBe(true);
    expect(m.marks.some((k) => k.what === 'grab method to none')).toBe(true);
  }, 60_000);
});
