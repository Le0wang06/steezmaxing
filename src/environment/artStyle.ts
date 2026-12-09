// The stylised alpine look: one palette and a few shading shapes shared by the terrain's rock and snow
// (src/terrain/terrainStyle.ts), the boulders (rocks.ts), the conifers (trees.ts) and the sky glow
// (skyGlow.ts), so every surface on the mountain is painted from the same box of colours.
//
// The idea, after stylised action-sports and adventure games in general (studied, not copied; see
// docs/ART.md): crisp white snow whose shade goes a clear cool blue, rock cut into readable blocks with a
// painterly spread of slate, violet, ochre and warm grey, conifers built of soft layered tiers in a deep
// teal green, and a sky that deepens overhead and glows warm around the sun.
//
// Colours are linear RGB (what the shaders multiply), not sRGB. Pure TypeScript: unit tested in Node.

export type Rgb = readonly [number, number, number];

/** Relative luminance of a linear RGB colour (Rec. 709 weights). */
export function luminance(c: Rgb): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

export const PALETTE = {
  /** Rock: a slate shadow, a cool mid grey, a warm light grey; facets lean towards the two accents. */
  rockDark: [0.06, 0.062, 0.082],
  rockMid: [0.18, 0.18, 0.195],
  rockLight: [0.38, 0.36, 0.335],
  /** Iron staining and lichen-warm stone, for a few facets. */
  rockWarm: [0.3, 0.235, 0.17],
  /** Blue-grey stone, for others. */
  rockCool: [0.15, 0.175, 0.225],
  /** Joints between blocks. */
  rockSeam: [0.022, 0.022, 0.032],
  /** Snow lodged on the ledges of rock and on boulders (a touch below open snow, which is about 0.95). */
  ledgeSnow: [0.86, 0.89, 0.94],
  /** Conifer needles: deep inside the tiers, and at the lit tips. */
  foliageDeep: [0.016, 0.046, 0.04],
  foliageTip: [0.07, 0.125, 0.07],
  bark: [0.09, 0.065, 0.05],
} as const satisfies Record<string, Rgb>;

/**
 * Multiplier on the sky light that snow in shade receives: bluer and a little more saturated than the sky
 * light alone, so shaded snow reads a clear cool blue rather than grey. Close to luminance 1.
 */
export const SNOW_SHADE_TINT: Rgb = [0.88, 0.975, 1.2];

/** Warm sunlit side and cool shaded side of a rock facet, as a tint on its colour (the painterly light). */
export const FACET_LIGHT_TINT = { warm: [1.08, 1.0, 0.9], cool: [0.9, 0.96, 1.1] } as const satisfies Record<string, Rgb>;

/**
 * Rock blocks: cell size in metres of the large blocks and of the small ones, how far each leans, how much
 * flatter than wide the blocks on a face are (bedding), and the distance they reach.
 */
export const ROCK_FACETS = { bigM: 9, smallM: 2.6, bigTilt: 0.62, smallTilt: 0.26, bedding: 1.9, farM: 2200 } as const;

/** Fall-line flutes on steep snow: spacing across the slope (m), length along it (m), and depth. */
export const FLUTES = { spacingM: 11, lengthM: 80, slope: 0.55, wideSpacingM: 38, wideSlope: 0.32 } as const;

/** Ribs and gullies down steep rock faces: spacing across (m), length along (m), depth; and a wider set. */
export const RIBS = { spacingM: 26, lengthM: 110, slope: 0.5, wideSpacingM: 80, wideSlope: 0.42 } as const;

/**
 * Wind ripples: wavelengths (m) of the close and the wider set, the share of each wave that is the gentle
 * windward rise, and the crest height as a share of the wavelength (0.045 gives a windward slope of about 0.1
 * and a lee face of about 0.22: a low sun picks them out without striping the slope).
 */
export const RIPPLES = { nearM: 1.5, midM: 4.8, rise: 0.7, height: 0.045 } as const;

/** Wind direction on the snow (unit, x and z): from a little south of west, as the ripples face. */
export const WIND_DIR: readonly [number, number] = [0.958, 0.287];

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function smoothDeriv(e0: number, e1: number, x: number): number {
  const t = (x - e0) / (e1 - e0);
  if (t <= 0 || t >= 1) return 0;
  return (6 * t * (1 - t)) / (e1 - e0);
}

/**
 * One wind ripple across its wavelength, f in [0, 1): a long gentle rise to the crest at `rise`, then a
 * short steep lee face, 0 with zero slope at both ends so ripple after ripple joins smoothly.
 * Returns [height (0..1), d height / d f]. GLSL twin: RIPPLE_GLSL.
 */
export function rippleProfile(f: number, rise: number = RIPPLES.rise): [number, number] {
  const a = smooth(0, rise, f);
  const b = 1 - smooth(rise, 1, f);
  const da = smoothDeriv(0, rise, f);
  const db = -smoothDeriv(rise, 1, f);
  return [a * b, da * b + a * db];
}

/** GLSL twin of rippleProfile: vec2(height, d height / d f). */
export const RIPPLE_GLSL = /* glsl */ `
vec2 stzRipple(float f) {
  const float R = ${RIPPLES.rise.toFixed(3)};
  float ta = clamp(f / R, 0.0, 1.0);
  float tb = clamp((f - R) / (1.0 - R), 0.0, 1.0);
  float a = ta * ta * (3.0 - 2.0 * ta);
  float b = 1.0 - tb * tb * (3.0 - 2.0 * tb);
  float da = 6.0 * ta * (1.0 - ta) / R;
  float db = -6.0 * tb * (1.0 - tb) / (1.0 - R);
  return vec2(a * b, da * b + a * db);
}
`;

/**
 * Conifer shading: how far the normal bends towards the crown's rounded volume (0 none, 1 all), that volume's
 * outward and upward parts, how dark the bottom of the crown is against its top, and how strongly sun comes
 * through the needles when the tree stands against the light.
 */
export const TREE_SOFT = { volume: 0.55, outward: 0.8, up: 0.6, baseShade: 0.6, backlight: 0.9 } as const;

/** Sky glow around the sun: wide halo, tight aureole, their strengths, and how much the zenith deepens. */
export const SKY_GLOW = { wide: 6, tight: 90, wideGain: 0.55, tightGain: 1.6, zenithDeepen: 0.32, warm: [1.0, 0.82, 0.6] } as const;

/**
 * The glow added around the sun, as a multiple of the sky's own radiance there, at angle `cosAngle`
 * (cosine of the angle between the view and the sun). GLSL twin inside skyGlow.ts and the aerial glow.
 */
export function sunGlow(cosAngle: number): number {
  const c = Math.max(0, cosAngle);
  return SKY_GLOW.wideGain * c ** SKY_GLOW.wide + SKY_GLOW.tightGain * c ** SKY_GLOW.tight;
}

/** GLSL twin of sunGlow (the same exponents and gains). */
export const SUN_GLOW_GLSL = /* glsl */ `
float stzSunGlow(float c) {
  c = max(c, 0.0);
  return ${SKY_GLOW.wideGain.toFixed(3)} * pow(c, ${SKY_GLOW.wide.toFixed(1)}) + ${SKY_GLOW.tightGain.toFixed(3)} * pow(c, ${SKY_GLOW.tight.toFixed(1)});
}
`;

/** A palette colour as a GLSL vec3 literal. */
export function glslRgb(c: Rgb): string {
  return `vec3(${c[0].toFixed(4)}, ${c[1].toFixed(4)}, ${c[2].toFixed(4)})`;
}
