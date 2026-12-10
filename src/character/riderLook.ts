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

import { PALETTE } from './palette.ts';

/** Garment kinds in the merged clothes mesh (the _cloth attribute's w x 4). */
export const KIND = { pants: 1, jacket: 2, beanie: 3, gaiter: 4 } as const;

/** How much of the sky's fill light the cloth takes (1 = as much as the snow). */
const CLOTH_FILL = 0.72;

/** Full scale of the fold height map in metres: texel value v is a height of (v - 0.5) x 2 x this (garments.py H_SCALE). */
export const FABRIC_HEIGHT_SCALE = 0.01;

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

// A thin line where d crosses zero, antialiased by screen-space size (for the bump).
float seam(float d, float width) {
  float w = max(fwidth(d), 1e-5);
  return 1.0 - smoothstep(width, width + w * 1.5, abs(d));
}

// A thin printed or stitched line: like seam(), but it fades out once it is thinner than a pixel
// instead of spreading into a dark band at a distance.
float fine(float d, float width) {
  float w = max(fwidth(d), 1e-5);
  return (1.0 - smoothstep(width, width + w * 1.5, abs(d))) * clamp(2.0 * width / w, 0.0, 1.0);
}

// A seam: the bump of the joined panels, and a darker line with a row of topstitching either side.
void stitched(float d, float gate, inout vec3 col, inout float h) {
  h -= seam(d, 0.0018) * gate;
  float lines = 0.55 * fine(d, 0.0009) + 0.4 * fine(abs(d) - 0.0045, 0.0005);
  col *= 1.0 - lines * gate;
}

// Distance from p to the segment a-b.
float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float t = clamp(dot(p - a, ab) / dot(ab, ab), 0.0, 1.0);
  return length(p - a - ab * t);
}

// Ripstop: the heavier threads of a square grid woven into the nylon every 6 mm. Planes of a 3D grid in
// bind space cut the surface in the grid's lines; each line fades out once it is thinner than a pixel.
float ripstop(vec3 p) {
  vec3 d = (0.5 - abs(fract(p / 0.006) - 0.5)) * 0.006;
  return max(max(fine(d.x, 0.00022), fine(d.y, 0.00022)), fine(d.z, 0.00022));
}

// Twill: the diagonal rib of a heavy cotton-like weave, 2.5 mm apart, faded below a pixel.
float twill(vec3 p) {
  float phase = (p.y + 0.7 * p.x + 0.7 * p.z) * 2513.0;
  float fade = clamp(1.4 - 0.7 * fwidth(phase), 0.0, 1.0);
  return (0.5 + 0.5 * sin(phase)) * fade;
}

