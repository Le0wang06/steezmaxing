// The rider's look: colourway and materials. Panels, seams, zips and the cloth
// surface are drawn in the shader from each garment's bind-pose position, so
// colour edges are crisp at any distance and cost no textures. Colours are
// authored in sRGB here and converted by three.js.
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

/** Colourway: a warm ember jacket and olive pants read against white snow and blue sky. */
export const PALETTE = {
  ember: '#d4562a',
  slate: '#2b323c',
  mustard: '#e3a933',
  olive: '#4a5538',
  oliveDark: '#3a4430',
  scuff: '#1d1f22',
  bootUpper: '#2e2622',
  bootSole: '#a19c94',
  bootLace: '#b98c55',
  glove: '#1c1e21',
  palm: '#4b4440',
  gaiter: '#8f949a',
  helmet: '#30353c',
  goggleFrame: '#23272d',
  skiShell: '#ecebe7',
  skiCuff: '#2b323c',
  skiSole: '#1d1f22',
  lens: '#ef7a1c',
  skin: '#ffffff',
} as const;

/** Garment kinds in the merged soft-goods mesh (the aKind attribute). */
export const KIND = { boots: 0, pants: 1, jacket: 2, gloves: 3, gaiter: 4, skiBoots: 5 } as const;

function srgb(hex: string): string {
  const c = new Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
}

