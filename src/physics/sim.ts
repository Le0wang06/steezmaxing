// One run on one mountain, without rendering: fixed-step physics, tree
// collisions, scoring. The browser game and the offline scripts both drive it,
// so a recorded autopilot run is exactly what the scripts predicted.

import { TRUNK_RADIUS, type TreeIndex } from '../environment/forest.ts';
import type { Heightmap } from '../terrain/heightmap.ts';
import { EDGE_MARGIN_M, type StartSpot } from '../geospatial/startPoint.ts';
import {
  createRider,
  crashRider,
  DEFAULT_REALISM,
  speedOf,
  stepRider,
  tuningFor,
  type Ground,
  type RiderEvent,
  type RiderInput,
  type RiderState,
  type Tuning,
} from './physics.ts';
import type { Discipline } from '../core/discipline.ts';
import { terrainProviderFrom, type SurfaceType, type TerrainProvider } from '../core/interfaces.ts';
import { NO_KICKERS, type KickerSet } from '../environment/kickers.ts';
import { TrickScorer, type Callout } from '../gameplay/tricks.ts';

export const SIM_DT = 1 / 120;

/** What the snow is like at a point: 'packed' everywhere until the terrain paints surfaces. */
export type SurfaceMap = (x: number, z: number) => SurfaceType;

const PACKED_EVERYWHERE: SurfaceMap = () => 'packed';

export class GameSim {
  private nearMap: Heightmap;
  readonly ground: Ground;
  /** The same ground through the TerrainProvider contract (heights, normals, slope, snow type). */
  readonly terrain: TerrainProvider;
  readonly start: StartSpot;
  readonly scorer = new TrickScorer();
  rider: RiderState;
  /** Snowboard or skis for the next restart. */
  discipline: Discipline = 'snowboard';
  private readonly trees: TreeIndex | null;
  /** The jumps of the race course: part of the ground the rider rides (heights and normals), laid after the terrain loads. */
  private kickerSet: KickerSet = NO_KICKERS;
  private surfaceMap: SurfaceMap = PACKED_EVERYWHERE;
  private tuningNow: Tuning = tuningFor(DEFAULT_REALISM);
  private readonly events: RiderEvent[] = [];
  /** Callouts produced by the last step (reused array). */
  readonly callouts: Callout[] = [];
  private lastBoundaryCallout = -Infinity;

  constructor(near: Heightmap, start: StartSpot, trees: TreeIndex | null) {
    this.nearMap = near;
    this.start = start;
    this.trees = trees;
    const legacy = {
      heightAt: (x: number, z: number): number => this.nearMap.heightAt(x, z) + this.kickerSet.deltaAt(x, z),
      // The terrain's smoothed normal (no facet creases), tipped by the kickers' exact slope where there is one,
      // so a ramp curls the rider up and its lip is the one sharp break the take-off test sees.
      normalAt: (x: number, z: number, out: { x: number; y: number; z: number }) => {
        this.nearMap.normalAt(x, z, out);
        this.kickerSet.tiltNormal(x, z, out);
        return out;
      },
      inBounds: (x: number, z: number): boolean => this.nearMap.contains(x, z, EDGE_MARGIN_M),
    };
    this.terrain = terrainProviderFrom(legacy, (x, z) => this.surfaceMap(x, z));
    const terrain = this.terrain;
    this.ground = { ...legacy, getSurfaceType: (x, z) => terrain.getSurfaceType(x, z) };
    this.rider = this.freshRider();
  }

  /** The jumps on the course. */
  get kickers(): KickerSet {
    return this.kickerSet;
  }

  setKickers(set: KickerSet | null): void {
    this.kickerSet = set ?? NO_KICKERS;
  }

  /** Where the snow is groomed, packed, powder, ice or rock (null: packed everywhere). Must not allocate. */
  setSurfaces(map: SurfaceMap | null): void {
    this.surfaceMap = map ?? PACKED_EVERYWHERE;
  }

  /** How realistic the riding is, 0 (arcade) to 1 (realistic); takes effect on the next step. */
  get realism(): number {
    return this.tuningNow.realism;
  }

  set realism(r: number) {
    this.tuningNow = tuningFor(r);
  }

  /** The numbers the realism setting gives the physics. */
  get tuning(): Tuning {
    return this.tuningNow;
  }

  /** The heightmap the rider is on. */
  get near(): Heightmap {
    return this.nearMap;
  }

  /**
   * Moves the ride onto another heightmap of the same terrain (the streamed
   * window around the rider). Where the two overlap they hold the same heights
   * on the same triangles, so the rider does not notice the swap.
   */
  setNear(hm: Heightmap): void {
    this.nearMap = hm;
  }

  private freshRider(): RiderState {
    const r = createRider(this.start.x, this.start.y, this.start.z, this.start.heading, this.discipline);
    // A small push so the run starts moving.
    r.vel.x = Math.cos(this.start.heading) * 2;
    r.vel.z = Math.sin(this.start.heading) * 2;
    return r;
  }

  restart(): void {
    this.rider = this.freshRider();
    this.scorer.reset();
    this.lastBoundaryCallout = -Infinity;
  }

  /** Vertical metres descended since the start (negative if above it). */
  get drop(): number {
    return this.start.y - this.rider.pos.y;
  }

  get speed(): number {
    return speedOf(this.rider);
  }

  /** Advances one fixed step and returns the events it produced (the array is reused). */
  step(input: RiderInput): readonly RiderEvent[] {
    this.events.length = 0;
    const r = this.rider;
    stepRider(r, input, this.ground, SIM_DT, this.events, this.tuningNow);
    if (this.trees && r.mode !== 'crashed' && speedOf(r) > 2) {
      const clearance = r.pos.y - this.near.heightAt(r.pos.x, r.pos.z);
      if (clearance < 8 && this.trees.hits(r.pos.x, r.pos.z, TRUNK_RADIUS)) crashRider(r, 'tree', this.events);
    }
    this.callouts.length = 0;
    for (const e of this.events) {
      if (e.type === 'boundary') {
        // The boundary fires every step while pressed against the edge; call it out every few seconds at most.
        if (r.time - this.lastBoundaryCallout < 4) continue;
        this.lastBoundaryCallout = r.time;
      }
      const callout = this.scorer.handle(e);
      if (callout) this.callouts.push(callout);
    }
    return this.events;
  }
}
