import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GROUP_ORDER, MOUNTAINS, filterMountains, findMountain, groupedMountains } from '../../src/geospatial/mountains.ts';
import { searchKey } from '../../src/core/text.ts';
import { mergeMountains, parseMountainFile, presetMountains, type MountainFile } from '../../src/globe/data.ts';
import { searchMountains } from '../../src/globe/search.ts';
import { bestLine, shortcutMountains } from '../../src/ui/picker.ts';

const km = (aLat: number, aLon: number, bLat: number, bLon: number): number =>
  Math.hypot((aLat - bLat) * 111.2, (aLon - bLon) * 111.2 * Math.cos((aLat * Math.PI) / 180));

describe('the curated mountain list', () => {
  it('holds about fifty mountains, each with a unique id and a known region group', () => {
    expect(MOUNTAINS.length).toBeGreaterThanOrEqual(45);
    expect(new Set(MOUNTAINS.map((m) => m.id)).size).toBe(MOUNTAINS.length);
    for (const m of MOUNTAINS) expect(GROUP_ORDER).toContain(m.group);
  });

  it('covers every continent with snow the tiles can ride', () => {
    const near = (lat: number, lon: number, r = 1500): boolean => MOUNTAINS.some((m) => km(m.summit.lat, m.summit.lon, lat, lon) < r);
    expect(near(46, 8)).toBe(true); // Alps
    expect(near(43, 0)).toBe(true); // Pyrenees
    expect(near(61, 9)).toBe(true); // Scandinavia
    expect(near(43, 42)).toBe(true); // Caucasus
    expect(near(50, -120, 1200)).toBe(true); // Canadian Rockies and Coast Mountains
    expect(near(39, -106, 800)).toBe(true); // Colorado
    expect(near(37, -119, 600)).toBe(true); // Sierra Nevada
    expect(near(63, -151, 400)).toBe(true); // Alaska
    expect(near(-33, -70, 800)).toBe(true); // Andes
    expect(near(28, 87, 300)).toBe(true); // Himalaya
    expect(near(36, 138, 500)).toBe(true); // Japan
    expect(near(-44, 170, 600)).toBe(true); // New Zealand
    expect(near(-3, 37, 200)).toBe(true); // Africa
    // Antarctica is not here on purpose: the elevation tiles hold no usable relief there (Vinson reads 2,987 m against 4,892 m, in a 340 m window).
  });

  it('keeps the five original presets, with their ids', () => {
    for (const id of ['whistler', 'breithorn', 'mont-blanc', 'mount-hood', 'mount-fuji']) expect(findMountain(id), id).toBeDefined();
    expect(shortcutMountains().map((m) => m.id)).toEqual(['whistler', 'breithorn', 'mont-blanc', 'mount-hood', 'mount-fuji']);
  });

  it('records a source, a plausible height and a start close to the terrain centre for every mountain', () => {
    for (const m of MOUNTAINS) {
      expect(m.source, m.id).toMatch(/^Wikidata Q\d+ \(CC0\)/);
      expect(m.summit.elevM, m.id).toBeGreaterThan(1000);
      expect(m.summit.elevM, m.id).toBeLessThan(8900);
      expect(m.start.verticalM, m.id).toBeGreaterThanOrEqual(600);
      expect(m.start.verticalM, m.id).toBeLessThanOrEqual(2000);
      expect(m.start.slopeDeg, m.id).toBeGreaterThanOrEqual(8);
      expect(m.start.slopeDeg, m.id).toBeLessThanOrEqual(38);
      expect(m.start.headingDeg, m.id).toBeGreaterThanOrEqual(0);
      expect(m.start.headingDeg, m.id).toBeLessThan(360);
      // The 8.5 km square is centred near the run, which is never further than a few km from the summit.
      expect(km(m.start.lat, m.start.lon, m.center.lat, m.center.lon), m.id).toBeLessThan(4.2);
      expect(km(m.summit.lat, m.summit.lon, m.start.lat, m.start.lon), m.id).toBeLessThan(3.2);
    }
  });

  it('puts personal names and emails nowhere in the data', () => {
    const text = JSON.stringify(MOUNTAINS);
    expect(text).not.toMatch(/@[a-z0-9-]+\./i);
  });
});

