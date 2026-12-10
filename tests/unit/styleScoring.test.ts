import { describe, expect, it } from 'vitest';
import type { GrabName } from '../../src/physics/physics.ts';
import { nameTrick, popupLine, SCORING, scoreTrick, shortName, styleFactor, TrickScorer, varietyFactor, type LandEvent } from '../../src/gameplay/tricks.ts';

// Style scoring (docs/GAMEPLAY.md, "Style scoring"): each trick's points come apart into rotation, grab, air, landing,
// style and variety; repeats earn steadily less, new tricks and switch earn more, Manual pays x1.2.

function land(over: Partial<LandEvent> = {}): LandEvent {
  return {
    type: 'land',
    clean: true,
    spinDeg: 720,
    spinSignedDeg: -720,
    airTime: 1.4,
    switched: false,
    offsetDeg: 2,
    grab: 'indy',
    grabTime: 0.5,
    impact: 3,
    hard: false,
    flipDeg: 0,
    rollDeg: 0,
    inversions: 0,
    takeoffStance: 1,
    assist: 'assisted',
    smooth: 0.95,
    timing: 1,
    ...over,
  };
}

const CTX = { discipline: 'snowboard', takeoffStance: 1 } as const;

function scorer(): TrickScorer {
  const s = new TrickScorer();
  s.rider = () => CTX;
  return s;
}

describe('style scoring: the breakdown', () => {
  it('points are (rotation + grab + air) times every factor', () => {
    const e = land();
    const s = scoreTrick(e, nameTrick(e, CTX));
    expect(s.rotation).toBe(700);
    expect(s.grab).toBeGreaterThan(100);
    expect(s.air).toBe(84);
    expect(s.base).toBe(s.rotation + s.grab + s.air);
    expect(s.multiplier).toBeCloseTo(s.difficulty * s.landing * s.style * s.variety * s.mode, 12);
    expect(s.points).toBe(Math.round(s.base * s.multiplier));
  });

  it('the popup is one compact line: grade, short name, points and the whole multiplier', () => {
    const call = scorer().handle(land());
    expect(call?.trick).toBe('Backside 720 Indy');
    // A fresh run: the trick's first landing is tagged NEW and pays the new-trick bonus in its points.
    expect(call?.text).toMatch(/^PERFECT · BS 720 INDY \+[\d,]+ · STYLE ×\d\.\d · NEW$/);
    expect(call?.detail).toContain('spin 700');
    expect(call?.detail).toContain('landing ×1.8');
    expect(call?.detail).toContain(`new +${SCORING.newTrickBonus}`);
    expect(shortName('Cab Double Cork 1080 Melon')).toBe('CAB DOUBLE CORK 1080 MELON');
    expect(shortName('Switch Backside 360 Indy')).toBe('SW BS 360 INDY');
    const e = land();
    const s = scoreTrick(e, nameTrick(e, CTX));
    expect(popupLine('perfect', 'Backside 720 Indy', s)).toBe(`PERFECT · BS 720 INDY +${s.points.toLocaleString('en-US')} · STYLE ×${(Math.round(s.multiplier * 10) / 10).toFixed(1)}`);
    expect(popupLine('perfect', 'Backside 720 Indy', s, true)).toBe(
      `PERFECT · BS 720 INDY +${(s.points + SCORING.newTrickBonus).toLocaleString('en-US')} · STYLE ×${(Math.round(s.multiplier * 10) / 10).toFixed(1)} · NEW`,
    );
  });

  it('style: a smooth rotation, a pop on the lip and a grab held through the air each pay', () => {
    const smooth = styleFactor(land({ smooth: 1 }));
    expect(styleFactor(land({ smooth: 0.4 }))).toBeLessThan(smooth);
    expect(styleFactor(land({ timing: 0.5 }))).toBeLessThan(styleFactor(land({ timing: 1 })));
    expect(styleFactor(land({ grabTime: 0.9 }))).toBeCloseTo(styleFactor(land({ grabTime: 0.3 })) + SCORING.styleTweak, 12);
    // In range, and 1 for an event with no style (the raw model, older tapes): old scores stay as they were.
    for (const sm of [0, 0.5, 1]) for (const ti of [0, 1]) {
      const f = styleFactor(land({ smooth: sm, timing: ti, grabTime: 1.4 }));
      expect(f).toBeGreaterThanOrEqual(SCORING.styleBase);
      expect(f).toBeLessThanOrEqual(SCORING.styleBase + SCORING.styleSmooth + SCORING.styleTiming + SCORING.styleTweak + 1e-12);
    }
    const raw: LandEvent = { type: 'land', clean: true, spinDeg: 360, airTime: 1, switched: false, offsetDeg: 2, grab: null, grabTime: 0, impact: 2 };
    expect(styleFactor(raw)).toBe(1);
  });

  it('a longer grab is worth more (the tweak)', () => {
    const short = scoreTrick(land({ grabTime: 0.25 }), nameTrick(land(), CTX));
    const long = scoreTrick(land({ grabTime: 1.0 }), nameTrick(land(), CTX));
    expect(long.grab).toBeGreaterThan(short.grab);
    expect(long.points).toBeGreaterThan(short.points);
  });

  it('manual landings pay x1.2; auto and assisted the same', () => {
    const e = land();
    const t = nameTrick(e, CTX);
    const assisted = scoreTrick(e, t);
    expect(scoreTrick(land({ assist: 'auto' }), t).points).toBe(assisted.points);
    const manual = scoreTrick(land({ assist: 'manual' }), t);
    expect(manual.mode).toBe(SCORING.manualFactor);
    expect(manual.points).toBe(Math.round(assisted.base * assisted.multiplier * SCORING.manualFactor));
  });

  it('switch riding earns its bonus', () => {
    const s = scorer();
    s.rider = () => ({ discipline: 'snowboard', takeoffStance: -1 });
    const sw = s.handle(land({ takeoffStance: -1 }));
    const nat = scorer().handle(land());
    expect(sw?.trick).toBe('Switch Backside 720 Indy');
    expect(sw?.points ?? 0).toBeGreaterThan(nat?.points ?? 0);
  });
});

