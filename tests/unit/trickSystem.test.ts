// The trick system on top of the scorer: landing grades, ground tricks, the live air readout, the combo
// rules across landings, the first-ride hints and the free-ride session score.

import { describe, expect, it } from 'vitest';
import { airReadout, createAirReadout, LANDABLE_DEG, type AirRider } from '../../src/gameplay/airReadout.ts';
import { groundTrickName, groundTrickPoints, GROUND_SCORING, type GroundTrickEvent } from '../../src/gameplay/groundTricks.ts';
import { comboMultiplier, RaceRun, RULES } from '../../src/gameplay/run.ts';
import { nextTier, SESSION_KEY, SESSION_TIERS, SessionBests, tierFor } from '../../src/gameplay/sessionScore.ts';
import { LEARNED, TRICK_HINTS_KEY, TrickHintTracker } from '../../src/gameplay/trickHints.ts';
import { grabPoints, landingGrade, nameTrick, scoreTrick, SCORING, TrickScorer } from '../../src/gameplay/tricks.ts';
import type { RiderEvent } from '../../src/physics/physics.ts';
import { land } from './trickCases.ts';

class MemoryStorage {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
}

const NATURAL = { discipline: 'snowboard', takeoffStance: 1 } as const;
const DEG = Math.PI / 180;

describe('landing quality', () => {
  it('grades perfect, clean and sketchy from the land event', () => {
    expect(landingGrade(land({ offsetDeg: 2 }))).toBe('perfect');
    expect(landingGrade(land({ offsetDeg: SCORING.perfectOffsetDeg }))).toBe('perfect');
    expect(landingGrade(land({ offsetDeg: SCORING.perfectOffsetDeg + 1 }))).toBe('clean');
    // Hard by the physics (over Tuning.softImpact) still lands perfect up to SCORING.perfectMaxImpact (10.2 m/s);
    // only above it is a lined-up landing clean at best.
    expect(landingGrade(land({ offsetDeg: 1, hard: true, impact: 9 }))).toBe('perfect');
    expect(landingGrade(land({ offsetDeg: 1, hard: true, impact: SCORING.perfectMaxImpact }))).toBe('perfect');
    expect(landingGrade(land({ offsetDeg: 1, hard: true, impact: SCORING.perfectMaxImpact + 0.1 }))).toBe('clean');
    // An event with no impact reading falls back to the hard flag.
    expect(landingGrade(land({ offsetDeg: 1, hard: true, impact: Number.NaN }))).toBe('clean');
    expect(landingGrade(land({ clean: false, offsetDeg: 1 }))).toBe('sketchy');
  });

  it('pays perfect over clean over sketchy, in the stated factors', () => {
    const shape = { spinDeg: 360, spinSignedDeg: 360 } as const;
    const trick = nameTrick(land(shape), NATURAL);
    const perfect = scoreTrick(land({ ...shape, offsetDeg: 2 }), trick);
    const clean = scoreTrick(land({ ...shape, offsetDeg: 14 }), trick);
    const sketchy = scoreTrick(land({ ...shape, clean: false, offsetDeg: 30 }), trick);
    expect(perfect.landing).toBe(SCORING.perfectLanding);
    expect(clean.landing).toBe(SCORING.cleanLanding);
    expect(sketchy.landing).toBe(SCORING.sketchyLanding);
    expect(perfect.points).toBeGreaterThan(clean.points);
    expect(clean.points).toBeGreaterThan(sketchy.points);
    expect(perfect.points).toBe(Math.round(perfect.base * SCORING.perfectLanding));
  });

  it('says the grade on the callout, for the feed colour', () => {
    const scorer = new TrickScorer();
    const call = scorer.handle(land({ spinDeg: 180, spinSignedDeg: 180, offsetDeg: 1 }));
    expect(call?.grade).toBe('perfect');
    expect(call?.text.startsWith('PERFECT · ')).toBe(true);
    expect(scorer.handle(land({ spinDeg: 180, clean: false, offsetDeg: 40 }))?.grade).toBe('sketchy');
  });

  it('holds a grab longer for more points', () => {
    const base = (grabTime: number) => {
      const e = land({ grab: 'indy', grabTime });
      return scoreTrick(e, nameTrick(e, NATURAL)).points;
    };
    expect(base(0.8)).toBeGreaterThan(base(0.4));
    expect(base(0.4)).toBeGreaterThan(base(0.2));
  });
});

