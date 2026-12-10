// Movement on the snow (docs/PHYSICS.md, "Pop, pump, press and butter"): the nollie, presses and butters as
// states and events, pumping rollers and carves for speed, a pop at a crest, the slash, and the spin's landing assist.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TUNING,
  PHYS,
  createRider,
  speedOf,
  stepRider,
  tuningFor,
  type Ground,
  type RiderEvent,
  type RiderInput,
  type RiderState,
  type Tuning,
} from '../../src/physics/physics.ts';

const DT = 1 / 120;
const DEG = Math.PI / 180;
const NONE: RiderInput = { steer: 0, tuck: false, brake: false, jump: false };

/**
 * Ground falling towards +x at `deg` degrees with rollers across it: amplitude `a` (m) and wavelength `len` (m).
 * a = 0 is a plane.
 */
function rollers(deg: number, a = 0, len = 20): Ground {
  const t = Math.tan(deg * DEG);
  const k = (2 * Math.PI) / len;
  return {
    heightAt: (x) => 5000 - x * t + a * Math.sin(k * x),
    normalAt: (x, _z, out) => {
      const dh = -t + a * k * Math.cos(k * x);
      const l = Math.hypot(dh, 1);
      out.x = -dh / l;
      out.y = 1 / l;
      out.z = 0;
      return out;
    },
    inBounds: () => true,
  };
}

function rider(ground: Ground, speed: number, x = 0): RiderState {
  const s = createRider(x, ground.heightAt(x, 0), 0, 0);
  s.vel.x = speed;
  return s;
}

function run(
  s: RiderState,
  ground: Ground,
  seconds: number,
  input: RiderInput | ((s: RiderState, t: number) => RiderInput),
  events: RiderEvent[] = [],
  tuning: Tuning = DEFAULT_TUNING,
): RiderEvent[] {
  const steps = Math.round(seconds / DT);
  for (let k = 0; k < steps; k++) stepRider(s, typeof input === 'function' ? input(s, k * DT) : input, ground, DT, events, tuning);
  return events;
}

function ofType<T extends RiderEvent['type']>(events: RiderEvent[], type: T): Extract<RiderEvent, { type: T }>[] {
  return events.filter((e): e is Extract<RiderEvent, { type: T }> => e.type === type);
}

describe('movement: the pop', () => {
  it('pops off the tail by default and off the nose (a nollie) when the nose is pressed as the charge starts', () => {
    const ground = rollers(0);
    const tail = rider(ground, 8);
    const ev: RiderEvent[] = [];
    run(tail, ground, 0.5, { ...NONE, jump: true }, ev);
    expect(tail.popEnd).toBe(-1);
    run(tail, ground, DT, NONE, ev);
    const t1 = ofType(ev, 'takeoff');
    expect(t1).toHaveLength(1);
    expect(t1[0]).toMatchObject({ ollie: true, nollie: false, charge: 1 });

    const nose = rider(ground, 8);
    const ev2: RiderEvent[] = [];
    run(nose, ground, 0.3, { ...NONE, pitch: 1 }, ev2);
    expect(nose.press).toBe(1);
    // Charge with the nose pressed, then let the pitch go so no front flip is wound up: a clean nollie.
    run(nose, ground, 0.6, (_s, t) => ({ ...NONE, jump: true, pitch: t < 0.02 ? 1 : 0 }), ev2);
    expect(nose.popEnd).toBe(1);
    expect(nose.flipWindup).toBe(0);
    run(nose, ground, DT, NONE, ev2);
    const t2 = ofType(ev2, 'takeoff');
    expect(t2).toHaveLength(1);
    expect(t2[0]?.nollie).toBe(true);
    expect(nose.mode).toBe('air');
    expect(nose.flipRate).toBe(0);
    // It flies as high as an ollie does.
    let top = nose.pos.y;
    run(nose, ground, 1.2, (s) => {
      top = Math.max(top, s.pos.y);
      return NONE;
    });
    expect(top - ground.heightAt(0, 0)).toBeCloseTo((DEFAULT_TUNING.ollieBase + DEFAULT_TUNING.ollieCharge) ** 2 / (2 * PHYS.gravity), 1);
  });

  it('charging with the pitch picks the end too: forwards pops off the nose with a front flip wound up, back off the tail', () => {
    const ground = rollers(0);
    for (const pitch of [1, -1]) {
      const s = rider(ground, 8);
      const ev: RiderEvent[] = [];
      run(s, ground, 0.5, { ...NONE, jump: true, pitch }, ev);
      run(s, ground, DT, NONE, ev);
      expect(ofType(ev, 'takeoff')[0]?.nollie).toBe(pitch > 0);
      expect(Math.sign(s.flipRate)).toBe(pitch);
    }
  });

  it('a pop at the crest of a roller flies longer than the same pop on the plane under it', () => {
    const air = (ground: Ground): number => {
      // Release at the crest (x = 5 for a 20 m roller), charging over the half second before it.
      const s = rider(ground, 12, 5 - 12 * 0.5 - 0.2);
      const ev: RiderEvent[] = [];
      run(s, ground, 4, (r) => ({ ...NONE, jump: r.pos.x < 5 && r.mode === 'ground' && ofType(ev, 'takeoff').length === 0 }), ev);
      const land = ofType(ev, 'land')[0];
      expect(land).toBeDefined();
      return land?.airTime ?? 0;
    };
    const flat = air(rollers(8));
    const crest = air(rollers(8, 0.6, 20));
    expect(flat).toBeGreaterThan(0.7);
    expect(crest).toBeGreaterThan(flat + 0.1);
  });
});

