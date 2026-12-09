// Close-range snow detail from a real snow surface: Poly Haven's "Snow 02" height map (CC0, scanned
// wind-worked powder, 2 m square; docs/ART.md), resized to 512 x 512 and shipped as
// public/terrain/snow-height.jpg (about 50 kB).
//
// The shader reads it as a height field and turns it into a normal perturbation at two scales, each
// rotated and offset so the 2 m tile never lines up with itself: the scan at its real size within
// about 30 m of the camera, and the same scan stretched to 7.3 m out to about 120 m. Each scale fades
// out once a pixel covers too much of it (fwidth), before it can shimmer, and the whole term fades
// out on groomed snow. The procedural layers in the terrain shader (drifts, chop, ripples, crust) stay
// underneath; this adds the irregular grain and small pits and ridges of real snow that noise lacks.
//
// Used by the terrain tiles (through the streamer's material hook, see TerrainStreamer.createSlot)
// and by the off-piste feature meshes (src/environment/snowFeatureMesh.ts).

import { LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, TextureLoader, type MeshStandardMaterial, type Texture, type WebGLRenderer } from 'three';

/** Shared by every material that draws snow detail: the height texture, and 1 once it has loaded. */
export const snowDetailUniforms = {
  uSnowHeight: { value: null as Texture | null },
  uSnowDetailOn: { value: 0 },
};

/** World metres the scan covers at its real size. */
export const SNOW_SCAN_M = 2;

let loading: Promise<void> | null = null;

/**
 * Loads the snow height map once per page (from the site's base URL). Until it arrives, and if it
 * fails, materials draw without it (uSnowDetailOn stays 0).
 */
export function loadSnowDetail(renderer: WebGLRenderer | null, baseUrl: string = import.meta.env.BASE_URL): Promise<void> {
  loading ??= new TextureLoader()
    .loadAsync(`${baseUrl}terrain/snow-height.jpg`)
    .then((tex) => {
      tex.wrapS = RepeatWrapping;
      tex.wrapT = RepeatWrapping;
      tex.magFilter = LinearFilter;
      tex.minFilter = LinearMipmapLinearFilter;
      tex.generateMipmaps = true;
      tex.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1;
      tex.colorSpace = NoColorSpace;
      snowDetailUniforms.uSnowHeight.value = tex;
      snowDetailUniforms.uSnowDetailOn.value = 1;
    })
    .catch((err: unknown) => {
      // The game still draws snow without it; say why once.
      console.warn(`Snow detail texture not loaded: ${err instanceof Error ? err.message : String(err)}`);
      loading = null;
    });
  return loading;
}

/**
 * GLSL: `vec2 stzSnowGrad(vec2 wp)` gives the world-space gradient (dh/dx, dh/dz) of the scanned snow
 * surface at world position wp (x, z), already faded by distance and pixel size. Needs
 * `#extension`-free WebGL 2 (fwidth is core) and `cameraPosition`.
 */
export const SNOW_DETAIL_GLSL = /* glsl */ `
uniform sampler2D uSnowHeight;
uniform float uSnowDetailOn;
// One scale of the scan: uv from world metres (rotated, offset), gradient back in world metres.
vec2 stzSnowScale(vec2 wp, mat2 rot, vec2 offset, float metres, float amp) {
  vec2 uv = rot * wp / metres + offset;
  // Two texels each way at full size: the scan's own grain, not its texel noise.
  float e = 2.0 / 512.0;
  float hx = texture2D(uSnowHeight, uv + vec2(e, 0.0)).r - texture2D(uSnowHeight, uv - vec2(e, 0.0)).r;
  float hy = texture2D(uSnowHeight, uv + vec2(0.0, e)).r - texture2D(uSnowHeight, uv - vec2(0.0, e)).r;
  // d(height)/d(uv), then back to world metres through the rotation (its transpose is its inverse).
  vec2 g = vec2(hx, hy) / (2.0 * e) * amp / metres;
  return g * rot;
}
vec2 stzSnowGrad(vec2 wp) {
  if (uSnowDetailOn < 0.5) return vec2(0.0);
  float d = length(vec3(wp.x, 0.0, wp.y) - vec3(cameraPosition.x, 0.0, cameraPosition.z));
  float fw = length(fwidth(wp));
  vec2 g = vec2(0.0);
  // The scan at its real size: within ~30 m, and only while a pixel is under ~2 cm of it.
  float near = (1.0 - smoothstep(12.0, 32.0, d)) * (1.0 - smoothstep(0.008, 0.025, fw));
  if (near > 0.0) g += stzSnowScale(wp, mat2(0.8, 0.6, -0.6, 0.8), vec2(0.37, 0.11), ${SNOW_SCAN_M.toFixed(1)}, 0.045) * near;
  // Stretched to 7.3 m (wind-worked patches and pits), out to ~120 m.
  float mid = (1.0 - smoothstep(60.0, 120.0, d)) * (1.0 - smoothstep(0.03, 0.09, fw));
  if (mid > 0.0) g += stzSnowScale(wp, mat2(0.28, -0.96, 0.96, 0.28), vec2(0.71, 0.53), 7.3, 0.11) * mid;
  return g;
}
`;

/** Added to the terrain tile shader after its own normal work: the scan's grain on snow, less on the groomed course. */
const TERRAIN_APPLY_GLSL = /* glsl */ `
#if defined(STZ_TILE) && !defined(STZ_LOW)
{
  vec2 stzSg = stzSnowGrad(vStzWorldPos.xz) * stzSnow * (1.0 - 0.8 * stzGroom);
  normal = normalize(normal - mat3(viewMatrix) * vec3(stzSg.x, 0.0, stzSg.y));
}
#endif
`;

const SNOW_DETAIL_KEY = 'sd1';
let warnedShader = false;

/**
 * Chains the scanned snow detail onto a terrain tile material (src/rendering/terrainMaterial.ts, owned by
 * the rendering agent): after that material's own onBeforeCompile, the detail goes in just before
 * `#include <emissivemap_fragment>`, where the snow normal is final. It reads the terrain shader's
 * `stzSnow`, `stzGroom` and `vStzWorldPos`; if any is missing (the shader changed) it leaves the shader
 * as it is and says so once. Call again after anything resets the material's program cache key.
 */
export function addSnowDetail(material: MeshStandardMaterial): void {
  const base = material.customProgramCacheKey.bind(material);
  if (!base().endsWith(SNOW_DETAIL_KEY)) material.customProgramCacheKey = () => `${base()}-${SNOW_DETAIL_KEY}`;
  if (material.userData['stzSnowDetail']) return;
  material.userData['stzSnowDetail'] = true;
  const inner = material.onBeforeCompile.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    inner(shader, renderer);
    const frag = shader.fragmentShader;
    const ready = ['float stzSnow;', 'float stzGroom;', 'vStzWorldPos', '#include <emissivemap_fragment>'].every((s) => frag.includes(s));
    if (!ready) {
      if (!warnedShader) console.warn('Snow detail: the terrain shader no longer has stzSnow, stzGroom or vStzWorldPos; drawn without it.');
      warnedShader = true;
      return;
    }
    Object.assign(shader.uniforms, snowDetailUniforms);
    shader.fragmentShader = frag
      .replace('#include <common>', `#include <common>\n${SNOW_DETAIL_GLSL}`)
      .replace('#include <emissivemap_fragment>', `${TERRAIN_APPLY_GLSL}\n#include <emissivemap_fragment>`);
  };
}
