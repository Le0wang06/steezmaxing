// Terrain shading: MeshStandardMaterial (sun, sky light and the rider's
// shadow map all work) with the surface replaced per pixel.
//
// Streamed tiles read their baked detail texture (full-resolution normal,
// ambient occlusion, the terrain's own cast shadow) and canopy cover, so a
// distant level-of-detail mesh is lit exactly like the full mesh. The zoom-10
// backdrop carries the same terms per vertex and sinks under the streamed
// tiles wherever the coverage mask says they are drawn.
//
// Colour: snow on ground gentler than ~40 degrees, rock on steeper faces with
// a noisy boundary; forest canopy where the tree meshes have faded out; a
// fine wind-ripple normal and restrained sparkle near the camera; aerial
// perspective from the shared sky table instead of three's fog.

import { MeshStandardMaterial, Vector2, type Texture } from 'three';
import { AERIAL_GLSL, sceneUniforms } from './sceneUniforms.ts';
import { TRAIL_RES, trailUniforms } from './snowTrails.ts';

const NOISE_GLSL = /* glsl */ `
float stz_hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float stz_hash3(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float stz_noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = stz_hash(i);
  float b = stz_hash(i + vec2(1.0, 0.0));
  float c = stz_hash(i + vec2(0.0, 1.0));
  float d = stz_hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
// Value noise with its analytic gradient (iq): returns (value, d/dx, d/dy).
vec3 stz_noised(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float a = stz_hash(i);
  float b = stz_hash(i + vec2(1.0, 0.0));
  float c = stz_hash(i + vec2(0.0, 1.0));
  float d = stz_hash(i + vec2(1.0, 1.0));
  float k1 = b - a;
  float k2 = c - a;
  float k4 = a - b - c + d;
  return vec3(a + k1 * u.x + k2 * u.y + k4 * u.x * u.y, du * vec2(k1 + k4 * u.y, k2 + k4 * u.x));
}
// Gradient of a few octaves of rotated value noise, in units of the input.
vec2 stz_fbmGrad(vec2 p, int octaves) {
  vec2 g = vec2(0.0);
  float amp = 0.5;
  float freq = 1.0;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  mat2 acc = mat2(1.0);
  for (int k = 0; k < 4; k++) {
    if (k >= octaves) break;
    vec3 n = stz_noised(p);
    g += amp * freq * (n.yz * acc);
    p = rot * p * 2.03 + 17.1;
    acc = acc * rot;
    amp *= 0.5;
    freq *= 2.03;
  }
  return g;
}
float stz_fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int k = 0; k < 4; k++) {
    v += amp * stz_noise(p);
    p = p * 2.03 + 17.1;
    amp *= 0.5;
  }
  return v;
}
`;

export type TerrainKind = 'tile' | 'far';

export interface TerrainMaterialOptions {
  readonly kind: TerrainKind;
  /** Cheaper shading for the low quality level. */
  readonly low: boolean;
  /** Altitude of the tree line in metres. */
  readonly treeLine: number;
  /** Distances (m) over which streamed tree meshes thin out; canopy colour takes over across this band. */
  readonly treeFade: Vector2;
}

export interface TileMaterialInputs {
  readonly detail: Texture;
  readonly canopy: Texture;
  /** World x, z of the tile's first pixel. */
  readonly origin: Vector2;
  /** Metres per pixel. */
  readonly spacing: number;
}

export interface FarMaterialInputs {
  /** One texel per zoom-13 tile; red > 0.5 where a streamed tile is drawn. */
  readonly cover: Texture;
  /** World x, z of the mask's texel (0, 0) corner, and the tile edge in metres. */
  readonly coverOrigin: Vector2;
  readonly tileMetres: number;
  readonly coverSize: number;
}

/** How far below the streamed tiles the backdrop sinks where they are drawn. */
export const FAR_SINK_M = 320;

