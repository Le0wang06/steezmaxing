// Physically based sky: single scattering by air (Rayleigh) and haze (Mie)
// in a spherical atmosphere, after wwwtyro/glsl-atmosphere (Unlicense) and
// GPU Gems 2 chapter 16, plus the ozone absorption layer of Bruneton's and
// Hillaire's models (without it a low sun gives an olive horizon). The sun never moves in steezmaxing, so the sky is
// evaluated once, on the CPU, into a small table (a "sky-view LUT" in
// Hillaire's terms) that the sky dome, the aerial perspective on the terrain
// and the light colours all read. One model, so haze, sky and sunlight agree.
//
// Pure TypeScript: unit tested in Node.

export type RGB = [number, number, number];
export type Dir = readonly [number, number, number];

export const PLANET_RADIUS = 6_371e3;
export const ATMOSPHERE_RADIUS = 6_471e3;
const RAYLEIGH: RGB = [5.5e-6, 13.0e-6, 22.4e-6];
/** Haze: clear alpine air on a fine winter day (sea-level haze runs 2 to 3 times this). */
const MIE = 2.6e-6;
const RAYLEIGH_H = 8e3;
const MIE_H = 1.2e3;
const MIE_G = 0.758;
/** Ozone absorption at peak density (Bruneton 2017 / Hillaire 2020 constants), per metre. */
const OZONE: RGB = [0.65e-6, 1.881e-6, 0.085e-6];
/** Ozone density: a tent peaking at 25 km, zero below 10 km and above 40 km. */
function ozoneDensity(h: number): number {
  return Math.max(0, 1 - Math.abs(h - 25e3) / 15e3);
}
export const SUN_INTENSITY = 22;
const PRIMARY_STEPS = 16;
const LIGHT_STEPS = 8;

/** Distances along a ray from `o` (relative to the planet centre) to a sphere of radius r, or null. */
function raySphere(o: Dir, d: Dir, r: number): [number, number] | null {
  const b = 2 * (o[0] * d[0] + o[1] * d[1] + o[2] * d[2]);
  const c = o[0] * o[0] + o[1] * o[1] + o[2] * o[2] - r * r;
  const disc = b * b - 4 * c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  return [(-b - s) / 2, (-b + s) / 2];
}

/** Optical depth (Rayleigh, Mie, ozone density integrals) from a point to the top of the atmosphere along d; null if the planet blocks it. */
function opticalDepthToSpace(p: Dir, d: Dir): [number, number, number] | null {
  const ground = raySphere(p, d, PLANET_RADIUS);
  if (ground && ground[0] > 0) return null;
  const hit = raySphere(p, d, ATMOSPHERE_RADIUS);
  if (!hit) return [0, 0, 0];
  const len = hit[1];
  const ds = len / LIGHT_STEPS;
  let odR = 0;
  let odM = 0;
  let odO = 0;
  for (let k = 0; k < LIGHT_STEPS; k++) {
    const t = (k + 0.5) * ds;
    const h = Math.hypot(p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t) - PLANET_RADIUS;
    odR += Math.exp(-h / RAYLEIGH_H) * ds;
    odM += Math.exp(-h / MIE_H) * ds;
    odO += ozoneDensity(h) * ds;
  }
  return [odR, odM, odO];
}

function extinction(c: number, odR: number, odM: number, odO: number): number {
  return (RAYLEIGH[c] ?? 0) * odR + MIE * 1.1 * odM + (OZONE[c] ?? 0) * odO;
}

/** Radiance of the sky seen from altitude `alt` metres in direction `dir` (both unit vectors, y up). */
export function skyRadiance(dir: Dir, sunDir: Dir, alt: number): RGB {
  const o: Dir = [0, PLANET_RADIUS + alt, 0];
  const atm = raySphere(o, dir, ATMOSPHERE_RADIUS);
  if (!atm) return [0, 0, 0];
  let tEnd = atm[1];
  const ground = raySphere(o, dir, PLANET_RADIUS);
  if (ground && ground[0] > 0) tEnd = Math.min(tEnd, ground[0]);
  const ds = tEnd / PRIMARY_STEPS;
  const mu = dir[0] * sunDir[0] + dir[1] * sunDir[1] + dir[2] * sunDir[2];
  const mumu = mu * mu;
  const gg = MIE_G * MIE_G;
  const pR = (3 / (16 * Math.PI)) * (1 + mumu);
  const pM = (3 / (8 * Math.PI)) * ((1 - gg) * (mumu + 1)) / (Math.pow(1 + gg - 2 * mu * MIE_G, 1.5) * (2 + gg));
  const sumR: RGB = [0, 0, 0];
  const sumM: RGB = [0, 0, 0];
  let odR = 0;
  let odM = 0;
  let odO = 0;
  for (let k = 0; k < PRIMARY_STEPS; k++) {
    const t = (k + 0.5) * ds;
    const p: Dir = [o[0] + dir[0] * t, o[1] + dir[1] * t, o[2] + dir[2] * t];
    const h = Math.hypot(p[0], p[1], p[2]) - PLANET_RADIUS;
    const dR = Math.exp(-h / RAYLEIGH_H) * ds;
    const dM = Math.exp(-h / MIE_H) * ds;
    odR += dR;
    odM += dM;
    odO += ozoneDensity(h) * ds;
    const light = opticalDepthToSpace(p, sunDir);
    if (!light) continue;
    for (let c = 0; c < 3; c++) {
      const att = Math.exp(-extinction(c, odR + light[0], odM + light[1], odO + light[2]));
      sumR[c] = (sumR[c] ?? 0) + dR * att;
      sumM[c] = (sumM[c] ?? 0) + dM * att;
    }
  }
  return [0, 1, 2].map((c) => SUN_INTENSITY * (pR * (RAYLEIGH[c] ?? 0) * (sumR[c] ?? 0) + pM * MIE * (sumM[c] ?? 0))) as RGB;
}

