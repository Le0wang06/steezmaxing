// Which trails a mountain gets. A mountain with mapped runs (public/trails/<id>.json, baked from OpenStreetMap
// by tools/terrain/fetch-pistes.ts) gets its real runs: the ones a rider can reach from the start, on their mapped
// centre lines (src/terrain/realRuns.ts). Any other mountain (Everest, remote peaks, a run file that did not load)
// gets the default set (trails.ts): one route per class from the start, each finding its own way down.

import { defaultTrailPlans, type TrailGround, type TrailPlan } from './trails.ts';
import { BENCH, benchLineX } from '../terrain/benchCourse.ts';
import { realTrailPlans } from '../terrain/realRuns.ts';
import type { PisteRun } from '../terrain/pisteData.ts';

/** The bench course: its designed line from the start to the run-out, and a glade beside it through the forest. */
export function benchTrailPlans(): TrailPlan[] {
  const line: Array<[number, number]> = [];
  for (let z = 0; z <= 3500; z += 10) line.push([benchLineX(z), z]);
  const glade: Array<[number, number]> = [];
  for (let z = 2280; z <= 2820; z += 10) glade.push([70 + 12 * Math.sin(z / 60), z]);
  return [
    { name: 'Bench course', cls: 'blue', fixed: line, park: true },
    { name: 'Bench glade', cls: 'blue', glade: true, fixed: glade },
  ];
}

/** Where a mountain's trails came from: its mapped runs, the generated lines, or the bench's designed line. */
export type TrailSource = 'osm' | 'generated' | 'bench';

/**
 * The trails for a ride starting at (x, z): the bench's, the mapped runs reachable from the start when `runs` has
 * any (in the ground's metres), otherwise the generated lines.
 */
export function trailPlansFor(mountainId: string | null, ground?: TrailGround, x = 0, z = 0, runs?: readonly PisteRun[] | null): { plans: TrailPlan[]; source: TrailSource } {
  if (mountainId === BENCH.id) return { plans: benchTrailPlans(), source: 'bench' };
  const real = ground && runs && runs.length > 0 ? realTrailPlans(ground, x, z, runs) : null;
  if (real && real.length > 0) return { plans: real, source: 'osm' };
  return { plans: defaultTrailPlans(), source: 'generated' };
}
