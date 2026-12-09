import { describe, expect, it } from 'vitest';
import { Autopilot } from '../../src/physics/autopilot.ts';
import { GameSim, SIM_DT } from '../../src/physics/sim.ts';
import { MAX_TREES, placeTrees, TREE_STRIDE, TreeIndex, treeLineFor } from '../../src/environment/forest.ts';
import { Heightmap } from '../../src/terrain/heightmap.ts';
import { findStart, findSummit } from '../../src/geospatial/startPoint.ts';

/** A broad ridge falling away at ~28 degrees on both sides, 2.6 km across. */
function ridge(): Heightmap {
  const size = 201;
  const spacing = 13;
  const h = new Float32Array(size * size);
  const c = (size - 1) / 2;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const dx = (i - c) * spacing;
      const dz = (j - c) * spacing;
      h[j * size + i] = 3000 - Math.hypot(dx * 0.35, dz) * Math.tan((28 * Math.PI) / 180);
    }
  }
  return new Heightmap(size, spacing, h);
}

function runAutopilot(seconds: number): { sim: GameSim; pilot: Autopilot; log: string[] } {
  const hm = ridge();
  const start = findStart(hm, findSummit(hm, 0, 0, 300));
  const sim = new GameSim(hm, start, null);
  const pilot = new Autopilot();
  const log: string[] = [];
  for (let k = 0; k < Math.round(seconds / SIM_DT); k++) {
    sim.step(pilot.read(sim.rider, sim.ground));
    for (const c of sim.callouts) log.push(`${c.text}|${c.detail}`);
  }
  return { sim, pilot, log };
}

describe('game simulation and autopilot', () => {
  it('rides down, carves, lands an indy and a clean 360, the same way every time', () => {
    const a = runAutopilot(20);
    expect(a.log, a.log.join('\n')).toContainEqual(expect.stringMatching(/^Indy\|(Perfect landing|Clean)/));
    expect(a.pilot.landedTrick).toBe(true);
    expect(a.log, a.log.join('\n')).toContainEqual(expect.stringMatching(/^((Frontside|Backside) )?360( Melon)?\|(Perfect landing|Clean)/));
    expect(a.sim.drop).toBeGreaterThan(80);
    expect(a.sim.scorer.score).toBeGreaterThan(0);
    const b = runAutopilot(20);
    expect(b.sim.rider.pos).toEqual(a.sim.rider.pos);
    expect(b.log).toEqual(a.log);
  });

  it('restarts at the start spot with a clean score', () => {
    const { sim } = runAutopilot(16);
    sim.restart();
    expect(sim.rider.pos.y).toBeCloseTo(sim.start.y, 6);
    expect(sim.scorer.score).toBe(0);
    expect(sim.drop).toBeCloseTo(0, 6);
  });
});

describe('forest', () => {
  it('places the same trees for the same seed, only below the tree line', () => {
    const size = 161;
    const h = new Float32Array(size * size);
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) h[j * size + i] = 1200 + i * 3; // gentle, mostly below the line
    const hm = new Heightmap(size, 13, h);
    const a = placeTrees(hm, 46, 1234);
    const b = placeTrees(hm, 46, 1234);
    const c = placeTrees(hm, 46, 999);
    expect(a.count).toBeGreaterThan(100);
    expect(a.count).toBeLessThanOrEqual(MAX_TREES);
    expect(Array.from(a.trees)).toEqual(Array.from(b.trees));
    expect(Array.from(c.trees)).not.toEqual(Array.from(a.trees));
    const line = treeLineFor(46);
    for (let k = 0; k < a.count; k++) expect(a.trees[k * TREE_STRIDE + 1]).toBeLessThanOrEqual(line);
    const index = new TreeIndex(a);
    const x = a.trees[0] ?? 0;
    const z = a.trees[2] ?? 0;
    expect(index.hits(x + 0.3, z, 1)).toBe(true);
    expect(index.hits(x + 50_000, z, 1)).toBe(false);
  });
});