/** Fraction of sunlight reaching altitude `alt` along the sun direction, per channel. */
export function sunTransmittance(sunDir: Dir, alt: number): RGB {
  const od = opticalDepthToSpace([0, PLANET_RADIUS + alt, 0], sunDir);
  if (!od) return [0, 0, 0];
  return [0, 1, 2].map((c) => Math.exp(-extinction(c, od[0], od[1], od[2]))) as RGB;
}

// Sky table layout: u = azimuth (wraps), v = elevation, squeezed towards the
// horizon where the colour changes fastest. Elevations below LUT_MIN_ELEV
// read the bottom row.
export const LUT_WIDTH = 96;
export const LUT_HEIGHT = 48;
export const LUT_MIN_ELEV = -0.06;

export function lutDirection(u: number, v: number): Dir {
  const elev = LUT_MIN_ELEV + v * v * (Math.PI / 2 - LUT_MIN_ELEV);
  const az = (u - 0.5) * 2 * Math.PI;
  const c = Math.cos(elev);
  return [Math.cos(az) * c, Math.sin(elev), Math.sin(az) * c];
}

/** Inverse of lutDirection (the same formula the shaders use). */
export function lutCoord(dir: Dir): [number, number] {
  const elev = Math.asin(Math.max(-1, Math.min(1, dir[1])));
  const v = Math.sqrt(Math.max(0, Math.min(1, (elev - LUT_MIN_ELEV) / (Math.PI / 2 - LUT_MIN_ELEV))));
  const u = Math.atan2(dir[2], dir[0]) / (2 * Math.PI) + 0.5;
  return [u, v];
}

/** GLSL for lutCoord, kept next to the TypeScript it mirrors. */
export const LUT_COORD_GLSL = /* glsl */ `
vec2 stzSkyUv(vec3 d) {
  float elev = asin(clamp(d.y, -1.0, 1.0));
  float v = sqrt(clamp((elev - (${LUT_MIN_ELEV.toFixed(4)})) / (1.5707963 - (${LUT_MIN_ELEV.toFixed(4)})), 0.0, 1.0));
  float u = atan(d.z, d.x) * 0.15915494 + 0.5;
  // Sample texel centres in v so the bottom and top rows are not blended with the wrap.
  v = (v * ${(LUT_HEIGHT - 1).toFixed(1)} + 0.5) / ${LUT_HEIGHT.toFixed(1)};
  return vec2(u, v);
}
`;

export interface SkyTable {
  /** RGBA float radiance, LUT_WIDTH x LUT_HEIGHT, row 0 = lowest elevation. */
  readonly data: Float32Array;
  /** Cosine-weighted mean radiance of the upper hemisphere (sky light on flat ground, per steradian). */
  readonly ambient: RGB;
  /** Mean radiance just above the horizon, all round (with the horizon gain). */
  readonly horizon: RGB;
  readonly sunTransmittance: RGB;
}

/**
 * Single scattering leaves the low sky yellow-green (blue is scattered out
 * over a 300 km horizontal path and nothing scatters it back). Multiple
 * scattering, which Hillaire's model adds with its own table, whitens and
 * cools that band; this approximates its look by pulling the low sky towards
 * a pale blue of the same luminance. The blue is stronger than the eye sees,
 * because tone mapping takes much of the colour out of a bright sky: with (0.9, 0.98,
 * 1.12) the horizon came out a neutral grey under AgX (sRGB 192, 195, 197). Tuned under AgX and kept under
 * ACES (fun/graphics), where the dome's designed ramp (sky.ts SKY_LOOK) sets the hue above the horizon band.
 */
