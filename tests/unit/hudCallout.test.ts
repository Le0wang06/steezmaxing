// What the HUD takes from the scorer's callout (src/ui/hud.ts): the perfect-landing pill's chain and bonus, and NEW.
// The scorer pays the bonus and the HUD only shows it, so the two are tested together: a Callout from the real
// TrickScorer goes straight into the HUD's rules.

import { describe, expect, it } from 'vitest';
import { SCORING, TrickScorer, type Callout } from '../../src/gameplay/tricks.ts';
import { isNewCallout, parsePopup, perfectPillOf } from '../../src/ui/hud.ts';
import { land } from './trickCases.ts';

const NATURAL = { discipline: 'snowboard', takeoffStance: 1 } as const;
const perfect = (deg: number) => land({ spinDeg: deg, spinSignedDeg: deg, offsetDeg: 2 });

function scorer(): TrickScorer {
  const s = new TrickScorer();
  s.rider = () => NATURAL;
  return s;
}

describe('the perfect-landing pill', () => {
  it("shows the scorer's chain and the bonus it paid, PERFECT LANDING x2 +1,000", () => {
    const s = scorer();
    s.handle(perfect(180));
    const second = s.handle(perfect(360)) as Callout;
    expect(perfectPillOf(second, 0)).toEqual({ chain: 2, bonus: 2 * SCORING.perfectBonus });
  });

  it('counts the chain itself and shows no bonus when the callout carries neither', () => {
    const bare = {};
    expect(perfectPillOf(bare, 0)).toEqual({ chain: 1, bonus: null });
    expect(perfectPillOf(bare, 2)).toEqual({ chain: 3, bonus: null });
  });

  it('shows the bonus only when the callout has one', () => {
    expect(perfectPillOf({ perfectChain: 3 }, 0)).toEqual({ chain: 3, bonus: null });
    expect(perfectPillOf({ perfectChain: 3, perfectBonus: 0 }, 0)).toEqual({ chain: 3, bonus: null });
    expect(perfectPillOf({ perfectChain: 3, perfectBonus: 1500 }, 0)).toEqual({ chain: 3, bonus: 1500 });
  });
});

describe('NEW on a landing callout', () => {
  it("prefers the scorer's isNew over the HUD's own list of landed names", () => {
    const seen = new Set(['Backside 360']);
    expect(isNewCallout({ trick: 'Backside 360', grade: 'perfect', isNew: true }, seen)).toBe(true);
    expect(isNewCallout({ trick: 'Frontside 540', grade: 'clean', isNew: false }, seen)).toBe(false);
  });

  it('falls back to a name not landed yet when the callout gives no isNew, and is never NEW on a non-landing', () => {
    const seen = new Set(['Backside 360']);
    expect(isNewCallout({ trick: 'Backside 360', grade: 'clean' }, seen)).toBe(false);
    expect(isNewCallout({ trick: 'Frontside 540', grade: 'clean' }, seen)).toBe(true);
    expect(isNewCallout({ trick: 'Wall ride' }, seen)).toBe(false);
    expect(isNewCallout({ grade: 'sketchy' }, seen)).toBe(false);
  });
});

it('keeps the first landing in parts without repeating the new trick badge', () => {
  const call = scorer().handle(perfect(360));
  expect(call?.isNew).toBe(true);
  const parts = parsePopup(call?.text ?? '');
  expect(parts?.grade).toBe('PERFECT');
  expect(parts?.style).toMatch(/^×[\d.]+$/);
});
