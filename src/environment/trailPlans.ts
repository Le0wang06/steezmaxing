// Which trails a mountain gets. Most mountains get the default set (trails.ts): one route per class
// from the start, each finding its own way down. Whistler, the flagship, is laid by hand along its real
// mapped runs (waypoints read off the OpenStreetMap pistes in public/mountains/whistler.json).

import { defaultTrailPlans, type TrailPlan } from './trails.ts';
import { BENCH, benchLineX } from '../terrain/benchCourse.ts';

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

/** Whistler: start on the Peak, down the real runs to the village. Waypoints are world x, z (metres). */
export const WHISTLER_TRAILS: readonly TrailPlan[] = [
  // The racing run: through the foot of Whistler Bowl, Franz's Meadows, then all of Franz's Run to Creekside.
  {
    name: 'Peak to Creek',
    cls: 'black',
    via: [
      [1129, 1409],
      [1323, 716],
      [1335, 418],
      [1261, 236],
      [967, 46],
      [758, -289],
      [489, -599],
      [279, -823],
      [-6, -954],
      [-251, -1162],
      [-467, -1417],
      [-725, -1703],
      [-949, -1809],
    ],
  },
  // The beginner run: Highway 86, a long gentle traverse (8.8 degrees on average over 3.4 km).
  {
    name: 'Highway 86',
    cls: 'green',
    via: [
      [398, 2138],
      [128, 2304],
      [-38, 2120],
      [24, 1812],
      [280, 1532],
      [416, 1240],
      [478, 883],
      [691, 632],
      [753, 270],
      [898, -29],
      [877, -322],
    ],
  },
  // Expert freeride: down Whistler Bowl itself, ungroomed.
  { name: 'Whistler Bowl', cls: 'expert', natural: true, via: [[1205, 1733], [1129, 1409], [1066, 1338]] },
  // The park run: finds its own way down at a slopestyle pitch (19 degrees: tables need a steep landing,
  // jumpDesign.ts); the park sits on its first straight stretches.
  { name: 'Habitat Park', cls: 'black', targetDeg: 17, park: true },
  // Forest: off Highway 86's first switchback, a glade down through the trees.
  { name: 'Creekside Glades', cls: 'blue', glade: true, via: [[398, 2138], [128, 2304], [-38, 2120]] },
];

export function trailPlansFor(mountainId: string | null): TrailPlan[] {
  if (mountainId === BENCH.id) return benchTrailPlans();
  if (mountainId === 'whistler' && WHISTLER_TRAILS.length > 0) return [...WHISTLER_TRAILS];
  return defaultTrailPlans();
}