describe('movement: press and butter', () => {
  it('a press is a state while held and an event when let go: the board runs straight on the pressed end', () => {
    const ground = rollers(10);
    const s = rider(ground, 8);
    const ev: RiderEvent[] = [];
    run(s, ground, 1, { ...NONE, pitch: -1 }, ev);
    expect(s.press).toBe(-1);
    expect(s.groundTrick).toBe('press');
    expect(s.groundTrickTime).toBeGreaterThan(0.85);
    expect(Math.abs(s.heading)).toBeLessThan(1e-9);
    run(s, ground, 0.3, NONE, ev);
    expect(s.groundTrick).toBeNull();
    const done = ofType(ev, 'groundTrick');
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ kind: 'press', nose: false, clean: true, endedBy: 'release' });
    expect(done[0]?.durationS).toBeGreaterThan(0.9);
    expect(done[0]?.angleDeg).toBeCloseTo(0, 6);
  });

  it('a short dab of press is not a trick', () => {
    const ground = rollers(10);
    const s = rider(ground, 8);
    const ev = run(s, ground, 0.1, { ...NONE, pitch: 1 });
    run(s, ground, 0.5, NONE, ev);
    expect(ofType(ev, 'groundTrick')).toHaveLength(0);
  });

  it('a butter: pressed and steered, the board pivots round on the snow while the travel line holds; lined up switch it is clean', () => {
    const ground = rollers(5);
    const s = rider(ground, 6);
    const ev: RiderEvent[] = [];
    // Press the nose, pivot to the right for about a half turn, hold the press a moment, let go.
    run(s, ground, 1.3, (r, t) => ({ ...NONE, pitch: 1, steer: t > 0.1 && Math.abs(r.butter) < Math.PI - 0.05 ? 1 : 0 }), ev);
    expect(s.groundTrick).toBe('butter');
    expect(s.butter).toBeGreaterThan(Math.PI - 0.1);
    // The rider still travels down the fall line, now riding switch.
    expect(Math.abs(s.vel.z)).toBeLessThan(0.15 * Math.abs(s.vel.x));
    expect(s.vel.x).toBeGreaterThan(3);
    run(s, ground, 0.4, NONE, ev);
    expect(s.stance).toBe(-1);
    const done = ofType(ev, 'groundTrick');
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ kind: 'butter', nose: true, clean: true, endedBy: 'release' });
    expect(done[0]?.angleDeg).toBeGreaterThan(170);
    expect(done[0]?.angleDeg).toBeLessThan(200);
  });

  it('a butter let go across the travel line is not clean; a pop out of a press ends it with the take-off', () => {
    const ground = rollers(5);
    const s = rider(ground, 6);
    const ev: RiderEvent[] = [];
    run(s, ground, 0.6, (r) => ({ ...NONE, pitch: 1, steer: Math.abs(r.butter) < Math.PI / 2 ? 1 : 0 }), ev);
    run(s, ground, 0.1, NONE, ev);
    expect(ofType(ev, 'groundTrick')[0]).toMatchObject({ kind: 'butter', clean: false, endedBy: 'release' });

    const p = rider(ground, 8);
    const ev2: RiderEvent[] = [];
    run(p, ground, 0.6, { ...NONE, pitch: 1 }, ev2);
    run(p, ground, 0.5, { ...NONE, pitch: 1, jump: true }, ev2);
    // A press begun before the charge carries through it.
    expect(p.groundTrick).toBe('press');
    run(p, ground, DT, { ...NONE, pitch: 1 }, ev2);
    expect(p.mode).toBe('air');
    expect(ofType(ev2, 'groundTrick')[0]).toMatchObject({ kind: 'press', nose: true, clean: true, endedBy: 'takeoff' });
    expect(ofType(ev2, 'takeoff')[0]?.nollie).toBe(true);
    expect(p.press).toBe(0);
    expect(p.groundTrick).toBeNull();
  });

  it('a pitch held only while charging does not start a press (so kicker wind-ups never butter)', () => {
    const ground = rollers(10);
    const s = rider(ground, 12);
    const ev = run(s, ground, 0.4, { ...NONE, jump: true, pitch: -1, steer: 1 });
    expect(s.groundTrick).toBeNull();
    expect(Math.abs(s.butter)).toBe(0);
    run(s, ground, DT, NONE, ev);
    expect(ofType(ev, 'groundTrick')).toHaveLength(0);
  });
});

