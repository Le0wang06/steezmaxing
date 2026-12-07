import { describe, expect, it } from 'vitest';
import { monotonicRho, planFlight, poseAltitude, poseToCamera, vanWijkPath, type CameraPose } from '../../src/globe/flight.ts';
import { EARTH_RADIUS_KM, latLonToVec, length, sub, surfaceDistanceKm } from '../../src/globe/geo.ts';

const FOV = (40 * Math.PI) / 180;

const orbit: CameraPose = { lat: 20, lon: -40, targetHeight: 0, distance: 18_000, pitch: 0, heading: 0 };
const whistler: CameraPose = { lat: 50.0589, lon: -122.9569, targetHeight: 2.18, distance: 6, pitch: 1.1, heading: 0.6 };

function samples(flight: ReturnType<typeof planFlight>, n = 400): CameraPose[] {
  return Array.from({ length: n + 1 }, (_, i) => flight.sample(i / n));
}

describe('van Wijk and Nuij zoom-and-pan path', () => {
  it('starts and ends at the given points', () => {
    const p = vanWijkPath(5000, 2000, 10);
    const a = p.at(0);
    const b = p.at(p.length);
    expect(a.u).toBeCloseTo(0, 6);
    expect(a.w).toBeCloseTo(2000, 6);
    expect(b.u).toBeCloseTo(5000, 3);
    expect(b.w).toBeCloseTo(10, 3);
  });

  it('zooms out mid-way for a long pan between close views (the optimal path)', () => {
    const p = vanWijkPath(8000, 10, 10);
    expect(p.at(p.length / 2).w).toBeGreaterThan(1000);
  });

  it('handles a pure zoom', () => {
    const p = vanWijkPath(0, 1000, 1);
    expect(p.at(p.length).w).toBeCloseTo(1, 6);
    expect(p.length).toBeCloseTo(Math.log(1000) / Math.SQRT2, 9);
  });

  it('lowers rho just enough to make the width monotonic', () => {
    const u1 = 9000;
    const w0 = 12000;
    const w1 = 5;
    const rho = monotonicRho(u1, w0, w1);
    expect(rho).toBeLessThan(Math.SQRT2);
    const p = vanWijkPath(u1, w0, w1, rho);
    let prev = Infinity;
    for (let i = 0; i <= 500; i++) {
      const { w } = p.at((p.length * i) / 500);
      expect(w).toBeLessThanOrEqual(prev + 1e-6);
      prev = w;
    }
    expect(p.at(p.length).u).toBeCloseTo(u1, 2);
  });
});

describe('camera flights', () => {
  it('lands exactly on both endpoints', () => {
    const f = planFlight(orbit, whistler, { fovY: FOV, monotonic: true });
    expect(f.sample(0)).toEqual(orbit);
    expect(f.sample(1)).toEqual(whistler);
    // Approaching the end, the pose converges on the target.
    const near = f.sample(0.999);
    expect(surfaceDistanceKm(near, whistler)).toBeLessThan(0.05);
    expect(Math.abs(near.distance - whistler.distance)).toBeLessThan(0.05);
  });

  it('descends monotonically through the drop-in, even from the far side of the globe', () => {
    for (const from of [orbit, { ...orbit, lat: -30, lon: 100 }, { ...orbit, distance: 400, pitch: 0.4, lat: 49, lon: -120 }]) {
      const f = planFlight(from, whistler, { fovY: FOV, monotonic: true });
      const poses = samples(f);
      for (let i = 1; i < poses.length; i++) {
        expect(poses[i]!.distance).toBeLessThanOrEqual(poses[i - 1]!.distance + 1e-6);
        expect(poseAltitude(poses[i]!)).toBeLessThanOrEqual(poseAltitude(poses[i - 1]!) + 1e-6);
      }
      expect(f.duration).toBeGreaterThanOrEqual(1200);
      expect(f.duration).toBeLessThanOrEqual(6500);
    }
  });

  it('climbs monotonically on the pull back to orbit', () => {
    const start = { ...whistler };
    const end: CameraPose = { lat: whistler.lat, lon: whistler.lon, targetHeight: 0, distance: 18_000, pitch: 0, heading: 0.6 };
    const poses = samples(planFlight(start, end, { fovY: FOV, monotonic: true }));
    for (let i = 1; i < poses.length; i++) expect(poseAltitude(poses[i]!)).toBeGreaterThanOrEqual(poseAltitude(poses[i - 1]!) - 1e-6);
  });

  it('respects a distance cap on long flights', () => {
    const from: CameraPose = { lat: 46, lon: 7, targetHeight: 0, distance: 200, pitch: 0, heading: 0 };
    const to: CameraPose = { lat: -43, lon: 171, targetHeight: 0, distance: 200, pitch: 0, heading: 0 };
    const poses = samples(planFlight(from, to, { fovY: FOV, maxDistance: 20_000 }));
    expect(Math.max(...poses.map((p) => p.distance))).toBeLessThanOrEqual(20_000);
  });

  it('places the camera at the pose distance, above the ground, looking at the target', () => {
    const cam = poseToCamera(whistler);
    expect(length(sub(cam.position, cam.target))).toBeCloseTo(whistler.distance, 9);
    expect(length(cam.position) - EARTH_RADIUS_KM).toBeGreaterThan(whistler.targetHeight);
    const top = poseToCamera({ ...whistler, pitch: 0 });
    const above = latLonToVec(whistler.lat, whistler.lon, EARTH_RADIUS_KM + whistler.targetHeight + whistler.distance);
    expect(length(sub(top.position, above))).toBeCloseTo(0, 6);
  });
});