describe('ground tricks', () => {
  const press: GroundTrickEvent = { type: 'groundTrick', kind: 'press', nose: true, durationS: 1.5, angleDeg: 4, clean: true, endedBy: 'release' };
  const butter: GroundTrickEvent = { type: 'groundTrick', kind: 'butter', nose: false, durationS: 2, angleDeg: -275, clean: true, endedBy: 'release' };

  it('names presses and butters from the end held and the pivot', () => {
    expect(groundTrickName(press)).toBe('Nose Press');
    expect(groundTrickName({ ...press, nose: false })).toBe('Tail Press');
    expect(groundTrickName({ ...butter, angleDeg: 40 })).toBe('Tail Butter');
    expect(groundTrickName(butter)).toBe('Tail Butter 270');
    expect(groundTrickName({ ...butter, nose: true, angleDeg: 365 })).toBe('Nose Butter 360');
  });

  it('pays the hold, the pivot, less when unclean, nothing in a crash, and caps the hold', () => {
    expect(groundTrickPoints(press)).toBe(GROUND_SCORING.pressBase + Math.round(GROUND_SCORING.pressPerSecond * 1.5));
    expect(groundTrickPoints(butter)).toBeGreaterThan(groundTrickPoints({ ...butter, angleDeg: -90 }));
    expect(groundTrickPoints({ ...press, clean: false })).toBe(Math.round(groundTrickPoints(press) * GROUND_SCORING.uncleanFactor));
    expect(groundTrickPoints({ ...press, endedBy: 'crash', clean: false })).toBe(0);
    expect(groundTrickPoints({ ...press, durationS: 60 })).toBe(groundTrickPoints({ ...press, durationS: GROUND_SCORING.maxHoldS }));
  });

  it('the scorer turns the event into a callout and adds its points', () => {
    const scorer = new TrickScorer();
    const call = scorer.handle(butter as unknown as RiderEvent);
    expect(call?.text).toBe('Tail Butter 270');
    expect(call?.points).toBe(groundTrickPoints(butter));
    expect(scorer.score).toBe(call?.points);
    expect(scorer.handle({ ...press, endedBy: 'crash', clean: false } as unknown as RiderEvent)).toBeNull();
  });

  it('a slash scores nothing and does not touch the score', () => {
    const scorer = new TrickScorer();
    expect(scorer.handle({ type: 'slash', speed: 14, side: 1 } as unknown as RiderEvent)).toBeNull();
    expect(scorer.score).toBe(0);
  });
});

describe('bails', () => {
  it('says what was being tried, but not for a tree or a plain fall', () => {
    const scorer = new TrickScorer();
    expect(scorer.handle({ type: 'crash', reason: 'misaligned', airTime: 1, spinDeg: 360 })?.detail).toBe('board not lined up · going for a 360');
    expect(scorer.handle({ type: 'crash', reason: 'misaligned', airTime: 0.5, spinDeg: 0 })?.detail).toBe('board not lined up');
    expect(scorer.handle({ type: 'crash', reason: 'tree', airTime: 0.5, spinDeg: 540 })?.detail).toBe('met a tree');
    expect(scorer.score).toBe(0);
  });
});