describe('movement: pumping', () => {
  const noPump: Tuning = { ...DEFAULT_TUNING, pumpGain: 0 };
  /**
   * Rollers: fold the legs (tuck) at the crest and hold them folded down the far side, stand up at the bottom of the
   * dip: the legs move where the ground bends most. `late` does the opposite.
   */
  const pumpRollers = (late: boolean) => (s: RiderState): RiderInput => {
    const k = (2 * Math.PI) / 20;
    // Lead by a tenth of a second of travel: the legs take about that long to move.
    const pastCrest = Math.cos(k * (s.pos.x + speedOf(s) * 0.1)) < 0;
    return { ...NONE, tuck: pastCrest !== late };
  };
  /** Mechanical energy per kg: what the legs can add or take away. */
  const energy = (s: RiderState): number => 0.5 * speedOf(s) ** 2 + PHYS.gravity * s.pos.y;

  it('folding over the crests and standing up in the dips gains speed; the other way round loses it', () => {
    const ground = rollers(6, 0.5, 20);
    const ride = (input: (s: RiderState) => RiderInput, tuning: Tuning): RiderState => {
      const s = rider(ground, 11);
      const ev = run(s, ground, 8, input, [], tuning);
      expect(ofType(ev, 'takeoff')).toHaveLength(0);
      return s;
    };
    const good = ride(pumpRollers(false), DEFAULT_TUNING);
    const none = ride(pumpRollers(false), noPump);
    const bad = ride(pumpRollers(true), DEFAULT_TUNING);
    const badNone = ride(pumpRollers(true), noPump);
    // About 23 J/kg over 8 s (some 2 m/s at 45 km/h): a quarter of a metre per second on each 20 m roller.
    expect(energy(good) - energy(none)).toBeGreaterThan(15);
    expect(energy(bad) - energy(badNone)).toBeLessThan(-10);
    expect(good.pumped).toBeGreaterThan(2.5);
    expect(bad.pumped).toBeLessThan(-1.5);
  });

  it('pumping a carve: standing up through each turn and folding at the edge change carries more speed', () => {
    const ground = rollers(0);
    const input = (_s: RiderState, t: number): RiderInput => {
      const phase = t % 1.6;
      // Fold as the board rolls through its flat base (about 0.26 s after the switch: the edge changes at 250 degrees a
      // second), stand up as the new turn loads (0.5 s).
      return { ...NONE, steer: phase < 0.8 ? 1 : -1, tuck: phase % 0.8 >= 0.25 && phase % 0.8 < 0.5 };
    };
    const a = rider(ground, 14);
    run(a, ground, 6.4, input, [], DEFAULT_TUNING);
    const b = rider(ground, 14);
    run(b, ground, 6.4, input, [], noPump);
    expect(speedOf(a)).toBeGreaterThan(speedOf(b) + 1);
    expect(a.pumped).toBeGreaterThan(1);
  });

  it('the legs only push so hard, standing still on the flat gains nothing, and the realistic end gains least', () => {
    const flat = rollers(0);
    const s = rider(flat, 10);
    run(s, flat, 3, (_r, t) => ({ ...NONE, tuck: t % 0.6 < 0.3 }), []);
    expect(Math.abs(s.pumped)).toBeLessThan(1e-9);
    const ground = rollers(6, 0.5, 20);
    const gain = (r: number): number => {
      const g = rider(ground, 11);
      run(g, ground, 8, pumpRollers(false), [], tuningFor(r));
      return g.pumped;
    };
    expect(gain(0)).toBeGreaterThan(gain(0.5));
    expect(gain(0.5)).toBeGreaterThan(gain(1));
    expect(gain(1)).toBeGreaterThan(0);
  });

  it('the take-off reports what the pumping added, and it starts again from zero', () => {
    const ground = rollers(6, 0.5, 20);
    const s = rider(ground, 11);
    const ev = run(s, ground, 6, pumpRollers(false));
    const before = s.pumped;
    expect(before).toBeGreaterThan(1.5);
    run(s, ground, 0.5, { ...NONE, jump: true }, ev);
    run(s, ground, DT, NONE, ev);
    const takeoff = ofType(ev, 'takeoff')[0];
    expect(takeoff?.pumped).toBeCloseTo(before, 6);
    expect(s.pumped).toBe(0);
  });
});

