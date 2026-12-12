// The stylised alpine look on the terrain (palette and shapes in src/environment/artStyle.ts).
//
// The heightmap is 13 m a sample, so on its own the ground reads as smooth clay. This adds the shapes a
// mountain has below that size, as normals and colour only (heights, and so physics, stay exact):
//
//  - rock cut into blocks: a Voronoi pattern projected along the face (triplanar), each cell a flat facet
//    with its own lean and tone, at two sizes (9 m and 2.6 m), with dark joints between blocks and snow
//    lodged on the facets that face up. The colour comes from one painterly palette (slate, cool grey,
//    warm grey, a few ochre and blue-grey facets), warmer on facets turned to the sun and cooler away;
//  - fall-line flutes on steep snow: ridged noise stretched down the slope, the spines and runnels that
//    sluffing snow cuts into every steep alpine face, at two sizes so they hold out to several km. The
//    noise is laid along six fixed directions and the two nearest the local fall line are blended, so
//    the pattern never swims as the fall line turns;
//  - wind ripples near the camera: an asymmetric wave (long windward rise, short steep lee) across the
//    wind, in patches, at 1.5 m and 4.8 m;
//  - a cooler, clearer blue in the sky light on snow, so shade reads blue rather than grey.
//
// Chained onto the terrain materials (src/rendering/terrainMaterial.ts, owned by the rendering agent)
// the way snowDetail.ts is: after that material's own onBeforeCompile, at include points where its
// variables (stzN, stzSnow, stzGroom, vStzWorldPos and its noise) are set. If any is missing (the shader
// changed) the material is left as it is and the console says so once. The low quality level gets the
// palette only.

import type { MeshStandardMaterial } from 'three';
import { FACET_LIGHT_TINT, FLUTES, PALETTE, RIBS, RIPPLE_GLSL, RIPPLES, ROCK_FACETS, SNOW_SHADE_TINT, WIND_DIR, glslRgb } from '../environment/artStyle.ts';

const f = (n: number): string => n.toFixed(4);

