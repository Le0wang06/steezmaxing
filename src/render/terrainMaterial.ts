// Terrain shading: a MeshStandardMaterial (so sun, sky light, shadows and fog
// all work) with its base colour and roughness replaced per pixel: snow on
// gentle ground, rock on steep faces, broken up with world-space noise.

import { MeshStandardMaterial } from 'three';

const NOISE_GLSL = /* glsl */ `
float stz_hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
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

export interface TerrainMaterialOptions {
  /** Altitude of the tree line in metres. */
  readonly treeLine: number;
  /**
   * 0..1: how strongly ground below the tree line is tinted as forest canopy.
   * The far backdrop has no tree meshes, so it carries the forest as colour.
   */
  readonly forestTint: number;
}

export function createTerrainMaterial(options: TerrainMaterialOptions): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uTreeLine'] = { value: options.treeLine };
    shader.uniforms['uForestTint'] = { value: options.forestTint };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vStzWorldPos;\nvarying vec3 vStzWorldNormal;',
      )
      .replace(
        '#include <project_vertex>',
        [
          '#include <project_vertex>',
          'vStzWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
          'vStzWorldNormal = normalize(mat3(modelMatrix) * objectNormal);',
        ].join('\n'),
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying vec3 vStzWorldPos;\nvarying vec3 vStzWorldNormal;\nuniform float uTreeLine;\nuniform float uForestTint;\n${NOISE_GLSL}\nfloat stzRock = 0.0;`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        {
          vec2 wp = vStzWorldPos.xz;
          float dist = length(vStzWorldPos - cameraPosition);
          // Fade detail out before it shrinks below a pixel, so distance stays clean instead of grainy.
          float fineFade = 1.0 - smoothstep(60.0, 400.0, dist);
          float midFade = 1.0 - smoothstep(1500.0, 6000.0, dist);
          float broad = stz_fbm(wp * 0.006);
          float mid = mix(0.5, stz_fbm(wp * 0.045), midFade);
          float fine = mix(0.5, stz_noise(wp * 0.6), fineFade);
          float up = normalize(vStzWorldNormal).y;
          // Snow holds up to roughly 38-46 degrees; the boundary wanders with noise.
          // A wide, noisy transition: a narrow one traces the 13 m triangles as hatching.
          float jitter = (broad - 0.5) * 0.14 + (mid - 0.5) * 0.10;
          float rockFull = 0.64 + jitter;
          float rockStart = 0.84 + jitter;
          stzRock = 1.0 - smoothstep(rockFull, rockStart, up);
          // Wind-scoured patches show a little rock on moderately steep ground too.
          stzRock = max(stzRock, smoothstep(0.78, 0.92, mid) * (1.0 - smoothstep(0.80, 0.92, up)) * 0.8);
          vec3 snow = vec3(0.90, 0.93, 0.97) * (0.96 + 0.04 * fine) - vec3(0.03, 0.02, 0.0) * (broad - 0.5);
          // Bands in the rock; faded out with distance before they alias into stripes.
          float strataFade = 1.0 - smoothstep(300.0, 1200.0, dist);
          float strata = mix(0.5, 0.5 + 0.5 * sin(vStzWorldPos.y * 0.35 + broad * 9.0), strataFade);
          vec3 rockDark = vec3(0.19, 0.18, 0.17);
          vec3 rockLight = vec3(0.38, 0.36, 0.33);
          vec3 rock = mix(rockDark, rockLight, clamp(mid * 0.8 + strata * 0.35 + fine * 0.15 - 0.15, 0.0, 1.0));
          // Snow lodged on ledges of the rock.
          float ledge = smoothstep(0.55, 0.75, up) * smoothstep(0.55, 0.8, fine * 0.5 + mid * 0.6);
          rock = mix(rock, snow * 0.85, ledge * 0.6);
          diffuseColor.rgb = mix(snow, rock, stzRock);
          // Forest canopy below the tree line on gentler ground, in clumps.
          float below = 1.0 - smoothstep(uTreeLine - 160.0, uTreeLine + 40.0, vStzWorldPos.y);
          float gentle = smoothstep(0.76, 0.9, up);
          // Dense well below the line, patchy close to it.
          float depth = smoothstep(uTreeLine - 160.0, uTreeLine - 600.0, vStzWorldPos.y);
          // Stand-sized clumps up close; an even canopy far away (where clumps would turn into camouflage blotches).
          float clumps = mix(0.62, smoothstep(0.3, 0.6, stz_fbm(wp * 0.011 + 3.1)), 1.0 - smoothstep(3000.0, 11000.0, dist));
          float cover = mix(clumps, 0.6 + 0.4 * clumps, depth);
          float forest = below * gentle * cover * uForestTint * (1.0 - stzRock);
          vec3 canopy = mix(vec3(0.06, 0.095, 0.08), snow * 0.7, 0.14 + 0.16 * mid);
          diffuseColor.rgb = mix(diffuseColor.rgb, canopy, forest);
        }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
        {
          // Wind ripples in the snow close to the camera: a small world-space bump.
          float d = length(vStzWorldPos - cameraPosition);
          float detail = 1.0 - smoothstep(25.0, 180.0, d);
          if (detail > 0.0) {
            vec2 p = vStzWorldPos.xz * vec2(0.22, 0.5);
            float e = 0.2;
            float h0 = stz_fbm(p);
            float hx = stz_fbm(p + vec2(e, 0.0));
            float hz = stz_fbm(p + vec2(0.0, e));
            vec3 g = vec3((hx - h0) / e, 0.0, (hz - h0) / e) * 0.28 * detail;
            normal = normalize(normal - mat3(viewMatrix) * g);
          }
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.82, 0.95, stzRock);',
      );
  };
  // Distinct program cache key so other standard materials are not affected.
  material.customProgramCacheKey = () => 'steez-terrain-v5';
  return material;
}
