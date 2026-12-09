import { describe, expect, it } from 'vitest';
import { flipTierOf, PHYS, spinTierOf, TRICK, type LandingMode, type RiderState } from '../../src/physics/physics.ts';
import { airReadout, createAirReadout, tierLabel } from '../../src/gameplay/airReadout.ts';
import { nameTrick } from '../../src/gameplay/tricks.ts';
import { charged, DT, KICKERS, NOTHING, ride, ROLL_OFF, type Held, type KickerSpec, type RideResult } from './trickRig.ts';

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
    it(`${mode}: a tap on the ramp is a 180; in the air ${mode === 'auto' ? 'it commits the largest spin the air allows' : 'it is a 180'}`, () => {
      for (const k of KICKERS) {
        const tapWind = landed(ride(k, charged((s) => ({ steer: s.windup === 0 ? 1 : 0, pitch: 0 })), mode));
        expect(tapWind.spinDeg).toBe(180);
        const tapAir = landed(ride(k, charged(() => ({ steer: 0, pitch: 0 }), (s) => ({ ...NOTHING, steer: s.airTime > 0.1 && s.airTime < 0.12 ? 1 : 0 })), mode));
        expect(tapAir.clean, k.name).toBe(true);
        if (mode === 'assisted') expect(tapAir.spinDeg).toBe(180);
        // Auto: the largest tier the hold pace still finishes TRICK.spotLeadMinS early, from the air left at the tap.
        else expect(tapAir.spinDeg, k.name).toBeGreaterThanOrEqual(k.name === 'small' ? 180 : 360);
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

  it('a late check (countering with a third of a half turn left) lands short and sketchy in assisted, not in auto', () => {
    const k = KICKERS[1] as KickerSpec;
    // Held from the moment the spin has 120 degrees or less to go: too late to take the tier off.
    const late = () => {
      let checking = false;
      return (s: RiderState): Held => {
        if (s.spinTarget !== 0 && Math.abs(s.spinTarget - (s.spin + s.spinAlign)) < 120 * DEG) checking = true;
        return { ...NOTHING, steer: checking ? -1 : 0 };
      };
    };
    const assisted = ride(k, charged(windSpin(2), late()), 'assisted');
    expect(assisted.land === null || !assisted.land.clean).toBe(true);
    const auto = landed(ride(k, charged(windSpin(2), late()), 'auto'));
    expect(auto.spinDeg).toBe(360);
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

describe('trick control: the Riders Republic feel (fun/tricks)', () => {
  const [AIR12, AIR15] = ROLL_OFF as [KickerSpec, KickerSpec];
  const holdD = (grab: boolean) => (ph: 'approach' | 'air'): Held => (ph === 'air' ? { ...NOTHING, steer: 1, grab } : NOTHING);

  it('the roll-off kickers give 1.2 and 1.5 s of air with no pop', () => {
    expect(ride(AIR12, () => NOTHING).airTime).toBeCloseTo(1.2, 1);
    expect(ride(AIR15, () => NOTHING).airTime).toBeCloseTo(1.5, 1);
  });

  it("a fresh player's hold D + J off a 1.2 s kicker lands a clean 360 Indy in assisted (and auto)", () => {
    for (const mode of ASSISTS) {
      const l = landed(ride(AIR12, holdD(true), mode));
      expect(l.spinDeg, mode).toBe(360);
      expect(l.grab).toBe('indy');
      expect(l.clean, mode).toBe(true);
      expect(nameTrick(l, { discipline: 'snowboard', takeoffStance: 1 }).name).toMatch(/ 360 Indy$/);
    }
  });

  it('holding A/D from the take-off spins a 360 on 1.2 s of air and a 540 on 1.5 s', () => {
    for (const mode of ASSISTS) {
      expect(landed(ride(AIR12, holdD(false), mode)).spinDeg, mode).toBe(360);
      const l = landed(ride(AIR15, holdD(false), mode));
      expect(l.spinDeg, mode).toBe(540);
      expect(l.clean).toBe(true);
    }
  });

  it('the rotation spins at 420 deg/s or more and finishes at least 0.35 s before touchdown, then spots the landing', () => {
    const rides: [string, RideResult][] = [];
    for (const mode of ASSISTS) {
      rides.push([`${mode} hold D 1.2 s`, ride(AIR12, holdD(false), mode)]);
      rides.push([`${mode} hold D 1.5 s`, ride(AIR15, holdD(false), mode)]);
      rides.push([`${mode} hold D + J 1.2 s`, ride(AIR12, holdD(true), mode)]);
      for (const k of KICKERS.slice(1)) rides.push([`${mode} wound 360 ${k.name}`, ride(k, charged(windSpin(2)), mode)]);
    }
    for (const [label, r] of rides) {
      landed(r);
      expect(r.peakSpinDps, label).toBeGreaterThanOrEqual(420 - 1e-6);
      expect(r.airTime - r.spinEndS, label).toBeGreaterThanOrEqual(TRICK.spotLeadMinS);
      expect(r.spinDoneAtTouchdown, label).toBe(true);
      expect(r.spottingAtTouchdown, label).toBeGreaterThan(0.9);
    }
    // The cap: no spin ever runs faster than PHYS.spinRate (690 deg/s).
    expect(Math.max(...rides.map(([, r]) => r.peakSpinDps))).toBeLessThanOrEqual(PHYS.spinRate / DEG + 1e-6);
  });

  it('the rider state says when the spin is done and how far the rider has opened up to spot the landing', () => {
    const seen: { done: boolean; spotting: number }[] = [];
    ride(AIR12, (ph, s) => {
      if (ph === 'air') seen.push({ done: s.spinDone, spotting: s.spotting });
      return holdD(false)(ph);
    });
    // Turning at first, done and spotting by the end; spotting stays 0..1.
    expect(seen[5]?.done).toBe(false);
    expect(seen[5]?.spotting).toBe(0);
    expect(seen.at(-1)?.done).toBe(true);
    for (const v of seen) {
      expect(v.spotting).toBeGreaterThanOrEqual(0);
      expect(v.spotting).toBeLessThanOrEqual(1);
    }
  });

  it('no input path gives 0 degrees for a real tap (one with half a second of air left)', () => {
    for (const mode of ASSISTS) {
      for (const k of [...KICKERS, ...ROLL_OFF]) {
        const air = ride(k, () => NOTHING).airTime;
        for (let t0 = 0.02; air - t0 >= 0.5; t0 += 0.1) {
          // A tap: the key down for a tenth of a second, from the lip with no wind-up.
          const r = ride(k, (ph, s) => (ph === 'air' ? { ...NOTHING, steer: s.airTime >= t0 && s.airTime < t0 + 0.1 ? 1 : 0 } : NOTHING), mode);
          expect(landed(r).spinDeg, `${mode} ${k.name} tap at ${t0.toFixed(2)} s`).toBeGreaterThanOrEqual(180);
        }
        // A tap on the ramp while the ollie charges is a 180 too.
        expect(landed(ride(k, charged((s) => ({ steer: s.windup === 0 ? 1 : 0, pitch: 0 })), mode)).spinDeg).toBe(180);
      }
    }
  });

  it('auto rescues 85 degrees of error without a crash; assisted eases 45 (and a slow trim) and no further', () => {
    expect(TRICK.magnetDeg).toEqual({ auto: 90, assisted: 45, manual: 0 });
    // The plan aimed short just after the take-off (the study's test), on the spin or the backflip.
    const short = (deg: number, flip: boolean) => {
      let done = false;
      return charged(flip ? windFlip(1, -1) : windSpin(2), (s) => {
        if (!done && s.airTime > 0.05) {
          done = true;
          if (flip) s.flipTarget = Math.sign(s.flipTarget) * (Math.abs(s.flipTarget) - deg * DEG);
          else s.spinTarget = Math.sign(s.spinTarget) * (Math.abs(s.spinTarget) - deg * DEG);
        }
        return NOTHING;
      });
    };
    /** A late body throw: the board knocked `deg` round its spin `eta` seconds out. */
    const knocked = (deg: number, eta = 0.4) => {
      let done = false;
      return charged(windSpin(2), (s) => {
        if (!done && s.landEta <= eta) {
          done = true;
          s.heading += deg * DEG;
          s.spin += deg * DEG;
        }
        return NOTHING;
      });
    };
    for (const k of [KICKERS[1] as KickerSpec, KICKERS[2] as KickerSpec]) {
      for (const flip of [false, true]) {
        const r = ride(k, short(85, flip), 'auto');
        expect(r.crash, `${k.name} ${flip ? 'flip' : 'spin'} 85 short`).toBeNull();
        expect(r.land).not.toBeNull();
      }
      const late = ride(k, knocked(85), 'auto');
      expect(late.crash, `${k.name} knocked 85`).toBeNull();
      expect(late.land?.spinDeg).toBe(360);
    }
    // Assisted: 40 short still lands clean, 85 does not, nor 85 knocked a quarter second out (the window trim is slow).
    const big = KICKERS[2] as KickerSpec;
    expect(landed(ride(big, short(40, false), 'assisted')).clean).toBe(true);
    const miss = ride(big, short(85, false), 'assisted');
    expect(miss.land === null || !miss.land.clean).toBe(true);
    const missLate = ride(big, knocked(85, 0.25), 'assisted');
    expect(missLate.land === null || !missLate.land.clean).toBe(true);
  });

  it('auto: tap A/D in the air for the largest spin the air allows, add J for a 360 Indy', () => {
    const tapD = (grab: boolean) => (ph: 'approach' | 'air', s: RiderState): Held =>
      ph === 'air' ? { ...NOTHING, steer: s.airTime < 0.1 ? 1 : 0, grab } : NOTHING;
    const l12 = landed(ride(AIR12, tapD(true), 'auto'));
    expect(nameTrick(l12, { discipline: 'snowboard', takeoffStance: 1 }).name).toMatch(/ 360 Indy$/);
    expect(l12.clean).toBe(true);
    const l15 = landed(ride(AIR15, tapD(false), 'auto'));
    expect(l15.spinDeg).toBe(540);
    expect(l15.clean).toBe(true);
  });

  it('a grab held to touchdown: the assists let go TRICK.grabReleaseS early and land clean; manual holds on and pays for it', () => {
    for (const mode of ASSISTS) {
      const r = ride(AIR15, holdD(true), mode);
      const l = landed(r);
      expect(r.airTime - r.grabEndS, mode).toBeGreaterThanOrEqual(TRICK.grabReleaseS - 2 * DT);
      expect(l.clean, mode).toBe(true);
    }
    const manual = ride(AIR15, holdD(true), 'manual');
    expect(manual.airTime - manual.grabEndS).toBeLessThan(2 * DT);
    expect(manual.land === null || !manual.land.clean).toBe(true);
  });
});