// Base colour, roughness and a seam height (x 1.5 mm) by garment and bind position.
void garment(float kind, vec3 p, out vec3 col, out float rough, out float h) {
  float ax = abs(p.x);
  h = 0.0;
  // Matte nylon is never one roughness: a slow drift where it has been worn and rubbed.
  float wear = sNoise(p * 7.0) - 0.5;
  if (kind < 1.5) {
    // Pants: sand twill, darker articulated knee panels, a scuff guard above the hem (which drops at the back).
    col = ${srgb(PALETTE.pants)};
    float tw = twill(p);
    rough = 0.9 + 0.06 * wear - 0.04 * tw;
    col *= 0.97 + 0.05 * tw;
    h += 0.12 * tw;
    float front = step(-0.01, p.z);
    col = mix(col, ${srgb(PALETTE.pantsPanel)}, step(0.4, p.y) * step(p.y, 0.6) * front);
    stitched(p.y - 0.4, front, col, h);
    stitched(p.y - 0.6, front, col, h);
    float guardTop = 0.095 + 0.32 * (p.z + 0.08) + 0.07;
    col = mix(col, ${srgb(PALETTE.scuff)}, 1.0 - smoothstep(guardTop - 0.003, guardTop, p.y));
    stitched(p.y - guardTop, 1.0, col, h);
    // Cargo pocket on the outside of each thigh (folds.py stands it off the leg in the mesh): a
    // dark flap and stitched edges.
    float pocket = step(0.16, ax) * (1.0 - smoothstep(0.05, 0.053, abs(p.z - 0.02))) * step(0.55, p.y) * step(p.y, 0.708);
    col = mix(col, ${srgb(PALETTE.pantsPanel)}, pocket * step(0.672, p.y));
    stitched(p.y - 0.551, pocket, col, h);
    stitched(abs(p.z - 0.02) - 0.051, step(0.16, ax) * step(0.55, p.y) * step(p.y, 0.708), col, h);
    // Centre seam of the seat and fly, and the outseam down each leg.
    stitched(p.x, step(0.8, p.y), col, h);
    stitched(p.z + 0.036, step(0.17, ax) * step(p.y, 0.8), col, h);
  } else if (kind < 2.5) {
    // Jacket: body and sleeves in the main colour; a chevron yoke over the chest, back and dropped
    // shoulders, the hood, the cuffs and the hem band dark; accent zip tape, piping and drawcord ends.
    col = ${srgb(PALETTE.jacket)};
    float rip = ripstop(p);
    rough = 0.84 + 0.08 * wear - 0.12 * rip;
    h += 0.1 * rip;
    float sleeve = smoothstep(0.248, 0.252, ax) * step(1.3, p.y);
    float yokeLine = 1.3 + 0.075 * smoothstep(0.0, 0.2, ax);
    float yoke = step(yokeLine, p.y) * (1.0 - sleeve);
    // The cuff band: the last 3.7 cm of the sleeve (garments.py SLEEVE_END = 0.622).
    float cuff = smoothstep(0.583, 0.587, ax);
    float hemA = p.y - (0.795 + 0.09 * p.z);
    float hem = (1.0 - smoothstep(0.029, 0.032, hemA)) * (1.0 - step(0.25, ax));
    col = mix(col, ${srgb(PALETTE.yoke)}, max(yoke, hem));
    col *= 1.0 - 0.07 * rip;
    // Accent piping under the yoke seam, then the seams themselves.
    col = mix(col, ${srgb(PALETTE.accent)}, fine(p.y - yokeLine + 0.005, 0.0018) * (1.0 - sleeve) * step(p.y, 1.5));
    stitched(p.y - yokeLine, (1.0 - sleeve) * step(p.y, 1.5), col, h);
    stitched(ax - 0.25, step(1.3, p.y), col, h);
    stitched(ax - 0.585, 1.0, col, h);
    stitched(hemA - 0.0305, step(ax, 0.25), col, h);
    float front = step(0.0, p.z);
    // Zip: accent tape, dark teeth.
    col = mix(col, ${srgb(PALETTE.accent)}, (1.0 - smoothstep(0.008, 0.01, ax)) * front);
    col = mix(col, vec3(0.05), (1.0 - smoothstep(0.0025, 0.004, ax)) * front);
    // Zips in the chest pocket (lead side) and both hand pockets, along their welts.
    float chest = segDist(p.xy, vec2(0.07, 1.365), vec2(0.095, 1.215));
    col = mix(col, vec3(0.05), seam(chest, 0.0022) * step(0.0, p.x) * front);
    float hand = segDist(vec2(ax, p.y), vec2(0.072, 1.035), vec2(0.152, 0.875));
    col = mix(col, vec3(0.05), seam(hand, 0.002) * front);
    // Drawcord ends at the hem, either side of the zip.
    float toggle = 1.0 - smoothstep(0.006, 0.0075, length(vec2(ax - 0.085, hemA - 0.012)));
    col = mix(col, ${srgb(PALETTE.accent)}, toggle * step(0.03, p.z));
    // Side seams.
    stitched(p.z + 0.01, step(ax, 0.2) * step(p.y, 1.3), col, h);
  } else if (kind < 3.5) {
    // Beanie: a chunky rib knit running up to the crown, a folded cuff (its fold line a shade
    // darker where the knit turns), and a small woven label on the cuff over the lead temple.
    vec3 q = p - vec3(0.0, 1.7, -0.005);
    float az = atan(q.x, q.z);
    // The ribs gather towards the crown: fade them where they get thinner than a few pixels (and at
    // the pole, where the azimuth has no meaning), so they never turn into a moire star.
    float ribPhase = az * 44.0;
    float ribFade = clamp(1.6 - 0.9 * fwidth(ribPhase), 0.0, 1.0) * smoothstep(0.02, 0.06, length(q.xz));
    float rib = 0.5 + 0.5 * sin(ribPhase) * ribFade;
    float knit = sNoise(p * vec3(160.0, 70.0, 160.0));
    // The cuff's folded top (tools/character/blender/head_gear.py cuff_top) and the rim (beanie_edge).
    float front = pow(0.5 + 0.5 * cos(az), 1.6);
    float top = 1.63 + 0.117 * front + 0.042 + 0.018 * (0.5 - 0.5 * cos(az));
    float rim = 1.63 + 0.117 * front - 0.014 * exp(-pow((abs(az) - 1.745) / 0.489, 2.0));
    float toTop = top - p.y;
    float cuff = smoothstep(-0.002, 0.002, toTop);
    col = ${srgb(PALETTE.beanie)} * (0.84 + 0.12 * knit + 0.1 * rib) * (1.0 - 0.18 * (1.0 - smoothstep(0.0, 0.006, abs(toTop))));
    rough = 0.97;
    h += 0.35 * knit + 0.6 * rib * (0.6 + 0.4 * cuff);
    float label = (1.0 - smoothstep(0.012, 0.014, abs(az - 1.05) * 0.11)) * (1.0 - smoothstep(0.009, 0.011, abs(p.y - 0.5 * (top + rim))));
    col = mix(col, ${srgb(PALETTE.accent)}, label);
  } else {
    // Neck gaiter: a dark heather rib knit.
    float knit = sNoise(p * vec3(90.0, 40.0, 90.0));
    float rib = 0.5 + 0.5 * sin(atan(p.x, p.z + 0.02) * 70.0);
    col = ${srgb(PALETTE.gaiter)} * (0.88 + 0.16 * knit + 0.08 * rib);
    rough = 0.95;
    h += 0.2 * knit + 0.25 * rib;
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
    /** The front of the hem's tent over the left and right thighs, in the pelvis' bind frame, metres. */
    readonly uTentL: { value: Vector3 };
    readonly uTentR: { value: Vector3 };
  };
}

