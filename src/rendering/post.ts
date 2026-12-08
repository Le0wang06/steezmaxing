// Post-processing by quality level:
//   full: scene into a half-float target with 4x MSAA, subtle bloom on the
//         brightest snow and the sun, then one grade pass (adds the bloom, AgX
//         tone mapping, a light "punchy" look, cool shade / warm light, dither)
//         to the screen.
//   fxaa: scene into a half-float target, grade, FXAA to the screen.
//   none: the scene straight to the screen with the renderer's AgX tone mapping.

import { HalfFloatType, RawShaderMaterial, Vector2, WebGLRenderTarget, type Camera, type Scene, type Texture, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { HIGHLIGHT_SHAPE_GLSL } from './grade.ts';
import type { QualitySettings } from './quality.ts';

/**
 * UnrealBloomPass that leaves its glow in a texture (`glow`) for the grade pass to add, instead of
 * blending it back into the scene target. On high the scene target has 4x MSAA, and that blend reopened
 * the multisampled target and resolved it a second time: 1.9 ms of a 6.7 ms frame at device pixel
 * ratio 2 on the studio machine, for the same sum (scene + glow, before tone mapping). Steps 1-3 are
 * three's UnrealBloomPass.render (0.187) unchanged; only its final blend is left out.
 */
export class GlowPass extends UnrealBloomPass {
  private readonly quad = new FullScreenQuad();
  private readonly oldClear = { colour: this.clearColor.clone(), alpha: 1 };
  private static readonly ACROSS = new Vector2(1, 0);
  private static readonly DOWN = new Vector2(0, 1);

  constructor(resolution: Vector2, strength: number, radius: number, threshold: number) {
    super(resolution, strength, radius, threshold);
    this.needsSwap = false;
  }

  /** The composited glow, valid after render(); the grade pass samples it. */
  get glow(): Texture {
    const t = this.renderTargetsHorizontal[0];
    if (!t) throw new Error('GlowPass has no mip targets');
    return t.texture;
  }

  override render(renderer: WebGLRenderer, _writeBuffer: WebGLRenderTarget, readBuffer: WebGLRenderTarget): void {
    renderer.getClearColor(this.oldClear.colour);
    this.oldClear.alpha = renderer.getClearAlpha();
    const oldAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setClearColor(this.clearColor, 0);
    // 1. The bright areas.
    const high = this.highPassUniforms as Record<string, { value: unknown }>;
    if (high['tDiffuse']) high['tDiffuse'].value = readBuffer.texture;
    if (high['luminosityThreshold']) high['luminosityThreshold'].value = this.threshold;
    this.quad.material = this.materialHighPassFilter;
    renderer.setRenderTarget(this.renderTargetBright);
    renderer.clear();
    this.quad.render(renderer);
    // 2. Blur each mip, across then down.
    let input = this.renderTargetBright;
    for (let i = 0; i < this.nMips; i++) {
      const blur = this.separableBlurMaterials[i];
      const across = this.renderTargetsHorizontal[i];
      const down = this.renderTargetsVertical[i];
      if (!blur || !across || !down) break;
      const u = blur.uniforms as Record<string, { value: unknown }>;
      this.quad.material = blur;
      if (u['colorTexture']) u['colorTexture'].value = input.texture;
      if (u['direction']) u['direction'].value = GlowPass.ACROSS;
      renderer.setRenderTarget(across);
      renderer.clear();
      this.quad.render(renderer);
      if (u['colorTexture']) u['colorTexture'].value = across.texture;
      if (u['direction']) u['direction'].value = GlowPass.DOWN;
      renderer.setRenderTarget(down);
      renderer.clear();
      this.quad.render(renderer);
      input = down;
    }
    // 3. Composite the mips into the first horizontal target (the glow texture).
    const c = this.compositeMaterial.uniforms as Record<string, { value: unknown }>;
    if (c['bloomStrength']) c['bloomStrength'].value = this.strength;
    if (c['bloomRadius']) c['bloomRadius'].value = this.radius;
    if (c['bloomTintColors']) c['bloomTintColors'].value = this.bloomTintColors;
    this.quad.material = this.compositeMaterial;
    renderer.setRenderTarget(this.renderTargetsHorizontal[0] ?? null);
    renderer.clear();
    this.quad.render(renderer);
    renderer.setClearColor(this.oldClear.colour, this.oldClear.alpha);
    renderer.autoClear = oldAutoClear;
  }

  override dispose(): void {
    this.quad.dispose();
    super.dispose();
  }
}

/** The grade pass; with `bloom` it adds the glow texture (`tBloom`) to the scene before tone mapping. */
function gradeMaterial(bloom: boolean): RawShaderMaterial {
  const defines: Record<string, string> = { AGX_TONE_MAPPING: '', SRGB_TRANSFER: '' };
  if (bloom) defines['BLOOM'] = '';
  return new RawShaderMaterial({
    name: 'SteezGrade',
    uniforms: { tDiffuse: { value: null }, tBloom: { value: null }, toneMappingExposure: { value: 1 } },
    defines,
    vertexShader: /* glsl */ `
      precision highp float;
      uniform mat4 modelViewMatrix;
      uniform mat4 projectionMatrix;
      attribute vec3 position;
      attribute vec2 uv;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      #ifdef BLOOM
      uniform sampler2D tBloom;
      #endif
      #include <tonemapping_pars_fragment>
      #include <colorspace_pars_fragment>
      ${HIGHLIGHT_SHAPE_GLSL}
      varying vec2 vUv;
      void main() {
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        #ifdef BLOOM
        c += texture2D(tBloom, vUv).rgb;
        #endif
        c = AgXToneMapping(c);
        // A light "punchy" look on top of AgX's neutral base.
        c = pow(max(c, 0.0), vec3(1.08));
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, 1.12);
        // Sunlit snow sits in AgX's shoulder, where a stop of light between two slopes is a few levels
        // and the snowfield goes flat white: stretch luminance about the snow's level (grade.ts).
        // Luminance only, so a faint tint is not stretched into a colour cast.
        c *= stzHighlightShape(l) / max(l, 1e-4);
        l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        // Cool shade, a touch of warmth in the mid-tones; sunlit snow stays neutral white, not cream.
        float shade = 1.0 - smoothstep(0.05, 0.4, l);
        float warm = smoothstep(0.05, 0.3, l) * (1.0 - smoothstep(0.4, 0.75, l));
        c *= mix(vec3(1.0), vec3(0.975, 0.99, 1.04), shade) * mix(vec3(1.0), vec3(1.012, 1.0, 0.988), warm);
        c = clamp(c, 0.0, 1.0);
        vec4 outColor = vec4(c, 1.0);
        #ifdef SRGB_TRANSFER
        outColor = sRGBTransferOETF(outColor);
        #endif
        // Half-step dither so the sky gradient does not band.
        float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        outColor.rgb += (n - 0.5) / 255.0;
        gl_FragColor = outColor;
      }`,
  });
}

export class PostPipeline {
  private readonly renderer: WebGLRenderer;
  private composer: EffectComposer | null = null;
  private fxaa: FXAAPass | null = null;
  private mode: QualitySettings['post'] = 'none';
  private readonly size = new Vector2(1, 1);

  constructor(renderer: WebGLRenderer) {
    this.renderer = renderer;
  }

  /** Rebuilds the chain for a quality level (the scene pass is attached lazily on the first render). */
  configure(q: QualitySettings, width: number, height: number): void {
    this.composer?.dispose();
    this.composer = null;
    this.fxaa = null;
    this.grade = null;
    this.mode = q.post;
    this.size.set(width, height);
    if (q.post === 'none') return;
    const pr = this.renderer.getPixelRatio();
    const target = new WebGLRenderTarget(Math.max(1, width * pr), Math.max(1, height * pr), {
      type: HalfFloatType,
      samples: q.post === 'full' ? q.msaa : 0,
    });
    const composer = new EffectComposer(this.renderer, target);
    composer.setPixelRatio(pr);
    composer.setSize(width, height);
    this.composer = composer;
    this.pending = { bloom: q.bloom, fxaa: q.post === 'fxaa' };
  }

  private pending: { bloom: boolean; fxaa: boolean } | null = null;
  private grade: ShaderPass | null = null;

  private build(scene: Scene, camera: Camera): void {
    const composer = this.composer;
    const p = this.pending;
    if (!composer || !p) return;
    composer.addPass(new RenderPass(scene, camera));
    const glow = p.bloom ? new GlowPass(this.size.clone(), 0.16, 0.45, 1.25) : null;
    if (glow) composer.addPass(glow);
    const grade = new ShaderPass(gradeMaterial(glow !== null));
    const bloomUniform = grade.uniforms['tBloom'];
    if (glow && bloomUniform) bloomUniform.value = glow.glow;
    this.grade = grade;
    composer.addPass(grade);
    if (p.fxaa) {
      this.fxaa = new FXAAPass();
      composer.addPass(this.fxaa);
    }
    composer.setSize(this.size.x, this.size.y);
    this.pending = null;
  }

  /**
   * Where the scene pass draws: the chain's half-float target, or null when the scene goes straight
   * to the screen. Programs depend on it (colour space, tone mapping), so precompiling must use it.
   */
  sceneTarget(): WebGLRenderTarget | null {
    return this.mode === 'none' || !this.composer ? null : this.composer.renderTarget1;
  }

  setSize(width: number, height: number): void {
    this.size.set(width, height);
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
      this.composer.setSize(width, height);
    }
  }

  render(scene: Scene, camera: Camera): void {
    if (this.mode === 'none' || !this.composer) {
      this.renderer.render(scene, camera);
      return;
    }
    // The passes are built on the first render after configure(); this game has one scene and one camera.
    if (this.pending) this.build(scene, camera);
    // The grade does the tone mapping here, so it takes the renderer's exposure (as the direct path does).
    const exposure = this.grade?.uniforms['toneMappingExposure'];
    if (exposure) exposure.value = this.renderer.toneMappingExposure;
    this.composer.render();
  }
}