export function createTerrainMaterial(
  options: TerrainMaterialOptions,
  inputs: { tile?: TileMaterialInputs; far?: FarMaterialInputs },
): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
  material.fog = false;
  const isTile = options.kind === 'tile';
  material.defines = {
    ...(isTile ? { STZ_TILE: '' } : { STZ_FAR: '' }),
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sceneUniforms, trailUniforms);
    shader.uniforms['uTreeLine'] = { value: options.treeLine };
    shader.uniforms['uTreeFade'] = { value: options.treeFade };
    if (inputs.tile) {
      shader.uniforms['uDetail'] = { value: inputs.tile.detail };
      shader.uniforms['uCanopy'] = { value: inputs.tile.canopy };
      shader.uniforms['uTileOrigin'] = { value: inputs.tile.origin };
      shader.uniforms['uInvSpacing'] = { value: 1 / inputs.tile.spacing };
    }
    if (inputs.far) {
      shader.uniforms['uCover'] = { value: inputs.far.cover };
      shader.uniforms['uCoverOrigin'] = { value: inputs.far.coverOrigin };
      shader.uniforms['uCoverTile'] = { value: inputs.far.tileMetres };
      shader.uniforms['uCoverSize'] = { value: inputs.far.coverSize };
    }
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
varying vec3 vStzWorldPos;
#ifdef STZ_FAR
attribute vec4 stzLight;
varying vec4 vStzLight;
uniform sampler2D uCover;
uniform vec2 uCoverOrigin;
uniform float uCoverTile;
uniform float uCoverSize;
#endif`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
#ifdef STZ_FAR
{
  vStzLight = stzLight;
  ivec2 ci = ivec2(floor((transformed.xz - uCoverOrigin) / uCoverTile));
  int cs = int(uCoverSize);
  if (ci.x >= 0 && ci.y >= 0 && ci.x < cs && ci.y < cs && texelFetch(uCover, ci, 0).r > 0.5) {
    transformed.y -= ${FAR_SINK_M.toFixed(1)};
  }
}
#endif`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vStzWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
varying vec3 vStzWorldPos;
uniform float uTreeLine;
uniform vec2 uTreeFade;
uniform vec3 uSunDir;
uniform float uSunScale;
#ifdef STZ_TILE
uniform sampler2D uDetail;
uniform sampler2D uCanopy;
uniform vec2 uTileOrigin;
uniform float uInvSpacing;
#endif
#ifdef STZ_FAR
varying vec4 vStzLight;
#endif
#ifdef STZ_TRAILS
uniform sampler2D uTrail;
uniform vec2 uTrailOrigin;
uniform float uTrailSize;
uniform float uTrailOn;
#endif
${NOISE_GLSL}
${AERIAL_GLSL}
vec3 stzN;      // world normal from the bake
float stzAo;
float stzSun;
float stzCanopy;
float stzSnow;`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
{
#ifdef STZ_TILE
  vec2 px = (vStzWorldPos.xz - uTileOrigin) * uInvSpacing;
  vec4 det = texture2D(uDetail, (px + 0.5) / 257.0);
  stzN = vec3(det.r, sqrt(max(0.0, 1.0 - det.r * det.r - det.g * det.g)), det.g);
  stzAo = det.b;
  stzSun = det.a;
  stzCanopy = texture2D(uCanopy, (px * 0.5 + 0.5) / 129.0).r;
#else
  stzN = normalize(vNormal);
  stzN = normalize((vec4(stzN, 0.0) * viewMatrix).xyz);
  stzAo = vStzLight.x;
  stzSun = vStzLight.y;
  stzCanopy = vStzLight.z;
#endif
  vec2 wp = vStzWorldPos.xz;
  float dist = length(vStzWorldPos - cameraPosition);
  float up = stzN.y;
  // Large-scale variation in metres: wind loading, old avalanche paths, sun crust.
  float broad = stz_noise(wp * 0.0021) * 0.6 + stz_noise(wp * 0.0093) * 0.4;
#ifdef STZ_LOW
  float mid = 0.5;
  float fine = 0.5;
#else
  float midFade = 1.0 - smoothstep(1800.0, 7000.0, dist);
  float mid = mix(0.5, stz_fbm(wp * 0.04), midFade);
  float fine = mix(0.5, stz_noise(wp * 0.7), 1.0 - smoothstep(50.0, 300.0, dist));
#endif
  // Snow holds to roughly 38-46 degrees; the boundary wanders with noise and,
  // high up, wind strips more of it.
  float altitude = smoothstep(uTreeLine + 300.0, uTreeLine + 1500.0, vStzWorldPos.y);
  float jitter = (broad - 0.5) * 0.12 + (mid - 0.5) * 0.10 + altitude * 0.03;
  float rockFull = 0.66 + jitter;
  float rockStart = 0.83 + jitter;
  float rock = 1.0 - smoothstep(rockFull, rockStart, up);
  // Wind-scoured patches show a little rock on steepish ground.
  rock = max(rock, smoothstep(0.74, 0.9, mid) * (1.0 - smoothstep(0.8, 0.9, up)) * 0.75);
  stzSnow = 1.0 - rock;
  vec3 snow = vec3(0.93, 0.95, 0.98) * (0.965 + 0.035 * fine) - vec3(0.025, 0.02, 0.0) * (broad - 0.5);
  float strataFade = 1.0 - smoothstep(300.0, 1400.0, dist);
  float strata = mix(0.5, 0.5 + 0.5 * sin(vStzWorldPos.y * 0.31 + broad * 9.0), strataFade);
  vec3 rockDark = vec3(0.13, 0.12, 0.115);
  vec3 rockLight = vec3(0.34, 0.31, 0.28);
  vec3 rockCol = mix(rockDark, rockLight, clamp(mid * 0.7 + strata * 0.35 + fine * 0.15 + (broad - 0.5) * 0.4 - 0.1, 0.0, 1.0));
  // Snow lodged on ledges of the rock.
  float ledge = smoothstep(0.5, 0.72, up) * smoothstep(0.5, 0.8, fine * 0.5 + mid * 0.6);
  rockCol = mix(rockCol, snow * 0.8, ledge * 0.55);
  diffuseColor.rgb = mix(snow, rockCol, rock);
  // Forest canopy where the streamed tree meshes have thinned out (and on the backdrop).
#ifdef STZ_TILE
  float canopyShow = smoothstep(uTreeFade.x, uTreeFade.y, dist);
#else
  float canopyShow = 1.0;
#endif
  // Where the tree meshes still stand, the floor between them is shaded snow and needle litter.
  float forest = stzCanopy * mix(0.3, 1.0, canopyShow) * stzSnow;
  vec3 canopyCol = mix(vec3(0.026, 0.046, 0.034), snow * 0.7, 0.1 + 0.08 * broad);
  diffuseColor.rgb = mix(diffuseColor.rgb, canopyCol, forest);
  // Ground under trees seen up close is shaded by them.
  stzAo *= 1.0 - 0.35 * stzCanopy * (1.0 - canopyShow);
#ifdef STZ_TRAILS
  // Tracks: a pressed groove with a darker, bluer floor and small berms, as a normal perturbation.
  if (uTrailOn > 0.5) {
    vec2 tuv = (vStzWorldPos.xz - uTrailOrigin) / uTrailSize;
    float tFade = (1.0 - smoothstep(35.0, 60.0, dist)) * stzSnow;
    if (tFade > 0.0 && tuv.x > 0.002 && tuv.y > 0.002 && tuv.x < 0.998 && tuv.y < 0.998) {
      const float T = 1.0 / ${TRAIL_RES.toFixed(1)};
      float p = texture2D(uTrail, tuv).r;
      vec2 gp = vec2(texture2D(uTrail, tuv + vec2(T, 0.0)).r - texture2D(uTrail, tuv - vec2(T, 0.0)).r,
                     texture2D(uTrail, tuv + vec2(0.0, T)).r - texture2D(uTrail, tuv - vec2(0.0, T)).r) * 0.5;
      vec2 gb = vec2(texture2D(uTrail, tuv + vec2(3.0 * T, 0.0)).r - texture2D(uTrail, tuv - vec2(3.0 * T, 0.0)).r,
                     texture2D(uTrail, tuv + vec2(0.0, 3.0 * T)).r - texture2D(uTrail, tuv - vec2(0.0, 3.0 * T)).r) / 6.0;
      // Surface height d = -1.5 p + 0.5 blur(p): the groove, plus the snow pushed out onto its rims.
      vec2 grad = (-1.5 * gp + 0.5 * gb) / (uTrailSize * T) * tFade;
      // Narrow grooves are only a few texels wide: cap the wall slope so their edges stay soft.
      grad *= min(1.0, 0.9 / max(length(grad), 1e-4));
      stzN = normalize(stzN - vec3(grad.x, 0.0, grad.y));
      float floorAmt = smoothstep(0.004, 0.05, p) * tFade;
      diffuseColor.rgb *= mix(vec3(1.0), vec3(0.83, 0.88, 0.97), floorAmt);
      stzAo *= 1.0 - 0.25 * floorAmt;
    }
  }
#endif
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(0.95, 0.72, stzSnow);`,
      )
      .replace(
        '#include <normal_fragment_begin>',
        /* glsl */ `#include <normal_fragment_begin>
normal = normalize((viewMatrix * vec4(stzN, 0.0)).xyz);
#ifndef STZ_LOW
{
  // Snow surface finer than the 13 m heightmap, as layered normals:
  // drifts and wind-pressed undulation (~8-30 m) out to a kilometre and a half,
  // and wind ripples and grain (~0.5-3 m) close by. Heights stay exact.
  float d = length(vStzWorldPos - cameraPosition);
  vec2 wp = vStzWorldPos.xz;
  vec2 g = vec2(0.0);
  float drift = (1.0 - smoothstep(500.0, 1500.0, d)) * stzSnow;
  if (drift > 0.0) g += stz_fbmGrad(wp * 0.03, 3) * 0.03 * 0.9 * drift;
  float ripple = (1.0 - smoothstep(25.0, 140.0, d)) * stzSnow;
  if (ripple > 0.0) {
    // Ripples run across the wind (here from the west), a little ragged.
    vec2 q = vec2(wp.x * 0.9 + wp.y * 0.25, wp.y * 0.35 - wp.x * 0.1);
    g += stz_fbmGrad(q, 3) * 0.07 * ripple;
  }
  normal = normalize(normal - mat3(viewMatrix) * vec3(g.x, 0.0, g.y));
}
#endif`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#include <emissivemap_fragment>
#ifndef STZ_LOW
{
  // Sparkle: rare snow crystals that catch the sun, mostly at grazing angles.
  vec3 toCam = cameraPosition - vStzWorldPos;
  float d = length(toCam);
  float near = 1.0 - smoothstep(4.0, 32.0, d);
  if (near > 0.0) {
    vec3 v = toCam / d;
    vec3 cell = floor(vStzWorldPos * 28.0);
    float r = stz_hash3(cell + floor(v * 11.0));
    // A point inside the cell, not the whole cell, so close glints are specks rather than squares.
    vec3 inCell = fract(vStzWorldPos * 28.0) - 0.5;
    float speck = 1.0 - smoothstep(0.05, 0.22, length(inCell));
    vec3 h = normalize(uSunDir + v);
    float facing = smoothstep(0.55, 1.0, dot(stzN, h));
    float grazing = 1.0 - abs(dot(stzN, v));
    float glint = step(0.9965, r) * speck * facing * (0.35 + 0.65 * grazing);
    totalEmissiveRadiance += vec3(1.0, 0.98, 0.94) * glint * near * stzSun * stzSnow * 2.5 * max(dot(stzN, uSunDir), 0.0);
  }
}
#endif`,
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
// The terrain's own cast shadow, baked once; undoes the rider-based dimming of the sun.
reflectedLight.directDiffuse *= stzSun * uSunScale;
reflectedLight.directSpecular *= stzSun * uSunScale;
// Snow scatters light under the surface: a little blue fill where the sun does not reach.
reflectedLight.indirectDiffuse *= mix(vec3(1.0), vec3(0.92, 0.98, 1.12), stzSnow);`,
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
reflectedLight.indirectDiffuse *= mix(1.0, stzAo, 0.85);
reflectedLight.indirectSpecular *= stzAo;`,
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight = stzAerial(outgoingLight, vStzWorldPos);
#include <opaque_fragment>`,
      );
  };
  setTerrainShaderLow(material, options.kind, options.low);
  return material;
}

/** Switches a terrain material between the full and the cheap shader (recompiled on next use). */
export function setTerrainShaderLow(material: MeshStandardMaterial, kind: TerrainKind, low: boolean): void {
  const defines: Record<string, unknown> = { ...(material.defines ?? {}) };
  delete defines['STZ_LOW'];
  delete defines['STZ_TRAILS'];
  if (low) defines['STZ_LOW'] = '';
  if (kind === 'tile' && !low) defines['STZ_TRAILS'] = '';
  material.defines = defines;
  material.customProgramCacheKey = () => `steez-terrain-v8-${kind}-${low ? 'low' : 'full'}`;
  material.needsUpdate = true;
}
