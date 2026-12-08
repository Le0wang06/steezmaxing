import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOUNTAIN_DATA } from '../../src/geospatial/mountainData.ts';
import {
  LIFT_TYPES,
  OSM_ATTRIBUTION,
  PACKAGE_SCHEMA_VERSION,
  frameFor,
  packageLayout,
  packageToLocal,
  pathLength,
  ptsToLonLat,
  validateMountainPackage,
  type MountainPackage,
} from '../../src/geospatial/mountainPackage.ts';
import { isPackageId, loadMountainPackage, packageUrl } from '../../src/geospatial/mountainPackageLoader.ts';
import { buildTerrain, layoutFor, lonLatToWorld, worldToLonLat, type Terrain } from '../../src/geospatial/terrainSpec.ts';
import { coordinateId, parseImportArgs, slugify } from '../../tools/mountain-importer/importArgs.ts';
import {
  buildMountainPackage,
  clipPolygon,
  clipPolyline,
  convertOsm,
  joinRings,
  simplify,
  windowBbox,
  type Bounds,
} from '../../tools/mountain-importer/osmPackage.ts';
import { buildQuery, type OverpassElement, type OverpassNode } from '../../tools/mountain-importer/overpass.ts';

// A tilted plane of ground around a centre: it falls to the south (z grows) and rises to the east.
const CENTER = { lon: 7.745, lat: 45.93 };
function planeTerrain(): Terrain {
  const layout = layoutFor(CENTER.lon, CENTER.lat);
  const lookup = (_z: number, tx: number, ty: number): Float32Array => {
    const t = new Float32Array(256 * 256);
    for (let py = 0; py < 256; py++) for (let px = 0; px < 256; px++) t[py * 256 + px] = 2500 - 0.25 * (ty * 256 + py - layout.centerPy) + 0.1 * (tx * 256 + px - layout.centerPx);
    return t;
  };
  return buildTerrain(layout, lookup);
}

const terrain = planeTerrain();
const near = terrain.near;
const bounds: Bounds = { minX: near.originX, maxX: near.originX + near.extent, minZ: near.originZ, maxZ: near.originZ + near.extent };

/** OSM nodes for local points, through the inverse of the terrain's transform. */
const nodesAt = (pts: ReadonlyArray<readonly [number, number]>): OverpassNode[] =>
  pts.map(([x, z]) => {
    const ll = worldToLonLat(terrain.layout, x, z);
    return { lat: ll.lat, lon: ll.lon };
  });

describe('the local coordinate transform', () => {
  it('puts the window centre at the origin and survives a round trip to a metre or better', () => {
    const c = lonLatToWorld(terrain.layout, CENTER.lon, CENTER.lat);
    expect(Math.hypot(c.x, c.z)).toBeLessThan(terrain.layout.nearSpacing);
    for (const [x, z] of [[0, 0], [1200, -800], [-3000, 2500], [4000, 4000]] as const) {
      const ll = worldToLonLat(terrain.layout, x, z);
      const back = lonLatToWorld(terrain.layout, ll.lon, ll.lat);
      expect(back.x).toBeCloseTo(x, 6);
      expect(back.z).toBeCloseTo(z, 6);
    }
  });

  it('has x growing east and z growing south, in metres', () => {
    const east = lonLatToWorld(terrain.layout, CENTER.lon + 0.01, CENTER.lat);
    const south = lonLatToWorld(terrain.layout, CENTER.lon, CENTER.lat - 0.01);
    expect(east.x).toBeGreaterThan(0);
    expect(south.z).toBeGreaterThan(0);
    // 0.01 degree of longitude at 45.93 N is 111.32 km * 0.01 * cos(lat) = 774 m; 0.01 degree of latitude is about 1,112 m.
    const c = lonLatToWorld(terrain.layout, CENTER.lon, CENTER.lat);
    expect(east.x - c.x).toBeCloseTo(774.6, 0);
    expect(south.z - c.z).toBeCloseTo(1112.5, -1);
  });

  it('makes the package frame the terrain window', () => {
    const frame = frameFor({ lat: CENTER.lat, lon: CENTER.lon });
    expect(frame.bounds.maxX).toBeCloseTo(bounds.maxX, 1);
    expect(frame.bounds.minZ).toBeCloseTo(bounds.minZ, 1);
    expect(frame.spacingM).toBeCloseTo(terrain.layout.nearSpacing, 3);
    expect(packageLayout({ frame }).centerPx).toBe(terrain.layout.centerPx);
  });

  it('gives a query box that the window corners sit on', () => {
    const box = windowBbox(terrain.layout, bounds);
    expect(box.north).toBeGreaterThan(box.south);
    expect(box.east).toBeGreaterThan(box.west);
    const sw = lonLatToWorld(terrain.layout, box.west, box.south);
    expect(sw.x).toBeCloseTo(bounds.minX, 3);
    expect(sw.z).toBeCloseTo(bounds.maxZ, 3);
    expect(buildQuery(box)).toContain('[bbox:');
    expect(buildQuery(box)).toContain('"piste:type"="downhill"');
  });
});

