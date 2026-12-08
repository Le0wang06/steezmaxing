import { describe, expect, it } from 'vitest';
import { compassDeg } from '../../src/geospatial/mountainTypes.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { findSummit } from '../../src/geospatial/startPoint.ts';
import { CLIFF_DEG, STRONG_START, assessFallLine, courseEnd, courseVertical, dropAfter, searchStart, startAt } from '../../src/geospatial/startSearch.ts';
import { layoutFor, lonLatToWorld, worldToLonLat } from '../../src/geospatial/terrainSpec.ts';

const SIZE = 321;
const SPACING = 13;

function build(f: (x: number, z: number) => number): Heightmap {
  const h = new Float32Array(SIZE * SIZE);
  const c = (SIZE - 1) / 2;
  for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) h[j * SIZE + i] = f((i - c) * SPACING, (j - c) * SPACING);
  return new Heightmap(SIZE, SPACING, h);
}

const tan = (deg: number): number => Math.tan((deg * Math.PI) / 180);

/** A peak at the origin: gentle 24 degree slopes to the east, a 70 degree wall to the west. */
function lopsided(): Heightmap {
  return build((x, z) => {
    const east = Math.max(0, x);
    const west = Math.max(0, -x);
    return 3200 - east * tan(24) - west * tan(70) - Math.abs(z) * 0.1 * tan(20);
  });
}

describe('a strong start', () => {
  /** A shelf: a 12 degree plateau for the first 600 m east of the summit, then 28 degrees. */
  function shelf(): Heightmap {
    return build((x) => {
      const east = Math.max(0, x);
      return 3200 - Math.min(east, 600) * tan(12) - Math.max(0, east - 600) * tan(28);
    });
  }

  it('measures the drop after a length of line', () => {
    const hm = shelf();
    const line = startAt(hm, 100, 0).fallLine;
    expect(dropAfter(line, 120)).toBeCloseTo(120 * tan(12), 0);
    expect(dropAfter(line, 120)).toBeLessThan(STRONG_START.dropAt120M);
    expect(dropAfter(line, 250)).toBeLessThan(STRONG_START.dropAt250M);
  });

  it('keeps a start off a shelf that rolls over later when the slope below is as good, and falls back to the shelf when it must', () => {
    const hm = shelf();
    const summit = findSummit(hm, 0, 0, 300);
    const strong = searchStart(hm, summit, { radiusM: 1800 });
    expect(strong).not.toBeNull();
    if (strong) {
      expect(dropAfter(strong.spot.fallLine, 120)).toBeGreaterThanOrEqual(STRONG_START.dropAt120M);
      expect(dropAfter(strong.spot.fallLine, 250)).toBeGreaterThanOrEqual(STRONG_START.dropAt250M);
      expect(strong.quality.openingSlopeDeg).toBeGreaterThanOrEqual(STRONG_START.openingDeg);
      // It starts on the steep part, past the shelf, not on the plateau.
      expect(strong.spot.x).toBeGreaterThan(450);
    }
    const lenient = searchStart(hm, summit, { radiusM: 1800, strong: false });
    expect(lenient).not.toBeNull();
    expect(lenient && strong ? lenient.score >= strong.score : true).toBe(true);
  });

  it('is not offered on a mountain that is gentle all the way down', () => {
    const hm = build((x) => 3200 - Math.max(0, x) * tan(13));
    const summit = findSummit(hm, 0, 0, 300);
    expect(searchStart(hm, summit, { radiusM: 1800 })).toBeNull();
  });
});

