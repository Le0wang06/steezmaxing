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
import { GROOM_HALF_WIDTH_M, GROOM_MAX_DIST_M, groomUniforms } from '../environment/groomed.ts';
import { TRAIL_RES, trailUniforms } from '../effects/snowTrails.ts';
import { ROCK_NORMAL_Y } from '../terrain/surface.ts';
import { MORPH_GLSL } from '../terrain/lodMorph.ts';
import { morphUniforms } from '../terrain/morphUniforms.ts';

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
// Triplanar sampling for steep rock: noise projected along the three axes and blended by the
// normal, so faces near vertical are not smeared by a top-down projection.
vec3 stz_triWeights(vec3 n) {
  vec3 w = pow(abs(n), vec3(4.0));
  return w / max(w.x + w.y + w.z, 1e-4);
}
// Value and world-space gradient of one octave of noise, projected three ways at frequency k.
vec4 stz_triNoised(vec3 p, vec3 w, float k) {
  vec3 x = stz_noised(p.zy * k);
  vec3 y = stz_noised(p.xz * k);
  vec3 z = stz_noised(p.xy * k);
  float v = x.x * w.x + y.x * w.y + z.x * w.z;
  vec3 g = vec3(0.0, x.z, x.y) * w.x + vec3(y.y, 0.0, y.z) * w.y + vec3(z.y, z.z, 0.0) * w.z;
  return vec4(v, g * k);
}
// Gradient noise with its analytic derivative (iq), quintic fade. Lit at a grazing angle, value
// noise used as a bump shows its square cells; gradient noise does not. The lattice index wraps
// every 512 cells so the hash keeps its precision far from the origin.
vec2 stz_grad2(vec2 i) {
  float a = 6.2831853 * stz_hash(mod(i, 512.0));
  return vec2(cos(a), sin(a));
}
vec3 stz_gnoised(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = stz_grad2(i);
  vec2 gb = stz_grad2(i + vec2(1.0, 0.0));
  vec2 gc = stz_grad2(i + vec2(0.0, 1.0));
  vec2 gd = stz_grad2(i + vec2(1.0, 1.0));
  float va = dot(ga, f);
  float vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0));
  float vd = dot(gd, f - vec2(1.0, 1.0));
  float k4 = va - vb - vc + vd;
  return vec3(
    va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * k4,
    ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd) + du * (u.yx * k4 + vec2(vb, vc) - va)
  );
}
// Gradient noise value alone, remapped to about 0..1 around 0.5 (no square cells when thresholded).
float stz_gnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float va = dot(stz_grad2(i), f);
  float vb = dot(stz_grad2(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float vc = dot(stz_grad2(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
  float vd = dot(stz_grad2(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return 0.5 + 0.9 * mix(mix(va, vb, u.x), mix(vc, vd, u.x), u.y);
}
// The same projected three ways at frequency k; planes the normal barely faces are skipped (they add their mean).
float stz_triNoise(vec3 p, vec3 w, float k) {
  float v = 0.0;
  v += w.x > 0.02 ? stz_gnoise(p.zy * k) * w.x : 0.5 * w.x;
  v += w.y > 0.02 ? stz_gnoise(p.xz * k + 31.7) * w.y : 0.5 * w.y;
  v += w.z > 0.02 ? stz_gnoise(p.xy * k + 57.3) * w.z : 0.5 * w.z;
  return v;
}
// World-space gradient of one octave of gradient noise, projected three ways at frequency k.
vec3 stz_triGrad(vec3 p, vec3 w, float k) {
  vec3 x = stz_gnoised(p.zy * k);
  vec3 y = stz_gnoised(p.xz * k);
  vec3 z = stz_gnoised(p.xy * k);
  return (vec3(0.0, x.z, x.y) * w.x + vec3(y.y, 0.0, y.z) * w.y + vec3(z.y, z.z, 0.0) * w.z) * k;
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

/**
 * Light through the snow near the terminator (see stzDirectSnow): how far the diffuse wraps past it
 * (in N.L), the band's half-width in wrapped diffuse, its strength against the sun's Lambert term, and
 * its colour (a cool white: blue survives a path through ice best).
 */
export const SNOW_SSS = { wrap: 0.35, width: 0.25, strength: 0.16, tint: [0.62, 0.8, 1.0] } as const;

/**
 * Snow roughness by kind: wind-worked snow is matt, a groomed course is pressed smoother, and
 * wind-polished ice takes a real sheen when you look towards the sun (but never a mirror: no plastic).
 */
export const SNOW_ROUGHNESS = { loose: 0.74, groomed: 0.62, ice: 0.38, rock: 0.95 } as const;

/** Scene radiance of a full glint on snow lit square-on (the bloom starts at 1.25). */
export const SPARKLE_BRIGHTNESS = 6;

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
    Object.assign(shader.uniforms, sceneUniforms, trailUniforms, groomUniforms);
    shader.uniforms['uTreeLine'] = { value: options.treeLine };
    shader.uniforms['uTreeFade'] = { value: options.treeFade };
    if (inputs.tile) {
      // Geomorphing between levels of detail (src/terrain/lodMorph.ts): shared by every tile.
      Object.assign(shader.uniforms, morphUniforms);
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
#ifdef STZ_TILE
attribute vec4 stzMorph;
uniform vec2 uMorphFocus;
uniform vec4 uMorphRanges;
uniform float uMorphStep;
#endif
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
#ifdef STZ_TILE
${MORPH_GLSL}
#endif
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
#ifdef STZ_TILE
uniform sampler2D uGroom;
uniform vec2 uGroomOrigin;
uniform vec2 uGroomSize;
uniform float uGroomOn;
#endif
${NOISE_GLSL}
${AERIAL_GLSL}
vec3 stzN;      // world normal from the bake
float stzAo;
float stzSun;
float stzCanopy;
float stzSnow;
float stzGroom;     // 1 on the groomed race course
vec2 stzGroomDir;   // the course's direction there (unit, horizontal)
float stzIce;       // 1 on wind-polished, icy patches`,
      )
      .replace(
        '#include <lights_physical_pars_fragment>',
        /* glsl */ `#include <lights_physical_pars_fragment>
#ifndef STZ_LOW
// Snow is translucent: light enters on the sunlit side and leaves a little way past the terminator,
// bluer for the path it took through the ice grains. A band either side of the terminator (wrapped
// diffuse, after GPU Gems 1 chapter 16) gets that light. It goes through the same shadowed light as
// the direct term (so the rider's shadow and the baked mountain shadow both hold it back).
void stzDirectSnow(const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
  RE_Direct_Physical(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  float nl = dot(geometryNormal, directLight.direction);
  float wrapped = max(0.0, (nl + ${SNOW_SSS.wrap.toFixed(3)}) / ${(1 + SNOW_SSS.wrap).toFixed(3)});
  float band = smoothstep(0.0, ${SNOW_SSS.width.toFixed(3)}, wrapped) * smoothstep(${(SNOW_SSS.width * 2).toFixed(3)}, ${SNOW_SSS.width.toFixed(3)}, wrapped);
  reflectedLight.directDiffuse += band * stzSnow * ${SNOW_SSS.strength.toFixed(3)} * vec3(${SNOW_SSS.tint.map((v) => v.toFixed(3)).join(', ')}) * directLight.color * BRDF_Lambert(material.diffuseColor);
}
#undef RE_Direct
#define RE_Direct stzDirectSnow
#endif`,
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
  // The groomed race corridor (a little wider than the corduroy) is snow, however steep the heightmap says it is.
  float corridor = 0.0;
  float groomDist = 1e4;
  stzGroomDir = vec2(1.0, 0.0);
#ifdef STZ_TILE
  if (uGroomOn > 0.5) {
    vec2 guv = (wp - uGroomOrigin) / uGroomSize;
    if (guv.x > 0.0 && guv.y > 0.0 && guv.x < 1.0 && guv.y < 1.0) {
      vec4 gm = texture2D(uGroom, guv);
      groomDist = gm.r * ${GROOM_MAX_DIST_M.toFixed(1)};
      corridor = 1.0 - smoothstep(${GROOM_HALF_WIDTH_M.toFixed(1)} + 2.0, ${GROOM_HALF_WIDTH_M.toFixed(1)} + 12.0, groomDist);
      vec2 c2 = gm.gb * 2.0 - 1.0;
      float th = 0.5 * atan(c2.y, c2.x);
      stzGroomDir = vec2(cos(th), sin(th));
    }
  }
#endif
  // Snow holds on ground up to about 45 degrees (ROCK_NORMAL_Y, shared with the TerrainProvider so
  // physics rides rock where rock is drawn; the 13 m heightmap rounds steeper faces off, so
  // real cliffs come out near that); past it rock shows, and high up wind strips more of it. The
  // edge is a threshold on slope plus noise, not a blend: a part-rock mix of the two colours read
  // as sand on 35-45 degree snow, so partly rocky ground shows as rock patches in clean snow.
  float altitude = smoothstep(uTreeLine + 300.0, uTreeLine + 1500.0, vStzWorldPos.y);
  float rn = (broad - 0.5) * 0.16;
  float tri1 = mid;
#ifdef STZ_LOW
  rn += (mid - 0.5) * 0.12;
#else
  vec3 tw = stz_triWeights(stzN);
  float steepW = 1.0 - smoothstep(0.84, 0.9, up);
  if (steepW > 0.0) {
    // Patches projected along the face (triplanar), so steep ground is not streaked by a top-down
    // projection; each scale fades to its mean once a pixel covers it, before it can shimmer.
    float fwp = length(fwidth(vStzWorldPos));
    float t1 = mix(0.5, stz_triNoise(vStzWorldPos, tw, 0.035), 1.0 - smoothstep(5.0, 14.0, fwp));
    float t2 = mix(0.5, stz_triNoise(vStzWorldPos + 7.3, tw, 0.13), 1.0 - smoothstep(1.4, 4.0, fwp));
    tri1 = mix(mid, t1, steepW);
    rn += steepW * ((t1 - 0.5) * 0.16 + (t2 - 0.5) * 0.09);
  }
#endif
  float rockiness = ${ROCK_NORMAL_Y.toFixed(3)} - up + rn + altitude * 0.04 - corridor * 0.3;
#ifdef STZ_LOW
  // Low skips the screen-space edge width (derivatives cost a software renderer a whole quad).
  float rw = 0.03 + 0.05 * smoothstep(800.0, 6000.0, dist);
#else
  float rw = 0.012 + fwidth(rockiness) * 0.75;
#endif
  float rock = smoothstep(-rw, rw, rockiness);
  stzSnow = 1.0 - rock;
  vec3 snow = vec3(0.93, 0.95, 0.98) * (0.965 + 0.035 * fine) - vec3(0.02, 0.012, 0.0) * (broad - 0.5);
  float strataFade = 1.0 - smoothstep(300.0, 1400.0, dist);
  float strata = mix(0.5, 0.5 + 0.5 * sin(vStzWorldPos.y * 0.31 + broad * 9.0), strataFade);
  // Alpine rock (gneiss, granite, greywacke) is a near-neutral grey; the old warm palette went brown under a low
  // sun, and even a neutral one read as sand (sRGB 170, 165, 162) under the warm sunlight, so it leans a little cool.
  vec3 rockDark = vec3(0.078, 0.082, 0.092);
  vec3 rockLight = vec3(0.255, 0.26, 0.272);
  float rockTone = tri1 * 0.7 + strata * 0.35 + fine * 0.15 + (broad - 0.5) * 0.4 - 0.1;
#ifndef STZ_LOW
  if (rock > 0.01 && dist < 900.0) {
    // Up close, rock gets blotches and fractures projected along the face, not down onto it.
    float near = 1.0 - smoothstep(300.0, 900.0, dist);
    vec4 b1 = stz_triNoised(vStzWorldPos, tw, 0.11);
    vec4 b2 = stz_triNoised(vStzWorldPos + 13.1, tw, 0.47);
    // Joints: a few dark seams (the noise's zero line, bent by the blotches so it does not read as a maze),
    // broken into runs of a few metres so they read as fractures rather than contour lines on a map.
    float crack = 1.0 - abs(2.0 * stz_triNoised(vStzWorldPos + 5.7 + b1.yzw * 6.0, tw, 0.21).x - 1.0);
    crack = smoothstep(0.95, 0.995, crack) * (1.0 - smoothstep(60.0, 260.0, dist)) * smoothstep(0.5, 0.68, b2.x);
    rockTone = mix(rockTone, rockTone * 0.55 + b1.x * 0.45 + (b2.x - 0.5) * 0.3, near) - crack * 0.28;
  }
#endif
  // A wider spread of tone than the snow beside it: sunlit rock seen at a slant otherwise reads as one soft grey.
  vec3 rockCol = mix(rockDark, rockLight, clamp(0.5 + (rockTone - 0.5) * 1.35, 0.0, 1.0));
  // Lichen and iron staining: a slight warm or green cast in patches.
  rockCol *= mix(vec3(1.0), vec3(1.02, 0.995, 0.97), smoothstep(0.55, 0.8, broad)) * mix(vec3(1.0), vec3(0.96, 1.0, 0.96), smoothstep(0.6, 0.85, mid));
  // Snow lodged on ledges of the rock.
  // Patches with an edge, like the snow line itself: a thin film of snow colour over rock reads as grey dust.
  float ledge = smoothstep(0.5, 0.72, up) * (fine * 0.5 + tri1 * 0.6);
  ledge = smoothstep(0.44, 0.5, ledge);
  rockCol = mix(rockCol, snow * 0.92, ledge * 0.85);
  diffuseColor.rgb = mix(snow, rockCol, rock);
  // Forest canopy where the streamed tree meshes have thinned out (and on the backdrop).
#ifdef STZ_TILE
  float canopyShow = smoothstep(uTreeFade.x, uTreeFade.y, dist);
#else
  float canopyShow = 1.0;
#endif
  // Where the tree meshes still stand, the floor between them is shaded snow and needle litter.
  // The canopy texture is coarse (tens of metres a texel), so on its own it paints soft ovals. Broken into
  // clumps of trees and gaps (two scales of noise, thin cover breaking up more than dense), with ragged
  // edges, it reads as forest; the clumps blend back to the plain cover once a pixel spans several of them.
  float clumps = stz_noise(wp * 0.09 + 3.0) * 0.6 + stz_noise(wp * 0.31 + 17.0) * 0.4;
  float stippled = smoothstep(0.25, 0.6, stzCanopy * 1.3 + clumps - 0.8);
  float canopyDense = mix(stippled, stzCanopy * 0.85, smoothstep(3.0, 12.0, length(fwidth(wp))));
  float forest = canopyDense * mix(0.3, 1.0, canopyShow) * stzSnow;
  vec3 canopyCol = mix(vec3(0.026, 0.046, 0.034), snow * 0.7, 0.1 + 0.08 * broad);
  diffuseColor.rgb = mix(diffuseColor.rgb, canopyCol, forest);
  // Ground under trees seen up close is shaded by them.
  stzAo *= 1.0 - 0.35 * stzCanopy * (1.0 - canopyShow);
  stzGroom = 0.0;
#ifdef STZ_TILE
  if (groomDist < 1e3) {
    // Centre the transition on the physical edge.
    float edge = ${GROOM_HALF_WIDTH_M.toFixed(1)} + 0.7;
    stzGroom = (1.0 - smoothstep(edge - 2.0, edge + 0.6, groomDist)) * stzSnow * (1.0 - smoothstep(600.0, 1500.0, dist));
    // Groomed snow is packed: a touch brighter and smoother than the wind-worked snow beside it.
    // Compressed seams between machine passes, with a cool shoulder.
    float seam = abs(fract(groomDist / 4.2 + 0.5) - 0.5);
    float track = (1.0 - smoothstep(0.0, 0.075, seam)) * (1.0 - smoothstep(16.0, 58.0, dist));
    float rim = smoothstep(edge - 3.0, edge, groomDist) * (1.0 - smoothstep(edge, edge + 2.0, groomDist));
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.97, 1.01, 1.055) - 0.095 * track, stzGroom);
    diffuseColor.rgb *= 1.0 - vec3(0.19, 0.12, 0.06) * rim * stzSnow;
  }
#endif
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
      vec2 gb = vec2(texture2D(uTrail, tuv + vec2(2.0 * T, 0.0)).r - texture2D(uTrail, tuv - vec2(2.0 * T, 0.0)).r,
                     texture2D(uTrail, tuv + vec2(0.0, 2.0 * T)).r - texture2D(uTrail, tuv - vec2(0.0, 2.0 * T)).r) / 4.0;
      // Surface height d = -1.5 p + 0.35 blur(p): the groove, plus the snow pushed out onto its rims.
      // The rims stay narrow (two texels), so a ski's two grooves 22 cm apart keep untouched snow between them.
      vec2 grad = (-1.5 * gp + 0.35 * gb) / (uTrailSize * T) * tFade;
      // Narrow grooves are only a few texels wide: cap the wall slope so their edges stay soft.
      grad *= min(1.0, 0.9 / max(length(grad), 1e-4));
      stzN = normalize(stzN - vec3(grad.x, 0.0, grad.y));
      float floorAmt = smoothstep(0.004, 0.05, p) * tFade;
      diffuseColor.rgb *= mix(vec3(1.0), vec3(0.83, 0.88, 0.97), floorAmt);
      stzAo *= 1.0 - 0.25 * floorAmt;
    }
  }
#endif
  // Same metre-space wind field as terrain/surface.ts. Keep the tint at low quality.
  float load = 0.56 * sin(0.041 * wp.x + 0.022 * wp.y) + 0.29 * sin(0.065 * wp.y - 0.019 * wp.x)
             + 0.15 * sin(0.122 * wp.x - 0.082 * wp.y);
  float loose = stzSnow * (1.0 - stzGroom) * (1.0 - smoothstep(350.0, 1000.0, dist));
  diffuseColor.rgb *= 1.0 + vec3(0.095, 0.065, 0.04) * smoothstep(0.28, 0.58, load) * loose;
  // Wind-polished patches: where the wind scours the snow to a hard, glazed crust, on slopes steeper than
  // about 15 degrees, in patches tens of metres across. A little greyer and bluer than loose snow, and
  // much smoother (SNOW_ROUGHNESS), so they shine when the view looks towards the sun.
  float icyField = -load;
  // Soft-edged and gone by a kilometre: with a deep blue sky overhead, hard-edged glazed patches mirrored it
  // and read from afar as dark blue ovals on the snow.
  stzIce = smoothstep(0.54, 0.80, icyField) * (1.0 - smoothstep(0.90, 0.96, up)) * loose;
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.68, 0.83, 0.96), stzIce);
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(${SNOW_ROUGHNESS.rock.toFixed(3)}, mix(mix(${SNOW_ROUGHNESS.loose.toFixed(3)}, ${SNOW_ROUGHNESS.groomed.toFixed(3)}, stzGroom), ${SNOW_ROUGHNESS.ice.toFixed(3)}, stzIce), stzSnow);`,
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
  // World metres per pixel here: fine relief fades out before it can shimmer.
  float fw = length(fwidth(wp));
  float rough = 1.0 - 0.85 * stzGroom;
  float ripple = (1.0 - smoothstep(25.0, 140.0, d)) * stzSnow * rough;
  if (ripple > 0.0) {
    // Ripples run across the wind (here from the west), a little ragged.
    vec2 q = vec2(wp.x * 0.9 + wp.y * 0.25, wp.y * 0.35 - wp.x * 0.1);
    g += stz_fbmGrad(q, 3) * 0.07 * ripple;
  }
  // Chop: soft bumps of a few metres, skied in and blown about, out to a few hundred metres.
  float chop = (1.0 - smoothstep(90.0, 380.0, d)) * stzSnow * (1.0 - 0.6 * stzGroom) * (1.0 - smoothstep(0.6, 1.6, fw));
  if (chop > 0.0) g += stz_fbmGrad(wp * 0.31 + 3.7, 2) * 0.085 * chop;
  // Wind crust and small sastrugi (0.3 to 1.5 m) close to the camera.
  float crust = (1.0 - smoothstep(10.0, 60.0, d)) * stzSnow * rough * (1.0 - smoothstep(0.05, 0.16, fw));
  if (crust > 0.0) {
    vec2 q2 = vec2(wp.x * 1.7 + wp.y * 0.55, wp.y * 0.8 - wp.x * 0.35) * 2.3;
    g += stz_fbmGrad(q2, 3) * 0.05 * crust;
  }
  // Grain: the snow's own texture at 0.1 to 0.5 m, sharp from the rider's feet out to about 15 m (where the
  // chase camera looks), then gone by 25 m; each octave fades as a pixel grows towards its size, so it never
  // shimmers. Skied-over snow, so it stays on the groomed corridor too, under the corduroy.
  float grain = (1.0 - smoothstep(15.0, 25.0, d)) * stzSnow;
  if (grain > 0.0 && fw < 0.08) {
    vec2 q3 = wp * 3.1 + 41.7;
    g += stz_fbmGrad(q3, 1) * 0.055 * grain * (1.0 - smoothstep(0.035, 0.08, fw));
    if (fw < 0.04) g += stz_fbmGrad(q3 * 2.37 + 5.3, 1) * 0.04 * grain * (1.0 - smoothstep(0.018, 0.04, fw));
  }
  // Rock up close: blocks and fractures as a triplanar bump, so steep faces have edges to catch the light.
  float rockAmt = 1.0 - stzSnow;
  if (rockAmt > 0.01 && d < 2600.0) {
    // Out to a few kilometres, so a steep face seen across a valley has ribs and blocks rather than
    // a smooth 13 m surface; each octave fades out as a pixel grows to cover it.
    vec3 tw = stz_triWeights(stzN);
    float fwr = length(fwidth(vStzWorldPos));
    vec3 rb = stz_triGrad(vStzWorldPos, tw, 0.11) * 0.5 * (1.0 - smoothstep(2.0, 6.0, fwr));
    if (fwr < 1.2) rb += stz_triGrad(vStzWorldPos + 13.1, tw, 0.47) * 0.25 * (1.0 - smoothstep(0.5, 1.2, fwr));
    if (fw < 0.25) rb += stz_triGrad(vStzWorldPos + 29.3, tw, 1.9) * 0.06 * (1.0 - smoothstep(0.05, 0.25, fw));
    rb -= stzN * dot(rb, stzN);
    vec3 nw = normalize(stzN - rb * rockAmt * (1.0 - smoothstep(2000.0, 2600.0, d)) * 1.3);
    normal = normalize(mix(normal, (viewMatrix * vec4(nw, 0.0)).xyz, rockAmt));
  }
#ifdef STZ_TRAILS
  if (stzGroom > 0.0) {
    // Corduroy: ridges about 6 cm apart running down the course. Each 4.2 m pass of the machine
    // presses them a little differently, so the lanes show without any line drawn between them.
    vec2 across = vec2(-stzGroomDir.y, stzGroomDir.x);
    float a = dot(wp - uGroomOrigin, across);
    float fa = fwidth(a);
    float cord = stzGroom * (1.0 - smoothstep(0.012, 0.03, fa));
    float pass = stz_hash(vec2(floor(a / 4.2), 7.0));
    g += across * cos(a * 104.72) * (0.065 + 0.05 * pass) * cord;
    // The ribs come in the comb's pairs and fours, a 0.24 m beat that still reads where a single 6 cm rib
    // is under a pixel: out to about 15 m from the camera, a little ragged along the line of the pass.
    float beat = stzGroom * (1.0 - smoothstep(0.05, 0.11, fa)) * (1.0 - smoothstep(15.0, 25.0, d));
    float along = dot(wp, stzGroomDir);
    g += across * cos(a * 26.18 + 0.9 * stz_noise(vec2(along * 0.7, a * 0.5))) * (0.05 + 0.03 * pass) * beat;
  }
#endif
  normal = normalize(normal - mat3(viewMatrix) * vec3(g.x, 0.0, g.y));
}
#endif`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#include <emissivemap_fragment>
#ifndef STZ_LOW
{
  // Sparkle: rare snow crystals that catch the sun, mostly at grazing angles and looking towards the sun.
  // Two sizes: grains a few centimetres apart near the camera, and a sparser, coarser glitter out to
  // ~140 m. Each speck is kept at least about a pixel across (fwidth), so a distant glint is a dot rather
  // than nothing, and bright enough (scene units above the bloom threshold) to bloom into a soft star.
  // The hash takes the view direction, so glints come and go as the rider moves: the snow glitters.
  vec3 toCam = cameraPosition - vStzWorldPos;
  float d = length(toCam);
  float sparkleAmt = stzSun * stzSnow * max(dot(stzN, uSunDir), 0.0) * (1.0 + 0.6 * stzIce);
  if (d < 140.0 && sparkleAmt > 0.0) {
    vec3 v = toCam / d;
    vec3 h = normalize(uSunDir + v);
    float facing = smoothstep(0.5, 1.0, dot(stzN, h));
    float grazing = 1.0 - abs(dot(stzN, v));
    float mpp = length(fwidth(vStzWorldPos));
    float glint = 0.0;
    float nearW = 1.0 - smoothstep(30.0, 60.0, d);
    if (nearW > 0.0) {
      vec3 cell = floor(vStzWorldPos * 28.0);
      float r = stz_hash3(cell + floor(v * 11.0));
      // A point inside the cell, not the whole cell, so close glints are specks rather than squares.
      float rad = clamp(0.75 * mpp * 28.0, 0.12, 0.5);
      float speck = 1.0 - smoothstep(rad * 0.4, rad, length(fract(vStzWorldPos * 28.0) - 0.5));
      glint += step(0.994, r) * speck * nearW;
    }
    float midW = smoothstep(20.0, 35.0, d) * (1.0 - smoothstep(100.0, 140.0, d));
    if (midW > 0.0) {
      vec3 cell = floor(vStzWorldPos * 5.0);
      float r = stz_hash3(cell + floor(v * 23.0) + 17.0);
      float rad = clamp(0.75 * mpp * 5.0, 0.1, 0.5);
      float speck = 1.0 - smoothstep(rad * 0.4, rad, length(fract(vStzWorldPos * 5.0) - 0.5));
      glint += step(0.9975, r) * speck * midW * 0.7;
    }
    totalEmissiveRadiance += vec3(1.0, 0.98, 0.94) * glint * facing * (0.35 + 0.65 * grazing) * sparkleAmt * ${SPARKLE_BRIGHTNESS.toFixed(2)};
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
reflectedLight.indirectDiffuse *= mix(vec3(1.0), vec3(0.92, 0.98, 1.12), stzSnow);
#ifndef STZ_LOW
{
  // The sky in the snow: there is no environment map, so smooth snow (a groomed course, an icy patch)
  // reflected nothing but the sun. Read the sky table in the mirror direction, weighted by Fresnel
  // (Schlick, F0 0.04) and by how smooth the surface is; loose snow keeps almost none of it.
  vec3 vw = normalize(cameraPosition - vStzWorldPos);
  vec3 rd = reflect(-vw, stzN);
  rd.y = max(rd.y, 0.02);
  float fres = 0.04 + 0.96 * pow(1.0 - clamp(dot(stzN, vw), 0.0, 1.0), 5.0);
  float gloss = (1.0 - roughnessFactor) * (1.0 - roughnessFactor);
  reflectedLight.indirectSpecular += texture2D(uSky, stzSkyUv(normalize(rd))).rgb * uSkyScale * fres * gloss * stzSnow;
}
#endif`,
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
  material.customProgramCacheKey = () => `steez-terrain-v14-${kind}-${low ? 'low' : 'full'}`;
  material.needsUpdate = true;
}
