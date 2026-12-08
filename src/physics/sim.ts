// One run on one mountain, without rendering: fixed-step physics, tree
// collisions, scoring. The browser game and the offline scripts both drive it,
// so a recorded autopilot run is exactly what the scripts predicted.

import { TRUNK_RADIUS, type TreeIndex } from '../environment/forest.ts';
import type { Heightmap } from '../terrain/heightmap.ts';
import { EDGE_MARGIN_M, type StartSpot } from '../geospatial/startPoint.ts';
import { createRider, crashRider, speedOf, stepRider, type Ground, type RiderEvent, type RiderInput, type RiderState } from './physics.ts';
import type { Discipline } from '../core/discipline.ts';
import { NO_KICKERS, type KickerSet } from '../environment/kickers.ts';
import { TrickScorer, type Callout } from '../gameplay/tricks.ts';

export const SIM_DT = 1 / 120;

export class GameSim {
  private nearMap: Heightmap;
  readonly ground: Ground;
  readonly start: StartSpot;
  readonly scorer = new TrickScorer();
  rider: RiderState;
  /** Snowboard or skis for the next restart. */
  discipline: Discipline = 'snowboard';
  private readonly trees: TreeIndex | null;
  /** The jumps of the race course: part of the ground the rider rides (heights and normals), laid after the terrain loads. */
  private kickerSet: KickerSet = NO_KICKERS;
  private readonly events: RiderEvent[] = [];
  /** Callouts produced by the last step (reused array). */
  readonly callouts: Callout[] = [];
  private lastBoundaryCallout = -Infinity;

  constructor(near: Heightmap, start: StartSpot, trees: TreeIndex | null) {
    this.nearMap = near;
    this.start = start;
    this.trees = trees;
    this.ground = {
      heightAt: (x, z) => this.nearMap.heightAt(x, z) + this.kickerSet.deltaAt(x, z),
      normalAt: (x, z, out) => {
        if (this.kickerSet.inZone(x, z)) {
          // Around a kicker the normal is that of the real surface (a metre either side), so the rider's line and
          // the ground agree to the millimetre and the lip launches them every time.
          const d = 0.5;
          const hx = (this.nearMap.heightAt(x + d, z) - this.nearMap.heightAt(x - d, z)) / (2 * d);
          const hz = (this.nearMap.heightAt(x, z + d) - this.nearMap.heightAt(x, z - d)) / (2 * d);
          const len = Math.hypot(hx, 1, hz);
          out.x = -hx / len;
          out.y = 1 / len;
          out.z = -hz / len;
        } else {
          this.nearMap.normalAt(x, z, out);
        }
        this.kickerSet.tiltNormal(x, z, out);
        return out;
      },
      inBounds: (x, z) => this.nearMap.contains(x, z, EDGE_MARGIN_M),
    };
    this.rider = this.freshRider();
  }

  /** The jumps on the course. */
  get kickers(): KickerSet {
    return this.kickerSet;
  }

  setKickers(set: KickerSet | null): void {
    this.kickerSet = set ?? NO_KICKERS;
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
    stepRider(r, input, this.ground, SIM_DT, this.events);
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