describe('movement: slash and the spin landing', () => {
  it('a brake at speed is a slash to the side the gear swings; slow, it is just a stop', () => {
    const ground = rollers(0);
    const fast = rider(ground, 12);
    const ev = run(fast, ground, 0.3, { ...NONE, brake: true });
    expect(ofType(ev, 'slash')).toEqual([{ type: 'slash', speed: 12, side: -1 }]);
    const turn = rider(ground, 12);
    const ev2 = run(turn, ground, 0.3, { ...NONE, brake: true, steer: 1 });
    expect(ofType(ev2, 'slash')[0]?.side).toBe(1);
    const slow = rider(ground, 4);
    expect(ofType(run(slow, ground, 0.3, { ...NONE, brake: true }), 'slash')).toHaveLength(0);
  });

  it('a half turn let go 40 degrees short is eased round and lands clean at the default, not without the assist', () => {
    const land = (tuning: Tuning): Extract<RiderEvent, { type: 'land' }> | undefined => {
      const ground = rollers(15);
      const s = rider(ground, 10);
      const ev: RiderEvent[] = [];
      run(s, ground, 0.5, { ...NONE, jump: true }, ev, tuning);
      run(s, ground, DT, NONE, ev, tuning);
      // In the air, the board turned 140 degrees and stopped.
      s.heading += 140 * DEG;
      s.spin = 140 * DEG;
      run(s, ground, 1.5, NONE, ev, tuning);
      return ofType(ev, 'land')[0];
    };
    expect(land(DEFAULT_TUNING)).toMatchObject({ clean: true, spinDeg: 180, switched: true });
    expect(land({ ...DEFAULT_TUNING, spinAssistDeg: 0 })).toMatchObject({ clean: false, spinDeg: 180 });
  });
});

/**
 * A full pop (Space held 0.5 s, past the 0.4 s full charge) on a plane at `deg` degrees and `speed` m/s, with `charging` held while it charges
 * and `inAir(t)` after (t = seconds in the air). Returns the landing or the crash.
 */
function plainOllie(
  deg: number,
  speed: number,
  tuning: Tuning,
  charging: Partial<RiderInput>,
  inAir: (t: number) => Partial<RiderInput>,
): Extract<RiderEvent, { type: 'land' | 'crash' }> | undefined {
  const ground = rollers(deg);
  const s = rider(ground, speed);
  const ev: RiderEvent[] = [];
  run(s, ground, 0.5, { ...NONE, jump: true, ...charging }, ev, tuning);
  let air = 0;
  for (let k = 0; k < 600 && ofType(ev, 'land').length + ofType(ev, 'crash').length === 0; k++) {
    if (s.mode === 'air') air += DT;
    stepRider(s, { ...NONE, ...(s.mode === 'air' ? inAir(air) : {}) }, ground, DT, ev, tuning);
  }
  return ev.find((e): e is Extract<RiderEvent, { type: 'land' | 'crash' }> => e.type === 'land' || e.type === 'crash');
}

