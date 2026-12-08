// Post-processing by quality level:
//   full: scene into a half-float target with 4x MSAA, subtle bloom on the
//         brightest snow and the sun, then one grade pass (AgX tone mapping,
//         a light "punchy" look, cool shade / warm light, dither) to the screen.
//   fxaa: scene into a half-float target, grade, FXAA to the screen.
//   none: the scene straight to the screen with the renderer's AgX tone mapping.

import { HalfFloatType, RawShaderMaterial, Vector2, WebGLRenderTarget, type Camera, type Scene, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { HIGHLIGHT_SHAPE_GLSL } from './grade.ts';
import type { QualitySettings } from './quality.ts';

function gradeMaterial(): RawShaderMaterial {
  return new RawShaderMaterial({
    name: 'SteezGrade',
    uniforms: { tDiffuse: { value: null }, toneMappingExposure: { value: 1 } },
    defines: { AGX_TONE_MAPPING: '', SRGB_TRANSFER: '' },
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
      #include <tonemapping_pars_fragment>
      #include <colorspace_pars_fragment>
      ${HIGHLIGHT_SHAPE_GLSL}
      varying vec2 vUv;
      void main() {
        vec3 c = texture2D(tDiffuse, vUv).rgb;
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
    if (p.bloom) composer.addPass(new UnrealBloomPass(this.size.clone(), 0.16, 0.45, 1.25));
    const grade = new ShaderPass(gradeMaterial());
    this.grade = grade;
    composer.addPass(grade);
    if (p.fxaa) {
      this.fxaa = new FXAAPass();
      composer.addPass(this.fxaa);
    }
    composer.setSize(this.size.x, this.size.y);
    this.pending = null;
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
