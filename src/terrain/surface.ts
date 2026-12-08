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