const FABRIC_GLSL = /* glsl */ `
varying float vKind;
varying float vAo;
varying vec3 vRest;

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

// Base colour, roughness and a height for the cloth surface, by garment and bind position.
void garment(float kind, vec3 p, out vec3 col, out float rough, out float h) {
  float ax = abs(p.x);
  h = 0.0;
  if (kind < 0.5) {
    // Boots: dark leather-look upper, light rubber sole, laced tongue in tan.
    col = ${srgb(PALETTE.bootUpper)};
    rough = 0.55;
    float lace = step(0.04, p.z) * step(0.03, p.y) * step(abs(ax - 0.13), 0.035);
    col = mix(col, ${srgb(PALETTE.bootLace)}, lace * (0.6 + 0.4 * step(0.5, fract(p.y * 55.0))));
    float sole = 1.0 - smoothstep(-0.016, -0.01, p.y);
    col = mix(col, ${srgb(PALETTE.bootSole)}, sole);
    rough = mix(rough, 0.85, sole);
    h -= 0.6 * seam(p.y + 0.012, 0.0015);
    h -= 0.5 * seam(p.y - 0.2, 0.002);
  } else if (kind < 1.5) {
    // Pants: olive, articulated knee panels, black scuff guard at the hem, cargo pocket.
    col = ${srgb(PALETTE.olive)};
    rough = 0.78;
    float knee = step(0.4, p.y) * step(p.y, 0.6) * step(-0.01, p.z);
    col = mix(col, ${srgb(PALETTE.oliveDark)}, knee);
    h -= seam(p.y - 0.4, 0.002) * step(-0.01, p.z) + seam(p.y - 0.6, 0.002) * step(-0.01, p.z);
    float guard = 1.0 - smoothstep(0.215, 0.225, p.y);
    col = mix(col, ${srgb(PALETTE.scuff)}, guard);
    h -= seam(p.y - 0.22, 0.002);
    float pocket = step(0.16, ax) * step(0.55, p.y) * step(p.y, 0.74) * step(abs(p.z), 0.08);
    h += 0.6 * pocket;
    h -= seam(p.y - 0.70, 0.002) * step(0.16, ax) * step(abs(p.z), 0.08);
    // Folds behind the knee and at the hip crease.
    h += 0.35 * sin(p.y * 160.0 + sNoise(p * 20.0) * 4.0) * (smoothstep(0.38, 0.47, p.y) - smoothstep(0.47, 0.56, p.y));
    h -= seam(p.x, 0.0015) * step(0.8, p.y);
  } else if (kind < 2.5) {
    // Jacket: ember body, slate yoke and sleeve tops, slate cuffs and hem band, mustard zip.
    col = ${srgb(PALETTE.ember)};
    rough = 0.62;
    float yokeLine = 1.385 - 0.09 * smoothstep(0.0, 0.2, ax);
    // Slate over the shoulder caps only; the sleeves stay ember so the colour reads from any side.
    float sleeveTop = step(0.22, ax) * step(ax, 0.36) * step(1.447, p.y);
    float yoke = max(step(yokeLine, p.y) * step(ax, 0.22), sleeveTop);
    col = mix(col, ${srgb(PALETTE.slate)}, yoke);
    h -= seam(p.y - yokeLine, 0.0018) * step(ax, 0.22) + seam(p.y - 1.447, 0.0018) * step(0.22, ax) * step(ax, 0.36) + seam(ax - 0.36, 0.0018) * step(1.447, p.y);
    float cuff = smoothstep(0.585, 0.59, ax);
    float hem = 1.0 - smoothstep(0.915, 0.92, p.y);
    col = mix(col, ${srgb(PALETTE.slate)}, max(cuff, hem));
    h -= seam(ax - 0.587, 0.002) + seam(p.y - 0.917, 0.002);
    float front = step(0.0, p.z);
    float zipTape = (1.0 - smoothstep(0.008, 0.01, ax)) * front;
    col = mix(col, ${srgb(PALETTE.mustard)}, zipTape);
    col = mix(col, vec3(0.06), (1.0 - smoothstep(0.0025, 0.004, ax)) * front);
    h -= 0.8 * (1.0 - smoothstep(0.0, 0.01, ax)) * front;
    // Chest pocket zip, angled, on the lead (left) side.
    float pz = p.y - (1.27 + 0.35 * (p.x - 0.06));
    col = mix(col, vec3(0.08), seam(pz, 0.0022) * step(0.05, p.x) * step(p.x, 0.15) * front);
    // Side seams and soft creases at the elbows and waist.
    h -= seam(p.z + 0.01, 0.0018) * step(ax, 0.2) * step(p.y, 1.3);
    h += 0.3 * sin(ax * 150.0 + sNoise(p * 18.0) * 3.0) * (smoothstep(0.38, 0.45, ax) - smoothstep(0.45, 0.52, ax));
    h += 0.25 * sin(p.y * 120.0 + sNoise(p * 15.0) * 3.0) * (smoothstep(0.95, 1.02, p.y) - smoothstep(1.02, 1.1, p.y));
  } else if (kind < 3.5) {
    // Gloves: black shell, grey-brown leather palm, mustard cuff pull.
    col = ${srgb(PALETTE.glove)};
    rough = 0.5;
    float palm = step(0.72, ax) * (1.0 - smoothstep(1.428, 1.434, p.y));
    col = mix(col, ${srgb(PALETTE.palm)}, palm);
    rough = mix(rough, 0.72, palm);
    col = mix(col, ${srgb(PALETTE.mustard)}, step(abs(ax - 0.655), 0.006) * step(1.45, p.y));
    h -= seam(ax - 0.705, 0.002);
  } else if (kind < 4.5) {
    // Neck gaiter: heather knit with a slate band.
    float knit = sNoise(p * vec3(90.0, 40.0, 90.0));
    col = ${srgb(PALETTE.gaiter)} * (0.93 + 0.1 * knit);
    rough = 0.92;
    col = mix(col, ${srgb(PALETTE.slate)}, step(abs(p.y - 1.52), 0.008));
    h += 0.2 * knit;
  } else {
    // Ski boots: glossy off-white shell, slate cuff, black sole, mustard buckles down the outside.
    col = ${srgb(PALETTE.skiShell)};
    rough = 0.22;
    float cuff = smoothstep(0.195, 0.2, p.y);
    col = mix(col, ${srgb(PALETTE.skiCuff)}, cuff);
    h -= seam(p.y - 0.1975, 0.0018);
    float sole = 1.0 - smoothstep(-0.02, -0.015, p.y);
    col = mix(col, ${srgb(PALETTE.skiSole)}, sole);
    rough = mix(rough, 0.8, sole);
    // Buckles: short bars on the outer side of each boot (away from the other foot), front half.
    float outer = step(0.012, ax - 0.114) * step(-0.05, p.z);
    float buckle = 0.0;
    buckle += step(abs(p.y - 0.06), 0.006);
    buckle += step(abs(p.y - 0.13), 0.006);
    buckle += step(abs(p.y - 0.24), 0.006);
    buckle += step(abs(p.y - 0.3), 0.006);
    buckle = min(1.0, buckle) * outer;
    col = mix(col, ${srgb(PALETTE.mustard)}, buckle);
    h += 0.8 * buckle;
    // Power strap round the top of the cuff.
    float strap = step(0.31, p.y) * step(p.y, 0.335);
    col = mix(col, vec3(0.03), strap);
    rough = mix(rough, 0.7, strap);
  }
  if (kind > 0.5 && kind < 2.5) {
    // Shell fabric (pants and jacket): soft drape folds running round the limbs (stretched along
    // them), and a ripstop grid that fades out before it could shimmer.
    float drape = sNoise(p * vec3(11.0, 3.2, 11.0)) + 0.5 * sNoise(p * vec3(23.0, 7.0, 23.0) + 4.1);
    h += 7.0 * (drape - 0.75);
    vec2 rs = vec2(p.x + p.z, p.y) * 260.0;
    float rw = max(fwidth(rs.x), fwidth(rs.y));
    float grid = max(1.0 - smoothstep(0.0, 0.12, abs(fract(rs.x) - 0.5) - 0.38), 1.0 - smoothstep(0.0, 0.12, abs(fract(rs.y) - 0.5) - 0.38));
    float ripstop = grid * (1.0 - smoothstep(0.25, 0.6, rw));
    h += 0.35 * ripstop;
    rough += 0.06 * ripstop;
    // Worn shell is a touch glossier on the folds' crowns, where it rubs.
    rough -= 0.06 * smoothstep(0.9, 1.3, drape);
  }
}
`;