describe('clipping and thinning', () => {
  const box: Bounds = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 };

  it('cuts a line at the window edge with interpolated end points', () => {
    const parts = clipPolyline([{ x: -300, z: 0 }, { x: 300, z: 0 }], box);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toHaveLength(2);
    expect(parts[0]![0]!.x).toBeCloseTo(-100, 9);
    expect(parts[0]![1]!.x).toBeCloseTo(100, 9);
  });

  it('splits a line that leaves and comes back, and drops one that never enters', () => {
    const parts = clipPolyline([{ x: -50, z: 0 }, { x: 50, z: 0 }, { x: 150, z: 0 }, { x: 150, z: 50 }, { x: 50, z: 50 }, { x: -50, z: 50 }], box);
    expect(parts).toHaveLength(2);
    expect(parts[0]?.at(-1)?.x).toBeCloseTo(100, 9);
    expect(parts[1]?.[0]?.x).toBeCloseTo(100, 9);
    expect(parts[1]?.[0]?.z).toBeCloseTo(50, 9);
    expect(clipPolyline([{ x: 200, z: 200 }, { x: 300, z: 300 }], box)).toHaveLength(0);
  });

  it('clips a big ring to the window rectangle', () => {
    const ring = clipPolygon([{ x: -500, z: -500 }, { x: 500, z: -500 }, { x: 500, z: 500 }, { x: -500, z: 500 }], box);
    expect(ring).toHaveLength(4);
    for (const p of ring) {
      expect(Math.abs(p.x)).toBeCloseTo(100, 9);
      expect(Math.abs(p.z)).toBeCloseTo(100, 9);
    }
    expect(clipPolygon([{ x: 200, z: 200 }, { x: 300, z: 200 }, { x: 300, z: 300 }], box)).toHaveLength(0);
  });

  it('thins collinear points and keeps the ends and the corners', () => {
    const line = [0, 1, 2, 3, 4, 5].map((i) => ({ x: i * 10, z: 0 })).concat([{ x: 50, z: 10 }, { x: 50, z: 20 }]);
    const thin = simplify(line, 2.5);
    expect(thin).toEqual([{ x: 0, z: 0 }, { x: 50, z: 0 }, { x: 50, z: 20 }]);
  });

  it('joins open way segments into a ring', () => {
    const a = { lat: 0, lon: 0 };
    const b = { lat: 0, lon: 1 };
    const c = { lat: 1, lon: 1 };
    const d = { lat: 1, lon: 0 };
    const rings = joinRings([[a, b, c], [d, c].reverse(), [d, a]]);
    expect(rings).toHaveLength(1);
    expect(rings[0]).toHaveLength(4);
    expect(joinRings([[a, b], [c, d]])).toHaveLength(0);
  });
});

