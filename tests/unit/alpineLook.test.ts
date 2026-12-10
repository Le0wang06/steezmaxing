// The alpine look (fun/graphics): the designed sky ramp, the cloud deck's settings, the spruce model,
// the rock scan and the rocks' shaders. Pixels are judged in the stills (tests/e2e/rendering.spec.ts);
// these pin the numbers and shapes the stills depend on.

import { statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from 'three';
import { SKY_LOOK } from '../../src/rendering/sky.ts';
import { CLOUDS, CLOUD_GLSL, CLOUD_WIND } from '../../src/rendering/clouds.ts';
import { SOLID_U, SPRUCE, crownRadius, spruceBranchTexture, spruceFarGeometry, spruceNearGeometry, triangleCount } from '../../src/environment/conifer.ts';
import { coniferFarGeometry, coniferNearGeometry } from '../../src/environment/trees.ts';
import { ROCK_DETAIL_GLSL, ROCK_SCAN_M, rockDetailUniforms } from '../../src/environment/rockDetail.ts';
import { ROCK_BOUNCE, rockGeometry } from '../../src/environment/rocks.ts';

const rec709 = (c: readonly number[]): number => 0.2126 * (c[0] ?? 0) + 0.7152 * (c[1] ?? 0) + 0.0722 * (c[2] ?? 0);

describe('designed sky ramp', () => {
  it('keeps the modelled sky luminance at both ends (it changes hue, not brightness)', () => {
    expect(rec709(SKY_LOOK.horizon)).toBeGreaterThan(0.95);
    expect(rec709(SKY_LOOK.horizon)).toBeLessThan(1.02);
    expect(rec709(SKY_LOOK.zenith)).toBeGreaterThan(0.95);
    expect(rec709(SKY_LOOK.zenith)).toBeLessThan(1.02);
  });

  it('runs from a pale horizon to a deep blue overhead', () => {
    expect(SKY_LOOK.horizon[2] / SKY_LOOK.horizon[0]).toBeLessThan(2);
    expect(SKY_LOOK.zenith[2] / SKY_LOOK.zenith[0]).toBeGreaterThan(10);
    expect(SKY_LOOK.zenithLift).toBeGreaterThan(1);
    expect(SKY_LOOK.zenithAt).toBeGreaterThan(0);
    expect(SKY_LOOK.zenithAt).toBeLessThan(1);
  });
});

describe('cloud deck', () => {
  it('drifts along a unit wind direction', () => {
    expect(Math.hypot(CLOUD_WIND[0], CLOUD_WIND[1])).toBeCloseTo(1, 2);
  });

  it('covers part of the sky, not all of it, and sits a couple of kilometres up', () => {
    expect(CLOUDS.coverage).toBeGreaterThan(0.1);
    expect(CLOUDS.coverage).toBeLessThan(0.6);
    expect(CLOUDS.heightKm).toBeGreaterThan(1);
    expect(CLOUDS.heightKm).toBeLessThan(5);
  });

  it('gives premultiplied colour and fades its octaves by pixel size', () => {
    expect(CLOUD_GLSL).toContain('vec4 stzClouds(vec3 dir, vec3 sunDir)');
    expect(CLOUD_GLSL).toContain('fwidth');
  });
});

describe('spruce', () => {
  const near = spruceNearGeometry();
  const far = spruceFarGeometry();

  it('is what the tree meshes draw', () => {
    expect(triangleCount(coniferNearGeometry())).toBe(triangleCount(near));
    expect(triangleCount(coniferFarGeometry())).toBe(triangleCount(far));
  });

  it('stands one unit tall on its base, its crown inside a unit-width footprint', () => {
    for (const g of [near, far]) {
      const box = new Box3().setFromBufferAttribute(g.getAttribute('position') as never);
      // The lowest boughs droop a few hundredths below the base, into the snow on a slope.
      expect(box.min.y).toBeGreaterThanOrEqual(-0.06);
      expect(box.max.y).toBeLessThanOrEqual(1.02);
      expect(box.max.y).toBeGreaterThan(0.9);
      const size = box.getSize(new Vector3());
      expect(Math.max(size.x, size.z)).toBeLessThan(1.1);
    }
  });

  it('stays within its triangle budget: the far tree draws thousands of times', () => {
    expect(triangleCount(near)).toBeLessThanOrEqual(1400);
    expect(triangleCount(far)).toBeLessThanOrEqual(40);
  });

  it('marks branch cards apart from the solid parts and says how far out each point is', () => {
    const at = near.getAttribute('branchAt');
    expect(at.itemSize).toBe(2);
    let cards = 0;
    let solid = 0;
    for (let i = 0; i < at.count; i++) {
      const along = at.getX(i);
      const card = at.getY(i);
      expect(along).toBeGreaterThanOrEqual(0);
      expect(along).toBeLessThanOrEqual(1);
      if (card > 0.5) cards++;
      else solid++;
    }
    expect(cards).toBeGreaterThan(0);
    expect(solid).toBeGreaterThan(0);
    expect(near.getAttribute('color').count).toBe(at.count);
    expect(near.getAttribute('uv').count).toBe(at.count);
  });

  it('narrows to the top: the crown is widest low and a point at the tip', () => {
    expect(crownRadius(SPRUCE.crownBase + 0.05)).toBeGreaterThan(crownRadius(0.6));
    expect(crownRadius(0.6)).toBeGreaterThan(crownRadius(0.95));
    expect(crownRadius(1)).toBeLessThan(0.02);
  });

  it('draws its branch texture only where there is a canvas, with the solid patch at the far end', () => {
    expect(spruceBranchTexture()).toBeNull();
    expect(SOLID_U).toBeGreaterThan(0.85);
    expect(SOLID_U).toBeLessThan(1);
  });
});

describe('rocks', () => {
  it('ship a small packed scan (normal xy and luminance) and wait for it before using it', () => {
    const bytes = statSync(join(__dirname, '../../public/terrain/rock-detail.jpg')).size;
    expect(bytes).toBeGreaterThan(20_000);
    expect(bytes).toBeLessThan(200_000);
    expect(rockDetailUniforms.uRockDetailOn.value).toBe(0);
    expect(ROCK_SCAN_M).toBeGreaterThan(1);
  });

  it('read the scan triplanar and fade it by pixel size', () => {
    expect(ROCK_DETAIL_GLSL).toContain('vec4 stzRockDetail(vec3 p, vec3 n, float fade)');
    expect(ROCK_DETAIL_GLSL).toContain('fwidth');
    for (const plane of ['q.zy', 'q.xz', 'q.xy']) expect(ROCK_DETAIL_GLSL).toContain(plane);
  });

  it('keep the unit rock standing on y = -1, with a modest snow bounce', () => {
    const g = rockGeometry(1);
    const box = new Box3().setFromBufferAttribute(g.getAttribute('position') as never);
    expect(box.min.y).toBeCloseTo(-1, 5);
    expect(box.max.y).toBeCloseTo(1, 5);
    expect(ROCK_BOUNCE).toBeGreaterThan(0);
    expect(ROCK_BOUNCE).toBeLessThan(0.2);
  });
});