describe('style scoring: variety and spam', () => {
  it('the same trick again earns steadily less, down to the floor, whatever the grab', () => {
    const s = scorer();
    const grabs: GrabName[] = ['indy', 'melon', 'method'];
    const points: number[] = [];
    for (let k = 0; k < 12; k++) points.push(s.handle(land({ grab: grabs[k % 3] ?? 'indy' }))?.points ?? 0);
    // Strictly less each time until the floor (each grab name's first landing carries the new-trick bonus, never back
    // up to the first).
    const first = points[0] ?? 0;
    for (let k = 1; k < points.length; k++) expect(points[k]).toBeLessThan(first);
    // 0.7 per repeat reaches the floor (0.15) at the sixth repeat.
    for (let k = 3; k <= 6; k++) expect(points[k]).toBeLessThan(points[k - 1] ?? 0);
    // These landings are perfect: the first paid the new-trick bonus and the x1 chain bonus on top of the trick, and the
    // twelfth, at the floor, a chain-5 bonus scaled by the same variety factor as the trick.
    const own = first - SCORING.newTrickBonus - SCORING.perfectBonus;
    const floorBonus = Math.round(SCORING.perfectBonus * SCORING.perfectChainMax * SCORING.varietyFloor);
    expect(points[11]).toBeLessThanOrEqual(Math.ceil(own * SCORING.varietyFloor) + floorBonus);
  });

  it('spamming one trick (or two in turn) scores far less than a varied line of the same tricks', () => {
    const spinTrick = (deg: number, side = -1) => land({ spinDeg: deg, spinSignedDeg: side * deg });
    const spam = scorer();
    let spamTotal = 0;
    for (let k = 0; k < 16; k++) spamTotal += spam.handle(spinTrick(720))?.points ?? 0;
    const pair = scorer();
    let pairTotal = 0;
    for (let k = 0; k < 16; k++) pairTotal += pair.handle(spinTrick(k % 2 ? 720 : 540))?.points ?? 0;
    const varied = scorer();
    let variedTotal = 0;
    const line = [180, 360, 540, 720, 900].flatMap((d) => [spinTrick(d, -1), spinTrick(d, 1)]);
    for (let k = 0; k < 16; k++) variedTotal += varied.handle(line[k % line.length] as LandEvent)?.points ?? 0;
    // The varied line has smaller spins on average, and still wins.
    expect(spamTotal).toBeLessThan(0.45 * variedTotal);
    expect(pairTotal).toBeLessThan(0.6 * variedTotal);
    // Sixteen 720s in a row earn less than six landed fresh.
    const fresh = scorer().handle(spinTrick(720))?.points ?? 0;
    expect(spamTotal).toBeLessThan(6 * fresh);
  });

  it('a trick out of the window counts as fresh again', () => {
    expect(varietyFactor('BS 720', [])).toBe(1);
    expect(varietyFactor('a', ['b'])).toBe(1);
    expect(varietyFactor('a', ['a', 'b'])).toBeCloseTo(SCORING.repeatFactor, 12);
    const old = ['a', ...Array.from({ length: SCORING.varietyWindow }, (_, k) => `x${k}`)];
    expect(varietyFactor('a', old)).toBe(1);
    expect(varietyFactor('a', Array.from({ length: 20 }, () => 'a'))).toBe(SCORING.varietyFloor);
  });

  it('a new run forgets the history', () => {
    const s = scorer();
    const first = s.handle(land())?.points;
    for (let k = 0; k < 5; k++) s.handle(land());
    s.reset();
    expect(s.handle(land())?.points).toBe(first);
  });
});
