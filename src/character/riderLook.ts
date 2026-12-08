// The rider's look: colourway and materials. The clothes' folds, pockets,
// welts and hem bands are modelled in Blender and baked into a height map
// (tools/character/blender/garments.py, folds.py) that the fabric shader bumps
// with; colour panels, seams and zips are drawn in the shader from each
// garment's bind-pose position, so colour edges are crisp at any distance.
// Colours are authored in sRGB here and converted by three.js.
//
// docs/CHARACTER.md describes the design these values produce.

import {
  BackSide,
  Color,
  DoubleSide,
  Mesh,
  MeshPhysicalMaterial,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  type Texture,
  type WebGLRenderer,
} from 'three';

/**
 * Colourway: a warm ember jacket and olive pants read against white snow and
 * blue sky. The modelled gear's finishes (tools/character/build-gear-model.ts) use the
 * same slate, mustard and ember.
 */
export const PALETTE = {
  ember: '#d4562a',
  slate: '#2b323c',
  mustard: '#e3a933',
  olive: '#4a5538',
  oliveDark: '#3a4430',
  scuff: '#1d1f22',
  gaiter: '#8f949a',
  lens: '#ef7a1c',
  skin: '#ffffff',
} as const;

/** Garment kinds in the merged clothes mesh (the _cloth attribute's w x 4). */
export const KIND = { pants: 1, jacket: 2, gaiter: 4 } as const;

/** Full scale of the fold height map in metres: texel value v is a height of (v - 0.5) x 2 x this (garments.py H_SCALE). */
export const FABRIC_HEIGHT_SCALE = 0.008;

function srgb(hex: string): string {
  const c = new Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
}

const FABRIC_GLSL = /* glsl */ `
varying float vKind;
varying float vAo;
varying vec3 vRest;
varying vec2 vClothUv;
uniform sampler2D uFoldHeight;

float sHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float sNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(sHash(i), sHash(i + vec3(1, 0, 0)), f.x), mix(sHash(i + vec3(0, 1, 0)), sHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(sHash(i + vec3(0, 0, 1)), sHash(i + vec3(1, 0, 1)), f.x), mix(sHash(i + vec3(0, 1, 1)), sHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}

// A thin line where d crosses zero, antialiased by screen-space size.
float seam(float d, float width) {
  float w = max(fwidth(d), 1e-5);
  return 1.0 - smoothstep(width, width + w * 1.5, abs(d));
}

// Distance from p to the segment a-b.
float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float t = clamp(dot(p - a, ab) / dot(ab, ab), 0.0, 1.0);
  return length(p - a - ab * t);
}

// Base colour, roughness and a seam height (x 1.5 mm) by garment and bind position.
void garment(float kind, vec3 p, out vec3 col, out float rough, out float h) {
  float ax = abs(p.x);
  h = 0.0;
  if (kind < 1.5) {
    // Pants: olive, articulated knee panels, a black scuff guard above the hem (which drops at the back).
    col = ${srgb(PALETTE.olive)};
    rough = 0.8;
    float knee = step(0.4, p.y) * step(p.y, 0.6) * step(-0.01, p.z);
    col = mix(col, ${srgb(PALETTE.oliveDark)}, knee);
    h -= seam(p.y - 0.4, 0.002) * step(-0.01, p.z) + seam(p.y - 0.6, 0.002) * step(-0.01, p.z);
    float guardTop = 0.095 + 0.32 * (p.z + 0.08) + 0.07;
    col = mix(col, ${srgb(PALETTE.scuff)}, 1.0 - smoothstep(guardTop - 0.003, guardTop, p.y));
    h -= seam(p.y - guardTop, 0.002);
    h -= seam(p.x, 0.0015) * step(0.8, p.y);
  } else if (kind < 2.5) {
    // Jacket: ember body, slate yoke and sleeve tops, slate cuffs and hem band, mustard zip.
    col = ${srgb(PALETTE.ember)};
    rough = 0.66;
    float yokeLine = 1.385 - 0.09 * smoothstep(0.0, 0.2, ax);
    // Slate over the shoulder caps only; the sleeves stay ember so the colour reads from any side.
    float sleeveTop = step(0.22, ax) * step(ax, 0.36) * step(1.447, p.y);
    float yoke = max(step(yokeLine, p.y) * step(ax, 0.22), sleeveTop);
    col = mix(col, ${srgb(PALETTE.slate)}, yoke);
    h -= seam(p.y - yokeLine, 0.0018) * step(ax, 0.22) + seam(p.y - 1.447, 0.0018) * step(0.22, ax) * step(ax, 0.36) + seam(ax - 0.36, 0.0018) * step(1.447, p.y);
    // Slate cuffs where the sleeves bunch into the gauntlets, and the drawcord hem band.
    float cuff = smoothstep(0.528, 0.532, ax);
    float hemA = p.y - (0.795 + 0.09 * p.z);
    float hem = (1.0 - smoothstep(0.029, 0.032, hemA)) * (1.0 - step(0.25, ax));
    col = mix(col, ${srgb(PALETTE.slate)}, max(cuff, hem));
    h -= seam(ax - 0.53, 0.002);
    float front = step(0.0, p.z);
    float zipTape = (1.0 - smoothstep(0.008, 0.01, ax)) * front * step(ax, 0.2);
    col = mix(col, ${srgb(PALETTE.mustard)}, zipTape);
    col = mix(col, vec3(0.06), (1.0 - smoothstep(0.0025, 0.004, ax)) * front);
    // Zips in the chest pocket (lead side) and both hand pockets, along their welts.
    float chest = segDist(p.xy, vec2(0.07, 1.365), vec2(0.095, 1.215));
    col = mix(col, vec3(0.07), seam(chest, 0.0022) * step(0.0, p.x) * front);
    float hand = segDist(vec2(ax, p.y), vec2(0.072, 1.035), vec2(0.152, 0.875));
    col = mix(col, vec3(0.07), seam(hand, 0.002) * front);
    // Side seams.
    h -= seam(p.z + 0.01, 0.0018) * step(ax, 0.2) * step(p.y, 1.3);
  } else {
    // Neck gaiter: heather knit.
    float knit = sNoise(p * vec3(90.0, 40.0, 90.0));
    col = ${srgb(PALETTE.gaiter)} * (0.93 + 0.1 * knit);
    rough = 0.92;
    h += 0.2 * knit;
  }
}
`;