describe('converting OpenStreetMap elements', () => {
  const way = (id: number, tags: Record<string, string>, pts: ReadonlyArray<readonly [number, number]>): OverpassElement => ({ type: 'way', id, tags, geometry: nodesAt(pts) });
  const down = [[-800, -1000], [-600, -200], [-700, 600], [-500, 1400]] as const;

  it('puts every point where the terrain transform puts it, with the ground height under it', () => {
    const out = convertOsm([way(1, { 'piste:type': 'downhill', 'piste:difficulty': 'intermediate', name: 'Test run' }, down)], terrain);
    expect(out.pistes).toHaveLength(1);
    const p = out.pistes[0]!;
    expect(p.name).toBe('Test run');
    expect(p.difficulty).toBe('intermediate');
    expect(p.pts.length % 3).toBe(0);
    for (let i = 0; i < p.pts.length; i += 3) {
      expect(near.heightAt(p.pts[i]!, p.pts[i + 1]!)).toBeCloseTo(p.pts[i + 2]!, 0);
    }
    // The first and last points are the OSM ones (simplification keeps ends), to 0.1 m rounding.
    expect(p.pts[0]).toBeCloseTo(-800, 0);
    expect(p.pts[1]).toBeCloseTo(-1000, 0);
    expect(p.pts.at(-3)).toBeCloseTo(-500, 0);
    expect(p.pts.at(-2)).toBeCloseTo(1400, 0);
    expect(p.lengthM).toBeCloseTo(pathLength(p.pts), 0);
  });

  it('runs pistes downhill and lifts uphill, reversing a way drawn the other way', () => {
    // The plane falls to the south, so `down` (z growing) runs downhill and its reverse runs uphill.
    const up = [...down].reverse();
    const out = convertOsm([way(2, { 'piste:type': 'downhill' }, up), way(3, { aerialway: 'chair_lift', name: 'Top Chair', 'aerialway:capacity': '2400' }, down), way(13, { 'piste:type': 'downhill' }, down)], terrain);
    const piste = out.pistes.find((p) => p.osmId === 2)!;
    expect(piste.dropM).toBeGreaterThan(30);
    expect(piste.flipped).toBe(true);
    expect(out.pistes.find((p) => p.osmId === 13)?.flipped).toBeUndefined();
    const lift = out.lifts[0]!;
    expect(lift.flipped).toBe(true);
    expect(lift.riseM).toBeGreaterThan(30);
    expect(lift.type).toBe('chair_lift');
    expect(lift.capacity).toBe(2400);
    expect(lift.name).toBe('Top Chair');
  });

  it('leaves a zip line in the direction it was drawn', () => {
    const out = convertOsm([way(4, { aerialway: 'zip_line' }, down)], terrain);
    expect(out.lifts[0]?.flipped).toBeUndefined();
    expect(out.lifts[0]?.riseM).toBeLessThan(0);
  });

  it('keeps only downhill pistes, known lift types and winter sports areas', () => {
    const out = convertOsm(
      [way(5, { 'piste:type': 'nordic' }, down), way(6, { aerialway: 'pylon' }, down), way(7, { aerialway: 'gondola' }, down), way(8, { 'piste:type': 'downhill', 'piste:difficulty': 'extreme' }, down)],
      terrain,
    );
    expect(out.pistes.map((p) => p.osmId)).toEqual([8]);
    expect(out.pistes[0]?.difficulty).toBe('expert');
    expect(out.lifts.map((l) => l.osmId)).toEqual([7]);
    for (const l of out.lifts) expect(LIFT_TYPES).toContain(l.type);
  });

  it('splits a way that leaves and re-enters the window into numbered parts, and drops pieces outside it', () => {
    const e = way(9, { 'piste:type': 'downhill' }, [[-500, -3000], [-500, -900], [-500, 100], [-500, 900], [bounds.maxX + 800, 1000], [bounds.maxX + 800, 1400], [-400, 1600], [-400, 2300]]);
    const out = convertOsm([e], terrain);
    expect(out.pistes.length).toBeGreaterThanOrEqual(2);
    expect(out.pistes.map((p) => p.part)).toEqual(out.pistes.map((_, i) => i + 1));
    for (const p of out.pistes) for (let i = 0; i < p.pts.length; i += 3) {
      expect(p.pts[i]!).toBeGreaterThanOrEqual(bounds.minX - 0.1);
      expect(p.pts[i]!).toBeLessThanOrEqual(bounds.maxX + 0.1);
    }
    expect(convertOsm([way(10, { 'piste:type': 'downhill' }, [[bounds.maxX + 500, 0], [bounds.maxX + 900, 100]])], terrain).pistes).toHaveLength(0);
  });

  it('turns a closed winter sports way and a multipolygon into area rings clipped to the window', () => {
    const square = [[-1000, -1000], [1000, -1000], [1000, 1000], [-1000, 1000]] as const;
    const closed = way(11, { landuse: 'winter_sports', name: 'Test Ski Area' }, [...square, square[0]]);
    const half1 = nodesAt([[-1000, -1000], [1000, -1000], [1000, 1000]]);
    const half2 = nodesAt([[1000, 1000], [-1000, 1000], [-1000, -1000]]);
    const rel: OverpassElement = {
      type: 'relation',
      id: 12,
      tags: { type: 'multipolygon', landuse: 'winter_sports' },
      members: [
        { type: 'way', ref: 100, role: 'outer', geometry: half1 },
        { type: 'way', ref: 101, role: 'outer', geometry: half2 },
      ],
    };
    const out = convertOsm([closed, rel], terrain);
    expect(out.areas.map((a) => a.osmId)).toEqual([11, 12]);
    expect(out.areas[0]?.name).toBe('Test Ski Area');
    expect(out.areas[0]?.pts.length).toBe(12);
  });

  it('takes the tags of a piste relation for member ways that have none', () => {
    const rel: OverpassElement = {
      type: 'relation',
      id: 20,
      tags: { type: 'route', route: 'piste', 'piste:type': 'downhill', name: 'Relation run', 'piste:difficulty': 'easy' },
      members: [{ type: 'way', ref: 200, role: '', geometry: nodesAt([...down].reverse()) }],
    };
    const out = convertOsm([rel], terrain);
    expect(out.pistes).toHaveLength(1);
    expect(out.pistes[0]?.osmId).toBe(200);
    expect(out.pistes[0]?.name).toBe('Relation run');
  });
});

