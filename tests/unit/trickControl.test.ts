import { describe, expect, it } from 'vitest';
import { flipTierOf, PHYS, spinTierOf, TRICK, type LandingMode, type RiderState } from '../../src/physics/physics.ts';
import { airReadout, createAirReadout, tierLabel } from '../../src/gameplay/airReadout.ts';
import { charged, KICKERS, NOTHING, ride, type Held, type KickerSpec, type RideResult } from './trickRig.ts';

// Trick control (docs/PHYSICS.md, "Trick control"): the wind-up picks a tier, the take-off throws the rate that lands
// it, the air holds, extends or checks it, and the landing magnetism eases the last degrees within honest limits.

const DEG = Math.PI / 180;
const ASSISTS: readonly LandingMode[] = ['auto', 'assisted'];

/** Winds the spin up to `tier` half turns (the steer key held while the ollie charges), right turn. */
function windSpin(tier: number, dir = 1) {
  return (s: RiderState) => ({ steer: spinTierOf(s.windup) < tier || Math.abs(s.windup) * TRICK.spinTiers < tier - 0.5 ? dir : 0, pitch: 0 });
}

/** Winds `flips` whole flips (the flip key held while the ollie charges): -1 back, +1 front. */
function windFlip(flips: number, dir: number, spinTier = 0) {
  return (s: RiderState) => ({
    steer: spinTier > 0 && Math.abs(s.windup) * TRICK.spinTiers < spinTier - 0.5 ? 1 : 0,
    pitch: flipTierOf(s.flipWindup) < flips || Math.abs(s.flipWindup) < (flips === 1 ? 0.25 : 0.75) ? dir : 0,
  });
}

/** The largest number of half turns the kicker's air can turn at the fastest spin. */
function reachableSpinTier(k: KickerSpec): number {
  const air = ride(k, charged(() => ({ steer: 0, pitch: 0 }))).airTime;
  return Math.min(TRICK.spinTiers, Math.floor((PHYS.spinRate * air) / Math.PI));
}

function landed(r: RideResult): NonNullable<RideResult['land']> {
  expect(r.crash, `crashed: ${r.crash?.reason}`).toBeNull();
  expect(r.land).not.toBeNull();
  return r.land as NonNullable<RideResult['land']>;
}

describe('trick control: spin tiers', () => {
  it('the kickers give small, medium and big air', () => {
    const air = KICKERS.map((k) => ride(k, charged(() => ({ steer: 0, pitch: 0 }))).airTime);
    expect(air[0]).toBeGreaterThan(0.85);
    expect(air[0]).toBeLessThan(1.05);
    expect(air[1]).toBeGreaterThan(1.25);
    expect(air[1]).toBeLessThan(1.5);
    expect(air[2]).toBeGreaterThan(1.8);
    expect(air[2]).toBeLessThan(2.1);
  });

  for (const mode of ASSISTS) {
    for (const k of KICKERS) {
      it(`${mode}, ${k.name} kicker: every tier the air allows lands exactly, the rest land the largest that fits`, () => {
        const reach = reachableSpinTier(k);
        for (let tier = 1; tier <= TRICK.spinTiers; tier++) {
          for (const dir of [1, -1]) {
            const r = ride(k, charged(windSpin(tier, dir)), mode);
            const l = landed(r);
            const want = Math.min(tier, reach) * 180;
            expect(l.spinDeg, `${tier * 180} wound, ${dir}`).toBe(want);
            expect(l.offsetDeg).toBeLessThanOrEqual(15);
            expect(l.clean).toBe(true);
          }
        }
      });
    }
  }

  it('the take-off commits the wound tier (cut to the air) and never more', () => {
    for (const k of KICKERS) {
      const reach = reachableSpinTier(k);
      for (let tier = 1; tier <= TRICK.spinTiers; tier++) {
        const r = ride(k, charged(windSpin(tier)));
        expect(r.plannedSpinDeg).toBe(Math.min(tier, reach) * 180);
        // No overshoot: the spin never runs more than the magnetism's reach past what it lands.
        expect(r.maxSpinDeg).toBeLessThanOrEqual(r.plannedSpinDeg + TRICK.magnetDeg.assisted);
      }
    }
  });
});

