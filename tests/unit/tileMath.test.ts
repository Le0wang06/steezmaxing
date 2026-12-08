import { describe, expect, it } from 'vitest';
import {
  globalPixelToLonLat,
  lonLatToGlobalPixel,
  lonLatToTile,
  metersPerPixel,
  tilesForWindow,
  tileUrl,
  wrapTileX,
} from '../../src/geospatial/tileMath.ts';

// Independent formulation (inverse Gudermannian via asinh) to cross-check the implementation.
function refTileY(lat: number, zoom: number): number {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** zoom;
}

describe('tile math', () => {
  it('puts lon 0, lat 0 at the centre of the world', () => {
    expect(lonLatToTile(0, 0, 1)).toEqual({ x: 1, y: 1 });
    const p = lonLatToGlobalPixel(0, 0, 0);
    expect(p.px).toBeCloseTo(128, 9);
    expect(p.py).toBeCloseTo(128, 9);
  });

  it('matches an independent formula for real places', () => {
    const places = [
      { lon: 7.7475, lat: 45.9411 },
      { lon: -122.9569, lat: 50.0589 },
      { lon: 138.7274, lat: 35.3606 },
      { lon: -70.0, lat: -33.0 },
    ];
    for (const { lon, lat } of places) {
      for (const z of [10, 13, 14]) {
        const t = lonLatToTile(lon, lat, z);
        expect(t.x).toBeCloseTo(((lon + 180) / 360) * 2 ** z, 9);
        expect(t.y).toBeCloseTo(refTileY(lat, z), 9);
      }
    }
  });

  it('puts Mount Hood in tile 13/1326/2934', () => {
    const t = lonLatToTile(-121.6959, 45.3735, 13);
    expect(Math.floor(t.x)).toBe(1326);
    expect(Math.floor(t.y)).toBe(2934);
  });

  it('round-trips lon/lat through global pixels', () => {
    for (const [lon, lat] of [[6.8652, 45.8326], [-121.6959, 45.3735], [179.9, -60], [-179.9, 70]] as const) {
      const p = lonLatToGlobalPixel(lon, lat, 13);
      const back = globalPixelToLonLat(p.px, p.py, 13);
      expect(back.lon).toBeCloseTo(lon, 9);
      expect(back.lat).toBeCloseTo(lat, 9);
    }
  });

  it('gives the standard ground resolution', () => {
    expect(metersPerPixel(0, 0)).toBeCloseTo(156543.03, 1);
    expect(metersPerPixel(46, 14)).toBeCloseTo((156543.03 * Math.cos((46 * Math.PI) / 180)) / 2 ** 14, 6);
    // ~1.7 km per z14 tile at 46 degrees N.
    expect(metersPerPixel(46, 14) * 256).toBeGreaterThan(1650);
    expect(metersPerPixel(46, 14) * 256).toBeLessThan(1750);
  });

  it('lists the tiles a window touches and wraps the antimeridian', () => {
    expect(tilesForWindow(250, 250, 10, 1, 13).map((t) => `${t.x},${t.y}`)).toEqual(['0,0', '1,0', '0,1', '1,1']);
    expect(tilesForWindow(0, 0, 256, 1, 13)).toHaveLength(1);
    expect(tilesForWindow(0, 0, 257, 1, 13)).toHaveLength(4);
    expect(wrapTileX(-1, 3)).toBe(7);
    expect(wrapTileX(8, 3)).toBe(0);
    expect(tileUrl(13, 1, 2)).toBe('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/13/1/2.png');
  });
});
