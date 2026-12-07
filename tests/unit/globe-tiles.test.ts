import { describe, expect, it } from 'vitest';
import { EARTH_RADIUS_KM, latLonToVec, surfaceDistanceKm } from '../../src/globe/geo.ts';
import { DEFAULT_TILE_OPTIONS, isAncestor, selectTiles, tileAt, tileBounds, zoomUnder, type TileView } from '../../src/globe/tiles.ts';

function viewAbove(lat: number, lon: number, altitudeKm: number): TileView {
  return { camera: latLonToVec(lat, lon, EARTH_RADIUS_KM + altitudeKm), fovY: (45 * Math.PI) / 180, viewportHeight: 1080 };
}

describe('tile selection on the sphere', () => {
  it('leaves the whole globe view to the base texture', () => {
    expect(selectTiles(viewAbove(30, 0, 20_000))).toEqual([]);
  });

  it('refines under the camera and coarsens with distance', () => {
    const lat = 45.94;
    const lon = 7.75;
    const tiles = selectTiles(viewAbove(lat, lon, 20));
    expect(tiles.length).toBeGreaterThan(10);
    expect(tiles.length).toBeLessThanOrEqual(DEFAULT_TILE_OPTIONS.maxTiles);
    const under = zoomUnder(viewAbove(lat, lon, 20), { lat, lon });
    expect(under).toBeGreaterThanOrEqual(11);
    // Nearest first: the first tile contains (or touches) the point below the camera.
    const first = tiles[0];
    expect(first).toBeDefined();
    const b = tileBounds(first!);
    expect(lat).toBeLessThanOrEqual(b.north + 1e-9);
    expect(lat).toBeGreaterThanOrEqual(b.south - 1e-9);
    // Far tiles are coarser than near ones.
    const far = tiles[tiles.length - 1]!;
    expect(far.z).toBeLessThan(first!.z);
  });

  it('goes deeper as the camera comes down', () => {
    const at = { lat: 45.94, lon: 7.75 };
    const zooms = [2000, 500, 100, 20, 5].map((alt) => zoomUnder(viewAbove(at.lat, at.lon, alt), at));
    for (let i = 1; i < zooms.length; i++) expect(zooms[i]!).toBeGreaterThanOrEqual(zooms[i - 1]!);
    expect(zooms[zooms.length - 1]).toBe(DEFAULT_TILE_OPTIONS.maxZoom);
  });

  it('never returns overlapping tiles, tiles out of range, or tiles over the horizon', () => {
    const lat = -33.9;
    const lon = 18.4;
    const alt = 300;
    const tiles = selectTiles(viewAbove(lat, lon, alt));
    expect(tiles.length).toBeGreaterThan(0);
    for (const t of tiles) {
      expect(t.z).toBeGreaterThanOrEqual(DEFAULT_TILE_OPTIONS.minZoom);
      expect(t.z).toBeLessThanOrEqual(DEFAULT_TILE_OPTIONS.maxZoom);
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.x).toBeLessThan(2 ** t.z);
      for (const u of tiles) expect(isAncestor(t, u)).toBe(false);
      // The horizon from 300 km is about 1,960 km away; allow the tile's own size plus mountains.
      const b = tileBounds(t);
      let nearest = Infinity;
      for (let i = 0; i <= 40; i++) {
        for (let j = 0; j <= 40; j++) {
          const p = { lat: b.south + ((b.north - b.south) * i) / 40, lon: b.west + ((b.east - b.west) * j) / 40 };
          nearest = Math.min(nearest, surfaceDistanceKm({ lat, lon }, p));
        }
      }
      // The cull is conservative (it measures to the tile's farthest corner), so a
      // coarse tile may reach a little past the horizon; nothing far beyond it may.
      expect(nearest).toBeLessThan(1920 + 340 + 400);
    }
  });

  it('respects the tile budget', () => {
    const tiles = selectTiles(viewAbove(45.94, 7.75, 3), { ...DEFAULT_TILE_OPTIONS, maxTiles: 40 });
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThanOrEqual(40);
  });

  it('finds the tile containing a point', () => {
    // Matches the slippy-map formula used for the terrarium tiles.
    expect(tileAt(45.9411, 7.7475, 12)).toEqual({ z: 12, x: 2136, y: 1458 });
    expect(tileAt(45.3735, -121.6959, 13)).toEqual({ z: 13, x: 1326, y: 2934 });
  });
});
