// npm run build:mountains
// Builds public/globe/mountains.json from Wikidata (CC0): ski areas and
// notable peaks with name, country, coordinates and elevation.
//
// Ski area coordinates on Wikidata usually point at the village. For each one
// the script samples the AWS terrarium tiles and moves the drop point to the
// highest ground within 3 km, recording that height and the vertical around it.
// Ski areas with less than 150 m of vertical (indoor slopes, flat Nordic
// centres) are left out, because the globe would refuse them anyway.
//
// Ski towns (Zermatt, St. Moritz, Chamonix) are towns on Wikidata, not ski
// areas, so the search could not find them. A third query takes every settlement
// that is, or contains, a ski resort or ski area, with its English label, and
// treats it like a ski area: the point moves to the highest ground within 3 km.
// A town is left out when a ski area of the same name already stands within 6 km.
//
// Downloaded tiles are cached under the OS temp folder (shared with the other
// scripts). The Wikidata query service asks for a descriptive User-Agent.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MountainFile, MountainRow } from '../../src/globe/data.ts';
import { sampleRelief, tilesForRadius } from '../../src/globe/relief.ts';
import { searchKey } from '../../src/core/text.ts';
import { tileKey, tileUrl } from '../../src/geospatial/tileMath.ts';
import { decodePngTile } from './nodeTiles.ts';

const USER_AGENT = 'steezmaxing-data-build/0.1 (open-source browser game; offline data build)';
const SPARQL = 'https://query.wikidata.org/sparql';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'globe', 'mountains.json');
const CACHE_DIR = join(tmpdir(), 'steezmaxing-tile-cache');
const RELIEF_ZOOM = 10;
const RADIUS_M = 3000;
const MIN_SKI_VERTICAL_M = 150;
const MAX_PEAKS = 1600;
const FETCH_TIMEOUT_MS = 60_000;
const LANGS = 'en,mul,de,fr,it,es,ja,zh,ru,pt,nl,pl,cs,sk,sl,no,sv,fi,ko,tr,el,bg,ro,hu';

const SKI_QUERY = `
SELECT ?item ?itemLabel ?coord ?cc ?elev ?links WHERE {
  { ?item wdt:P31/wdt:P279* wd:Q130003 } UNION { ?item wdt:P31 wd:Q3034650 }
  ?item wdt:P625 ?coord ;
        wikibase:sitelinks ?links .
  OPTIONAL { ?item wdt:P17/wdt:P297 ?cc . }
  OPTIONAL { ?item p:P2044/psn:P2044/wikibase:quantityAmount ?elev . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${LANGS}". }
}`;

// Places that contain a ski resort (Q130003) or a ski area (Q3034650) through "located in" (P131) or
// "location" (P276). Filtering by settlement class on the server times out, so the place must instead
// lie within TOWN_NEAR_AREA_KM of the ski area it is named for, which keeps cantons and counties out.
const TOWN_QUERY = `
SELECT DISTINCT ?item ?itemLabel ?coord ?cc ?links ?skicoord WHERE {
  VALUES ?cls { wd:Q130003 wd:Q3034650 }
  ?ski wdt:P31 ?cls ; wdt:P625 ?skicoord .
  { ?ski wdt:P131 ?item } UNION { ?ski wdt:P276 ?item }
  ?item wdt:P625 ?coord ;
        wikibase:sitelinks ?links .
  FILTER(?links >= 4)
  OPTIONAL { ?item wdt:P17/wdt:P297 ?cc . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${LANGS}". }
}`;

const TOWN_NEAR_AREA_KM = 10;
const MIN_TOWN_LINKS = 4;
const TOWN_NEAR_SKI_KM = 6;

const PEAK_QUERY = `
SELECT ?item ?itemLabel ?coord ?cc ?elev ?links ?type WHERE {
  VALUES ?type { wd:Q8502 wd:Q8072 wd:Q169358 }
  ?item wdt:P31 ?type ;
        wikibase:sitelinks ?links .
  FILTER(?links >= 12)
  ?item p:P2044/psn:P2044/wikibase:quantityAmount ?elev .
  FILTER(?elev >= 1000)
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17/wdt:P297 ?cc . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${LANGS}". }
}`;

interface Binding {
  readonly [name: string]: { readonly value: string } | undefined;
}

