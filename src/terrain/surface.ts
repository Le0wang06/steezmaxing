// What the snow is like, as the terrain decides it. Shared by the terrain
// shader (which draws rock) and the TerrainProvider (which tells physics and
// effects about rock), so the rock a rider sees is the rock they ride on.
// No three.js here: physics and the Node mountain checks import it.

/**
 * Rock shows where the surface normal's vertical part falls below this: about
 * 45.6 degrees from horizontal. The terrain shader thresholds the same number
 * (plus a little noise along the edge, a lift high up and a cut inside the
 * groomed corridor); see src/rendering/terrainMaterial.ts.
 */
export const ROCK_NORMAL_Y = 0.7;

/** The same threshold as a slope in degrees from horizontal. */
export const ROCK_SLOPE_DEG = (Math.acos(ROCK_NORMAL_Y) * 180) / Math.PI;

/** Wind loading in mountain-local metres. Large swathes with a wandering boundary,
 * evaluated at the contact point and in the snow material, independent of LOD. */
export function windLoad(x: number, z: number): number {
  return 0.56 * Math.sin(0.041 * x + 0.022 * z) + 0.29 * Math.sin(0.065 * z - 0.019 * x)
    + 0.15 * Math.sin(0.122 * x - 0.082 * z);
}

export function ungroomedSurface(x: number, z: number, up: number) {
  if (up < ROCK_NORMAL_Y) return 'rock';
  const load = windLoad(x, z);
  if (load > 0.43) return 'powder';
  if (load < -0.67 && up < 0.93) return 'ice';
  return 'packed';
}
