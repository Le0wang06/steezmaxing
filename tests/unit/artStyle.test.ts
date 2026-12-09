import { describe, expect, it } from 'vitest';
import { DataTexture, ShaderLib, Vector2, type WebGLProgramParametersWithUniforms, type WebGLRenderer } from 'three';
import {
  FACET_LIGHT_TINT,
  PALETTE,
  RIPPLES,
  SKY_GLOW,
  SNOW_SHADE_TINT,
  WIND_DIR,
  glslRgb,
  luminance,
  rippleProfile,
  sunGlow,
} from '../../src/environment/artStyle.ts';
import { SPLIT_TONE } from '../../src/rendering/grade.ts';
import { createTerrainMaterial, setTerrainShaderLow } from '../../src/rendering/terrainMaterial.ts';
import { AERIAL_GLSL, sceneUniforms } from '../../src/rendering/sceneUniforms.ts';
import { STYLE_NEEDS, addTerrainStyle, styleTerrainShader } from '../../src/terrain/terrainStyle.ts';
import { addSnowDetail } from '../../src/terrain/snowDetail.ts';
import { createSkyGlow } from '../../src/environment/skyGlow.ts';

describe('rippleProfile', () => {
  it('starts and ends flat at zero, so ripple after ripple joins without a step or a kink', () => {
    for (const f of [0, 1]) {
      const [h, dh] = rippleProfile(f);
      expect(h).toBeCloseTo(0, 9);
      expect(dh).toBeCloseTo(0, 9);
    }
  });

  it('peaks at the crest, where its slope is zero', () => {
    const [h, dh] = rippleProfile(RIPPLES.rise);
    expect(h).toBeCloseTo(1, 9);
    expect(dh).toBeCloseTo(0, 9);
  });

  it('has a derivative that matches the height numerically', () => {
    const e = 1e-5;
    for (let f = 0.01; f < 0.99; f += 0.0137) {
      const numeric = (rippleProfile(f + e)[0] - rippleProfile(f - e)[0]) / (2 * e);
      expect(rippleProfile(f)[1]).toBeCloseTo(numeric, 4);
    }
  });

  it('is a long gentle windward rise and a short steep lee face', () => {
    let maxRise = 0;
    let maxFall = 0;
    for (let f = 0; f <= 1; f += 0.001) {
      const dh = rippleProfile(f)[1];
      maxRise = Math.max(maxRise, dh);
      maxFall = Math.max(maxFall, -dh);
    }
    expect(maxFall).toBeGreaterThan(2 * maxRise);
    // In world terms (height a share of the wavelength) the lee stays a soft slope, not a wall of stripes.
    expect(maxFall * RIPPLES.height).toBeLessThan(0.3);
    expect(maxRise * RIPPLES.height).toBeGreaterThan(0.05);
  });

  it('blows along a unit direction', () => {
    expect(Math.hypot(WIND_DIR[0], WIND_DIR[1])).toBeCloseTo(1, 2);
  });
});

describe('sunGlow', () => {
  it('is zero away from the sun and grows steadily towards it', () => {
    expect(sunGlow(-1)).toBe(0);
    expect(sunGlow(0)).toBe(0);
    let prev = -1;
    for (let c = 0; c <= 1.0001; c += 0.01) {
      const g = sunGlow(Math.min(c, 1));
      expect(g).toBeGreaterThanOrEqual(prev);
      prev = g;
    }
    expect(sunGlow(1)).toBeCloseTo(SKY_GLOW.wideGain + SKY_GLOW.tightGain, 9);
  });

  it('fades the wide halo to almost nothing 60 degrees from the sun', () => {
    expect(sunGlow(Math.cos((60 * Math.PI) / 180))).toBeLessThan(0.02);
    expect(sunGlow(Math.cos((10 * Math.PI) / 180))).toBeGreaterThan(0.4);
  });
});

describe('palette', () => {
  it('orders the rock tones dark, mid, light, with the accents and seams in range', () => {
    const l = (k: keyof typeof PALETTE) => luminance(PALETTE[k]);
    expect(l('rockSeam')).toBeLessThan(l('rockDark'));
    expect(l('rockDark')).toBeLessThan(l('rockMid'));
    expect(l('rockMid')).toBeLessThan(l('rockLight'));
    expect(l('rockWarm')).toBeGreaterThan(l('rockMid'));
    expect(l('rockCool')).toBeGreaterThan(l('rockDark'));
    expect(l('rockLight')).toBeLessThan(l('ledgeSnow'));
  });

  it('keeps the warm accent warm and the cool accent cool', () => {
    expect(PALETTE.rockWarm[0]).toBeGreaterThan(PALETTE.rockWarm[2]);
    expect(PALETTE.rockCool[2]).toBeGreaterThan(PALETTE.rockCool[0]);
  });

  it('gives the tree crowns more light at the tips than in the depth', () => {
    expect(luminance(PALETTE.foliageTip)).toBeGreaterThan(luminance(PALETTE.foliageDeep));
  });

  it('tints without brightening or darkening much: shade on snow, facet light, split tone', () => {
    for (const tint of [SNOW_SHADE_TINT, FACET_LIGHT_TINT.warm, FACET_LIGHT_TINT.cool, SPLIT_TONE.shade, SPLIT_TONE.warm]) {
      expect(luminance(tint)).toBeGreaterThan(0.95);
      expect(luminance(tint)).toBeLessThan(1.05);
    }
    expect(SNOW_SHADE_TINT[2]).toBeGreaterThan(SNOW_SHADE_TINT[0]);
    expect(SPLIT_TONE.shade[2]).toBeGreaterThan(SPLIT_TONE.shade[0]);
    expect(SPLIT_TONE.warm[0]).toBeGreaterThan(SPLIT_TONE.warm[2]);
  });

  it('writes GLSL vec3 literals', () => {
    expect(glslRgb([1, 0.5, 0])).toBe('vec3(1.0000, 0.5000, 0.0000)');
  });
});

