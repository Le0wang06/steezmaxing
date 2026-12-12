import { describe, expect, it } from 'vitest';
import { GHOST_KEY_PREFIX, InputTape, loadTape, PHYSICS_VERSION, saveTape, unpack } from '../../src/gameplay/ghost.ts';
import { RaceRun } from '../../src/gameplay/run.ts';
import { inversionPoints, nameTrick, SCORING, scoreTrick, spinPoints, TrickScorer } from '../../src/gameplay/tricks.ts';
import type { RiderInput } from '../../src/physics/physics.ts';
import { land, TRICK_CASES } from './trickCases.ts';

class MemoryStorage {
  private readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

describe('trick names and points', () => {
  it('rewards carrying speed out of a clean landing without boosting a skid', () => {
    const event = land({ spinDeg: 360 });
    const trick = nameTrick(event, { discipline: 'snowboard', takeoffStance: 1 });
    const points = (retained: number, clean = true) => scoreTrick({ ...event, retained, clean }, trick).points;
    expect(points(1)).toBeGreaterThan(points(0.97));
    expect(points(0.97)).toBeGreaterThan(points(0.9));
    expect(points(1, false)).toBe(points(0.9, false));
  });

  it.each(TRICK_CASES.map((c) => [c.discipline, c.stance < 0 ? 'switch' : 'natural', c.name, c] as const))(
    '%s, %s take-off: %s',
    (_discipline, _stance, _name, c) => {
      const scorer = new TrickScorer();
      scorer.rider = () => ({ discipline: c.discipline, takeoffStance: c.stance });
      const call = scorer.handle(c.event);
      // A fresh scorer: every trick but a Straight Air is new this run, and pays the new-trick bonus on top.
      const paid = c.points + (c.name === 'Straight Air' ? 0 : SCORING.newTrickBonus);
      expect(call?.trick).toBe(c.name);
      expect(call?.points).toBe(paid);
      expect(call?.isNew).toBe(c.name !== 'Straight Air');
      expect(call?.tone).toBe(c.event.clean ? 'good' : 'info');
      expect(scorer.score).toBe(paid);
    },
  );

  it('covers every family on a board and on skis', () => {
    const families = (d: 'snowboard' | 'ski') =>
      new Set(TRICK_CASES.filter((c) => c.discipline === d).map((c) => nameTrick(c.event, { discipline: d, takeoffStance: c.stance }).family));
    expect([...families('snowboard')].sort()).toEqual(['air', 'cork', 'flip', 'misty', 'rodeo', 'roll', 'spin']);
    expect([...families('ski')].sort()).toEqual(['air', 'cork', 'flip', 'misty', 'rodeo', 'roll', 'spin']);
  });

  it('reads missing trick fields as 0, so older events still name and score', () => {
    const old = land({ spinDeg: 540, grab: 'melon', grabTime: 0.6 });
    const t = nameTrick(old, { discipline: 'snowboard', takeoffStance: 1 });
    expect(t).toMatchObject({ name: '540 Melon', family: 'spin', inversions: 0 });
    // Not-a-number fields count as missing too.
    const odd = land({ spinDeg: 360, flipDeg: Number.NaN, rollDeg: Number.POSITIVE_INFINITY, inversions: Number.NaN, spinSignedDeg: Number.NaN });
    expect(nameTrick(odd, { discipline: 'snowboard', takeoffStance: 1 }).name).toBe('360');
    // A flip reported without its inversion count still counts as one.
    expect(nameTrick(land({ flipDeg: -360 }), { discipline: 'snowboard', takeoffStance: 1 })).toMatchObject({ name: 'Backflip', inversions: 1 });
  });

  it('pays flips clearly more than flat spins, and doubles far more', () => {
    const pts = (shape: Parameters<typeof land>[0]) => {
      const e = land(shape);
      return scoreTrick(e, nameTrick(e, { discipline: 'snowboard', takeoffStance: 1 })).points;
    };
    const backflip = pts({ flipDeg: -360, inversions: 1 });
    expect(backflip).toBeGreaterThan(pts({ spinDeg: 720, spinSignedDeg: 720 }));
    expect(pts({ flipDeg: -720, inversions: 2 })).toBeGreaterThan(2.5 * backflip);
    expect(pts({ flipDeg: -720, inversions: 2 })).toBeGreaterThan(pts({ spinDeg: 1440, spinSignedDeg: 1440 }));
    const cork = pts({ spinDeg: 1080, spinSignedDeg: -1080, flipDeg: -720, inversions: 2, offAxis: true });
    expect(cork).toBeGreaterThan(3 * pts({ spinDeg: 1080, spinSignedDeg: -1080 }));
    expect(inversionPoints(1)).toBeGreaterThan(spinPoints(720));
    // Clean beats clean-but-hard beats sketchy beats sketchy-and-hard.
    const shapes = [{}, { hard: true }, { clean: false }, { clean: false, hard: true }].map((s) => pts({ flipDeg: -360, inversions: 1, ...s }));
    expect([...shapes].sort((a, b) => b - a)).toEqual(shapes);
  });

  it('works out the discipline from the grab when nothing says who is riding', () => {
    const scorer = new TrickScorer();
    expect(scorer.handle(land({ spinDeg: 360, grab: 'mute', grabTime: 0.6, flipDeg: 0 }))?.trick).toBe('360 Mute');
    expect(scorer.handle(land({ spinDeg: 0, rollDeg: -360, inversions: 1 }))?.trick).toBe('Wildcat');
    scorer.rider = () => ({ discipline: 'ski', takeoffStance: 1 });
    expect(scorer.handle(land({ spinDeg: 0, rollDeg: -360, inversions: 1 }))?.trick).toBe('Lincoln Loop');
    scorer.rider = () => null;
    expect(scorer.handle(land({ spinDeg: 0, rollDeg: 360, inversions: 1 }))?.trick).toBe('Tamedog');
  });

  it('calls out a short flip as under-rotated, in the bad tone, and a plain wipeout as before', () => {
    const scorer = new TrickScorer();
    expect(scorer.handle({ type: 'crash', reason: 'misaligned', airTime: 1.4, spinDeg: 0, flipDeg: -360 })).toEqual({
      text: 'Under-rotated',
      detail: 'the backflip came round short',
      points: 0,
      tone: 'bad',
    });
    expect(scorer.handle({ type: 'crash', reason: 'impact', airTime: 2, spinDeg: 360, flipDeg: 720 })?.detail).toBe('the double front flip came round short');
    expect(scorer.handle({ type: 'crash', reason: 'misaligned', airTime: 1, spinDeg: 180, flipDeg: -180 })?.text).toBe('Under-rotated');
    expect(scorer.handle({ type: 'crash', reason: 'misaligned', airTime: 1, spinDeg: 270 })).toMatchObject({ text: 'Wipeout', tone: 'bad' });
    expect(scorer.handle({ type: 'crash', reason: 'tree', airTime: 0, spinDeg: 0, flipDeg: -360 })).toMatchObject({ text: 'Wipeout', detail: 'met a tree' });
    expect(scorer.score).toBe(0);
  });

  it('takes the take-off stance from the land event over the live rider, and calls any under-rotated crash', () => {
    const switchRider = new TrickScorer();
    switchRider.rider = () => ({ discipline: 'snowboard', takeoffStance: -1 });
    const expected = switchRider.handle(land({ spinDeg: 360, spinSignedDeg: 360 }))?.trick;
    const scorer = new TrickScorer();
    scorer.rider = () => ({ discipline: 'snowboard', takeoffStance: 1 });
    expect(scorer.handle(land({ spinDeg: 360, spinSignedDeg: 360, takeoffStance: -1 }))?.trick).toBe(expected);
    expect(scorer.handle(land({ spinDeg: 360, spinSignedDeg: 360, takeoffStance: 1 }))?.trick).not.toBe(expected);
    // The physics names the reason even when the flip had only started.
    expect(scorer.handle({ type: 'crash', reason: 'under-rotated', airTime: 0.8, spinDeg: 0, flipDeg: -90 })).toMatchObject({
      text: 'Under-rotated',
      detail: 'the backflip came round short',
    });
    expect(scorer.handle({ type: 'crash', reason: 'under-rotated', airTime: 0.8, spinDeg: 0, flipDeg: 100 })?.detail).toBe('the front flip came round short');
  });

  it('skips a hop with nothing in it, and still calls a short flip', () => {
    const scorer = new TrickScorer();
    expect(scorer.handle(land({ airTime: 0.2 }))).toBeNull();
    expect(scorer.handle(land({ airTime: 0.3, flipDeg: -360, inversions: 1 }))?.trick).toBe('Backflip');
  });

  it('keeps the full name as the run\'s best trick, through the combo', () => {
    const run = new RaceRun('free', null);
    const scorer = new TrickScorer();
    scorer.rider = () => ({ discipline: 'snowboard', takeoffStance: -1 });
    for (const e of [land({ spinDeg: 360, spinSignedDeg: 360 }), land({ spinDeg: 1080, spinSignedDeg: 1080, flipDeg: -720, inversions: 2, offAxis: true, grab: 'melon', grabTime: 0.6 })]) {
      const c = scorer.handle(e);
      if (c) run.trick(c.points, c.trick ?? c.text);
    }
    // The second trick is new this run (+SCORING.newTrickBonus), then the combo's x1.5.
    expect(run.result().bestTrick).toEqual({ name: 'Cab Double Cork 1080 Melon', points: Math.round((9162 + SCORING.newTrickBonus) * 1.5) });
  });
});

describe('ghost tapes with pitch', () => {
  it('packs pitch run-length encoded and expands it back exactly', () => {
    const tape = new InputTape();
    const plain: RiderInput = { steer: 0.25, tuck: false, brake: false, jump: true };
    const back: RiderInput = { steer: -1, tuck: false, brake: false, jump: false, grab: true, pitch: -1 };
    const front: RiderInput = { steer: 1, tuck: false, brake: false, jump: false, pitch: 0.37 };
    for (let k = 0; k < 120; k++) tape.record(plain);
    for (let k = 0; k < 90; k++) tape.record(back);
    for (let k = 0; k < 30; k++) tape.record(front);
    tape.record({ ...front, pitch: 0.371 }); // the same to the hundredth: joins the run
    const stored = tape.toStored();
    expect(stored.physics).toBe(PHYSICS_VERSION);
    expect(stored.steps).toBe(241);
    expect(stored.runs).toHaveLength(6);
    expect(stored.runs[5]).toBe(31);
    const out = InputTape.expand(stored);
    expect(out).toHaveLength(241);
    expect(out[0]).toEqual({ ...plain, grab: false, pitch: 0 });
    expect(out[120]).toEqual({ ...back, grab: true });
    expect(out[240]?.pitch).toBeCloseTo(0.37, 6);
    // Every value -1..1 in hundredths survives the trip.
    for (let p = -100; p <= 100; p++) expect(unpack((stored.runs[0] ?? 0) & ~(255 << 12) | ((p + 100) << 12)).pitch).toBeCloseTo(p / 100, 6);
  });

  it('saves and loads a pitch tape, and drops tapes from physics version 4', () => {
    expect(PHYSICS_VERSION).toBe(8);
    const storage = new MemoryStorage();
    const tape = new InputTape();
    tape.record({ steer: 0, tuck: false, brake: false, jump: false, pitch: -0.5 });
    saveTape(storage, 'whistler/snowboard', tape);
    const loaded = loadTape(storage, 'whistler/snowboard');
    expect(loaded && InputTape.expand(loaded)[0]?.pitch).toBe(-0.5);
    storage.setItem(`${GHOST_KEY_PREFIX}whistler/snowboard`, JSON.stringify({ physics: 4, steps: 1, runs: [100, 1] }));
    expect(loadTape(storage, 'whistler/snowboard')).toBeNull();
  });
});