/** File-scope helpers: Voronoi cells, triplanar facets and flutes. Needs the terrain shader's noise. */
const STYLE_FUNCS_GLSL = /* glsl */ `
${RIPPLE_GLSL}
// Nearest Voronoi cell of p (in cell units): its three random numbers, and the distance to the next cell's
// border (second-nearest minus nearest), for the joints. The lattice wraps every 512 cells, as stz_grad2 does.
vec4 stzCells(vec2 p) {
  vec2 i = floor(p);
  vec2 fr = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  vec2 best = vec2(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 c = mod(i + g, 512.0);
      vec2 o = vec2(stz_hash(c), stz_hash(c + 19.19)) * 0.8 + 0.1;
      vec2 r = g + o - fr;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; best = c; }
      else if (d < d2) { d2 = d; }
    }
  }
  return vec4(stz_hash(best + 3.7), stz_hash(best + 11.3), stz_hash(best + 27.1), sqrt(d2) - sqrt(d1));
}
// Facets projected three ways at frequency k: the facet's lean (world space, in the projection plane), two
// random numbers for its tone and hue, and the distance to its border in cell units. On the side planes the
// cells are squashed vertically, so a face shows bedded blocks wider than they are tall.
void stzFacets(vec3 p, vec3 w, float k, out vec3 tilt, out vec2 rnd, out float edge) {
  tilt = vec3(0.0);
  rnd = vec2(0.0);
  edge = 0.0;
  float ws = 0.0;
  if (w.x > 0.12) {
    vec4 c = stzCells(p.zy * k * vec2(1.0, ${f(ROCK_FACETS.bedding)}) + 3.1);
    tilt += vec3(0.0, c.y * 2.0 - 1.0, c.x * 2.0 - 1.0) * w.x;
    rnd += c.zx * w.x;
    edge += c.w * w.x;
    ws += w.x;
  }
  if (w.y > 0.12) {
    vec4 c = stzCells(p.xz * k + 7.7);
    tilt += vec3(c.x * 2.0 - 1.0, 0.0, c.y * 2.0 - 1.0) * w.y;
    rnd += c.zx * w.y;
    edge += c.w * w.y;
    ws += w.y;
  }
  if (w.z > 0.12) {
    vec4 c = stzCells(p.xy * k * vec2(1.0, ${f(ROCK_FACETS.bedding)}) + 1.3);
    tilt += vec3(c.x * 2.0 - 1.0, c.y * 2.0 - 1.0, 0.0) * w.z;
    rnd += c.zx * w.z;
    edge += c.w * w.z;
    ws += w.z;
  }
  if (ws > 0.0) {
    tilt /= ws;
    rnd /= ws;
    edge /= ws;
  } else {
    rnd = vec2(0.5);
    edge = 1.0;
  }
}
// Flutes laid along direction fl (unit, horizontal): ridged gradient noise stretched along fl, so each zero
// line of the noise is a sharp spine running down the slope with smooth runnels between. sp: spacing across
// (m); len: length along (m); slope: about the steepest flank. Returns (height 0..1 at the spines, world
// x and z gradient of the height in metres per metre).
vec3 stzFlute(vec2 wp, vec2 fl, float sp, float len, float slope) {
  vec2 ac = vec2(-fl.y, fl.x);
  vec2 uv = vec2(dot(wp, ac) / sp, dot(wp, fl) / len);
  // The spines wander a little as they run down (value noise: the wander's own slope is left out).
  uv.x += 0.6 * stz_noise(vec2(uv.y * 1.7 + 5.0, uv.x * 0.23)) - 0.3;
  vec3 n = stz_gnoised(uv);
  float a = abs(n.x) * 1.8;
  if (a >= 1.0) return vec3(0.0);
  float r = 1.0 - a;
  // h = sp * slope * 0.37 * r^2 (0.37 brings the noise's typical derivative to about 1).
  vec2 dh = slope * 0.37 * 2.0 * r * (-1.8 * sign(n.x)) * n.yz * vec2(1.0, sp / len);
  return vec3(r * r, dh.x * ac + dh.y * fl);
}
// Flutes for a fall line pointing along fl: the nearest of six fixed directions (every 30 degrees, symmetric
// under a half turn), so the pattern does not swim as the fall line turns, blended with the next one only in
// a band 6 degrees wide (most pixels pay for one set).
vec3 stzFlutes(vec2 wp, vec2 fl, float sp, float len, float slope) {
  float th = atan(fl.y, fl.x);
  if (th < 0.0) th += 3.14159265;
  float s = th / 0.52359878;
  float i0 = floor(s);
  float t = smoothstep(0.4, 0.6, s - i0);
  vec3 g = vec3(0.0);
  if (t < 1.0) { float a0 = i0 * 0.52359878; g += stzFlute(wp, vec2(cos(a0), sin(a0)), sp, len, slope) * (1.0 - t); }
  if (t > 0.0) { float a1 = (i0 + 1.0) * 0.52359878; g += stzFlute(wp + 37.0, vec2(cos(a1), sin(a1)), sp, len, slope) * t; }
  return g;
}
`;

