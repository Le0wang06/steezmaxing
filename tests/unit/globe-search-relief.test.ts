import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeMountains, parseMountainFile, presetMountains, searchKey, type Mountain } from '../../src/globe/data.ts';
import { judgeDrop, sampleRelief, tilesForRadius, type HeightTileGetter } from '../../src/globe/relief.ts';
import { boundedLevenshtein, searchMountains } from '../../src/globe/search.ts';
import { decodePngTile } from '../../tools/mountain-importer/nodeTiles.ts';

function m(name: string, priority: number, extra: Partial<Mountain> = {}): Mountain {
  return { id: name, name, country: 'CH', lat: 46, lon: 7, elevation: 3000, vertical: null, kind: 'peak', priority, key: searchKey(name), ...extra };
}

describe('search ranking', () => {
  const list = mergeMountains(presetMountains(), [
    m('Whistler Blackcomb', 30, { kind: 'ski', lat: 50.09, lon: -122.95 }),
    m('Whistler Mountain', 16, { lat: 50.0592, lon: -122.9569 }),
    m('Mount Whistler', 3, { lat: 10, lon: 10 }),
    m('Zermatt', 40, { kind: 'ski' }),
    m('Matterhorn', 92),
    m('Kitzbühel', 25, { kind: 'ski', country: 'AT' }),
    m('Mont Blanc', 128, { lat: 45.8328, lon: 6.865 }),
    m('Blanc de Moming', 2),
    m('Fujiten', 30, { kind: 'ski', lat: 35.47, lon: 138.7 }),
  ]);

  it('puts the game preset first for "Whistler"', () => {
    const hits = searchMountains('Whistler', list);
    expect(hits[0]?.mountain.id).toBe('preset:whistler');
    expect(hits.map((h) => h.mountain.name)).toContain('Whistler Blackcomb');
  });

  it('drops file entries that duplicate a preset', () => {
    expect(list.filter((x) => x.name === 'Mont Blanc')).toHaveLength(1);
    expect(list.some((x) => x.name === 'Whistler Mountain')).toBe(false);
  });

  it('ranks name starts above word starts above substrings, then by prominence', () => {
    const hits = searchMountains('blanc', list).map((h) => h.mountain.name);
    expect(hits[0]).toBe('Blanc de Moming');
    expect(hits[1]).toBe('Mont Blanc');
    expect(searchMountains('whist', list)[0]?.mountain.id).toBe('preset:whistler');
  });

  it('ranks a whole-word match above a longer name that merely starts the same', () => {
    expect(searchMountains('fuji', list)[0]?.mountain.id).toBe('preset:mount-fuji');
    expect(searchMountains('fujit', list)[0]?.mountain.name).toBe('Fujiten');
  });

  it('ignores accents and case, and tolerates one typo', () => {
    expect(searchMountains('KITZBUHEL', list)[0]?.mountain.name).toBe('Kitzbühel');
    expect(searchMountains('matterhron', list)[0]?.mountain.name).toBe('Matterhorn');
    expect(searchMountains('zzzz', list)).toEqual([]);
    expect(searchMountains('   ', list)).toEqual([]);
  });

  it('matches multi-word queries in any order', () => {
    expect(searchMountains('blanc mont', list)[0]?.mountain.name).toBe('Mont Blanc');
  });

  it('bounds edit distance', () => {
    expect(boundedLevenshtein('kitten', 'sitting', 3)).toBe(3);
    expect(boundedLevenshtein('kitten', 'sitting', 1)).toBe(2);
  });
});

describe('the shipped mountain list', () => {
  const file = JSON.parse(readFileSync(join(__dirname, '../../public/globe/mountains.json'), 'utf8')) as unknown;
  const list = parseMountainFile(file);

  it('parses, stays small, and has real coordinates', () => {
    expect(list.length).toBeGreaterThan(1000);
    expect(list.length).toBeLessThan(5000);
    for (const x of list) {
      expect(Math.abs(x.lat)).toBeLessThanOrEqual(90);
      expect(Math.abs(x.lon)).toBeLessThanOrEqual(180);
    }
  });

  it('rejects malformed files', () => {
    expect(() => parseMountainFile(null)).toThrow();
    expect(() => parseMountainFile({ version: 2, rows: [] })).toThrow();
    expect(parseMountainFile({ version: 1, rows: [['x', 'CH', 95, 0, 1, null, 'p', 1], ['ok', 'CH', 1, 2, 3, null, 'p', 1]] })).toHaveLength(1);
  });
});

describe('relief sampling and drop refusal', () => {
  const sea = new Float32Array(256 * 256).fill(-120);
  const plain = new Float32Array(256 * 256).fill(140);
  const getter =
    (tile: Float32Array): HeightTileGetter =>
    () =>
      tile;

  it('refuses open water', () => {
    const s = sampleRelief(40, -30, getter(sea));
    expect(s.elevation).toBeCloseTo(-120, 3);
    const v = judgeDrop(40, s);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.reason).toBe('water');
      expect(v.message).toMatch(/water/i);
    }
  });

  it('refuses flat ground', () => {
    const v = judgeDrop(52, sampleRelief(52, 5, getter(plain)));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toBe('flat');
  });

  it('refuses the poles', () => {
    const v = judgeDrop(86, sampleRelief(86, 5, getter(plain)));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toBe('polar');
  });

  it('accepts Mount Hood from the real terrarium tile', () => {
    const tile = decodePngTile(readFileSync(join(__dirname, '../fixtures/terrarium-13-1326-2934-mount-hood.png')), '13/1326/2934');
    const get: HeightTileGetter = (z, x, y) => (z === 13 && x === 1326 && y === 2934 ? tile : undefined);
    // Mount Hood's summit sits at pixel (190, 207) of this tile; 500 m keeps the sample inside it.
    const lat = 45.3735;
    const lon = -121.6959;
    expect(tilesForRadius(lat, lon, 500, 13)).toEqual([{ x: 1326, y: 2934 }]);
    const s = sampleRelief(lat, lon, get, 500, 13);
    expect(Math.abs(s.max - 3429)).toBeLessThan(60);
    expect(s.vertical).toBeGreaterThan(250);
    expect(judgeDrop(lat, s)).toEqual({ ok: true });
    expect(() => sampleRelief(lat, lon, get, 3000, 13)).toThrow(/not loaded/);
  });
});
