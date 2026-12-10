// A cloud deck for the sky: soft fair-weather cumulus in banks with clear sky between them, and a few
// high cirrus wisps above, drawn by the sky glow pass (src/environment/skyGlow.ts), which only shades sky
// pixels. Each view ray is projected onto a flat deck some way above the eye; a few octaves of value noise
// give the shape, a second look one step towards the sun gives the self-shadow (lit tops, grey-blue
// bellies), and the deck thins out and fades into the haze towards the horizon, where the projection
// compresses the noise. Every octave fades out by its screen size before it can shimmer.
//
// The light on the clouds comes from the same sky model as everything else (World.setSky): the sun's
// colour and strength for the lit side, the sky light for the shade. Pure strings and numbers here, so the
// constants are unit tested in Node.

/**
 * The deck: height above the eye in kilometres (sets how fast clouds shrink towards the horizon), the
 * noise scale (cells per kilometre on the deck), how much of the sky is covered (0..1, before the bank
 * field), how soft the edges are, how dark the bellies go against the lit tops, and how far the deck
 * drifts (km per second, along the wind).
 */
export const CLOUDS = {
  heightKm: 2.2,
  scale: 0.24,
  coverage: 0.34,
  softness: 0.2,
  belly: 0.5,
  driftKmPerS: 0.006,
  /** High cirrus: brightness against the cumulus, and its noise scale (stretched along the wind). */
  cirrus: 0.32,
  cirrusScale: 0.09,
} as const;

/** The wind the clouds drift with (unit x, z): the same westerly the snow's ripples face. */
export const CLOUD_WIND: readonly [number, number] = [0.958, 0.287];

/**
 * GLSL for the cloud deck. Needs `uCloudSun`, `uCloudShade` (vec3, scene units) and `uCloudTime` (seconds)
 * declared by the including shader, and returns vec4(premultiplied colour, coverage) for a view direction.
 */
export const CLOUD_GLSL = /* glsl */ `
float stzCloudHash(vec2 p) {
  p = fract(p * vec2(233.34, 851.73));
  p += dot(p, p + 23.45);
  return fract(p.x * p.y);
}
float stzCloudNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(stzCloudHash(i), stzCloudHash(i + vec2(1.0, 0.0)), u.x),
             mix(stzCloudHash(i + vec2(0.0, 1.0)), stzCloudHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
// Five octaves, each faded out once a pixel spans its cells (fw: deck units per pixel at octave 1).
float stzCloudFbm(vec2 p, float fw, int octaves) {
  float v = 0.0;
  float amp = 0.5;
  float freq = 1.0;
  float norm = 0.0;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  for (int k = 0; k < 5; k++) {
    if (k >= octaves) break;
    float keep = 1.0 - smoothstep(0.25, 0.6, fw * freq);
    v += amp * mix(0.5, stzCloudNoise(p), keep);
    norm += amp;
    p = rot * p * 2.07 + 13.7;
    amp *= 0.5;
    freq *= 2.07;
  }
  return v / norm;
}
vec4 stzClouds(vec3 dir, vec3 sunDir) {
  if (dir.y <= 0.004) return vec4(0.0);
  vec2 wind = vec2(${CLOUD_WIND[0].toFixed(3)}, ${CLOUD_WIND[1].toFixed(3)});
  // Where the ray meets the deck, in km from under the eye; the deck slides along the wind.
  vec2 deck = dir.xz / max(dir.y, 0.03) * ${CLOUDS.heightKm.toFixed(2)} + wind * uCloudTime * ${CLOUDS.driftKmPerS.toFixed(4)};
  vec2 p = deck * ${CLOUDS.scale.toFixed(3)};
  float fw = length(fwidth(p));
  // Banks: a broad field decides where clouds gather, so there is open blue between them.
  float bank = stzCloudNoise(deck * 0.035 + 3.1) * 0.65 + stzCloudNoise(deck * 0.09 + 8.7) * 0.35;
  // The fbm sits near 0.5 with a narrow spread; stretch it so cores go solid and gaps go clear.
  float shape = (stzCloudFbm(p, fw, 5) - 0.5) * 2.2 + 0.5;
  float cover = ${CLOUDS.coverage.toFixed(3)} + (bank - 0.5) * 0.7;
  float thr = 1.0 - cover;
  float dens = smoothstep(thr - 0.02, thr + ${CLOUDS.softness.toFixed(3)}, shape);
  // Self-shadow: the cloud a step towards the sun; denser there means this side is in the cloud's own shade.
  vec2 toSun = normalize(sunDir.xz + vec2(1e-4)) * 0.22;
  float ahead = (stzCloudFbm(p + toSun, fw, 3) - 0.5) * 2.2 + 0.5;
  float lit = clamp(0.62 + (shape - ahead) * 1.6, 0.0, 1.0);
  // Thick middles are darker underneath than thin edges, which the sun shines through.
  float core = smoothstep(thr + 0.08, thr + 0.4, shape);
  lit *= 1.0 - ${CLOUDS.belly.toFixed(3)} * core * (1.0 - smoothstep(0.2, 0.6, dir.y));
  float sunC = max(dot(dir, sunDir), 0.0);
  // The thin edges glow near the sun (light scattered forward through the droplets): a silver lining.
  float lining = pow(sunC, 12.0) * (1.0 - core) * 2.4;
  vec3 col = uCloudShade * (0.7 + 0.3 * shape) + uCloudSun * (lit + lining);
  // High cirrus: faint streaks drawn out along the wind, far above the cumulus.
  vec2 cq = deck * ${CLOUDS.cirrusScale.toFixed(3)} * 0.5;
  vec2 along = vec2(dot(cq, wind), dot(cq, vec2(-wind.y, wind.x)) * 4.0);
  float ci = stzCloudFbm(along + 41.0, length(fwidth(along)), 4);
  float cirrus = smoothstep(0.55, 0.85, ci) * smoothstep(0.08, 0.35, dir.y) * ${CLOUDS.cirrus.toFixed(3)} * (1.0 - dens);
  // The deck thins towards the horizon, where the projection piles the noise up, and fades into the haze.
  float fade = smoothstep(0.015, 0.16, dir.y);
  dens *= fade;
  float a = clamp(dens + cirrus, 0.0, 1.0);
  vec3 premul = col * dens + (uCloudSun * 0.9 + uCloudShade) * cirrus;
  return vec4(premul, a);
}
`;
