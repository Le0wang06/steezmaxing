import { describe, expect, it } from 'vitest';
import { initialDiscipline, onDisciplineChange, parseDiscipline, playable } from '../../src/core/discipline.ts';
import { createRider } from '../../src/physics/physics.ts';
import { trailStamps, TRACKS } from '../../src/effects/trailStamps.ts';
import type { TrailStamp } from '../../src/effects/snowTrailsApi.ts';

function moving(heading: number, speed: number) {
  const s = createRider(10, 0, 20, heading);
  s.vel.x = Math.cos(heading) * speed;
  s.vel.z = Math.sin(heading) * speed;
  return s;
}

describe('track stamps', () => {
  it('stamps nothing in the air or standing still', () => {
    const out: TrailStamp[] = [];
    const s = moving(0, 10);
    s.mode = 'air';
    expect(trailStamps(s, 'snowboard', out)).toBe(0);
    const still = moving(0, 0);
    expect(trailStamps(still, 'snowboard', out)).toBe(0);
    expect(out).toHaveLength(0);
  });

  it('a flat board leaves a wide shallow track; a hard edge a narrow one on the edge side', () => {
    const out: TrailStamp[] = [];
    const flat = moving(0.3, 10);
    trailStamps(flat, 'snowboard', out);
    expect(out).toHaveLength(1);
    const f = out[0] as TrailStamp;
    expect(f.width).toBeCloseTo(TRACKS.boardFlatWidth, 6);
    expect(Math.hypot(f.dirX, f.dirZ)).toBeCloseTo(1, 9);
    expect(f.x).toBeCloseTo(10, 6);

    const toe = moving(0, 12);
    toe.edge = 1;
    toe.carveG = 2;
    trailStamps(toe, 'snowboard', out);
    const t = out[0] as TrailStamp;
    expect(t.width).toBeCloseTo(TRACKS.boardEdgeWidth, 6);
    // Heading +x: the toe edge is +z.
    expect(t.z - 20).toBeCloseTo(TRACKS.boardWaistHalf, 6);
    expect(t.depth).toBeGreaterThan(f.depth);
    expect(t.depth).toBeLessThanOrEqual(TRACKS.maxBoardDepth);

    const heel = moving(0, 12);
    heel.edge = -1;
    trailStamps(heel, 'snowboard', out);
    expect((out[0] as TrailStamp).z - 20).toBeCloseTo(-TRACKS.boardWaistHalf, 6);
  });

  it('a carve cuts a 5 cm groove and a full skid smears 30 cm, board and skis', () => {
    expect(TRACKS.boardEdgeWidth).toBe(0.05);
    expect(TRACKS.skiEdgeWidth).toBe(0.05);
    expect(TRACKS.skidWidth).toBe(0.3);
    const out: TrailStamp[] = [];
    for (const discipline of ['snowboard', 'ski'] as const) {
      const s = moving(0, 12);
      s.edge = 1;
      trailStamps(s, discipline, out);
      for (const st of out) expect(st.width, `${discipline} carve`).toBeCloseTo(0.05, 9);
      s.skid = 1;
      trailStamps(s, discipline, out);
      for (const st of out) expect(st.width, `${discipline} skid`).toBeCloseTo(0.3, 9);
      // Part way: between the two, widening with the skid.
      s.skid = 0.5;
      trailStamps(s, discipline, out);
      for (const st of out) expect(st.width, `${discipline} half skid`).toBeCloseTo(0.175, 9);
    }
  });

  it('a skid on a half-set edge still widens to the full smear', () => {
    const out: TrailStamp[] = [];
    const s = moving(0, 12);
    s.edge = 0.6;
    trailStamps(s, 'snowboard', out);
    const clean = (out[0] as TrailStamp).width;
    s.skid = 0.8;
    trailStamps(s, 'snowboard', out);
    const smeared = (out[0] as TrailStamp).width;
    expect(smeared).toBeGreaterThan(clean + 0.1);
    expect(smeared).toBeLessThanOrEqual(TRACKS.skidWidth);
  });

  it('skis leave two parallel tracks about 0.22 m apart', () => {
    const out: TrailStamp[] = [];
    const s = moving(Math.PI / 2, 10);
    expect(trailStamps(s, 'ski', out)).toBe(2);
    const [a, b] = out as [TrailStamp, TrailStamp];
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeCloseTo(2 * TRACKS.skiHalfSpacing, 6);
    expect(a.width).toBeCloseTo(TRACKS.skiWidth, 6);
    for (const st of out) expect(st.depth).toBeLessThanOrEqual(0.15);
  });
});

describe('discipline', () => {
  it('reads ?discipline=, listens for steez:discipline, and plays both disciplines', () => {
    expect(initialDiscipline('?discipline=ski')).toBe('ski');
    expect(initialDiscipline('?discipline=sled')).toBe('snowboard');
    expect(initialDiscipline('')).toBe('snowboard');
    expect(parseDiscipline('ski')).toBe('ski');
    expect(parseDiscipline(3)).toBeNull();
    expect(playable('ski')).toBe('ski');
    expect(playable('snowboard')).toBe('snowboard');
    const target = new EventTarget();
    const seen: string[] = [];
    const stop = onDisciplineChange((d) => seen.push(d), target);
    target.dispatchEvent(new CustomEvent('steez:discipline', { detail: 'ski' }));
    target.dispatchEvent(new CustomEvent('steez:discipline', { detail: 'bogus' }));
    stop();
    target.dispatchEvent(new CustomEvent('steez:discipline', { detail: 'snowboard' }));
    expect(seen).toEqual(['ski']);
  });
});