/** The fabric material and the secondary motion it reads (set every frame; see clothSwing.ts). */
export interface FabricMaterial {
  readonly material: MeshPhysicalMaterial;
  readonly swing: {
    /** Offset of the jacket's hem at full swing weight, in the pelvis' bind frame, metres. */
    readonly uHem: { value: Vector3 };
    /** Offset of the hood's top at full swing weight, in the chest's bind frame, metres. */
    readonly uHood: { value: Vector3 };
    /** How far the hem flares out from the body, metres. */
    readonly uFlare: { value: number };
  };
}

/**
 * Clothes (pants, jacket, gaiter) in one skinned mesh and one draw call:
 * matte fabric with a little sheen, the baked folds from the height map, colour
 * and seams from the shader, ambient occlusion and the garment kind from the
 * _cloth attribute, and the hem and hood swung by `swing` before skinning.
 */
export function createFabricMaterial(envMap: Texture | null, foldHeight: Texture): FabricMaterial {
  const swing = { uHem: { value: new Vector3() }, uHood: { value: new Vector3() }, uFlare: { value: 0 } };
  const mat = new MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.7,
    metalness: 0,
    sheen: 0.45,
    sheenRoughness: 0.55,
    sheenColor: new Color('#fff3e6'),
    envMap,
    envMapIntensity: 0.55,
    side: DoubleSide,
  });
  mat.name = 'rider-fabric';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFoldHeight = { value: foldHeight };
    Object.assign(shader.uniforms, swing);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec4 _cloth;\nuniform vec3 uHem;\nuniform vec3 uHood;\nuniform float uFlare;\nvarying float vKind;\nvarying float vAo;\nvarying vec3 vRest;\nvarying vec2 vClothUv;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvKind = floor(_cloth.w * 4.0 + 0.5);\nvAo = _cloth.x;\nvRest = position;\nvClothUv = uv;\n// The hem swings and flares out from the torso axis (x = 0, z = -0.02); the hood swings.\nvec3 flareDir = normalize(vec3(position.x, 0.0, position.z + 0.02) + vec3(0.0, 0.0, 1e-4));\ntransformed += _cloth.y * (uHem + uFlare * flareDir) + _cloth.z * uHood;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FABRIC_GLSL}`)
      .replace(
        'vec4 diffuseColor = vec4( diffuse, opacity );',
        `vec3 gCol; float gRough; float gH;
        garment(vKind, vRest, gCol, gRough, gH);
        // Baked folds: height in metres here, and one texel along each screen axis for the bump.
        vec2 dSTdx = dFdx(vClothUv);
        vec2 dSTdy = dFdy(vClothUv);
        float fold0 = texture2D(uFoldHeight, vClothUv).x;
        float foldH = (fold0 - 0.5) * ${(2 * FABRIC_HEIGHT_SCALE).toFixed(4)};
        vec2 foldD = vec2(texture2D(uFoldHeight, vClothUv + dSTdx).x - fold0, texture2D(uFoldHeight, vClothUv + dSTdy).x - fold0) * ${(2 * FABRIC_HEIGHT_SCALE).toFixed(4)};
        // Fold valleys a little darker, crowns a little glossier, where cloth rubs.
        float cavity = clamp(foldH / 0.005, -1.0, 1.0);
        vec4 diffuseColor = vec4( gCol * mix(0.55, 1.0, vAo) * (1.0 + 0.12 * cavity), opacity );`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough - 0.06 * max(cavity, 0.0);')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // Mikkelsen's surface-gradient bump: the baked folds plus the shader's seams (about 1.5 mm deep).
          vec2 dH = vec2(dFdx(gH), dFdy(gH)) * 0.0015 + foldD;
          vec3 sx = dFdx(-vViewPosition);
          vec3 sy = dFdy(-vViewPosition);
          vec3 r1 = cross(sy, normal);
          vec3 r2 = cross(normal, sx);
          float det = dot(sx, r1);
          if (abs(det) > 1e-14) normal = normalize(abs(det) * normal - sign(det) * (dH.x * r1 + dH.y * r2));
        }`,
      )
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= mix(0.45, 1.0, vAo);');
  };
  mat.customProgramCacheKey = () => 'rider-fabric-v4';
  return { material: mat, swing };
}

/** Mirrored goggle lens: a warm gold mirror coating over a dark lens. */
export function createLensMaterial(envMap: Texture | null): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({
    color: new Color(PALETTE.lens),
    metalness: 1,
    roughness: 0.06,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    iridescence: 0.85,
    iridescenceIOR: 1.6,
    iridescenceThicknessMinimum: 300,
    iridescenceThicknessMaximum: 700,
    envMap,
    envMapIntensity: 2.2,
  });
  mat.name = 'rider-lens';
  return mat;
}

export function createSkinMaterial(map: Texture | null): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({ map, color: new Color(PALETTE.skin), roughness: 0.55, sheen: 0.25, sheenRoughness: 0.5, sheenColor: new Color('#ffb59a') });
  mat.name = 'rider-skin';
  return mat;
}

/**
 * A small environment for reflections on the lens, helmet and board: deep sky
 * overhead, pale horizon, bright snow below and a warm glow round the sun (the
 * sun's own highlight comes from the directional light). Prefiltered once.
 */
export function createRiderEnvironment(renderer: WebGLRenderer, sunDir: Vector3): Texture {
  const scene = new Scene();
  const mat = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    uniforms: { sun: { value: sunDir.clone().normalize() } },
    vertexShader: 'varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform vec3 sun;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 zenith = vec3(0.09, 0.22, 0.52);
        vec3 horizon = vec3(0.62, 0.74, 0.88);
        vec3 snow = vec3(0.92, 0.94, 0.98);
        vec3 col = d.y > 0.0 ? mix(horizon, zenith, pow(d.y, 0.6)) : mix(horizon, snow, smoothstep(0.0, 0.08, -d.y));
        // Only the glow round the sun: the sun itself is the scene's directional light, whose
        // specular every material already gets. A disc here as well lit every glossy face twice,
        // and prefiltered for rough surfaces it spread into a white sheet.
        float s = max(dot(d, sun), 0.0);
        col += vec3(1.0, 0.9, 0.75) * (pow(s, 20.0) * 0.35 + pow(s, 200.0) * 1.5);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  scene.add(new Mesh(new SphereGeometry(10, 48, 24), mat));
  const pmrem = new PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0, 0.1, 100);
  pmrem.dispose();
  mat.dispose();
  return target.texture;
}
