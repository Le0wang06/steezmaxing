// The geomorph uniforms every streamed tile's material shares: the focus the
// level of detail was chosen from (world x, z), the morph bands (a0, b0, a1,
// b1 in metres) and the grid's metres per pixel (see lodMorph.ts). The streamer sets them each frame before
// the draw, from the same camera position it selects node levels with.

import { Vector2, Vector4 } from 'three';

export const morphUniforms = {
  uMorphFocus: { value: new Vector2() },
  uMorphRanges: { value: new Vector4(1e9, 2e9, 3e9, 4e9) },
  uMorphStep: { value: 1 },
};