/** After the terrain's own colour: rock blocks and palette, ledge snow. Declares stzRockAmt, stzTilt, stzLedge. */
const STYLE_COLOUR_GLSL = /* glsl */ `
float stzRockAmt = 1.0 - stzSnow;
vec3 stzTilt = vec3(0.0);
float stzLedge = 0.0;
// World (x, z) height gradient of the flutes on steep snow and the ribs on rock, for the normal stage.
vec2 stzFluteG = vec2(0.0);
// Rib height on rock: 1 on a rib's crest, 0 down in the gully; 0.5 where there are none.
float stzRib = 0.5;
#ifndef STZ_LOW
{
  vec2 wp = vStzWorldPos.xz;
  float d = length(vStzWorldPos - cameraPosition);
  float fw = length(fwidth(wp));
  float up = stzN.y;
  vec2 fl = stzN.xz / max(length(stzN.xz), 1e-4);
  // Flutes on snow steeper than about 20 degrees, full from about 39; never on the groomed course.
  float steep = (1.0 - smoothstep(0.78, 0.94, up)) * stzSnow * (1.0 - stzGroom);
  if (steep > 0.0 && d < 9000.0) {
    // The fine set comes in past the rider's surroundings: up close, normals that the ridden surface does not
    // follow read as folds under the board.
    float w1 = steep * (1.0 - smoothstep(${f(FLUTES.spacingM * 0.1)}, ${f(FLUTES.spacingM * 0.28)}, fw)) * smoothstep(35.0, 140.0, d);
    if (w1 > 0.0) stzFluteG += stzFlutes(wp, fl, ${f(FLUTES.spacingM)}, ${f(FLUTES.lengthM)}, ${f(FLUTES.slope)}).yz * w1;
    float w2 = steep * (1.0 - smoothstep(${f(FLUTES.wideSpacingM * 0.1)}, ${f(FLUTES.wideSpacingM * 0.28)}, fw));
    if (w2 > 0.0) stzFluteG += stzFlutes(wp + 113.0, fl, ${f(FLUTES.wideSpacingM)}, ${f(FLUTES.lengthM * 2.5)}, ${f(FLUTES.wideSlope)}).yz * w2;
  }
  // Blue occlusion in the troughs of wind-scoured snow. Reuse the
  // filtered flute gradient so the tint follows relief across mip levels.
  float hollow = smoothstep(0.025, 0.40, length(stzFluteG));
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.78, 0.85, 0.95), hollow);
  // Ribs and gullies down steep rock faces, the way a face seen across a valley is ribbed.
  if (stzRockAmt > 0.001 && d < 12000.0) {
    float r1 = 1.0 - smoothstep(${f(RIBS.spacingM * 0.1)}, ${f(RIBS.spacingM * 0.28)}, fw);
    float r2 = 1.0 - smoothstep(${f(RIBS.wideSpacingM * 0.1)}, ${f(RIBS.wideSpacingM * 0.28)}, fw);
    float h = 0.0;
    float hw = 0.0;
    if (r1 > 0.0) {
      vec3 rb = stzFlutes(wp + 211.0, fl, ${f(RIBS.spacingM)}, ${f(RIBS.lengthM)}, ${f(RIBS.slope)});
      stzFluteG += rb.yz * r1 * stzRockAmt;
      h += rb.x * r1 * 0.55;
      hw += r1 * 0.55;
    }
    if (r2 > 0.0) {
      vec3 rb = stzFlutes(wp + 419.0, fl, ${f(RIBS.wideSpacingM)}, ${f(RIBS.lengthM * 2.4)}, ${f(RIBS.wideSlope)});
      stzFluteG += rb.yz * r2 * stzRockAmt;
      h += rb.x * r2 * 0.45;
      hw += r2 * 0.45;
    }
    stzRib = mix(0.5, h / max(hw, 1e-4), min(hw, 1.0));
  }
}
#endif
if (stzRockAmt > 0.001) {
  vec3 p = vStzWorldPos;
  float sd = length(p - cameraPosition);
  // Broad tone and hue, so rock beyond the blocks keeps the palette's spread; ribs lighter, gullies darker.
  float tone = stz_noise(p.xz * 0.011 + 5.3) * 0.45 + stz_noise(p.xz * 0.047 + 1.1) * 0.3 + (stzRib - 0.5) * 0.5 + 0.12;
  float hue = mix(0.5, stz_noise(p.xz * 0.019 + 9.7), 1.0 - smoothstep(1500.0, 5000.0, sd) * 0.7);
  float seam = 0.0;
#ifndef STZ_LOW
  if (sd < ${f(ROCK_FACETS.farM)}) {
    vec3 tw = stz_triWeights(stzN);
    float fw = length(fwidth(p));
    float farW = 1.0 - smoothstep(${f(ROCK_FACETS.farM * 0.75)}, ${f(ROCK_FACETS.farM)}, sd);
    vec3 tilt;
    vec2 rnd;
    float edge;
    // Big blocks, fading out once a pixel covers a third of one.
    float bigW = (1.0 - smoothstep(${f(ROCK_FACETS.bigM * 0.15)}, ${f(ROCK_FACETS.bigM * 0.35)}, fw)) * farW;
    if (bigW > 0.0) {
      stzFacets(p, tw, ${f(1 / ROCK_FACETS.bigM)}, tilt, rnd, edge);
      stzTilt += tilt * ${f(ROCK_FACETS.bigTilt)} * bigW;
      // Blocks differ more in lean than in colour: a strong colour per cell reads as a mosaic.
      tone = mix(tone, rnd.x * 0.18 + tone * 0.85, bigW);
      hue = mix(hue, rnd.y, bigW * 0.35);
      // Joints: broken runs a few tens of centimetres wide, on faces only (a closed outline round every block,
      // or joints on rock lying flat, read as paving), kept to where they are a few pixels across.
      // Two noises break each outline into separate cracks: a broad one picks the fractured patches, a finer one
      // cuts the cracks into lengths of a few metres.
      float runs = smoothstep(0.52, 0.68, stz_noise(p.xz * 0.11 + p.y * 0.07 + 17.0))
        * smoothstep(0.45, 0.62, stz_noise(p.xz * 0.45 + p.y * 0.38 + 29.0));
      seam = (1.0 - smoothstep(0.025, 0.06, edge)) * runs * 0.6 * bigW * (1.0 - tw.y) * (1.0 - smoothstep(${f(ROCK_FACETS.bigM * 0.025)}, ${f(ROCK_FACETS.bigM * 0.06)}, fw));
    }
    // Small blocks inside them, close by.
    float smallW = (1.0 - smoothstep(${f(ROCK_FACETS.smallM * 0.12)}, ${f(ROCK_FACETS.smallM * 0.3)}, fw)) * farW;
    if (smallW > 0.0) {
      stzFacets(p + 4.7, tw, ${f(1 / ROCK_FACETS.smallM)}, tilt, rnd, edge);
      stzTilt += tilt * ${f(ROCK_FACETS.smallTilt)} * smallW;
      tone += (rnd.x - 0.5) * 0.1 * smallW;
    }
    stzTilt -= stzN * dot(stzTilt, stzN);
  }
#endif
  float t = clamp(tone * 1.35 - 0.18, 0.0, 1.0);
  vec3 rc = t < 0.5 ? mix(${glslRgb(PALETTE.rockDark)}, ${glslRgb(PALETTE.rockMid)}, t * 2.0) : mix(${glslRgb(PALETTE.rockMid)}, ${glslRgb(PALETTE.rockLight)}, t * 2.0 - 1.0);
  rc = mix(rc, ${glslRgb(PALETTE.rockWarm)} * (0.55 + 0.6 * t), smoothstep(0.7, 0.9, hue) * 0.75);
  rc = mix(rc, ${glslRgb(PALETTE.rockCool)} * (0.6 + 0.6 * t), (1.0 - smoothstep(0.12, 0.32, hue)) * 0.7);
  // Painterly light: facets turned to the sun a little warmer, the rest a little cooler.
  vec3 fn = normalize(stzN + stzTilt);
  rc *= mix(${glslRgb(FACET_LIGHT_TINT.cool)}, ${glslRgb(FACET_LIGHT_TINT.warm)}, smoothstep(-0.15, 0.55, dot(fn, uSunDir)));
  rc = mix(rc, ${glslRgb(PALETTE.rockSeam)}, seam);
  // Snow lodged on facets that face up, with a crisp edge, never in a joint; and snow filling the gullies
  // of faces that are not sheer.
  float ledge = smoothstep(0.8, 0.85, fn.y + (hue - 0.5) * 0.08) * (1.0 - seam);
  float gully = (1.0 - smoothstep(0.015, 0.06, stzRib)) * smoothstep(0.42, 0.58, stzN.y + (tone - 0.5) * 0.15);
  stzLedge = max(ledge, gully) * stzRockAmt;
  rc = mix(rc, ${glslRgb(PALETTE.ledgeSnow)}, stzLedge);
  diffuseColor.rgb = mix(diffuseColor.rgb, rc, stzRockAmt);
}
`;