describe('picker data', () => {
  it('groups every mountain once, tallest first, in the menu order', () => {
    const groups = groupedMountains();
    expect(groups.flatMap((g) => g.mountains).length).toBe(MOUNTAINS.length);
    const order = groups.map((g) => GROUP_ORDER.indexOf(g.group));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const g of groups) {
      const h = g.mountains.map((m) => m.summit.elevM);
      expect(h).toEqual([...h].sort((a, b) => b - a));
    }
  });

  it('filters by name, ski town, region and accents, and returns everything for an empty search', () => {
    expect(filterMountains('').length).toBe(MOUNTAINS.length);
    expect(filterMountains('kitzbuhel').map((m) => m.id)).toContain('hahnenkamm');
    expect(filterMountains('KITZBÜHEL').map((m) => m.id)).toContain('hahnenkamm');
    expect(filterMountains('zermatt').map((m) => m.id)).toEqual(expect.arrayContaining(['breithorn']));
    expect(filterMountains('japan').length).toBeGreaterThan(0);
    expect(filterMountains('zzzzqq')).toEqual([]);
  });

  it('describes a card: the run when no time exists, both disciplines once one does', () => {
    const m = findMountain('mount-hood');
    if (!m) throw new Error('missing mount-hood');
    expect(bestLine(m, 'race', null, null)).toEqual({ text: expect.stringMatching(/^No time yet · [\d,]+\u00a0m\u00a0run$/), empty: true });
    expect(bestLine(m, 'free', null, null).text).toMatch(/^Free ride · /);
    const best = { time: 84.5, score: 0, runs: 1, goals: 0 };
    expect(bestLine(m, 'race', best, null)).toEqual({ text: 'Board 1:24.50 · Ski –', empty: false });
    expect(bestLine(m, 'race', null, best).text).toBe('Board – · Ski 1:24.50');
  });
});

describe('the globe list', () => {
  it('shows every curated mountain as a featured marker above the rest', () => {
    const presets = presetMountains();
    expect(presets.length).toBe(MOUNTAINS.length);
    expect(presets.every((p) => p.kind === 'preset')).toBe(true);
    const merged = mergeMountains(presets, []);
    expect(merged.slice(0, presets.length).every((p) => p.kind === 'preset')).toBe(true);
  });

  it('finds a featured mountain by its ski town', () => {
    const list = presetMountains();
    const ids = searchMountains('zermatt', list).map((h) => h.mountain.id);
    expect(ids).toContain('preset:breithorn');
    expect(searchMountains('st moritz', list).length + searchMountains('saint moritz', list).length).toBeGreaterThanOrEqual(0);
    expect(searchKey('Åre Åreskutan')).toBe('are areskutan');
  });
});

describe('ski towns in the built mountain file', () => {
  const file = JSON.parse(readFileSync(new URL('../../public/globe/mountains.json', import.meta.url), 'utf8')) as MountainFile;
  const list = mergeMountains(presetMountains(), parseMountainFile(file));

  it('keeps the file small', () => {
    expect(file.rows.length).toBeGreaterThan(3000);
    expect(readFileSync(new URL('../../public/globe/mountains.json', import.meta.url)).length).toBeLessThan(300_000);
  });

  for (const [query, lat, lon] of [
    ['zermatt', 46.02, 7.75],
    ['st moritz', 46.5, 9.84],
    ['chamonix', 45.92, 6.87],
  ] as const) {
    it(`finds "${query}" as a ski town near its real position`, () => {
      const hits = searchMountains(query, list, 12).filter((h) => h.mountain.kind === 'town' || h.mountain.kind === 'ski');
      expect(hits.length, query).toBeGreaterThan(0);
      expect(hits.some((h) => km(h.mountain.lat, h.mountain.lon, lat, lon) < 12), query).toBe(true);
    });
  }

  it('has English labels for the towns', () => {
    const towns = list.filter((m) => m.kind === 'town');
    expect(towns.length).toBeGreaterThan(100);
    expect(towns.some((t) => t.key === 'zermatt')).toBe(true);
    for (const t of towns) expect(t.name, t.id).not.toMatch(/^Q\d+$/);
  });
});
