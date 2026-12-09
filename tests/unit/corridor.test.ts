import { describe, expect, it } from 'vitest';
import { FEATHER_BAND_M, FEATHER_WANDER_M, clearTrees, keepTree, type Corridor } from '../../src/environment/corridor.ts';
import { TREE_STRIDE } from '../../src/environment/forest.ts';
import { mulberry32 } from '../../src/core/rng.ts';

/** A winding course down a slope, like a race line through forest. */
function course(): Corridor {
  const points = [];
  for (let k = 0; k <= 60; k++) points.push({ x: 80 * Math.sin(k * 0.21), z: k * 25 });
  return { points, halfWidth: 22 };
}

function denseForest(count: number, seed: number): Float32Array {
  const rand = mulberry32(seed);
  const t = new Float32Array(count * TREE_STRIDE);
  for (let k = 0; k < count; k++) {
    t[k * TREE_STRIDE] = -250 + rand() * 500;
    t[k * TREE_STRIDE + 1] = 1000;
    t[k * TREE_STRIDE + 2] = -50 + rand() * 1600;
    t[k * TREE_STRIDE + 3] = 15;
    t[k * TREE_STRIDE + 4] = 5;
    t[k * TREE_STRIDE + 5] = rand() * 6;
  }
  return t;
}

/** Distance to the polyline, written independently of the code under test (segment by segment, closed form). */
function distance(c: Corridor, x: number, z: number): number {
  let best = Infinity;
  for (let k = 0; k + 1 < c.points.length; k++) {
    const a = c.points[k]!;
    const b = c.points[k + 1]!;
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const apx = x - a.x;
    const apz = z - a.z;
    const ab2 = abx * abx + abz * abz;
    // Beyond either end the nearest point is that end; otherwise the perpendicular foot.
    const dot = apx * abx + apz * abz;
    if (dot <= 0) best = Math.min(best, Math.hypot(apx, apz));
    else if (dot >= ab2) best = Math.min(best, Math.hypot(x - b.x, z - b.z));
    else best = Math.min(best, Math.abs(apx * abz - apz * abx) / Math.sqrt(ab2));
  }
  return best;
}

describe('clearing trees along a course', () => {
  const c = course();
  const trees = denseForest(30_000, 3);
  const cleared = clearTrees(trees, 30_000, [c]);

  it('leaves no tree inside the corridor', () => {
    let inside = 0;
    for (let k = 0; k < cleared.count; k++) {
      if (distance(c, cleared.trees[k * TREE_STRIDE]!, cleared.trees[k * TREE_STRIDE + 2]!) <= c.halfWidth) inside++;
    }
    expect(inside).toBe(0);
  });

  it('feathers the edge: thinned trees near it, untouched forest beyond it', () => {
    const before = { band: 0, far: 0 };
    const after = { band: 0, far: 0 };
    const count = (arr: Float32Array, n: number, into: { band: number; far: number }): void => {
      for (let k = 0; k < n; k++) {
        const d = distance(c, arr[k * TREE_STRIDE]!, arr[k * TREE_STRIDE + 2]!);
        if (d > c.halfWidth + FEATHER_WANDER_M && d < c.halfWidth + FEATHER_WANDER_M + FEATHER_BAND_M) into.band++;
        else if (d > c.halfWidth + FEATHER_WANDER_M + FEATHER_BAND_M + 1) into.far++;
      }
    };
    count(trees, 30_000, before);
    count(cleared.trees, cleared.count, after);
    // Some trees thinned, some kept, in the feathered band.
    expect(after.band).toBeGreaterThan(before.band * 0.3);
    expect(after.band).toBeLessThan(before.band * 0.9);
    expect(after.far).toBe(before.far);
  });

  it('cuts a wandering line, not a straight wall', () => {
    // Nearest remaining tree to the course, sampled along it, should vary.
    const nearest: number[] = [];
    for (let seg = 5; seg < 55; seg += 5) {
      const a = c.points[seg]!;
      let best = Infinity;
      for (let k = 0; k < cleared.count; k++) {
        const x = cleared.trees[k * TREE_STRIDE]!;
        const z = cleared.trees[k * TREE_STRIDE + 2]!;
        if (Math.abs(z - a.z) < 12) best = Math.min(best, distance(c, x, z));
      }
      nearest.push(best);
    }
    expect(Math.max(...nearest) - Math.min(...nearest)).toBeGreaterThan(2);
    expect(Math.min(...nearest)).toBeGreaterThan(c.halfWidth);
  });

  it('decides each tree the same way in any batch (tile bakes agree at seams)', () => {
    const half = clearTrees(trees.slice(0, 15_000 * TREE_STRIDE), 15_000, [c]);
    const kept = new Set<string>();
    for (let k = 0; k < cleared.count; k++) kept.add(`${cleared.trees[k * TREE_STRIDE]},${cleared.trees[k * TREE_STRIDE + 2]}`);
    for (let k = 0; k < half.count; k++) expect(kept.has(`${half.trees[k * TREE_STRIDE]},${half.trees[k * TREE_STRIDE + 2]}`)).toBe(true);
    expect(keepTree([c], 0, 0)).toBe(false);
    expect(keepTree([c], 240, 0)).toBe(true);
  });

  it('leaves the forest alone with no corridor', () => {
    expect(clearTrees(trees, 30_000, []).count).toBe(30_000);
  });
});

describe('keepTree', () => {
  it('decides every point exactly as clearTrees does, for one and for two corridors', () => {
    const one = [course()];
    const shifted: Corridor = { points: course().points.map((p) => ({ x: p.x + 140, z: p.z + 30 })), halfWidth: 15 };
    const two = [course(), shifted];
    const rand = mulberry32(7);
    for (const corridors of [one, two]) {
      let cut = 0;
      for (let k = 0; k < 20_000; k++) {
        const x = -300 + rand() * 700;
        const z = -100 + rand() * 1700;
        const alone = clearTrees(new Float32Array([x, 0, z, 1, 1, 0]), 1, corridors).count === 1;
        expect(keepTree(corridors, x, z)).toBe(alone);
        if (!alone) cut++;
      }
      // The sample crosses the corridors, so both answers are exercised.
      expect(cut).toBeGreaterThan(1000);
    }
  });

  it('keeps everything with no corridor and handles a one-point corridor', () => {
    expect(keepTree([], 0, 0)).toBe(true);
    const dot: Corridor[] = [{ points: [{ x: 10, z: 10 }], halfWidth: 5 }];
    expect(keepTree(dot, 10, 12)).toBe(false);
    expect(keepTree(dot, 200, 10)).toBe(true);
  });
});