describe('movement: spins and flips off a plain ollie', () => {
  it('a spin wound up on the pop and let go comes round to a landing, forwards or switch, on 18 and 25 degrees, arcade to the default', () => {
    // The spin is set at the take-off (any wind-up from a light tap of the steer to full); held on into the air it gets
    // only the small air torque, and let go the settle and the landing assist bring it round.
    for (const r of [0, 0.25, 0.5]) {
      for (const [deg, speed] of [
        [18, 15],
        [25, 22],
      ] as const) {
        for (const wind of [0.3, 0.6, 1]) {
          for (const hold of [0, 0.15, 0.3]) {
            const what = `realism ${r}, ${deg} deg, wound ${wind}, D held ${hold} s`;
            const e = plainOllie(deg, speed, tuningFor(r), { steer: wind }, (t) => (t < hold ? { steer: 1 } : {}));
            expect(e?.type, what).toBe('land');
            if (e?.type === 'land') expect(e.spinDeg % 180, what).toBe(0);
          }
        }
      }
    }
  });

  it('steering in the air alone cannot start a big spin: the take-off sets it', () => {
    // D held through the whole air of a plain ollie, nothing wound up: the air torque alone turns it well under a 360.
    const e = plainOllie(18, 15, DEFAULT_TUNING, {}, () => ({ steer: 1 }));
    expect(e).toBeDefined();
    expect(e && 'spinDeg' in e ? e.spinDeg : 999).toBeLessThan(360);
  });

  it('a back flip wound up on the approach comes round off a lip, let go or held, arcade to the default; a plain ollie is too short for one', () => {
    // A run-in at 10 degrees breaking over to 30 (a kicker's lip, then its landing; about 1.15 s of air at 14 m/s): the
    // rider holds the ollie with the pitch back, rides off the lip still charging, and the lip throws the wound-up flip.
    const lip = (x: number): number => (x < 0 ? -x * Math.tan(10 * DEG) : -x * Math.tan(30 * DEG));
    const ground: Ground = {
      heightAt: (x) => 5000 + lip(x),
      normalAt: (x, _z, out) => {
        const dh = x < 0 ? -Math.tan(10 * DEG) : -Math.tan(30 * DEG);
        const l = Math.hypot(dh, 1);
        out.x = -dh / l;
        out.y = 1 / l;
        out.z = 0;
        return out;
      },
      inBounds: () => true,
    };
    const offLip = (r: number, held: (t: number) => Partial<RiderInput>) => {
      const tuning = tuningFor(r);
      const s = rider(ground, 14, -12);
      const ev: RiderEvent[] = [];
      let air = 0;
      for (let k = 0; k < 900 && ofType(ev, 'land').length + ofType(ev, 'crash').length === 0; k++) {
        if (s.mode === 'air') air += DT;
        const input = s.mode === 'air' ? { ...NONE, ...held(air) } : { ...NONE, jump: true, pitch: -1 };
        stepRider(s, input, ground, DT, ev, tuning);
      }
      return ev.find((e): e is Extract<RiderEvent, { type: 'land' | 'crash' }> => e.type === 'land' || e.type === 'crash');
    };
    const ways: ReadonlyArray<readonly [string, (t: number) => Partial<RiderInput>]> = [
      ['let go', () => ({})],
      ['held', () => ({ pitch: -1 })],
      ['held 0.6 s', (t) => (t < 0.6 ? { pitch: -1 } : {})],
    ];
    for (const r of [0, 0.25, 0.5]) {
      for (const [name, held] of ways) expect(offLip(r, held), `realism ${r}, ${name}`).toMatchObject({ type: 'land', flipDeg: -360, clean: true });
    }
    // The realism pass's ollie (2.0 to 3.5 m/s at the default) is too short for a back flip on its own: the settle only
    // tucks a flip it can bring round, so off a plain ollie it comes down short.
    for (const r of [0.5, 1]) expect(plainOllie(22, 20, tuningFor(r), { pitch: -1 }, () => ({}))?.type, `realism ${r}`).toBe('crash');
  });

  it('a flip about 60 degrees short and no longer turning lands sketchy at the default, and crashes at realistic', () => {
    const land = (tuning: Tuning) => {
      const ground = rollers(25);
      const s = rider(ground, 8);
      const ev: RiderEvent[] = [];
      run(s, ground, 0.5, { ...NONE, jump: true }, ev, tuning);
      run(s, ground, DT, NONE, ev, tuning);
      s.pos.y += 0.5;
      // 300 degrees round: the default's landing assist eases it to about 33 degrees off upright, inside the 20 to 45
      // degree sketchy band (the realism pass moved the crash from 70 to 45 degrees, so 275 no longer lands).
      s.flip = -300 * DEG;
      run(s, ground, 2, NONE, ev, tuning);
      return ev.find((e) => e.type === 'land' || e.type === 'crash');
    };
    expect(land(DEFAULT_TUNING)).toMatchObject({ type: 'land', clean: false, flipDeg: -360 });
    expect(land(tuningFor(1))).toMatchObject({ type: 'crash', reason: 'under-rotated' });
  });
});