describe('the combo across landings', () => {
  it('multiplies each landing in the chain and keeps the chain total', () => {
    const run = new RaceRun('free', null);
    const a = run.trick(1000, 'one');
    const b = run.trick(1000, 'two');
    const c = run.trick(1000, 'three');
    expect([a.multiplier, b.multiplier, c.multiplier]).toEqual([1, 1.5, 2]);
    expect(c.chainPoints).toBe(1000 + 1500 + 2000);
    expect(run.chainPoints).toBe(4500);
    expect(run.score).toBe(4500);
  });

  it('caps the multiplier', () => {
    expect(comboMultiplier(50)).toBe(RULES.maxMultiplier);
  });

  it('is broken by a crash: the multiplier resets, the points stay, the chain pot restarts', () => {
    const run = new RaceRun('free', null);
    run.trick(500);
    run.trick(500);
    run.crash();
    expect(run.chain).toBe(0);
    expect(run.chainPoints).toBe(0);
    expect(run.score).toBe(500 + 750);
    expect(run.trick(500).multiplier).toBe(1);
  });

  it('is broken by a long pause, and says what the chain made', () => {
    const run = new RaceRun('free', null);
    run.trick(400);
    run.trick(400);
    let lost: { chain: number; points: number } | null = null;
    for (let t = 0; t < RULES.comboWindowS + 1 && !lost; t += 0.25) {
      for (const e of run.step(0.25, 0, 0, 0, 0)) if (e.type === 'combo-lost') lost = { chain: e.chain, points: e.points };
    }
    expect(lost).toEqual({ chain: 2, points: 400 + 600 });
    expect(run.chain).toBe(0);
  });

  it('keeps the chain going with a trick inside the window', () => {
    const run = new RaceRun('free', null);
    run.trick(100);
    for (let t = 0; t < RULES.comboWindowS - 1; t += 1) run.step(1, 0, 0, 0, 0);
    expect(run.chain).toBe(1);
    run.trick(100);
    for (let t = 0; t < RULES.comboWindowS - 1; t += 1) run.step(1, 0, 0, 0, 0);
    expect(run.chain).toBe(2);
  });

  it('chains a ground trick and an air trick', () => {
    const scorer = new TrickScorer();
    const run = new RaceRun('free', null);
    const press = scorer.handle({ type: 'groundTrick', kind: 'press', nose: true, durationS: 1, angleDeg: 0, clean: true, endedBy: 'release' } as unknown as RiderEvent);
    const air = scorer.handle(land({ spinDeg: 360, spinSignedDeg: 360 }));
    if (!press || !air) throw new Error('expected both callouts');
    run.trick(press.points, press.text);
    expect(run.trick(air.points, air.text).multiplier).toBe(1.5);
  });
});

/** A rider in the air with the given rotation so far (degrees), by hand. */
function airborne(shape: { airTime?: number; spin?: number; flip?: number; roll?: number; grab?: AirRider['grab']; grabTime?: number; inversions?: number; rates?: number }): AirRider {
  return {
    mode: 'air',
    airTime: shape.airTime ?? 0.8,
    spin: (shape.spin ?? 0) * DEG,
    flip: (shape.flip ?? 0) * DEG,
    roll: (shape.roll ?? 0) * DEG,
    inversions: shape.inversions ?? 0,
    grab: shape.grab ?? null,
    grabTime: shape.grabTime ?? 0,
    bestGrab: shape.grab ?? null,
    bestGrabTime: shape.grabTime ?? 0,
    takeoffStance: 1,
    offAxisTime: 0,
    spinRate: shape.rates ?? 0,
    flipRate: 0,
    rollRate: 0,
  };
}

describe('the live air readout', () => {
  it('is off on the snow and on a bump', () => {
    const out = createAirReadout();
    expect(airReadout({ ...airborne({}), mode: 'ground' }, 'snowboard', out).active).toBe(false);
    expect(airReadout(airborne({ airTime: 0.2 }), 'snowboard', out).active).toBe(false);
    expect(airReadout(airborne({ airTime: 0.5 }), 'snowboard', out).active).toBe(true);
  });

  it('names the trick as it would land, with the grab once it is held', () => {
    const out = airReadout(airborne({ spin: -370, grab: 'indy', grabTime: 0.5 }), 'snowboard');
    // Heading falling (spin < 0) is frontside for a natural stance.
    expect(out.title).toBe('Frontside 360 Indy');
    expect(out.grab).toBe('indy');
    expect(out.grabShare).toBeGreaterThan(0.2);
    expect(airReadout(airborne({ spin: -370, grab: 'indy', grabTime: 0.1 }), 'snowboard').grab).toBeNull();
    expect(airReadout(airborne({}), 'snowboard').title).toBe('Straight Air');
  });

  it('names a flip and counts the inversions', () => {
    const out = airReadout(airborne({ flip: -370, inversions: 1 }), 'snowboard');
    expect(out.title).toBe('Backflip');
    expect(out.inversions).toBe(1);
  });

  it('prices the trick the way the landing will, at a clean landing', () => {
    const rider = airborne({ airTime: 1.2, spin: 360, grab: 'melon', grabTime: 0.6 });
    const out = airReadout(rider, 'snowboard');
    const e = land({ spinDeg: 360, spinSignedDeg: -360, grab: 'melon', grabTime: 0.6, airTime: 1.2, offsetDeg: SCORING.perfectOffsetDeg + 1 });
    expect(out.points).toBe(scoreTrick(e, nameTrick(e, NATURAL)).points);
  });

  it('says when the rotation is somewhere the rider can land from', () => {
    const at = (spin: number, flip = 0, rates = 0) => airReadout(airborne({ spin, flip, rates }), 'snowboard');
    expect(at(0).landable).toBe(true);
    expect(at(180 + LANDABLE_DEG.spin - 1).landable).toBe(true);
    expect(at(90).landable).toBe(false);
    expect(at(0, 180).landable).toBe(false);
    expect(at(0, 360 - LANDABLE_DEG.flip + 1).landable).toBe(true);
    expect(at(180, 0, 8).turning).toBe(true);
    expect(at(180, 0, 0).turning).toBe(false);
  });
});