describe('the package', () => {
  const summit = nodesAt([[-300, -2000]])[0]!;
  const start = nodesAt([[-310, -1900]])[0]!;
  const osm = {
    elements: [
      { type: 'way', id: 1, tags: { 'piste:type': 'downhill', name: 'A' }, geometry: nodesAt([[-300, 1500], [-250, -500], [-300, -1800]]) },
      { type: 'way', id: 2, tags: { aerialway: 'gondola' }, geometry: nodesAt([[-900, 1900], [-400, -1900]]) },
    ] satisfies OverpassElement[],
    dataTimestamp: '2026-12-01T00:00:00Z',
    queried: '2026-12-08',
    cached: false,
  };
  const make = (withOsm: boolean): MountainPackage =>
    buildMountainPackage({
      id: 'test-peak',
      name: 'Test Peak',
      origin: 'imported',
      generated: '2026-12-08',
      summit: { lat: summit.lat, lon: summit.lon, elevM: 2400 },
      summitSource: 'test',
      start: { lat: start.lat, lon: start.lon, headingDeg: 180, verticalM: 900, slopeDeg: 20, lineM: 1500, maxSlopeDeg: 30 },
      center: CENTER,
      terrain,
      osm: withOsm ? osm : null,
    });

  it('passes its own check, with OpenStreetMap credited, and survives JSON', () => {
    const pkg = make(true);
    expect(pkg.schema).toBe(PACKAGE_SCHEMA_VERSION);
    expect(validateMountainPackage(pkg)).toEqual([]);
    expect(pkg.attribution[0]).toBe(OSM_ATTRIBUTION);
    expect(pkg.sources.osm?.licence).toBe('ODbL 1.0');
    expect(pkg.stats).toMatchObject({ pistes: 1, lifts: 1, areas: 0 });
    expect(validateMountainPackage(JSON.parse(JSON.stringify(pkg)))).toEqual([]);
  });

  it('puts the summit and start in local metres with ground heights, and reads them back to longitude and latitude', () => {
    const pkg = make(true);
    expect(pkg.summit.x).toBeCloseTo(-300, 0);
    expect(pkg.summit.z).toBeCloseTo(-2000, 0);
    expect(pkg.summit.y).toBeCloseTo(near.heightAt(pkg.summit.x, pkg.summit.z), 0);
    const local = packageToLocal(pkg, pkg.start.lon, pkg.start.lat);
    expect(local.x).toBeCloseTo(pkg.start.x, 0);
    const back = ptsToLonLat(pkg, pkg.pistes[0]!.pts);
    // The way was drawn uphill on this plane, so the importer reversed it: its first point is the one drawn last.
    expect(pkg.pistes[0]?.flipped).toBe(true);
    expect(back[0]!.lat).toBeCloseTo(nodesAt([[-300, -1800]])[0]!.lat, 5);
    expect(back[0]!.lon).toBeCloseTo(nodesAt([[-300, -1800]])[0]!.lon, 5);
  });

  it('makes a package without OpenStreetMap carry no OSM credit and no features', () => {
    const pkg = make(false);
    expect(validateMountainPackage(pkg)).toEqual([]);
    expect(pkg.attribution).not.toContain(OSM_ATTRIBUTION);
    expect(pkg.sources.osm).toBeUndefined();
    expect(pkg.pistes).toHaveLength(0);
  });

  it('rejects a package that is wrong in the ways the game could trip over', () => {
    const good = JSON.parse(JSON.stringify(make(true))) as Record<string, any>;
    const bad = (mutate: (p: Record<string, any>) => void): string[] => {
      const copy = JSON.parse(JSON.stringify(good)) as Record<string, any>;
      mutate(copy);
      return validateMountainPackage(copy);
    };
    expect(validateMountainPackage(null)).not.toEqual([]);
    expect(bad((p) => (p['schema'] = 99)).join()).toContain('schema');
    expect(bad((p) => (p['pistes'][0].pts = [1, 2, 3, 4])).join()).toContain('multiple of 3');
    expect(bad((p) => (p['pistes'][0].pts = [1, 2, 3])).join()).toContain('fewer than');
    expect(bad((p) => (p['pistes'][0].pts[0] = null)).join()).toContain('finite');
    expect(bad((p) => (p['attribution'] = [])).join()).toContain('OpenStreetMap');
    expect(bad((p) => (p['lifts'][0].type = 'rocket')).join()).toContain('lift type');
    expect(bad((p) => (p['id'] = 'Bad Id')).join()).toContain('slug');
    expect(bad((p) => delete p['summit']).join()).toContain('summit');
  });
});

