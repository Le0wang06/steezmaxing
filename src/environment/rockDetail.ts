// Close-range rock surface from a real rock face: Poly Haven's "Rock Face 03" (CC0; photography Dario
// Barresi, processing Rico Cilliers; docs/ART.md), resized to 512 x 512 and packed into one JPEG,
// public/terrain/rock-detail.jpg (about 150 kB, 4:4:4 so the channels stay apart):
//   r, g: the scan's OpenGL normal map, x and y (z is rebuilt);
//   b:    the colour scan's luminance, stretched to the full range.
//
// Rocks read it triplanar (projected along the three world axes and blended by the normal), so it
// needs no UVs and never stretches over a cut face. It fades out once a pixel covers too much of it,
// before it can shimmer. Until it loads, and if it fails, rocks draw without it (uRockDetailOn is 0).

import { LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, TextureLoader, type Texture, type WebGLRenderer } from 'three';

/** Shared by every material that draws rock detail: the packed texture, and 1 once it has loaded. */
export const rockDetailUniforms = {
  uRockDetail: { value: null as Texture | null },
  uRockDetailOn: { value: 0 },
};

/** World metres one repeat of the scan covers. */
export const ROCK_SCAN_M = 2.4;

let loading: Promise<void> | null = null;

/** Loads the rock detail texture once per page (from the site's base URL). */
export function loadRockDetail(renderer: WebGLRenderer | null, baseUrl: string = import.meta.env.BASE_URL): Promise<void> {
  loading ??= new TextureLoader()
    .loadAsync(`${baseUrl}terrain/rock-detail.jpg`)
    .then((tex) => {
      tex.wrapS = RepeatWrapping;
      tex.wrapT = RepeatWrapping;
      tex.magFilter = LinearFilter;
      tex.minFilter = LinearMipmapLinearFilter;
      tex.generateMipmaps = true;
      // three clamps this to what the GPU supports.
      tex.anisotropy = renderer ? Math.min(4, renderer.capabilities.getMaxAnisotropy()) : 4;
      tex.colorSpace = NoColorSpace;
      rockDetailUniforms.uRockDetail.value = tex;
      rockDetailUniforms.uRockDetailOn.value = 1;
    })
    .catch((err: unknown) => {
      console.warn(`Rock detail texture not loaded: ${err instanceof Error ? err.message : String(err)}`);
      loading = null;
    });
  return loading;
}

/**
 * GLSL: `vec4 stzRockDetail(vec3 p, vec3 n, float fade)` samples the scan triplanar at world position p
 * with world normal n. Returns the bent world normal in xyz (n itself where the detail is off) and the
 * luminance less a half in w (0 where off), both scaled by fade times the pixel-size fade.
 */
export const ROCK_DETAIL_GLSL = /* glsl */ `
uniform sampler2D uRockDetail;
uniform float uRockDetailOn;
vec4 stzRockDetail(vec3 p, vec3 n, float fade) {
  vec3 q = p / ${ROCK_SCAN_M.toFixed(2)};
  float px = length(fwidth(q));
  fade *= uRockDetailOn * (1.0 - smoothstep(0.025, 0.07, px));
  if (fade <= 0.0) return vec4(n, 0.0);
  vec3 w = pow(abs(n), vec3(4.0));
  w /= (w.x + w.y + w.z);
  vec3 tx = texture2D(uRockDetail, q.zy + vec2(0.31, 0.17)).rgb;
  vec3 ty = texture2D(uRockDetail, q.xz + vec2(0.53, 0.71)).rgb;
  vec3 tz = texture2D(uRockDetail, q.xy).rgb;
  // Whiteout blend: each projection's tangent normal added to the world normal's matching components.
  vec2 nx = tx.rg * 2.0 - 1.0;
  vec2 ny = ty.rg * 2.0 - 1.0;
  vec2 nz = tz.rg * 2.0 - 1.0;
  vec3 sx = vec3(0.0, nx.y, nx.x) * sign(n.x);
  vec3 sy = vec3(ny.x, 0.0, ny.y) * sign(n.y);
  vec3 sz = vec3(nz.x, nz.y, 0.0) * sign(n.z);
  vec3 bent = normalize(n + (sx * w.x + sy * w.y + sz * w.z) * 1.1 * fade);
  float lum = tx.b * w.x + ty.b * w.y + tz.b * w.z;
  return vec4(bent, (lum - 0.5) * fade);
}`;
