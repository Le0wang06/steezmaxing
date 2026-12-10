// The highlight shape in the grade pass (post.ts), kept apart so it is unit tested in Node.
//
// After tone mapping (ACES filmic; AgX until the fun/graphics art pass), sunlit snow lands in the curve's shoulder: two slopes a whole stop apart in light come
// out a few sRGB levels apart, and a snowfield in sun reads as flat white. This stretches
// luminance about the snow's own level, in sRGB-encoded space so the stretch is even to the eye:
// y' = y + (A (y - p) + B) exp(-((y - p) / s)^2), where the small lift B offsets the
// darkening a stretch alone gives the half below the pivot, where most per-spawn starts sit (six
// drops measured within about 2 levels of their old brightness). More than 0.21 encoded below the pivot (mid-tones,
// shade, skin) it is the identity to within half a level; at the
// pivot its slope is 1 + A; it stays monotonic, so no tone ever overtakes another.

/** Encoded (sRGB) level the stretch pivots about: sunlit snow seen at a slant (at EXPOSURE, world.ts). */
export const SHAPE_PIVOT = 0.84;
/** Width of the stretch in encoded units. */
export const SHAPE_WIDTH = 0.09;
/** Extra slope at the pivot. With the lift, must stay below about 1.9 for the curve to stay monotonic. */
export const SHAPE_AMOUNT = 0.8;
/** Lift at the pivot in encoded units (about 7 sRGB levels). */
export const SHAPE_LIFT = 0;

function srgbEncode(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function srgbDecode(y: number): number {
  return y <= 0.04045 ? y / 12.92 : Math.pow((y + 0.055) / 1.055, 2.4);
}

/** The new display-linear luminance for display-linear luminance `l` (0..1). */
export function highlightShape(l: number): number {
  const y = srgbEncode(Math.min(1, Math.max(0, l)));
  const u = (y - SHAPE_PIVOT) / SHAPE_WIDTH;
  const shaped = y + (SHAPE_AMOUNT * (y - SHAPE_PIVOT) + SHAPE_LIFT) * Math.exp(-u * u);
  return srgbDecode(Math.min(1, Math.max(0, shaped)));
}

/** GLSL twin of highlightShape, for the grade pass. */
export const HIGHLIGHT_SHAPE_GLSL = /* glsl */ `
float stzHighlightShape(float l) {
  l = clamp(l, 0.0, 1.0);
  float y = l <= 0.0031308 ? l * 12.92 : 1.055 * pow(l, 1.0 / 2.4) - 0.055;
  float u = (y - ${SHAPE_PIVOT.toFixed(4)}) / ${SHAPE_WIDTH.toFixed(4)};
  y = clamp(y + (${SHAPE_AMOUNT.toFixed(4)} * (y - ${SHAPE_PIVOT.toFixed(4)}) + ${SHAPE_LIFT.toFixed(4)}) * exp(-u * u), 0.0, 1.0);
  return y <= 0.04045 ? y / 12.92 : pow((y + 0.055) / 1.055, 2.4);
}
`;

/**
 * Split toning after the tone curve, the gentle colour grade of the stylised look: shade (low luminance)
 * leans cool blue and the mid-tones lean warm, each a multiplier kept close to luminance 1 so it shifts hue,
 * not brightness. Sunlit snow (high luminance) is left neutral by the grade's own masks (post.ts).
 */
export const SPLIT_TONE = {
  shade: [0.95, 0.985, 1.075],
  warm: [1.022, 1.0, 0.976],
} as const satisfies Record<string, readonly [number, number, number]>;