export const LOW_SKY_TINT: RGB = [0.78, 0.95, 1.38];

export function multipleScatterLook(c: RGB, elevSin: number): RGB {
  const t = Math.min(1, Math.max(0, elevSin / 0.35));
  const w = 0.65 * (1 - t * t * (3 - 2 * t));
  const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const tint = LOW_SKY_TINT;
  return [0, 1, 2].map((k) => (c[k] ?? 0) * (1 - w) + lum * (tint[k] ?? 1) * w) as RGB;
}

/**
 * Single scattering also leaves the low sky too dark. A snowfield sends most of the light back up
 * into the air, which scatters it again, so the horizon of a clear alpine day is a bright pale blue,
 * and distant ridges fade towards that rather than towards a grey darker than the snow. The table's
 * low band is brightened by up to HORIZON_GAIN at the horizon, easing to none by about 20 degrees up.
 * The sky light (`ambient`) is taken before the gain: AMBIENT_BOOST in world.ts already stands for
 * the light bounced off the snow.
 */
export const HORIZON_GAIN = 1.6;

/** The horizon brightening for a direction whose elevation has sine `elevSin`. */
export function horizonGain(elevSin: number): number {
  const t = Math.min(1, Math.max(0, elevSin / 0.34));
  return 1 + (HORIZON_GAIN - 1) * (1 - t * t * (3 - 2 * t));
}

/**
 * How far the sun's colour is pulled towards SUN_WHITE at equal luminance. Through 15-20 degrees of air
 * the model's sunlight is salmon (1, 0.81, 0.74): ozone takes out some green, so the hue leans pink,
 * and pink light on snow beside a blue shade reads magenta (sunlit snow measured sRGB 205, 202, 204).
 * The eye, like a camera's white balance, adapts to the light that dominates a snowfield, so sunlit
 * snow should read white with a little yellow warmth. The shade keeps its blue (the sky light is
 * left as the model gives it); the sun side is warm, never cream or beige.
 */
export const SUN_WHITE_BALANCE = 0.7;
/** The warm white the low sun is balanced towards (max channel 1): a yellow lean, not pink. */
export const SUN_WHITE: RGB = [1, 0.965, 0.87];

function luminance(c: RGB): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** Sunlight colour from the transmittance, white-balanced towards SUN_WHITE by SUN_WHITE_BALANCE at equal luminance. */
export function sunLightColour(transmittance: RGB): RGB {
  const tl = Math.max(1e-6, transmittance[0], transmittance[1], transmittance[2]);
  const c: RGB = [transmittance[0] / tl, transmittance[1] / tl, transmittance[2] / tl];
  const k = luminance(c) / luminance(SUN_WHITE);
  return c.map((v, i) => v + ((SUN_WHITE[i] ?? 1) * k - v) * SUN_WHITE_BALANCE) as RGB;
}

export function buildSkyTable(sunDir: Dir, alt: number): SkyTable {
  const data = new Float32Array(LUT_WIDTH * LUT_HEIGHT * 4);
  const ambient: RGB = [0, 0, 0];
  const horizon: RGB = [0, 0, 0];
  let wSum = 0;
  let hCount = 0;
  for (let j = 0; j < LUT_HEIGHT; j++) {
    const v = j / (LUT_HEIGHT - 1);
    for (let i = 0; i < LUT_WIDTH; i++) {
      const u = (i + 0.5) / LUT_WIDTH;
      const dir = lutDirection(u, v);
      const c = multipleScatterLook(skyRadiance(dir, sunDir, alt), dir[1]);
      const gain = horizonGain(dir[1]);
      const o = (j * LUT_WIDTH + i) * 4;
      data[o] = c[0] * gain;
      data[o + 1] = c[1] * gain;
      data[o + 2] = c[2] * gain;
      data[o + 3] = 1;
      if (dir[1] > 0) {
        // Solid angle of a cell is proportional to cos(elev) d(elev); d(elev)/dv = 2v (range); weight by cos(theta) = sin(elev) too.
        const w = dir[1] * Math.cos(Math.asin(dir[1])) * 2 * Math.max(v, 1e-3);
        for (let k = 0; k < 3; k++) ambient[k] = (ambient[k] ?? 0) + (c[k] ?? 0) * w;
        wSum += w;
      }
      if (j === 1) {
        for (let k = 0; k < 3; k++) horizon[k] = (horizon[k] ?? 0) + (c[k] ?? 0) * gain;
        hCount++;
      }
    }
  }
  for (let k = 0; k < 3; k++) {
    ambient[k] = (ambient[k] ?? 0) / Math.max(wSum, 1e-9);
    horizon[k] = (horizon[k] ?? 0) / Math.max(hCount, 1);
  }
  return { data, ambient, horizon, sunTransmittance: sunTransmittance(sunDir, alt) };
}
