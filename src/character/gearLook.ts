// The look of the modelled gear (public/models/gear.glb): one material for
// every hard and soft piece, driven per vertex. Colour is the vertex colour
// times a small canvas atlas (the ski topsheet across most of it, a white
// strip the plain parts sample); roughness, metalness, clear coat and the
// ambient occlusion baked in Blender come from the _pbr attribute, so the
// helmet's lacquer, the gloves' leather and the poles' aluminium share one
// draw call. tools/character/build-gear-model.ts writes the attributes and names the
// finishes.

import { CanvasTexture, DoubleSide, MeshPhysicalMaterial, SRGBColorSpace, type Texture } from 'three';
import { PALETTE } from './riderLook.ts';

/** Where the ski topsheet starts in the atlas (texture v from here to 1); tools/character/blender/board_gear.py maps the ski tops onto it. */
export const TOP_V0 = 0.25;

function canvas(w: number, h: number): { el: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const el = document.createElement('canvas');
  el.width = w;
  el.height = h;
  const ctx = el.getContext('2d');
  if (!ctx) throw new Error('No 2D canvas context for the gear atlas');
  return { el, ctx };
}

/** Colour atlas: the ski topsheet over the top three quarters, white below. Canvas y runs down; texture v up. */
function drawAtlas(w: number, h: number): HTMLCanvasElement {
  const { el, ctx } = canvas(w, h);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  const th = Math.round(h * (1 - TOP_V0));
  // Base: deep slate running into night blue towards the tip.
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#1c2129');
  grad.addColorStop(0.55, PALETTE.slate);
  grad.addColorStop(1, '#141c2c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, th);
  // Contour lines, like a map of the mountain, faint.
  ctx.lineWidth = 1.4;
  for (let k = 0; k < 9; k++) {
    ctx.strokeStyle = `rgba(227, 169, 51, ${0.1 + 0.025 * (k % 3)})`;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 8) {
      const y = th * (0.12 + k * 0.1) + Math.sin(x * 0.011 + k * 1.7) * 9 + Math.sin(x * 0.027 + k) * 4;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // Ember shovel with a chevron cut into it, and a thin ember tail cap.
  const tipX = w * 0.86;
  ctx.fillStyle = PALETTE.ember;
  ctx.beginPath();
  ctx.moveTo(tipX, 0);
  ctx.lineTo(w, 0);
  ctx.lineTo(w, th);
  ctx.lineTo(tipX, th);
  ctx.lineTo(tipX + w * 0.035, th / 2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = PALETTE.slate;
  ctx.beginPath();
  ctx.moveTo(tipX + w * 0.05, th * 0.18);
  ctx.lineTo(tipX + w * 0.085, th / 2);
  ctx.lineTo(tipX + w * 0.05, th * 0.82);
  ctx.lineTo(tipX + w * 0.062, th * 0.82);
  ctx.lineTo(tipX + w * 0.097, th / 2);
  ctx.lineTo(tipX + w * 0.062, th * 0.18);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = PALETTE.ember;
  ctx.fillRect(0, 0, w * 0.025, th);
  // Mustard pinstripes along both edges.
  ctx.fillStyle = PALETTE.mustard;
  ctx.fillRect(w * 0.025, th * 0.07, tipX - w * 0.025, th * 0.03);
  ctx.fillRect(w * 0.025, th * 0.9, tipX - w * 0.025, th * 0.03);
  // Wordmark ahead of the binding, reading from tail to tip.
  ctx.fillStyle = 'rgba(244, 241, 234, 0.92)';
  ctx.font = `600 ${Math.round(th * 0.34)}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillText('steezmaxing', w * 0.6, th / 2);
  ctx.font = `500 ${Math.round(th * 0.18)}px system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(244, 241, 234, 0.6)';
  ctx.fillText('170 / R15', w * 0.07, th / 2);
  return el;
}

/** The gear atlas texture. Needs a DOM (canvas). */
export function createGearAtlas(): CanvasTexture {
  const map = new CanvasTexture(drawAtlas(1024, 128));
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

/**
 * The gear material: vertex colour times the atlas, and the finish per
 * vertex from _pbr (x roughness, y metalness, z clear coat, w baked AO).
 * Double-sided, because the open cuffs, the boot collars and the helmet's
 * rim show their insides.
 */
export function createGearMaterial(envMap: Texture | null, atlas: Texture): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({
    vertexColors: true,
    map: atlas,
    roughness: 1,
    metalness: 1,
    clearcoat: 1,
    clearcoatRoughness: 0.14,
    envMap,
    // As the clothes (riderLook.ts): more turned dark plastics silver against the snow.
    envMapIntensity: 0.6,
    side: DoubleSide,
  });
  mat.name = 'rider-gear';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 _pbr;\nvarying vec4 vPbr;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPbr = _pbr;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vPbr;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= mix(0.55, 1.0, vPbr.w);')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vPbr.x;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vPbr.y;')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat *= vPbr.z;\n#endif')
      .replace(
        '#include <aomap_fragment>',
        '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= mix(0.3, 1.0, vPbr.w);\nreflectedLight.indirectSpecular *= mix(0.45, 1.0, vPbr.w);',
      );
  };
  mat.customProgramCacheKey = () => 'rider-gear-v1';
  return mat;
}
