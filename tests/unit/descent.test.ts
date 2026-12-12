import { describe, expect, it } from 'vitest';
import { descentMarkers, pennantGeometry } from '../../src/environment/descent.ts';
import { measureLine } from '../../src/gameplay/course.ts';

const ground = { heightAt: (x: number, z: number) => 2100 - z * 0.4 + x * 0.04, contains: () => true };
const line = measureLine([{ x: 0, y: 2100, z: 0 }, { x: 0, y: 1700, z: 1000 }]);

describe('descent pennants', () => {
  it('frames the start and leaves the line clear on the actual grade', () => {
    const markers = descentMarkers(line, ground);
    expect(markers.slice(0, 2).map(p => p.x)).toEqual([9, -9]);
    expect(markers).toEqual(descentMarkers(line, ground));
    for (const p of markers) {
      expect(p.y).toEqual(ground.heightAt(p.x, p.z));
      expect(Math.abs(p.x)).toBeGreaterThanOrEqual(p.z > 100 ? 21 : 9);
      expect(Math.cos(p.yaw) * p.x).toBeGreaterThan(0);
    }
  });

  it('skips the edge of unloaded ground, cliffs and absent courses', () => {
    expect(descentMarkers([], ground)).toEqual([]);
    expect(descentMarkers(line, { ...ground, contains: () => false })).toEqual([]);
    expect(descentMarkers(line, { ...ground, heightAt: x => x * 2 })).toEqual([]);
  });

  it('makes a complete vertex-painted fabric mesh', () => {
    const g = pennantGeometry();
    expect(g.getAttribute('color').count).toBe(g.getAttribute('position').count);
    expect(g.getAttribute('normal').array.every(Number.isFinite)).toBe(true);
    g.dispose();
  });
});