/**
 * Soft goods (boots, pants, jacket, gloves, gaiter) in one skinned mesh and
 * one draw call: matte fabric with a little sheen, colour and seams from the
 * shader, ambient occlusion from the aAo attribute.
 */
export function createFabricMaterial(envMap: Texture | null): MeshPhysicalMaterial {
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
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute float aKind;\nattribute float aAo;\nvarying float vKind;\nvarying float vAo;\nvarying vec3 vRest;',
      )
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvKind = aKind;\nvAo = aAo;\nvRest = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FABRIC_GLSL}`)
      .replace(
        'vec4 diffuseColor = vec4( diffuse, opacity );',
        'vec3 gCol; float gRough; float gH;\ngarment(vKind, vRest, gCol, gRough, gH);\nvec4 diffuseColor = vec4( gCol * mix(0.55, 1.0, vAo), opacity );',
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough;')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // Height in metres (seams about 1.5 mm deep); Mikkelsen's surface-gradient bump.
          vec2 dH = vec2(dFdx(gH), dFdy(gH)) * 0.0015;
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
  mat.customProgramCacheKey = () => 'rider-fabric-v2';
  return mat;
}

/** Helmet shell and goggle frame: matte hard plastic, with a clear coat on the helmet. */
export function createHardGoodsMaterial(envMap: Texture | null): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.42,
    metalness: 0,
    clearcoat: 0.35,
    clearcoatRoughness: 0.35,
    envMap,
    envMapIntensity: 0.8,
    side: DoubleSide,
  });
  mat.name = 'rider-hard';
  return mat;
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