describe('trick control: flips and corks', () => {
  for (const k of KICKERS) {
    it(`${k.name} kicker: single flips land both ways; a double lands where the air allows it, else a single`, () => {
      const air = ride(k, charged(() => ({ steer: 0, pitch: 0 }))).airTime;
      const doubleFits = 4 * Math.PI <= PHYS.flipRate * air;
      for (const dir of [1, -1]) {
        for (const flips of [1, 2]) {
          const l = landed(ride(k, charged(windFlip(flips, dir))));
          const want = flips === 2 && doubleFits ? 2 : 1;
          expect(l.flipDeg).toBe(dir * want * 360);
          expect(l.inversions).toBe(want);
          expect(l.clean).toBe(true);
        }
      }
    });

    it(`${k.name} kicker: a cork (spin and flip wound together) lands both rotations`, () => {
      const reach = reachableSpinTier(k);
      for (const spinTier of [2, 4]) {
        const l = landed(ride(k, charged(windFlip(1, -1, spinTier))));
        expect(l.spinDeg).toBe(Math.min(spinTier, reach) * 180);
        expect(l.flipDeg).toBe(-360);
        expect(l.offAxis).toBe(true);
        expect(l.clean).toBe(true);
      }
    });
  }
});

describe('trick control: input feel', () => {
  for (const mode of ASSISTS) {
    it(`${mode}: a tap never makes more than a 180, on the ramp or in the air`, () => {
      for (const k of KICKERS) {
        const tapWind = landed(ride(k, charged((s) => ({ steer: s.windup === 0 ? 1 : 0, pitch: 0 })), mode));
        expect(tapWind.spinDeg).toBe(180);
        const tapAir = landed(ride(k, charged(() => ({ steer: 0, pitch: 0 }), (s) => ({ ...NOTHING, steer: s.airTime > 0.1 && s.airTime < 0.12 ? 1 : 0 })), mode));
        expect(tapAir.spinDeg).toBeLessThanOrEqual(180);
      }
    });

    it(`${mode}: a full hold off the small kicker (from the charge to the landing) never over-rotates into a crash`, () => {
      const hold = (ph: 'approach' | 'air', _s: RiderState, tLip: number): Held =>
        ph === 'air' ? { ...NOTHING, steer: 1 } : { steer: tLip < 1.2 ? 1 : 0, pitch: 0, jump: tLip < 1.2 && tLip > 0.08, grab: false };
      for (const k of KICKERS) {
        const l = landed(ride(k, hold, mode));
        expect(l.spinDeg).toBe(reachableSpinTier(k) * 180);
        expect(l.clean).toBe(true);
      }
    });
  }

  it('has no dead zone: any wind-up spins, and a longer one never spins less', () => {
    for (const k of KICKERS) {
      let last = 0;
      for (let steps = 1; steps <= 96; steps += 5) {
        let held = 0;
        const r = ride(k, charged(() => ({ steer: held++ < steps ? 1 : 0, pitch: 0 })));
        const l = landed(r);
        expect(l.spinDeg, `${steps} steps`).toBeGreaterThanOrEqual(180);
        expect(l.spinDeg).toBeGreaterThanOrEqual(last);
        last = l.spinDeg;
      }
    }
  });

  it('a press with no tier left in reach still shows: a shifty, gone by the landing', () => {
    const k = KICKERS[0] as KickerSpec;
    // A 540 is the most the small kicker allows; holding on asks for more than the air has.
    const r = ride(k, charged(windSpin(3), (s) => ({ ...NOTHING, steer: s.airTime < 0.4 ? 1 : 0 })));
    const l = landed(r);
    expect(l.spinDeg).toBe(540);
    expect(r.maxShiftyDeg).toBeGreaterThan(10);
    expect(l.offsetDeg).toBeLessThanOrEqual(15);
  });

  it('holding in the air extends to the next tier the air allows; releasing stops on the nearest', () => {
    const big = KICKERS[2] as KickerSpec;
    const extended = landed(ride(big, charged(windSpin(2), (s) => ({ ...NOTHING, steer: s.airTime < 0.5 ? 1 : 0 }))));
    expect(extended.spinDeg).toBeGreaterThan(360);
    const kept = landed(ride(big, charged(windSpin(2))));
    expect(kept.spinDeg).toBe(360);
  });

  it('countering early checks the spin down to a lower tier it can still stop on', () => {
    for (const mode of ASSISTS) {
      const l = landed(ride(KICKERS[2] as KickerSpec, charged(windSpin(4), (s) => ({ ...NOTHING, steer: s.airTime > 0.2 && s.airTime < 0.45 ? -1 : 0 })), mode));
      expect(l.spinDeg).toBeLessThan(720);
      expect(l.clean).toBe(true);
    }
  });
});

