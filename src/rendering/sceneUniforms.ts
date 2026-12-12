// Uniforms shared by every world material (terrain, backdrop, trees, sky).
// They are the same { value } objects in every material, so one write updates
// them all.

import { Color, Vector2, Vector3, Vector4, type Texture } from 'three';
import { SKY_GLOW, SUN_GLOW_GLSL } from '../environment/artStyle.ts';
import { LUT_COORD_GLSL } from './atmosphere.ts';

const sunDir = { value: new Vector3(0, 1, 0) };

export const sceneUniforms = {
  /** Sky radiance table (see atmosphere.ts). */
  uSky: { value: null as Texture | null },
  /** Radiance units of the sky table to scene units. */
  uSkyScale: { value: 0.25 },
  /** Unit vector towards the sun. */
  uSunDir: sunDir,
  /** The same vector under the name the aerial perspective declares (materials declare uSunDir themselves). */
  uAerialSun: sunDir,
  /** 1 where the stylised sun glow is drawn (the sky glow and the haze towards the sun), 0 on the low level, which draws no sky glow. */
  uSunGlow: { value: 1 },
  /**
   * The sun light is dimmed by the baked shadow at the rider (so the rider and
   * other plain materials go dark in a mountain's shadow); materials that
   * apply the baked shadow themselves multiply by this to undo that dimming.
   */
  uSunScale: { value: 1 },
  /** Height fog: x density (1/m) at y = z metres, y = 1 / scale height (1/m), z base altitude, w strength multiplier. */
  uFog: { value: new Vector4(2.2e-5, 1 / 1500, 2000, 1) },
  /**
   * Mid-ground haze, on top of the height fog: x optical depth it reaches, y distance (m) it reaches most of
   * that by. The height fog is thin near the eye (a tree 400 m off gained about 3 levels), so the middle
   * distance read as hard as the foreground; this lifts it about a tenth of the way to the sky's colour,
   * the near snow (tens of metres) barely at all. Scaled by uFog.w with the fog.
   */
  uMidHaze: { value: new Vector2(0.32, 560) },
  /**
   * Extra saturation of the haze (the aerial in-scatter and the low sky), for the path with no grade
   * pass (low), which has no blue lift after tone mapping (post.ts BLUE_LIFT): without it the distance and the
   * horizon go grey there. 0 on the graded paths.
   */
  uHazeSat: { value: 0 },
  /** Sunlight on the cloud deck's lit side (scene units; World.setSky, from the sky model's sun). */
  uCloudSun: { value: new Color(1, 0.97, 0.9) },
  /** Sky light on the cloud deck's shaded side (scene units). */
  uCloudShade: { value: new Color(0.25, 0.3, 0.4) },
  /** Seconds, for the cloud deck's drift (World.render). */
  uCloudTime: { value: 0 },
};

/** uHazeSat on the direct path: about what the grade's blue lift does to the horizon. */
export const DIRECT_HAZE_SAT = 0.9;

export type SceneUniforms = typeof sceneUniforms;

/**
 * Aerial perspective: transmittance through exponential height fog
 * (analytic integral, after Inigo Quilez's "better fog"), with the in-scattered
 * light taken from the sky table in the view direction, so distant ridges fade
 * into exactly the sky behind them, plus the stylised sun glow the sky carries
 * (src/environment/skyGlow.ts), so they warm towards the sun.
 */
export const AERIAL_GLSL = /* glsl */ `
uniform sampler2D uSky;
uniform float uSkyScale;
uniform vec4 uFog;
uniform vec2 uMidHaze;
uniform float uHazeSat;
uniform vec3 uAerialSun;
uniform float uSunGlow;
${LUT_COORD_GLSL}
${SUN_GLOW_GLSL}
vec3 stzHazeSat(vec3 c) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return max(mix(vec3(l), c, 1.0 + uHazeSat), 0.0);
}
float stzFogDepth(vec3 camPos, vec3 dir, float dist) {
  float a = uFog.x * exp(-uFog.y * (camPos.y - uFog.z));
  float k = dir.y * uFog.y;
  float depth = abs(k) < 1e-5 ? a * dist : a * (1.0 - exp(-k * dist)) / k;
  depth = max(depth, 0.0) + uMidHaze.x * (1.0 - exp(-dist / max(uMidHaze.y, 1.0)));
  return depth * uFog.w;
}
vec3 stzAerial(vec3 color, vec3 worldPos) {
  vec3 toFrag = worldPos - cameraPosition;
  float dist = length(toFrag);
  vec3 dir = toFrag / max(dist, 1e-3);
  float depth = stzFogDepth(cameraPosition, dir, dist);
  // Air scatters blue more than red, so distance shifts colour as well as fading it.
  vec3 trans = exp(-depth * vec3(0.7, 0.92, 1.3));
  vec3 skyDir = normalize(vec3(dir.x, max(dir.y, 0.015), dir.z));
  vec3 inscatter = stzHazeSat(texture2D(uSky, stzSkyUv(skyDir)).rgb * uSkyScale);
  // Haze towards the sun glows warm, as the sky behind it does (the stylised glow, skyGlow.ts), so a ridge
  // against the sun fades into the same glow.
  float glowL = dot(inscatter, vec3(0.2126, 0.7152, 0.0722));
  inscatter += (inscatter * 0.35 + glowL * 0.65) * vec3(${SKY_GLOW.warm.map((v) => v.toFixed(3)).join(', ')}) * stzSunGlow(dot(skyDir, uAerialSun)) * uSunGlow;
  return color * trans + inscatter * (1.0 - trans);
}
`;