describe('first-ride trick hints', () => {
  const quiet = { mode: 'ground', spin: 0, flip: 0, roll: 0, grab: null, grabTime: 0 } as const;

  it('learns a pop, a spin, a flip and a grab, each once, and remembers them', () => {
    const store = new MemoryStorage();
    const hints = new TrickHintTracker(store);
    expect(hints.pending()).toEqual(['pop', 'spin', 'flip', 'grab']);
    expect(hints.observe([{ type: 'takeoff', ollie: false, speed: 9 }], quiet)).toEqual([]);
    expect(hints.observe([{ type: 'takeoff', ollie: true, speed: 9 }], quiet)).toEqual(['pop']);
    expect(hints.observe([], { ...quiet, mode: 'air', spin: (LEARNED.spinDeg - 5) * DEG })).toEqual([]);
    expect(hints.observe([], { ...quiet, mode: 'air', spin: LEARNED.spinDeg * DEG, flip: LEARNED.flipDeg * DEG })).toEqual(['spin', 'flip']);
    expect(hints.observe([], { ...quiet, mode: 'air', grab: 'indy', grabTime: LEARNED.grabS })).toEqual(['grab']);
    expect(hints.active).toBe(false);
    expect(new TrickHintTracker(store).pending()).toEqual([]);
    expect(store.map.has(TRICK_HINTS_KEY)).toBe(true);
  });

  it('does not count a spin or a flip while on the snow', () => {
    const hints = new TrickHintTracker(null);
    expect(hints.observe([], { ...quiet, spin: Math.PI * 4, flip: Math.PI * 4 })).toEqual([]);
  });

  it('survives a blocked or broken store', () => {
    const broken = { getItem: () => '{not json', setItem: () => { throw new Error('full'); } };
    const hints = new TrickHintTracker(broken);
    expect(hints.pending()).toHaveLength(4);
    expect(() => hints.observe([{ type: 'takeoff', ollie: true, speed: 9 }], quiet)).not.toThrow();
  });
});

describe('the free-ride session score', () => {
  it('gives the medal reached and the next one', () => {
    expect(tierFor(0)).toBeNull();
    expect(nextTier(0)?.name).toBe('Bronze');
    expect(tierFor(SESSION_TIERS[1]?.score ?? 0)?.name).toBe('Silver');
    expect(nextTier(SESSION_TIERS[1]?.score ?? 0)?.name).toBe('Gold');
    expect(tierFor(1e9)?.name).toBe('Legend');
    expect(nextTier(1e9)).toBeNull();
  });

  it('keeps only a better session per mountain', () => {
    const store = new MemoryStorage();
    const bests = new SessionBests(store);
    expect(bests.get('hood/snowboard')).toBeNull();
    expect(bests.record('hood/snowboard', { score: 1200, bestChain: 3, bestTrick: 'Backside 360' })).toBe(true);
    expect(bests.record('hood/snowboard', { score: 900, bestChain: 5, bestTrick: 'x' })).toBe(false);
    expect(bests.record('hood/snowboard', { score: 2500, bestChain: 2, bestTrick: 'Cab 540' })).toBe(true);
    expect(bests.get('hood/snowboard')).toEqual({ score: 2500, bestChain: 2, bestTrick: 'Cab 540' });
    expect(bests.get('hood/ski')).toBeNull();
    expect(bests.record('hood/ski', { score: 0, bestChain: 0, bestTrick: null })).toBe(false);
  });

  it('drops a damaged store instead of throwing', () => {
    const store = new MemoryStorage();
    store.setItem(SESSION_KEY, '[1,2');
    expect(new SessionBests(store).get('a')).toBeNull();
    store.setItem(SESSION_KEY, JSON.stringify({ a: { score: -5, bestChain: 1, bestTrick: null }, b: 7 }));
    const bests = new SessionBests(store);
    expect(bests.get('a')).toBeNull();
    expect(bests.get('b')).toBeNull();
    expect(bests.record('a', { score: 10, bestChain: 1, bestTrick: null })).toBe(true);
    expect(new SessionBests(null).record('a', { score: 10, bestChain: 1, bestTrick: null })).toBe(false);
  });
});