/** The real terrain fragment shader: three's physical shader after the terrain material's own hook. */
function terrainShader(kind: 'tile' | 'far', low: boolean, style: boolean): { fragment: string; key: string } {
  const texture = new DataTexture(new Uint8Array(4), 1, 1);
  const material = createTerrainMaterial(
    { kind, low, treeLine: 2000, treeFade: new Vector2(300, 600) },
    kind === 'tile'
      ? { tile: { detail: texture, canopy: texture, origin: new Vector2(), spacing: 13 } as never }
      : { far: { cover: texture, coverOrigin: new Vector2(), tileMetres: 1000, coverSize: 64 } as never },
  );
  if (kind === 'tile') addSnowDetail(material);
  if (style) addTerrainStyle(material);
  const shader = {
    uniforms: {},
    vertexShader: ShaderLib.physical.vertexShader,
    fragmentShader: ShaderLib.physical.fragmentShader,
  } as unknown as WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as WebGLRenderer);
  return { fragment: shader.fragmentShader, key: material.customProgramCacheKey() };
}

describe('terrain style shader hook', () => {
  it('finds every piece it needs in the real terrain shader, tile and backdrop', () => {
    for (const kind of ['tile', 'far'] as const) {
      const { fragment } = terrainShader(kind, false, false);
      for (const need of STYLE_NEEDS) expect(fragment, `${kind}: ${need}`).toContain(need);
    }
  });

  it('goes in at every anchor once, after the base shader declares what it reads', () => {
    for (const kind of ['tile', 'far'] as const) {
      const { fragment } = terrainShader(kind, false, true);
      expect(fragment.split('vec4 stzCells(vec2 p)').length - 1).toBe(1);
      expect(fragment).toContain('float stzRockAmt');
      expect(fragment).toContain('stzLedge');
      // The colour stage sits after the base shader has worked out stzSnow, and before alpha.
      expect(fragment.indexOf('float stzRockAmt')).toBeGreaterThan(fragment.indexOf('float stzSnow;'));
      expect(fragment.indexOf('float stzRockAmt')).toBeLessThan(fragment.indexOf('#include <alphamap_fragment>'));
      // The normal stage before the normal maps, the light stage before ambient occlusion.
      expect(fragment.indexOf('stzFluteG')).toBeLessThan(fragment.indexOf('#include <normal_fragment_maps>'));
      expect(fragment.lastIndexOf('reflectedLight.indirectDiffuse *= mix(vec3(1.0)')).toBeLessThan(fragment.indexOf('#include <aomap_fragment>'));
    }
  });

  it('leaves a shader without the base pieces alone', () => {
    expect(styleTerrainShader(ShaderLib.physical.fragmentShader)).toBeNull();
  });

  it('tags the program cache key once, and again after the low switch resets it', () => {
    const texture = new DataTexture(new Uint8Array(4), 1, 1);
    const material = createTerrainMaterial(
      { kind: 'far', low: false, treeLine: 2000, treeFade: new Vector2(300, 600) },
      { far: { cover: texture, coverOrigin: new Vector2(), tileMetres: 1000, coverSize: 64 } as never },
    );
    addTerrainStyle(material);
    addTerrainStyle(material);
    expect(material.customProgramCacheKey().match(/-st1/g)).toHaveLength(1);
    setTerrainShaderLow(material, 'far', true);
    expect(material.customProgramCacheKey()).not.toContain('-st1');
    addTerrainStyle(material);
    expect(material.customProgramCacheKey().match(/-st1/g)).toHaveLength(1);
    expect(material.customProgramCacheKey()).toContain('low');
  });

  it('keeps the heavy style work out of the low shader', () => {
    const { fragment } = terrainShader('tile', true, true);
    // Everything but the cheap shade tint sits behind #ifndef STZ_LOW, and the low define is on.
    expect(fragment).toContain('#ifndef STZ_LOW');
    expect(fragment.split('#ifndef STZ_LOW').length).toBeGreaterThanOrEqual(3);
  });
});

describe('sky glow', () => {
  it('shares the scene uniforms, so the sun and sky it reads are the ones the world uses', () => {
    const mesh = createSkyGlow();
    expect(mesh.material.uniforms['uAerialSun']).toBe(sceneUniforms.uAerialSun);
    expect(sceneUniforms.uAerialSun).toBe(sceneUniforms.uSunDir);
    expect(mesh.material.uniforms['uSky']).toBe(sceneUniforms.uSky);
    expect(mesh.material.fragmentShader).toContain(AERIAL_GLSL);
    expect(mesh.frustumCulled).toBe(false);
    expect(mesh.renderOrder).toBeGreaterThan(0);
    mesh.geometry.dispose();
    mesh.material.dispose();
  });
});