describe('the lazy loader', () => {
  afterEach(() => vi.unstubAllGlobals());
  const pkg = buildMountainPackage({
    id: 'loader-test',
    name: 'Loader Test',
    origin: 'imported',
    generated: '2026-12-08',
    summit: { lat: CENTER.lat, lon: CENTER.lon, elevM: 2500 },
    summitSource: 'test',
    start: { lat: CENTER.lat, lon: CENTER.lon, headingDeg: 0, verticalM: 700, slopeDeg: 20, lineM: 1000, maxSlopeDeg: 30 },
    center: CENTER,
    terrain,
    osm: null,
  });
  const reply = (status: number, body: unknown, type = 'application/json'): Response => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });

  it('builds the URL from the base and only accepts slug ids', () => {
    expect(packageUrl('whistler', '/steez/')).toBe('/steez/mountains/whistler.json');
    expect(isPackageId('mont-blanc')).toBe(true);
    expect(isPackageId('../secret')).toBe(false);
    expect(isPackageId('')).toBe(false);
  });

  it('fetches once per id, and says null for a missing package or a page that is not JSON', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/loader-test.json')) return reply(200, pkg);
      if (url.endsWith('/spa.json')) return reply(200, '<html></html>', 'text/html');
      return reply(404, 'no');
    });
    vi.stubGlobal('fetch', fetchMock);
    const a = await loadMountainPackage('loader-test', undefined, '/');
    const b = await loadMountainPackage('loader-test', undefined, '/');
    expect(a?.id).toBe('loader-test');
    expect(b).toBe(a);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await loadMountainPackage('nothing-here', undefined, '/')).toBeNull();
    expect(await loadMountainPackage('spa', undefined, '/')).toBeNull();
    expect(await loadMountainPackage('Bad/Id', undefined, '/')).toBeNull();
  });

  it('rejects a broken package and a server error, and retries them next time', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls++;
      return calls === 1 ? reply(500, 'boom') : reply(200, { ...pkg, schema: 99 });
    });
    await expect(loadMountainPackage('flaky', undefined, '/')).rejects.toThrow('HTTP 500');
    await expect(loadMountainPackage('flaky', undefined, '/')).rejects.toThrow('not usable');
    expect(calls).toBe(2);
  });
});

