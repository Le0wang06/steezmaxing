// The only globe code in the game's first download: it listens for
// `steez:open-globe` and loads the world map on demand (a separate chunk).
// `?globe=1` in the URL opens it on load, for standalone testing.

import type { GlobeView, OpenRequest } from './globeView.ts';

let view: Promise<GlobeView> | null = null;

function load(): Promise<GlobeView> {
  view ??= import('./globeView.ts').then((m) => {
    const v = new m.GlobeView();
    (window as unknown as { __steezGlobe?: unknown }).__steezGlobe = {
      debug: () => v.debug(),
      screenOf: (lat: number, lon: number) => v.screenOf(lat, lon),
      lookAt: (lat: number, lon: number, km: number, heading?: number) => v.lookAt(lat, lon, km, heading),
      pick: (x: number, y: number) => v.pick(x, y),
      markerAt: (x: number, y: number) => v.markerAt(x, y),
    };
    return v;
  });
  view.catch(() => {
    view = null;
  });
  return view;
}

function parseRequest(detail: unknown): OpenRequest {
  if (typeof detail !== 'object' || detail === null) return {};
  const { lat, lon } = detail as { lat?: unknown; lon?: unknown };
  if (typeof lat === 'number' && typeof lon === 'number' && Math.abs(lat) <= 85 && Math.abs(lon) <= 180) return { lat, lon };
  return {};
}

window.addEventListener('steez:open-globe', (e) => {
  const request = parseRequest((e as CustomEvent<unknown>).detail);
  load()
    .then((v) => v.open(request))
    .catch((err: unknown) => {
      console.error('The world map could not start:', err);
      window.dispatchEvent(new CustomEvent('steez:globe-closed', { detail: { error: err instanceof Error ? err.message : String(err) } }));
    });
});

window.addEventListener('steez:ride-ready', () => {
  void view?.then((v) => v.rideReady());
});

if (new URLSearchParams(window.location.search).get('globe') === '1') {
  window.dispatchEvent(new CustomEvent('steez:open-globe'));
}
