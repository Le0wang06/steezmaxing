// A mountain's playable layer, laid once per ride on the loaded ground before anything is baked:
// the trails (trails.ts, plans from trailPlans.ts), the terrain shape that grooms them into the heights,
// and the park on the shaped ground (park.ts). The terrain streamer applies it; this module only computes.

import { applyShape, type ShapeFrame, type TerrainShape } from '../terrain/shape.ts';
import { TRAIL_POINT_M, layTrail, trailsShape, type Trail, type TrailGround, type TrailPlan } from './trails.ts';
import { layParkOn, type Park } from './park.ts';
import { layBenchPark } from './benchPark.ts';

/** A glade's cleared lane (m either side of its line); the corridor's feather band thins the trees beyond. */
export const GLADE_CLEAR_M = 5;
/** Groomed runs clear their trees this far past their groomed half width (m). */
export const RUN_CLEAR_EXTRA_M = 4;
/** A park run clears this much more, so no tree or boulder stands beside a kicker's banners. */
export const PARK_CLEAR_EXTRA_M = 8;

export interface TrailNetwork {
  readonly trails: Trail[];
  readonly shape: TerrainShape;
  readonly park: Park;
  /** Time to lay it all (ms), for the stats. */
  readonly ms: number;
}

/** The ground the network is laid on: a heightmap whose heights the shape is pressed into in place. */
export interface NetworkGround extends TrailGround {
  readonly heights: Float32Array;
  readonly size: number;
}

/**
 * Lays the trails from (x, z), presses their shape into `ground` (whose first sample is global zoom-13 pixel
 * (gx0, gy0)), then lays the park on the shaped ground, off the race course's centre line `race` (if any).
 */
export function layTrailNetwork(
  ground: NetworkGround,
  gx0: number,
  gy0: number,
  frame: ShapeFrame,
  x: number,
  z: number,
  plans: readonly TrailPlan[],
  bench = false,
  race: ReadonlyArray<{ x: number; z: number }> = [],
): TrailNetwork {
  const t0 = performance.now();
  const trails: Trail[] = [];
  for (const plan of plans) {
    const t = layTrail(ground, x, z, plan);
    if (t) trails.push(t);
  }
  const shape = trailsShape(trails);
  applyShape(ground.heights, gx0, gy0, ground.size, ground.size, frame, shape);
  const course = trails[0];
  const park = bench && course ? layBenchPark(ground, course) : layParkOn(ground, trails, TRAIL_POINT_M, race);
  return { trails, shape, park, ms: performance.now() - t0 };
}

/** Half width of the tree corridor a trail clears. */
export function clearWidth(t: Trail): number {
  return t.glade ? GLADE_CLEAR_M : t.shape.halfWidth + RUN_CLEAR_EXTRA_M + (t.park ? PARK_CLEAR_EXTRA_M : 0);
}