describe('the import command line', () => {
  it('reads a latitude, a longitude and a name', () => {
    const a = parseImportArgs(['46.5', '8.2', '--name', 'Tödi Test']);
    expect(a).toMatchObject({ lat: 46.5, lon: 8.2, name: 'Tödi Test', id: 'todi-test', noOsm: false, radiusM: 2500 });
    expect(parseImportArgs(['-33.6', '-70.1', '--no-osm', '--radius', '1800'])).toMatchObject({ noOsm: true, radiusM: 1800, id: 'import-m33p6000-m70p1000', name: 'Imported -33.6000, -70.1000' });
  });

  it('refuses what is not a place, with a message that says why', () => {
    expect(() => parseImportArgs(['46.5'])).toThrow('latitude and a longitude');
    expect(() => parseImportArgs(['95', '8'])).toThrow('Latitude');
    expect(() => parseImportArgs(['46', '200'])).toThrow('Longitude');
    expect(() => parseImportArgs(['north', '8'])).toThrow('must be numbers');
    expect(() => parseImportArgs(['46', '8', '--bogus'])).toThrow('Unknown option');
    expect(() => parseImportArgs(['46', '8', '--name'])).toThrow('needs a value');
    expect(() => parseImportArgs(['46', '8', '--radius', '90000'])).toThrow('--radius');
  });

  it('makes ids that are slugs the loader accepts', () => {
    expect(slugify('Mount Yōtei (Niseko)')).toBe('mount-yotei-niseko');
    expect(slugify('***')).toBe('');
    expect(isPackageId(coordinateId(-45.07, 168.8))).toBe(true);
    expect(isPackageId(parseImportArgs(['1', '2', '--name', 'A B']).id)).toBe(true);
  });
});

describe('the committed packages', () => {
  const dir = fileURLToPath(new URL('../../public/mountains/', import.meta.url));
  const have = existsSync(join(dir, 'index.json'));

  it.skipIf(!have)('has one valid package per curated mountain, agreeing with the mountain list', () => {
    const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as { mountains: Array<{ id: string; pistes: number; lifts: number }>; attribution: string[] };
    expect(index.attribution).toContain(OSM_ATTRIBUTION);
    expect(index.mountains.map((m) => m.id).sort()).toEqual(MOUNTAIN_DATA.map((m) => m.id).sort());
    for (const m of MOUNTAIN_DATA) {
      const text = readFileSync(join(dir, `${m.id}.json`), 'utf8');
      const pkg = JSON.parse(text) as MountainPackage;
      expect(validateMountainPackage(pkg), m.id).toEqual([]);
      expect(pkg.frame.lat, m.id).toBe(m.center.lat);
      expect(pkg.frame.lon, m.id).toBe(m.center.lon);
      expect(pkg.summit.lat, m.id).toBe(m.summit.lat);
      expect(pkg.start.lon, m.id).toBe(m.start.lon);
      expect(m.osm, m.id).toEqual({ pistes: pkg.stats.pistes, pisteKm: pkg.stats.pisteKm, lifts: pkg.stats.lifts, liftKm: pkg.stats.liftKm });
      expect(index.mountains.find((e) => e.id === m.id)?.pistes, m.id).toBe(pkg.stats.pistes);
      // Packages stay small: even the biggest resort is under 400 kB of JSON.
      expect(text.length, m.id).toBeLessThan(400_000);
      // Every point lies inside the loaded window.
      for (const f of [...pkg.pistes, ...pkg.lifts, ...pkg.areas]) {
        for (let i = 0; i < f.pts.length; i += 3) {
          expect(f.pts[i]!).toBeGreaterThanOrEqual(pkg.frame.bounds.minX - 0.2);
          expect(f.pts[i]!).toBeLessThanOrEqual(pkg.frame.bounds.maxX + 0.2);
          expect(f.pts[i + 1]!).toBeGreaterThanOrEqual(pkg.frame.bounds.minZ - 0.2);
          expect(f.pts[i + 1]!).toBeLessThanOrEqual(pkg.frame.bounds.maxZ + 0.2);
        }
      }
    }
  });
});