describe('trick control: landing magnetism and honest grading', () => {
  /** Knocks the board `deg` further round its spin when `eta` seconds are left (a late, sloppy body throw). */
  function knock(deg: number, eta: number, wound = 2) {
    let done = false;
    return charged(windSpin(wound), (s) => {
      if (!done && s.landEta <= eta) {
        done = true;
        s.heading += deg * DEG;
        s.spin += deg * DEG;
      }
      return NOTHING;
    });
  }

  it('assisted: a small miss (15 degrees) in the last quarter second is eased onto the landing', () => {
    const l = landed(ride(KICKERS[1] as KickerSpec, knock(15, 0.25)));
    expect(l.spinDeg).toBe(360);
    expect(l.clean).toBe(true);
  });

  it('a big miss is not saved: an intended 360 knocked 50 degrees lands sketchy (or crashes) in assisted and manual', () => {
    for (const mode of ['assisted', 'manual'] as LandingMode[]) {
      const r = ride(KICKERS[1] as KickerSpec, knock(50, 0.2), mode);
      if (r.land) expect(r.land.clean, mode).toBe(false);
    }
    // Auto, the forgiving mode, eases up to TRICK.magnetDeg.auto on top of its trim, but not a quarter turn.
    const auto = ride(KICKERS[1] as KickerSpec, knock(90, 0.2), 'auto');
    expect(auto.land === null || !auto.land.clean).toBe(true);
  });

  it('manual: no magnetism, the same small miss lands as it is', () => {
    const k = KICKERS[1] as KickerSpec;
    // A manual rider who winds exactly the air's worth: the take-off throws it, nothing trims it.
    const base = ride(k, charged(windSpin(2)), 'manual');
    const knocked = ride(k, knock(15, 0.25), 'manual');
    expect(knocked.land && base.land).toBeTruthy();
    // The board lands the whole 15 degrees further round; assisted takes most of it back.
    expect((knocked.rider.heading - base.rider.heading) / DEG).toBeCloseTo(15, 0);
    const assistedBase = ride(k, charged(windSpin(2)));
    const assistedKnocked = ride(k, knock(15, 0.25));
    expect(Math.abs(assistedKnocked.rider.heading - assistedBase.rider.heading) / DEG).toBeLessThan(5);
  });

  it('a late check (countering in the last third of a second) lands short and sketchy in assisted, not in auto', () => {
    const k = KICKERS[0] as KickerSpec;
    const late = (s: RiderState): Held => ({ ...NOTHING, steer: s.landEta < 0.35 ? -1 : 0 });
    const assisted = ride(k, charged(windSpin(2), late), 'assisted');
    expect(assisted.land === null || !assisted.land.clean).toBe(true);
    const auto = landed(ride(k, charged(windSpin(2), late), 'auto'));
    expect(auto.clean).toBe(true);
  });

  it('every mode eases: no step turns the board more than the fastest rate allows', () => {
    for (const mode of ['auto', 'assisted', 'manual'] as LandingMode[]) {
      for (const k of KICKERS) {
        const r = ride(k, charged(windSpin(4)), mode);
        const most = (PHYS.spinRate / 120 / DEG) + (TRICK.magnetDeg.auto / (TRICK.magnetS * 120));
        expect(r.maxStepDeg, `${mode} ${k.name}`).toBeLessThanOrEqual(most + 1e-6);
      }
    }
  });

  it('manual is landable by a rider who steers the spin home', () => {
    for (const k of KICKERS) {
      // Closed loop on the board's projected landing angle: push or check towards the nearest half turn ahead.
      const r = ride(
        k,
        charged(windSpin(2), (s) => {
          const travel = Math.atan2(s.vel.z, s.vel.x);
          const ahead = s.heading - travel + s.spinRate * s.landEta;
          const off = ahead - Math.PI * Math.round(ahead / Math.PI);
          return { ...NOTHING, steer: Math.abs(off) < 3 * DEG ? 0 : off > 0 ? -1 : 1 };
        }),
        'manual',
      );
      expect(landed(r).clean, k.name).toBe(true);
    }
  });
});