/** After the terrain's own normal work: facet leans on rock, flutes on steep snow, wind ripples close by. */
const STYLE_NORMAL_GLSL = /* glsl */ `
#ifndef STZ_LOW
{
  vec3 sp = vStzWorldPos;
  float d = length(sp - cameraPosition);
  vec2 wp = sp.xz;
  float fw = length(fwidth(wp));
  // Ledge snow lies flatter than the block under it.
  vec3 off = stzTilt * stzRockAmt * (1.0 - 0.55 * stzLedge);
  vec2 g = stzFluteG;
  float rip = stzSnow * (1.0 - 0.9 * stzGroom) * (1.0 - smoothstep(50.0, 130.0, d));
  if (rip > 0.0) {
    // In patches tens of metres across, crests wandering a little.
    rip *= 0.23 + 0.77 * smoothstep(0.32, 0.66, stz_noise(wp * 0.03 + 13.0));
    vec2 wd = vec2(${f(WIND_DIR[0])}, ${f(WIND_DIR[1])});
    float along = dot(wp, wd);
    float across = dot(wp, vec2(-wd.y, wd.x));
    float warp = stz_noise(vec2(across * 0.09, along * 0.03) + 3.0);
    // Crests rise and fade along their length, as real ripples do.
    rip *= 0.35 + 0.65 * stz_noise(vec2(across * 0.12, along * 0.25) + 41.0);
    // Each set only where a wave spans several pixels, so distant ripples never alias into pinstripes.
    float wn = rip * (1.0 - smoothstep(${f(RIPPLES.nearM * 0.06)}, ${f(RIPPLES.nearM * 0.15)}, fw));
    if (wn > 0.0) {
      vec2 ripple = stzRipple(fract(along / ${f(RIPPLES.nearM)} + warp * 2.5));
      g += wd * ripple.y * ${f(RIPPLES.height)} * wn;
      diffuseColor.rgb *= 1.0 - vec3(0.18, 0.12, 0.06) * (1.0 - ripple.x) * wn;
    }
    float wm = rip * (1.0 - smoothstep(${f(RIPPLES.midM * 0.06)}, ${f(RIPPLES.midM * 0.15)}, fw));
    if (wm > 0.0) g += wd * stzRipple(fract(along / ${f(RIPPLES.midM)} + warp * 1.4 + 0.37)).y * ${f(RIPPLES.height)} * wm;
  }
  normal = normalize(normal + mat3(viewMatrix) * (off - vec3(g.x, 0.0, g.y)));
}
#endif
`;