describe('searchStart', () => {
  it('starts on the rideable side of a lopsided summit and finds the long run', () => {
    const hm = lopsided();
    const summit = findSummit(hm, 0, 0, 300);
    const pick = searchStart(hm, summit, { radiusM: 1500 });
    expect(pick).not.toBeNull();
    if (!pick) return;
    // East of the summit, facing east (downhill), not off the cliff to the west.
    expect(pick.spot.x).toBeGreaterThan(0);
    expect(Math.cos(pick.spot.heading)).toBeGreaterThan(0.9);
    expect(pick.verticalM).toBeGreaterThan(800);
    expect(pick.quality.cliffM).toBe(0);
    expect(pick.spot.slopeDeg).toBeGreaterThan(10);
    expect(pick.spot.slopeDeg).toBeLessThan(38);
    expect(pick.gates).toBeGreaterThanOrEqual(3);
  });

  it('gives up on a flat plateau', () => {
    const hm = build(() => 2400);
    expect(searchStart(hm, { x: 0, z: 0, height: 2400 })).toBeNull();
  });

  it('refuses a mountain that falls into the sea', () => {
    // The whole slope ends at sea level within 300 m of the start.
    const hm = build((x) => Math.max(-50, 300 - Math.max(0, x) * tan(25)));
    const pick = searchStart(hm, { x: 0, z: 0, height: 300 }, { radiusM: 1200 });
    if (pick) expect(pick.verticalM).toBeLessThan(800);
  });

  it('is deterministic', () => {
    const hm = lopsided();
    const summit = findSummit(hm, 0, 0, 300);
    const a = searchStart(hm, summit, { radiusM: 1500 });
    const b = searchStart(hm, summit, { radiusM: 1500 });
    expect(b?.spot.x).toBe(a?.spot.x);
    expect(b?.spot.z).toBe(a?.spot.z);
    expect(b?.score).toBe(a?.score);
  });
});

describe('startAt and the fall line', () => {
  it('faces down the line it traces, with the heading from the first stretch of it', () => {
    const hm = lopsided();
    const spot = startAt(hm, 300, 40);
    const p = spot.fallLine.points[5];
    expect(p).toBeDefined();
    if (!p) return;
    expect(spot.heading).toBeCloseTo(Math.atan2(p.z - spot.z, p.x - spot.x), 6);
    expect(spot.y).toBeCloseTo(hm.heightAt(300, 40), 6);
    expect(spot.fallLine.drop).toBeGreaterThan(500);
  });

  it('measures the vertical of the race course and where it ends', () => {
    const hm = lopsided();
    const spot = startAt(hm, 100, 0);
    const end = courseEnd(spot.fallLine);
    expect(spot.y - end.y).toBeLessThanOrEqual(2000 + 15);
    expect(courseVertical(spot.fallLine)).toBeCloseTo(Math.min(2000, spot.y - end.y), 6);
  });

  it('counts the metres of a line that are cliffs', () => {
    const hm = lopsided();
    // Starting on the wall side: the traced line is almost all cliff.
    const wall = startAt(hm, -200, 0);
    expect(assessFallLine(hm, wall.fallLine).maxSlopeDeg).toBeGreaterThan(CLIFF_DEG);
    const gentle = startAt(hm, 200, 0);
    expect(assessFallLine(hm, gentle.fallLine).cliffM).toBe(0);
  });
});

describe('frames and headings', () => {
  it('maps a lon/lat to world metres and back', () => {
    const layout = layoutFor(7.7475, 45.9411);
    const there = lonLatToWorld(layout, 7.76, 45.95);
    const back = worldToLonLat(layout, there.x, there.z);
    expect(back.lon).toBeCloseTo(7.76, 9);
    expect(back.lat).toBeCloseTo(45.95, 9);
    // 0.0125 degrees east at 46 N is about 970 m.
    expect(there.x).toBeGreaterThan(900);
    expect(there.x).toBeLessThan(1050);
    // North is -z.
    expect(there.z).toBeLessThan(0);
  });

  it('puts the requested point where the layout says its spot is', () => {
    const layout = layoutFor(-121.6959, 45.3735);
    const at = lonLatToWorld(layout, -121.6959, 45.3735);
    expect(at.x).toBeCloseTo(layout.spotX, 6);
    expect(at.z).toBeCloseTo(layout.spotZ, 6);
  });

  it('turns a physics heading into a compass bearing', () => {
    expect(compassDeg(0)).toBeCloseTo(90, 9); // +x is east
    expect(compassDeg(Math.PI / 2)).toBeCloseTo(180, 9); // +z is south
    expect(compassDeg(Math.PI)).toBeCloseTo(270, 9);
    expect(compassDeg(-Math.PI / 2)).toBeCloseTo(0, 9);
  });
});