/**
 * Clothes (pants, jacket, gaiter) in one skinned mesh and one draw call:
 * matte fabric with a little sheen, the baked folds from the height map, colour
 * and seams from the shader, ambient occlusion and the garment kind from the
 * _cloth attribute, and the hem and hood swung by `swing` before skinning.
 */
export function createFabricMaterial(envMap: Texture | null, foldHeight: Texture): FabricMaterial {
  const swing = { uHem: { value: new Vector3() }, uHood: { value: new Vector3() }, uFlare: { value: 0 }, uTentL: { value: new Vector3() }, uTentR: { value: new Vector3() } };
  // Matte woven nylon: it reflects little (an F0 near 1.5%, not plastic's 4%), and only at grazing angles
  // does the weave catch the light, as a broad sheen tinted by the cloth itself (set per fragment below).
  // A white sheen at 0.45 used to turn every colour pale and satin-shiny.
  const mat = new MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0,
    specularIntensity: 0.38,
    sheen: 0.3,
    sheenRoughness: 0.9,
    sheenColor: new Color('#ffffff'),
    envMap,
    envMapIntensity: 0.25,
    side: DoubleSide,
  });
  mat.name = 'rider-fabric';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFoldHeight = { value: foldHeight };
    Object.assign(shader.uniforms, swing);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec4 _cloth;\nuniform vec3 uHem;\nuniform vec3 uHood;\nuniform float uFlare;\nuniform vec3 uTentL;\nuniform vec3 uTentR;\nvarying float vKind;\nvarying float vAo;\nvarying vec3 vRest;\nvarying vec2 vClothUv;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvKind = floor(_cloth.w * 4.0 + 0.5);\nvAo = _cloth.x;\nvRest = position;\nvClothUv = uv;\n// The hem swings and flares out from the torso axis (x = 0, z = -0.02); the hood swings.\nvec3 flareDir = normalize(vec3(position.x, 0.0, position.z + 0.02) + vec3(0.0, 0.0, 1e-4));\ntransformed += _cloth.y * (uHem + uFlare * flareDir) + _cloth.z * uHood;\n// The front of the hem tents over each thigh (left at +x), blended across the zip. The tent reaches further\n// up the skirt than the swing (the square root of the hem weight): a thigh raised near level in a landing\n// presses the jacket 10 to 20 cm above the hem, where the swing weight is already small.\ntransformed += sqrt(_cloth.y) * smoothstep(-0.07, 0.04, position.z) * mix(uTentR, uTentL, smoothstep(-0.05, 0.05, position.x));',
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
        vec4 diffuseColor = vec4( gCol * mix(0.45, 1.0, vAo) * (1.0 + 0.12 * cavity), opacity );`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(gRough - 0.08 * max(cavity, 0.0), 0.0, 1.0);')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_SHEEN\nmaterial.sheenColor = sheenColor * gCol;\n#endif')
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
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          // A soft sky rim, as stylised characters are lit: the silhouette's edge glows a little in the
          // cloth's own colour lifted towards the sky, so the figure reads as one soft form.
          float facing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
          float rim = pow(1.0 - facing, 3.0) * mix(0.3, 1.0, vAo);
          totalEmissiveRadiance += mix(gCol, vec3(0.7, 0.82, 1.0), 0.45) * rim * 0.25;
        }`,
      )
      // Less flat sky fill on the cloth than on the snow, so the sunlit and shaded sides of the body
      // part clearly and the figure reads as rounded forms rather than evenly lit blocks.
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= mix(0.45, 1.0, vAo) * ${CLOTH_FILL.toFixed(2)};`);
  };
  mat.customProgramCacheKey = () => 'rider-fabric-v9';
  return { material: mat, swing };
}

/** Bind-pose height of the lens opening's bottom and top (tools/character/blender/head_gear.py GOGGLE_Y +- OPEN_HH). */
const LENS_Y = [1.669, 1.741] as const;

/**
 * Mirrored goggle lens: a gradient mirror coating, deep red at the top running into gold at the
 * bottom, as fire-iridium lenses are. The coating's colour multiplies what it reflects, mostly pale
 * snow and horizon, so a single mid orange read as flat salmon; the gradient keeps it a mirror.
 */
export function createLensMaterial(envMap: Texture | null): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({
    color: 0xffffff,
    metalness: 1,
    roughness: 0.1,
    clearcoat: 0.4,
    clearcoatRoughness: 0.08,
    envMap,
    envMapIntensity: 1.5,
  });
  mat.name = 'rider-lens';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vLensY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLensY = position.y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vLensY;')
      .replace(
        'vec4 diffuseColor = vec4( diffuse, opacity );',
        `float lensT = smoothstep(${LENS_Y[0].toFixed(3)}, ${LENS_Y[1].toFixed(3)}, vLensY);
        vec4 diffuseColor = vec4( mix(${srgb(PALETTE.lensLow)}, ${srgb(PALETTE.lens)}, lensT), opacity );`,
      )
      // A mirror catches the sun as a highlight far brighter than anything round it, which blooms
      // into a white star when the lens turns edge-on (the brake pose, seen from behind). Cap it.
      .replace('#include <opaque_fragment>', 'outgoingLight = min(outgoingLight, vec3(1.1));\n#include <opaque_fragment>');
  };
  mat.customProgramCacheKey = () => 'rider-lens-v3';
  return mat;
}

export function createSkinMaterial(map: Texture | null): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({ map, color: new Color(PALETTE.skin), roughness: 0.55, sheen: 0.25, sheenRoughness: 0.5, sheenColor: new Color('#ffb59a') });
  mat.name = 'rider-skin';
  return mat;
}

/**
 * A small environment for reflections on the lens, goggles and board: deep sky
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
