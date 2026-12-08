// The contracts between the studio's systems. Owned by the Technical Director (agent 00):
// no other agent edits this file. Ask for a change in your report, with the reason and the
// smallest shape that would do. See docs/INTERFACES.md for the rules behind each contract.
//
// World axes everywhere: metres, x grows east, z grows south, y is altitude above sea level.
// Time: the physics steps at a fixed 120 Hz (SIM_DT in src/physics/sim.ts); everything else
// runs once per rendered frame.

import type { Vec3Like } from '../terrain/heightmap.ts';

export type { Vec3Like };

/** What the snow is like at a point. Physics turns it into grip and drag; effects turn it into spray and sound. */
export type SurfaceType =
  /** Machine-groomed piste: the race corridor. */
  | 'groomed'
  /** Ridden-in natural snow: the default everywhere else. */
  | 'packed'
  /** Deep untracked snow. */
  | 'powder'
  /** Hard or wind-scoured snow. */
  | 'ice'
  /** Bare rock or scree, too steep to hold snow. */
  | 'rock';

export const SURFACE_TYPES: readonly SurfaceType[] = ['groomed', 'packed', 'powder', 'ice', 'rock'];

/**
 * The ridable ground, as physics, the autopilot, environment placement and effects see it.
 * The terrain engine (agent 02) implements it; nobody who reads it needs to know how the
 * terrain is meshed, streamed or baked.
 *
 * Every method is a pure read and must not allocate: physics calls it several times per
 * 120 Hz step. Points outside the loaded terrain return the nearest edge value.
 */
export interface TerrainProvider {
  /** Ground height at (x, z), metres. Matches the triangles drawn under the rider. */
  getHeight(x: number, z: number): number;
  /** Unit surface normal at (x, z), written into `out` and returned. */
  getNormal(x: number, z: number, out: Vec3Like): Vec3Like;
  /** Slope at (x, z), degrees from horizontal (0 flat, 90 vertical). */
  getSlope(x: number, z: number): number;
  /** What the snow is like at (x, z). */
  getSurfaceType(x: number, z: number): SurfaceType;
  /** True while (x, z) is inside the ridable area, with a margin from the loaded edge. */
  inBounds(x: number, z: number): boolean;
}

/** The older physics-side ground (heightAt, normalAt, inBounds), which the sim still builds. */
export interface LegacyGround {
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number, out: Vec3Like): Vec3Like;
  inBounds(x: number, z: number): boolean;
}

const scratch: Vec3Like = { x: 0, y: 1, z: 0 };

/**
 * Wraps a LegacyGround as a TerrainProvider, so systems can move to the new contract one at a
 * time. `surface` defaults to 'packed' everywhere until the terrain engine classifies the snow.
 */
export function terrainProviderFrom(
  ground: LegacyGround,
  surface: (x: number, z: number) => SurfaceType = () => 'packed',
): TerrainProvider {
  return {
    getHeight: (x, z) => ground.heightAt(x, z),
    getNormal: (x, z, out) => ground.normalAt(x, z, out),
    getSlope: (x, z) => {
      const n = ground.normalAt(x, z, scratch);
      return (Math.acos(Math.min(1, Math.max(-1, n.y))) * 180) / Math.PI;
    },
    getSurfaceType: surface,
    inBounds: (x, z) => ground.inBounds(x, z),
  };
}

/**
 * The rider as the frame (not the physics step) sees it: what the character, camera, effects
 * and HUD read each rendered frame. Built by the frame loop in src/core/game.ts by blending the
 * last two physics states by `alpha`, so motion is smooth on any display rate.
 *
 * Readers treat it as read-only and do not keep it past the frame: it may be a reused object.
 * The physics agent may add fields to RiderState; the blend copies every field and interpolates
 * the continuous ones, so new fields reach the readers without a change here.
 */
export interface FrameView<TState> {
  /** The blended rider state for this frame. */
  readonly rider: Readonly<TState>;
  /** 0..1, how far this frame sits between the previous physics step and the latest one. */
  readonly alpha: number;
  /** Seconds of game time since the last rendered frame (0 while paused or in hit-stop). */
  readonly dt: number;
}
