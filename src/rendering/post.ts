// Post-processing by quality level:
//   full: scene into a half-float target with 4x MSAA, subtle bloom on the
//         brightest snow and the sun, then one grade pass (radial speed blur,
//         adds the bloom, ACES filmic tone mapping, a touch of saturation, a lift for
//         bright blues, cool shade / warm light, vignette, dither) to the screen.
//   fxaa: scene into a half-float target, a lighter bloom (quarter-size glow),
//         the grade with a shorter blur, FXAA to the screen.
//   none: the scene straight to the screen with the renderer's ACES filmic tone mapping.
//
// ACES rather than AgX (fun/graphics art pass): AgX's sigmoid took most of the colour out of the deep
// blue sky the director asked for (the Riders Republic look) and needed a saturation lift on top; ACES
// keeps the sky blue and gives snow and shade a filmic contrast of its own.

import { HalfFloatType, RawShaderMaterial, Vector2, WebGLRenderTarget, type Camera, type Scene, type Texture, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { HIGHLIGHT_SHAPE_GLSL, SPLIT_TONE } from './grade.ts';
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

  /**
   * `scale` shrinks the glow's targets below three's (half the frame for the first mip): 0.5 on medium
   * puts the first mip at a quarter of the frame, a quarter of the fill cost, for a glow that is soft
   * anyway.
   */
  private readonly scale: number;

  constructor(resolution: Vector2, strength: number, radius: number, threshold: number, scale = 1) {
    super(resolution.clone().multiplyScalar(scale), strength, radius, threshold);
    this.scale = scale;
    this.needsSwap = false;
  }

  override setSize(width: number, height: number): void {
    super.setSize(Math.max(2, Math.round(width * this.scale)), Math.max(2, Math.round(height * this.scale)));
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

/** The glow: strength, radius and the scene luminance it starts at (sunlit snow sits near 1, the sun disc far above). */
export const BLOOM = { strength: 0.16, radius: 0.45, threshold: 1.25 } as const;

/** What the grade pass draws besides the tone mapping (each is a define, so an absent one costs nothing). */
export interface GradeOptions {
  /** Add the glow texture (`tBloom`) before tone mapping. */
  readonly bloom: boolean;
  /** Radial speed-blur samples; 0 leaves the blur out of the shader. */
  readonly blurTaps: number;
  /** The speed vignette. */
  readonly vignette: boolean;
}

/** Strength of the blue lift on bright, bluish tones after tone mapping (the horizon haze, distant ridges): extra saturation, 0..1. */
export const BLUE_LIFT = 0.2;

/**
 * The grade pass: tone mapping and the look, plus (by define) the glow, the radial speed blur and the
 * speed vignette. The blur sits behind a uniform branch, so at rest it costs one comparison.
 */
function gradeMaterial(o: GradeOptions): RawShaderMaterial {
  const defines: Record<string, string> = { SRGB_TRANSFER: '' };
  if (o.bloom) defines['BLOOM'] = '';
  if (o.blurTaps > 0) defines['BLUR_TAPS'] = String(Math.round(o.blurTaps));
  if (o.vignette) defines['VIGNETTE'] = '';
  return new RawShaderMaterial({
    name: 'SteezGrade',
    uniforms: {
      tDiffuse: { value: null },
      tBloom: { value: null },
      toneMappingExposure: { value: 1 },
      uBlur: { value: 0 },
      uFocus: { value: new Vector2(0.5, 0.5) },
      uVignette: { value: 0 },
      uAspect: { value: 1 },
    },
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
      uniform float uBlur;
      uniform vec2 uFocus;
      uniform float uVignette;
      uniform float uAspect;
      #include <tonemapping_pars_fragment>
      #include <colorspace_pars_fragment>
      ${HIGHLIGHT_SHAPE_GLSL}
      varying vec2 vUv;
      void main() {
        float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        // Aspect-corrected offset from the focus of expansion (where the view is heading).
        vec2 fromFocus = vUv - uFocus;
        float r = length(fromFocus * vec2(uAspect, 1.0)) / max(uAspect, 1.0);
        #ifdef BLUR_TAPS
        if (uBlur > 0.0005) {
          // Radial blur towards the focus, nothing within ~0.14 of it and growing outwards, so the edges of
          // the frame stream past (r counts height over the aspect, so the rider below the focus, half the
          // frame tall, stays within ~0.2 and nearly sharp). Taps are jittered per pixel so the streaks do not band.
          float streak = uBlur * smoothstep(0.14, 0.62, r);
          vec3 sum = c;
          for (int k = 1; k < BLUR_TAPS; k++) {
            float s = (float(k) - n) / float(BLUR_TAPS - 1);
            sum += texture2D(tDiffuse, vUv - fromFocus * streak * s).rgb;
          }
          c = sum / float(BLUR_TAPS);
        }
        #endif
        #ifdef BLOOM
        c += texture2D(tBloom, vUv).rgb;
        #endif
        c = ACESFilmicToneMapping(c);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, 1.06);
        // Tone mapping takes some of the colour out of bright blues: the horizon haze and distant ridges
        // drift grey. Lift the saturation of bright, bluish tones only (blue over red), so the haze reads
        // pale blue and the distance layers; warm and neutral tones, sunlit snow among them, are untouched.
        float blueness = smoothstep(0.0, 0.05, c.b - c.r) * smoothstep(0.12, 0.4, l);
        c = max(mix(vec3(l), c, 1.0 + ${BLUE_LIFT.toFixed(3)} * blueness), 0.0);
        // Sunlit snow sits in the tone curve's shoulder, where a stop of light between two slopes is a few levels
        // and the snowfield goes flat white: stretch luminance about the snow's level (grade.ts).
        // Luminance only, so a faint tint is not stretched into a colour cast.
        c *= stzHighlightShape(l) / max(l, 1e-4);
        l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        // Cool shade, a touch of warmth in the mid-tones; sunlit snow stays neutral white, not cream.
        float shade = 1.0 - smoothstep(0.05, 0.4, l);
        float warm = smoothstep(0.05, 0.3, l) * (1.0 - smoothstep(0.4, 0.75, l));
        c *= mix(vec3(1.0), vec3(${SPLIT_TONE.shade.map((v) => v.toFixed(3)).join(', ')}), shade) * mix(vec3(1.0), vec3(${SPLIT_TONE.warm.map((v) => v.toFixed(3)).join(', ')}), warm);
        // Sunlit snow a warm white (sRGB about 219, 216, 210 where it was a flat 216 grey), so the sun side
        // and the blue shade side read apart. Far too little to go cream: beige is a darker, browner tone.
        float sunlit = smoothstep(0.35, 0.65, l) * (1.0 - smoothstep(0.9, 1.0, l));
        c *= mix(vec3(1.0), vec3(1.03, 1.0, 0.95), sunlit);
        #ifdef VIGNETTE
        // A lens's faint fall-off at rest, closing in with speed (uVignette), centred on the frame.
        float rv = length((vUv - 0.5) * vec2(uAspect, 1.0)) / length(vec2(uAspect, 1.0) * 0.5);
        c *= 1.0 - (0.07 + uVignette) * smoothstep(0.45, 1.05, rv);
        #endif
        c = clamp(c, 0.0, 1.0);
        vec4 outColor = vec4(c, 1.0);
        #ifdef SRGB_TRANSFER
        outColor = sRGBTransferOETF(outColor);
        #endif
        // Half-step dither so the sky gradient does not band.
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
    this.pending = { bloom: q.bloom, fxaa: q.post === 'fxaa', blurTaps: q.speedFx.blurTaps, vignette: q.speedFx.vignette };
  }

  private pending: { bloom: QualitySettings['bloom']; fxaa: boolean; blurTaps: number; vignette: boolean } | null = null;
  private grade: ShaderPass | null = null;

  private build(scene: Scene, camera: Camera): void {
    const composer = this.composer;
    const p = this.pending;
    if (!composer || !p) return;
    composer.addPass(new RenderPass(scene, camera));
    // Full: three's glow from half the frame. Lite (medium): from a quarter, a quarter of the fill.
    const glow = p.bloom === 'off' ? null : new GlowPass(this.size.clone(), BLOOM.strength, BLOOM.radius, BLOOM.threshold, p.bloom === 'lite' ? 0.5 : 1);
    if (glow) composer.addPass(glow);
    const grade = new ShaderPass(gradeMaterial({ bloom: glow !== null, blurTaps: p.blurTaps, vignette: p.vignette }));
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

  /** This frame's speed effects (speedFx.ts): blur streak, focus of expansion in uv, extra vignette. */
  setSpeedFx(blur: number, focus: readonly [number, number], vignette: number): void {
    this.speed.blur = blur;
    this.speed.fx = focus[0];
    this.speed.fy = focus[1];
    this.speed.vignette = vignette;
  }

  private readonly speed = { blur: 0, fx: 0.5, fy: 0.5, vignette: 0 };

  render(scene: Scene, camera: Camera): void {
    if (this.mode === 'none' || !this.composer) {
      this.renderer.render(scene, camera);
      return;
    }
    // The passes are built on the first render after configure(); this game has one scene and one camera.
    if (this.pending) this.build(scene, camera);
    const u = this.grade?.uniforms;
    if (u) {
      // The grade does the tone mapping here, so it takes the renderer's exposure (as the direct path does).
      const set = (name: string, value: number): void => {
        const uniform = u[name];
        if (uniform) uniform.value = value;
      };
      set('toneMappingExposure', this.renderer.toneMappingExposure);
      set('uBlur', this.speed.blur);
      set('uVignette', this.speed.vignette);
      set('uAspect', this.size.x / Math.max(1, this.size.y));
      const focus = u['uFocus']?.value as Vector2 | undefined;
      focus?.set(this.speed.fx, this.speed.fy);
    }
    this.composer.render();
  }
}
