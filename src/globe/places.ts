// Optional place lookup through OpenStreetMap Nominatim, used only when the
// player presses Enter and the local mountain list has no match. Follows the
// usage policy: at most one request per second, no autocomplete, results
// cached, attribution shown with the results. The browser sends the page as
// Referer, which identifies the application.

export interface PlaceHit {
  readonly name: string;
  readonly detail: string;
  readonly lat: number;
  readonly lon: number;
}

const ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const MIN_INTERVAL_MS = 1100;
const TIMEOUT_MS = 10_000;

export function parsePlaces(json: unknown): PlaceHit[] {
  if (!Array.isArray(json)) throw new Error('Place search answered in an unexpected format');
  const out: PlaceHit[] = [];
  for (const item of json) {
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    const lat = Number(r['lat']);
    const lon = Number(r['lon']);
    const display = typeof r['display_name'] === 'string' ? r['display_name'] : '';
    const name = typeof r['name'] === 'string' && r['name'] ? r['name'] : display.split(',')[0] ?? '';
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !name) continue;
    const detail = display.startsWith(name) ? display.slice(name.length).replace(/^,\s*/, '') : display;
    out.push({ name, detail, lat, lon });
  }
  return out;
}

export class PlaceLookup {
  private lastRequest = -Infinity;
  private readonly cache = new Map<string, PlaceHit[]>();
  private chain: Promise<unknown> = Promise.resolve();

  /** Searches places; serialised and spaced at least 1.1 s apart. */
  search(query: string): Promise<PlaceHit[]> {
    const q = query.trim().replace(/\s+/g, ' ');
    const key = q.toLowerCase();
    const cached = this.cache.get(key);
    if (cached) return Promise.resolve(cached);
    const run = async (): Promise<PlaceHit[]> => {
      const wait = this.lastRequest + MIN_INTERVAL_MS - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastRequest = performance.now();
      const url = `${ENDPOINT}?format=jsonv2&limit=5&accept-language=en&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`Place search failed (HTTP ${res.status})`);
      const hits = parsePlaces(await res.json());
      this.cache.set(key, hits);
      return hits;
    };
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }
}