describe('fun/tricks scoring: grabs, NEW, the perfect chain and the longer combo', () => {
  it('pays a grab +150 for every 0.4 s held, from 100 at the minimum', () => {
    expect([0.1, 0.2, 0.39, 0.4, 0.8, 1.2, 1.6].map(grabPoints)).toEqual([0, 100, 100, 250, 400, 550, 700]);
  });

  it('a hard landing costs PERFECT only above 10.2 m/s into the slope', () => {
    expect(SCORING.perfectMaxImpact).toBe(10.2);
    expect(landingGrade(land({ offsetDeg: 2, hard: true, impact: 8 }))).toBe('perfect');
    expect(landingGrade(land({ offsetDeg: 2, hard: true, impact: 10.3 }))).toBe('clean');
  });

  it('the first landing of a trick in a run pays +300 and says NEW; again, it does not', () => {
    const s = new TrickScorer();
    s.rider = () => NATURAL;
    const first = s.handle(land({ spinDeg: 360, spinSignedDeg: -360 }));
    const again = s.handle(land({ spinDeg: 360, spinSignedDeg: -360 }));
    expect(first?.isNew).toBe(true);
    expect(first?.text).toMatch(/ · NEW$/);
    expect(again?.isNew).toBe(false);
    expect(again?.text).not.toMatch(/NEW/);
    const base = scoreTrick(land({ spinDeg: 360, spinSignedDeg: -360 }), nameTrick(land({ spinDeg: 360, spinSignedDeg: -360 }), NATURAL)).points;
    expect(first?.points).toBe(base + SCORING.newTrickBonus);
    // A Straight Air is never new; a new grab on the same spin is a new name.
    expect(s.handle(land())?.isNew).toBe(false);
    expect(s.handle(land({ spinDeg: 360, spinSignedDeg: -360, grab: 'indy', grabTime: 0.6 }))?.isNew).toBe(true);
    s.reset();
    expect(s.handle(land({ spinDeg: 360, spinSignedDeg: -360 }))?.isNew).toBe(true);
  });

  it('counts perfect landings in a row, x1 to x5, and starts again on a lesser landing or a wipeout', () => {
    const s = new TrickScorer();
    s.rider = () => NATURAL;
    const perfect = (deg: number) => land({ spinDeg: deg, spinSignedDeg: deg, offsetDeg: 2 });
    const chain = [180, 360, 540, 720, 900, 1080, 1260].map((d) => s.handle(perfect(d))?.perfectChain);
    expect(chain).toEqual([1, 2, 3, 4, 5, 5, 5]);
    expect(s.handle(land({ spinDeg: 360, spinSignedDeg: 360, offsetDeg: 14 }))?.perfectChain).toBe(0);
    expect(s.handle(perfect(540))?.perfectChain).toBe(1);
    expect(s.handle(perfect(720))?.perfectChain).toBe(2);
    s.handle({ type: 'crash', reason: 'impact', airTime: 1, spinDeg: 360 });
    expect(s.handle(perfect(900))?.perfectChain).toBe(1);
  });

  it('pays +500 x the chain on a perfect landing, in the points and on the callout', () => {
    const s = new TrickScorer();
    s.rider = () => NATURAL;
    expect(SCORING.perfectBonus).toBe(500);
    // Every spin is a different trick, so each is NEW (+300): what is left over the trick's own points is the bonus.
    const paid = [180, 360, 540, 720, 900, 1080, 1260].map((d) => {
      const e = land({ spinDeg: d, spinSignedDeg: d, offsetDeg: 2 });
      const own = scoreTrick(e, nameTrick(e, NATURAL)).points + SCORING.newTrickBonus;
      const call = s.handle(e);
      return { chain: call?.perfectChain, bonus: call?.perfectBonus, extra: (call?.points ?? 0) - own };
    });
    expect(paid.map((p) => p.chain)).toEqual([1, 2, 3, 4, 5, 5, 5]);
    expect(paid.map((p) => p.bonus)).toEqual([500, 1000, 1500, 2000, 2500, 2500, 2500]);
    expect(paid.map((p) => p.extra)).toEqual([500, 1000, 1500, 2000, 2500, 2500, 2500]);
  });

  it("cuts the bonus by the repeat factor, so a spammed trick landed perfectly still earns less each time", () => {
    const s = new TrickScorer();
    s.rider = () => NATURAL;
    const spin = () => land({ spinDeg: 360, spinSignedDeg: 360, offsetDeg: 2 });
    const bonuses = [0, 1, 2].map(() => s.handle(spin())?.perfectBonus ?? 0);
    // Chain 1, 2, 3 x variety 1, 0.7, 0.49.
    expect(bonuses).toEqual([500, Math.round(1000 * 0.7), Math.round(1500 * 0.49)]);
  });

  it("adds the bonus to the run score and the breakdown, and keeps the popup's points the trick's own", () => {
    const s = new TrickScorer();
    s.rider = () => NATURAL;
    const e = land({ spinDeg: 360, spinSignedDeg: 360, offsetDeg: 2 });
    const own = scoreTrick(e, nameTrick(e, NATURAL)).points + SCORING.newTrickBonus;
    const call = s.handle(e);
    expect(call?.points).toBe(own + 500);
    expect(s.score).toBe(own + 500);
    expect(call?.detail).toContain('perfect +500');
    expect(call?.text).toContain(`+${own.toLocaleString('en-US')} ·`);
  });

  it('pays no bonus, and sets no perfectBonus, on a clean or sketchy landing; the chain then starts again', () => {
    const s = new TrickScorer();
    s.rider = () => NATURAL;
    s.handle(land({ spinDeg: 180, spinSignedDeg: 180, offsetDeg: 2 }));
    const clean = s.handle(land({ spinDeg: 360, spinSignedDeg: 360, offsetDeg: 14 }));
    const sketchy = s.handle(land({ spinDeg: 540, spinSignedDeg: 540, clean: false }));
    expect(clean?.grade).toBe('clean');
    expect(clean).not.toHaveProperty('perfectBonus');
    expect(clean?.detail).not.toContain('perfect');
    expect(sketchy?.grade).toBe('sketchy');
    expect(sketchy).not.toHaveProperty('perfectBonus');
    expect(s.handle(land({ spinDeg: 720, spinSignedDeg: 720, offsetDeg: 2 }))?.perfectBonus).toBe(500);
  });

  it('writes the grade, the perfect chain and NEW onto the land event for the HUD', () => {
    const s = new TrickScorer();
    s.rider = () => NATURAL;
    const e = land({ spinDeg: 360, spinSignedDeg: 360, offsetDeg: 2 });
    const call = s.handle(e);
    expect(e.grade).toBe('perfect');
    expect(e.perfectChain).toBe(1);
    expect(e.isNew).toBe(true);
    expect(call).toMatchObject({ grade: 'perfect', perfectChain: 1, isNew: true });
    // A hop with nothing in it is no trick: the event stays bare.
    const hop = land({ airTime: 0.2 });
    expect(s.handle(hop)).toBeNull();
    expect(hop.grade).toBeUndefined();
  });

  it('keeps a combo alive for 14 s, and any clean landing refreshes it', () => {
    expect(RULES.comboWindowS).toBe(14);
    const run = new RaceRun('free', null);
    run.trick(100);
    for (let t = 0; t < 10; t += 1) run.step(1, 0, 0, 0, 0);
    // A clean landing that scored nothing (a hop) still refreshes the window; a sketchy one does not.
    run.landed(0.4, 0, true);
    expect(run.comboLeft).toBe(RULES.comboWindowS);
    for (let t = 0; t < 10; t += 1) run.step(1, 0, 0, 0, 0);
    run.landed(0.4, 0, false);
    expect(run.comboLeft).toBeCloseTo(RULES.comboWindowS - 10, 9);
    expect(run.chain).toBe(1);
    for (let t = 0; t < 5; t += 1) run.step(1, 0, 0, 0, 0);
    expect(run.chain).toBe(0);
    // With no chain alive a clean landing starts nothing.
    run.landed(0.4, 0, true);
    expect(run.comboLeft).toBe(0);
  });
});