describe('trick control: pop buffer and grabs', () => {
  it('an ollie let go just after riding off the lip still pops (within the buffer), later it does not', () => {
    const k = KICKERS[1] as KickerSpec;
    const holdThenLet = (letAt: number) => (ph: 'approach' | 'air', s: RiderState, tLip: number): Held =>
      ph === 'air' ? { ...NOTHING, jump: s.airTime < letAt } : { ...NOTHING, jump: tLip < 1.2 };
    const none = ride(k, holdThenLet(0.4));
    const late = ride(k, holdThenLet(TRICK.popBufferS - 0.03));
    expect(late.airTime).toBeGreaterThan(none.airTime + 0.1);
    // The raw model has no buffer.
    const raw = ride(k, holdThenLet(TRICK.popBufferS - 0.03), 'raw');
    const rawNone = ride(k, holdThenLet(0.4), 'raw');
    expect(Math.abs(raw.airTime - rawNone.airTime)).toBeLessThan(0.02);
  });

  it('a tapped grab shows at once and holds the minimum, so it counts; the raw model drops it', () => {
    const k = KICKERS[1] as KickerSpec;
    const tap = charged(() => ({ steer: 0, pitch: 0 }), (s) => ({ ...NOTHING, grab: s.airTime > 0.3 && s.airTime < 0.32 }));
    const l = landed(ride(k, tap));
    expect(l.grab).toBe('indy');
    expect(l.grabTime).toBeGreaterThanOrEqual(TRICK.grabMinHoldS - 1e-9);
    expect(landed(ride(k, tap, 'raw')).grab).toBeNull();
  });
});

describe('trick control: determinism and style metrics', () => {
  it('the same inputs ride the same air, to the bit', () => {
    const a = ride(KICKERS[1] as KickerSpec, charged(windFlip(1, -1, 3)));
    const b = ride(KICKERS[1] as KickerSpec, charged(windFlip(1, -1, 3)));
    expect(a.land).toEqual(b.land);
    expect(a.rider.pos).toEqual(b.rider.pos);
  });

  it('the landing reports the assist with smoothness and timing; a fought rotation is less smooth', () => {
    const k = KICKERS[2] as KickerSpec;
    const clean = landed(ride(k, charged(windSpin(4))));
    expect(clean.assist).toBe('assisted');
    expect(clean.smooth).toBeGreaterThan(0.8);
    expect(clean.timing).toBeGreaterThan(0.9);
    const fought = landed(ride(k, charged(windSpin(4), (s) => ({ ...NOTHING, steer: Math.floor(s.airTime * 6) % 2 === 0 ? -1 : 1 }))));
    expect(fought.smooth ?? 1).toBeLessThan(clean.smooth ?? 0);
    // The raw model reports none of them.
    const raw = ride(k, charged(windSpin(4)), 'raw');
    expect(raw.land ?? raw.crash).not.toBeNull();
    if (raw.land) {
      expect(raw.land.assist).toBeUndefined();
      expect(raw.land.smooth).toBeUndefined();
    }
  });
});

describe('trick control: the readout says the commitment', () => {
  it('shows the wound tier while charging and the planned tier in the air', () => {
    const winds: string[] = [];
    const plans = new Set<string>();
    const out = createAirReadout();
    ride(KICKERS[2] as KickerSpec, (ph, s, tLip) => {
      airReadout(s, 'snowboard', out);
      if (out.wind && winds.at(-1) !== out.wind) winds.push(out.wind);
      if (out.plan) plans.add(out.plan);
      return charged(windFlip(1, -1, 4))(ph, s, tLip);
    });
    expect(winds).toContain('180 + backflip');
    expect(winds.at(-1)).toBe('720 + backflip');
    expect([...plans]).toEqual(['720 + backflip']);
    expect(tierLabel(6, 2)).toBe('1080 + double frontflip');
    expect(tierLabel(0, 0)).toBe('');
  });

  it('manual shows the wind-up but no plan', () => {
    const plans = new Set<string>();
    const out = createAirReadout();
    ride(
      KICKERS[1] as KickerSpec,
      (ph, s, tLip) => {
        airReadout(s, 'snowboard', out);
        if (out.plan) plans.add(out.plan);
        return charged(windSpin(2))(ph, s, tLip);
      },
      'manual',
    );
    expect(plans.size).toBe(0);
  });
});