/** With the lights: the sky light on snow (and on ledge snow) cooler and clearer. */
const STYLE_LIGHT_GLSL = /* glsl */ `
reflectedLight.indirectDiffuse *= mix(vec3(1.0), ${glslRgb(SNOW_SHADE_TINT)}, max(stzSnow, stzLedge));
`;

/** Strings the terrain shader must contain for the style to go in. */
export const STYLE_NEEDS = [
  'float stzSnow;',
  'float stzGroom;',
  'vec3 stzN;',
  'vStzWorldPos',
  'stz_gnoised',
  'stz_triWeights',
  'uniform vec3 uSunDir;',
  '#include <dithering_pars_fragment>',
  '#include <alphamap_fragment>',
  '#include <normal_fragment_maps>',
  '#include <aomap_fragment>',
] as const;

const STYLE_KEY = 'st1';
let warned = false;

/** Inserts the style into a terrain fragment shader; returns null (and leaves it) when a needed piece is missing. */
export function styleTerrainShader(fragment: string): string | null {
  if (!STYLE_NEEDS.every((s) => fragment.includes(s))) return null;
  return fragment
    .replace('#include <dithering_pars_fragment>', `${STYLE_FUNCS_GLSL}\n#include <dithering_pars_fragment>`)
    .replace('#include <alphamap_fragment>', `${STYLE_COLOUR_GLSL}\n#include <alphamap_fragment>`)
    .replace('#include <normal_fragment_maps>', `${STYLE_NORMAL_GLSL}\n#include <normal_fragment_maps>`)
    .replace('#include <aomap_fragment>', `${STYLE_LIGHT_GLSL}\n#include <aomap_fragment>`);
}

/**
 * Chains the style onto a terrain material (tile or backdrop). Call after createTerrainMaterial and again
 * after anything resets the material's program cache key (setTerrainShaderLow); calling it twice in a row
 * changes nothing.
 */
export function addTerrainStyle(material: MeshStandardMaterial): void {
  const base = material.customProgramCacheKey.bind(material);
  if (!base().includes(`-${STYLE_KEY}`)) material.customProgramCacheKey = () => `${base()}-${STYLE_KEY}`;
  if (material.userData['stzStyle']) return;
  material.userData['stzStyle'] = true;
  const inner = material.onBeforeCompile.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    inner(shader, renderer);
    const styled = styleTerrainShader(shader.fragmentShader);
    if (styled === null) {
      if (!warned) console.warn('Terrain style: the terrain shader no longer has the variables or include points it needs; drawn without it.');
      warned = true;
      return;
    }
    shader.fragmentShader = styled;
  };
}
