// The terrain engine's TerrainProvider (src/core/interfaces.ts): the ridable
// ground over a Heightmap. Heights are exact on the drawn triangles (the
// full-resolution terrain node under the rider is built from the same grid and
// the same diagonal), normals are the heightmap's smoothed normals, and the
// surface is rock wherever the terrain shader draws rock.
//
// Every read is allocation-free: physics calls these several times per 120 Hz
// step. The heightmap behind it can be swapped (the streamer moves the physics
// window with the rider); where the old and new windows overlap they hold the
// same triangles, so a swap is invisible to anything reading the ground.

import type { SurfaceType, TerrainProvider } from '../core/interfaces.ts';
import type { Heightmap, Vec3Like } from './heightmap.ts';
import { ROCK_NORMAL_Y } from './surface.ts';

/** Metres kept clear of the loaded edge by inBounds (the sim's start search and boundary use the same 60 m). */
export const TERRAIN_EDGE_MARGIN_M = 60;

/**
 * True where (x, z) is on the groomed race corridor. Called from inside the
 * physics step, so it must not allocate.
 */
export type GroomedTest = (x: number, z: number) => boolean;

export interface HeightmapTerrainOptions {
  /** Metres from the loaded edge that inBounds keeps clear. Default TERRAIN_EDGE_MARGIN_M. */
  readonly margin?: number;
  /** Marks the groomed corridor; groomed wins over rock, as in the shader. Default: none. */
  readonly groomed?: GroomedTest | null;
}

export class HeightmapTerrain implements TerrainProvider {
  readonly margin: number;
  private hm: Heightmap;
  private groomedTest: GroomedTest | null;
  private readonly scratch: Vec3Like = { x: 0, y: 1, z: 0 };

  constructor(heightmap: Heightmap, options: HeightmapTerrainOptions = {}) {
    const margin = options.margin ?? TERRAIN_EDGE_MARGIN_M;
    if (!(margin >= 0) || !Number.isFinite(margin)) throw new Error(`HeightmapTerrain margin must be a finite number >= 0, got ${margin}`);
    this.margin = margin;
    this.hm = heightmap;
    this.groomedTest = options.groomed ?? null;
  }

  /** The heightmap read now. */
  get heightmap(): Heightmap {
    return this.hm;
  }

  /** Reads another window of the same terrain from now on (the streamed physics window). */
  setHeightmap(heightmap: Heightmap): void {
    if (heightmap.spacing !== this.hm.spacing) {
      throw new Error(`A swapped heightmap must keep the grid spacing (${this.hm.spacing} m), got ${heightmap.spacing} m`);
    }
    this.hm = heightmap;
  }

  /** Marks the groomed corridor (a race course), or clears it with null. */
  setGroomed(test: GroomedTest | null): void {
    this.groomedTest = test;
  }

  getHeight(x: number, z: number): number {
    // Heightmap.heightAt clamps to the edge outside the grid.
    return this.hm.heightAt(x, z);
  }

  getNormal(x: number, z: number, out: Vec3Like): Vec3Like {
    return this.hm.normalAt(this.clampX(x), this.clampZ(z), out);
  }

  getSlope(x: number, z: number): number {
    const n = this.hm.normalAt(this.clampX(x), this.clampZ(z), this.scratch);
    return (Math.acos(Math.min(1, Math.max(-1, n.y))) * 180) / Math.PI;
  }

  getSurfaceType(x: number, z: number): SurfaceType {
    const groomed = this.groomedTest;
    if (groomed !== null && groomed(x, z)) return 'groomed';
    const n = this.hm.normalAt(this.clampX(x), this.clampZ(z), this.scratch);
    return n.y < ROCK_NORMAL_Y ? 'rock' : 'packed';
  }

  inBounds(x: number, z: number): boolean {
    return this.hm.contains(x, z, this.margin);
  }

  // Outside the grid, normals and slopes are those of the nearest edge point
  // (central differences across a clamped point would read the edge as flat).
  private clampX(x: number): number {
    const lo = this.hm.originX;
    const hi = lo + this.hm.extent;
    return x < lo ? lo : x > hi ? hi : x;
  }

  private clampZ(z: number): number {
    const lo = this.hm.originZ;
    const hi = lo + this.hm.extent;
    return z < lo ? lo : z > hi ? hi : z;
  }
}
