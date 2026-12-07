import { describe, expect, it } from 'vitest';
import {
  EARTH_RADIUS_KM,
  angleDelta,
  bearing,
  interpolateGreatCircle,
  latLonToVec,
  length,
  raySphere,
  surfaceDistanceKm,
  surfaceFrame,
  vecToLatLon,
  wrapLon,
  dot,
} from '../../src/globe/geo.ts';

describe('lat/lon to sphere and back', () => {
  const cases = [
    [0, 0],
    [45.9411, 7.7475],
    [50.0589, -122.9569],
    [-33.92, 18.42],
    [35.3606, 138.7274],
    [89.5, -179.9],
    [-89.5, 179.9],
    [12.5, 180],
  ] as const;

  it.each(cases)('round-trips %f, %f', (lat, lon) => {
    const v = latLonToVec(lat, lon);
    expect(length(v)).toBeCloseTo(EARTH_RADIUS_KM, 6);
    const back = vecToLatLon(v);
    expect(back.lat).toBeCloseTo(lat, 9);
    expect(wrapLon(back.lon - lon + 1e-12)).toBeCloseTo(0, 6);
  });

  it('places the axes as documented', () => {
    const z = latLonToVec(0, 0, 1);
    expect([z.x, z.y, z.z].map((n) => Math.round(n * 1e9) / 1e9)).toEqual([0, 0, 1]);
    const x = latLonToVec(0, 90, 1);
    expect(x.x).toBeCloseTo(1, 12);
    const y = latLonToVec(90, 0, 1);
    expect(y.y).toBeCloseTo(1, 12);
  });

  it('builds an orthonormal east/north/up frame with north toward the pole', () => {
    const f = surfaceFrame(46, 7.7);
    expect(length(f.east)).toBeCloseTo(1, 12);
    expect(length(f.north)).toBeCloseTo(1, 12);
    expect(dot(f.east, f.north)).toBeCloseTo(0, 12);
    expect(dot(f.east, f.up)).toBeCloseTo(0, 12);
    expect(f.north.y).toBeGreaterThan(0);
    // East points toward larger longitude.
    const p = latLonToVec(46, 7.7, 1);
    const q = latLonToVec(46, 7.71, 1);
    expect(dot(f.east, { x: q.x - p.x, y: q.y - p.y, z: q.z - p.z })).toBeGreaterThan(0);
  });

  it('measures great-circle distance and interpolates along it', () => {
    // One degree of latitude is about 111.2 km on this sphere.
    expect(surfaceDistanceKm({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeCloseTo(111.19, 1);
    const a = { lat: 45.94, lon: 7.75 };
    const b = { lat: 50.06, lon: -122.96 };
    const total = surfaceDistanceKm(a, b);
    const mid = interpolateGreatCircle(a, b, 0.5);
    expect(surfaceDistanceKm(a, mid)).toBeCloseTo(total / 2, 3);
    expect(surfaceDistanceKm(mid, b)).toBeCloseTo(total / 2, 3);
    // The Zermatt to Whistler great circle runs over the Arctic.
    expect(mid.lat).toBeGreaterThan(65);
  });

  it('computes bearings and shortest angle deltas', () => {
    expect(bearing({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeCloseTo(0, 9);
    expect(bearing({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(Math.PI / 2, 9);
    expect(angleDelta(Math.PI * 0.9, -Math.PI * 0.9)).toBeCloseTo(Math.PI * 0.2, 9);
    expect(angleDelta(0.1, 0.3)).toBeCloseTo(0.2, 12);
  });

  it('intersects rays with the sphere', () => {
    const origin = latLonToVec(0, 0, EARTH_RADIUS_KM + 1000);
    const down = { x: -origin.x / length(origin), y: -origin.y / length(origin), z: -origin.z / length(origin) };
    expect(raySphere(origin, down, EARTH_RADIUS_KM)).toBeCloseTo(1000, 6);
    const away = { x: -down.x, y: -down.y, z: -down.z };
    expect(raySphere(origin, away, EARTH_RADIUS_KM)).toBeNull();
  });
});