interface Entry {
  name: string;
  cc: string;
  lat: number;
  lon: number;
  elev: number | null;
  links: number;
  kind: 's' | 'p' | 'v' | 't';
}

async function sparql(query: string): Promise<Binding[]> {
  for (let attempt = 1; attempt <= 6; attempt++) {
    const res = await fetch(`${SPARQL}?query=${encodeURIComponent(query)}`, {
      headers: { Accept: 'application/sparql-results+json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 2),
    });
    if (res.ok) {
      // A response cut off part way through is retried like any other failure.
      try {
        const json: unknown = await res.json();
        const rows = (json as { results?: { bindings?: unknown } }).results?.bindings;
        if (!Array.isArray(rows)) throw new Error('Wikidata answered without results.bindings');
        return rows as Binding[];
      } catch (err) {
        console.warn(`Wikidata answer unreadable (${String(err)}), attempt ${attempt}`);
        await new Promise((r) => setTimeout(r, 5000 * attempt));
        continue;
      }
    }
    console.warn(`Wikidata HTTP ${res.status}, attempt ${attempt}`);
    await new Promise((r) => setTimeout(r, 5000 * attempt));
  }
  throw new Error('Wikidata query failed after 4 attempts');
}

/** "Point(lon lat)" on Earth only: coordinates on other bodies carry a globe IRI prefix. */
function parsePoint(wkt: string): { lat: number; lon: number } | null {
  if (wkt.startsWith('<')) return null;
  const m = /^Point\(([-\d.eE]+) ([-\d.eE]+)\)$/.exec(wkt.trim());
  if (!m) return null;
  const lon = Number(m[1]);
  const lat = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

function collect(rows: Binding[], kindOf: (b: Binding) => 's' | 'p' | 'v' | 't'): Map<string, Entry> {
  const out = new Map<string, Entry>();
  for (const b of rows) {
    const id = b['item']?.value;
    const name = b['itemLabel']?.value;
    const coord = b['coord']?.value;
    if (!id || !name || !coord) continue;
    // The label service falls back to the bare Q-id when no language matches.
    if (/^Q\d+$/.test(name)) continue;
    const point = parsePoint(coord);
    if (!point) continue;
    const elevRaw = b['elev']?.value;
    const elev = elevRaw !== undefined && Number.isFinite(Number(elevRaw)) ? Number(elevRaw) : null;
    const prev = out.get(id);
    if (prev) {
      // Several countries, coordinates or elevations: keep the first point, the highest elevation.
      if (elev !== null && (prev.elev === null || elev > prev.elev)) prev.elev = elev;
      if (!prev.cc && b['cc']?.value) prev.cc = b['cc'].value;
      continue;
    }
    out.set(id, {
      name,
      cc: b['cc']?.value ?? '',
      lat: point.lat,
      lon: point.lon,
      elev: elev !== null && elev > -500 && elev < 9000 ? elev : null,
      links: Number(b['links']?.value ?? 0),
      kind: kindOf(b),
    });
  }
  return out;
}

async function tileBytes(zoom: number, x: number, y: number): Promise<Buffer> {
  const path = join(CACHE_DIR, `${zoom}-${x}-${y}.png`);
  try {
    return await readFile(path);
  } catch {
    // Not cached yet.
  }
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(tileUrl(zoom, x, y), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(path, buf);
      return buf;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`Tile ${tileKey(zoom, x, y)}: ${String(lastError)}`);
}

async function loadTiles(keys: Set<string>): Promise<Map<string, Float32Array>> {
  const tiles = new Map<string, Float32Array>();
  const queue = [...keys];
  let done = 0;
  const worker = async (): Promise<void> => {
    for (let key = queue.shift(); key; key = queue.shift()) {
      const [z, x, y] = key.split('/').map(Number) as [number, number, number];
      tiles.set(key, decodePngTile(await tileBytes(z, x, y), key));
      done++;
      if (done % 100 === 0) console.log(`  tiles ${done} / ${keys.size}`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return tiles;
}

const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

console.log('Querying Wikidata for ski areas…');
const ski = collect(await sparql(SKI_QUERY), () => 's');
console.log(`  ${ski.size} ski areas with coordinates`);
console.log('Querying Wikidata for ski towns…');
const townRows = (await sparql(TOWN_QUERY)).filter((b) => {
  const town = parsePoint(b['coord']?.value ?? '');
  const area = parsePoint(b['skicoord']?.value ?? '');
  if (!town || !area) return false;
  return Math.hypot((town.lat - area.lat) * 111.2, (town.lon - area.lon) * 111.2 * Math.cos((town.lat * Math.PI) / 180)) <= TOWN_NEAR_AREA_KM;
});
const townAll = collect(townRows, () => 't');
console.log(`  ${townAll.size} settlements with a ski resort or area`);
console.log('Querying Wikidata for peaks and volcanoes…');
const peakAll = collect(await sparql(PEAK_QUERY), (b) => (b['type']?.value.endsWith('Q8502') ? 'p' : 'v'));
const peaks = [...peakAll.values()].sort((a, b) => b.links - a.links).slice(0, MAX_PEAKS);
console.log(`  ${peakAll.size} notable peaks, keeping the top ${peaks.length} by Wikipedia coverage`);

console.log(`Sampling terrain around each ski area (zoom ${RELIEF_ZOOM}, ${RADIUS_M / 1000} km)…`);
const norm = (name: string): string => searchKey(name);
const kmBetween = (a: Entry, b: Entry): number =>
  Math.hypot((a.lat - b.lat) * 111.2, (a.lon - b.lon) * 111.2 * Math.cos((a.lat * Math.PI) / 180));
const skiByName = new Map<string, Entry[]>();
for (const e of ski.values()) skiByName.set(norm(e.name), [...(skiByName.get(norm(e.name)) ?? []), e]);
const towns = [...townAll.values()].filter(
  (t) => t.links >= MIN_TOWN_LINKS && !(skiByName.get(norm(t.name)) ?? []).some((s) => kmBetween(s, t) < TOWN_NEAR_SKI_KM),
);
console.log(`  ${towns.length} ski towns after dropping tiny ones and those a ski area of the same name already covers`);
const skiList = [...ski.values(), ...towns].filter((e) => Math.abs(e.lat) <= 84);
const needed = new Set<string>();
for (const e of skiList) for (const t of tilesForRadius(e.lat, e.lon, RADIUS_M, RELIEF_ZOOM)) needed.add(tileKey(RELIEF_ZOOM, t.x, t.y));
const tiles = await loadTiles(needed);
const get = (z: number, x: number, y: number): Float32Array | undefined => tiles.get(tileKey(z, x, y));

const rows: MountainRow[] = [];
let flat = 0;
for (const e of skiList) {
  const relief = sampleRelief(e.lat, e.lon, get, RADIUS_M, RELIEF_ZOOM);
  if (relief.vertical < MIN_SKI_VERTICAL_M || relief.top.elevation <= 0) {
    flat++;
    continue;
  }
  rows.push([e.name, e.cc, round4(relief.top.lat), round4(relief.top.lon), Math.round(relief.top.elevation), Math.round(relief.vertical), e.kind === 't' ? 't' : 's', e.links]);
}
console.log(`  kept ${rows.length} ski areas and towns, left out ${flat} with under ${MIN_SKI_VERTICAL_M} m of vertical`);
for (const e of peaks) rows.push([e.name, e.cc, round4(e.lat), round4(e.lon), e.elev === null ? null : Math.round(e.elev), null, e.kind, e.links]);

// Highest priority first, so the client can draw in file order.
rows.sort((a, b) => b[7] + (b[6] === 's' ? 8 : b[6] === 't' ? 4 : 0) - (a[7] + (a[6] === 's' ? 8 : a[6] === 't' ? 4 : 0)));

const file: MountainFile = {
  version: 1,
  generated: new Date().toISOString().slice(0, 10),
  source: 'Wikidata (query.wikidata.org); ski area tops and vertical from AWS Terrain Tiles (terrarium, zoom 10)',
  license: 'Wikidata data is CC0 1.0; elevation tiles: see README credits',
  fields: ['name', 'country', 'lat', 'lon', 'elevation_m', 'vertical_m', 'kind (s ski area, p peak, v volcano, t ski town)', 'wikipedia_sitelinks'],
  rows,
};
const text = JSON.stringify(file).replace(/\],\[/g, '],\n[');
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, `${text}\n`);
console.log(`Wrote ${rows.length} mountains, ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB, to ${OUT}`);
