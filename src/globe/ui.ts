// DOM for the globe: canvas stack, search, mountain card, hover tip, pin,
// drop-in status, hint and credits. Static markup only; all dynamic text is
// set through textContent by the view.

const ICON_SEARCH =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12.6 12.6 17 17" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const ICON_CLOSE =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5 5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const ICON_BACK =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12 4.5 6.5 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_PIN =
  '<svg viewBox="0 0 28 40" aria-hidden="true"><path d="M14 1.5C7.1 1.5 1.5 7 1.5 13.8c0 8.6 10.4 20.2 11.6 21.5a1.2 1.2 0 0 0 1.8 0c1.2-1.3 11.6-12.9 11.6-21.5C26.5 7 20.9 1.5 14 1.5Z" fill="#ff8a57" stroke="rgba(10,14,22,.6)" stroke-width="1.5"/><circle cx="14" cy="13.6" r="4.6" fill="#fff6f1"/></svg>';

export interface GlobeDom {
  readonly root: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly dots: HTMLCanvasElement;
  readonly labels: HTMLElement;
  readonly pin: HTMLElement;
  readonly searchForm: HTMLFormElement;
  readonly searchInput: HTMLInputElement;
  readonly results: HTMLUListElement;
  readonly resultsNote: HTMLElement;
  readonly back: HTMLButtonElement;
  readonly tip: HTMLElement;
  readonly card: HTMLElement;
  readonly cardKicker: HTMLElement;
  readonly cardTitle: HTMLElement;
  readonly cardElevation: HTMLElement;
  readonly cardVertical: HTMLElement;
  readonly cardCoords: HTMLElement;
  readonly cardMessage: HTMLElement;
  readonly cardDrop: HTMLButtonElement;
  readonly cardRetry: HTMLButtonElement;
  readonly cardClose: HTMLButtonElement;
  readonly status: HTMLElement;
  readonly statusTitle: HTMLElement;
  readonly statusText: HTMLElement;
  readonly statusActions: HTMLElement;
  readonly statusRetry: HTMLButtonElement;
  readonly statusBack: HTMLButtonElement;
  readonly hint: HTMLElement;
  readonly credits: HTMLElement;
  readonly announcer: HTMLElement;
}

export function buildDom(touch: boolean): GlobeDom {
  const root = document.createElement('div');
  root.className = 'globe';
  root.id = 'globe';
  root.hidden = true;
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'World map');
  root.innerHTML = `
    <canvas class="gl-canvas" tabindex="0" role="application" aria-roledescription="globe"
      aria-label="Globe. Drag or use the arrow keys to spin, scroll or press plus and minus to zoom, Enter drops a pin at the centre."></canvas>
    <canvas class="gl-dots" aria-hidden="true"></canvas>
    <div class="gl-labels"></div>
    <div class="gl-pin" hidden aria-hidden="true">${ICON_PIN}<span class="gl-pin-ring"></span></div>
    <header class="gl-top">
      <form class="gl-search" role="search" autocomplete="off">
        <label class="gl-visually-hidden" for="gl-search-input">Search mountains and ski areas</label>
        <span class="gl-search-icon">${ICON_SEARCH}</span>
        <input id="gl-search-input" type="search" placeholder="Search mountains and ski areas" spellcheck="false"
          role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="gl-results" enterkeyhint="search" />
        <div class="gl-results-wrap">
          <ul id="gl-results" class="gl-results" role="listbox" aria-label="Search results" hidden></ul>
          <p class="gl-results-note" hidden></p>
        </div>
      </form>
      <button class="gl-back" type="button">${ICON_BACK}<span>Back</span></button>
    </header>
    <div class="gl-tip" hidden aria-hidden="true">
      <strong class="gl-tip-name"></strong>
      <span class="gl-tip-meta"></span>
      <span class="gl-tip-stats"></span>
    </div>
    <section class="gl-card" hidden aria-labelledby="gl-card-title">
      <button class="gl-card-close" type="button" aria-label="Close">${ICON_CLOSE}</button>
      <p class="gl-card-kicker"></p>
      <h2 class="gl-card-title" id="gl-card-title"></h2>
      <dl class="gl-card-stats">
        <div><dt>Elevation</dt><dd class="gl-card-elev">–</dd></div>
        <div><dt>Vertical within 3 km</dt><dd class="gl-card-vert">–</dd></div>
      </dl>
      <p class="gl-card-coords"></p>
      <p class="gl-card-msg" role="status" aria-live="polite"></p>
      <div class="gl-card-actions">
        <button class="gl-btn gl-btn-primary gl-drop" type="button">Drop in</button>
        <button class="gl-btn gl-retry" type="button" hidden>Try again</button>
      </div>
    </section>
    <div class="gl-status" hidden role="status" aria-live="polite">
      <div class="gl-status-panel">
        <span class="gl-spinner" aria-hidden="true"></span>
        <div class="gl-status-body">
          <p class="gl-status-title"></p>
          <p class="gl-status-text"></p>
          <div class="gl-status-actions" hidden>
            <button class="gl-btn gl-btn-primary gl-status-retry" type="button">Try again</button>
            <button class="gl-btn gl-status-back" type="button">Back to the globe</button>
          </div>
        </div>
      </div>
    </div>
    <p class="gl-hint">${touch ? 'Drag to spin · Pinch to zoom · Tap a mountain or anywhere to drop a pin' : 'Drag to spin · Scroll to zoom · Click a mountain or anywhere to drop a pin'}</p>
    <footer class="gl-credits">
      <button class="gl-credits-toggle" type="button" aria-expanded="false" aria-controls="gl-credits-text">© NASA · EOX · Mapzen · Wikidata · OpenStreetMap</button>
      <span class="gl-credits-text" id="gl-credits-text">Imagery: NASA <a href="https://earthdata.nasa.gov/eosdis/science-system-description/eosdis-components/gibs" target="_blank" rel="noopener">Blue Marble and Black Marble (GIBS)</a>;
      <a href="https://cloudless.eox.at" target="_blank" rel="noopener">Sentinel-2 cloudless 2016</a> by EOX IT Services GmbH, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>, contains modified Copernicus Sentinel data 2016.
      Elevation: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Terrain Tiles</a> (Mapzen).
      Mountains: <a href="https://www.wikidata.org" target="_blank" rel="noopener">Wikidata</a> (CC0).
      Place search: <a href="https://nominatim.openstreetmap.org" target="_blank" rel="noopener">Nominatim</a>, © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors.</span>
    </footer>
    <p class="gl-visually-hidden gl-announcer" aria-live="polite"></p>
  `;
  const q = <T extends Element>(sel: string): T => {
    const el = root.querySelector<T>(sel);
    if (!el) throw new Error(`Globe markup is missing ${sel}`);
    return el;
  };
  return {
    root,
    canvas: q('.gl-canvas'),
    dots: q('.gl-dots'),
    labels: q('.gl-labels'),
    pin: q('.gl-pin'),
    searchForm: q('.gl-search'),
    searchInput: q('#gl-search-input'),
    results: q('#gl-results'),
    resultsNote: q('.gl-results-note'),
    back: q('.gl-back'),
    tip: q('.gl-tip'),
    card: q('.gl-card'),
    cardKicker: q('.gl-card-kicker'),
    cardTitle: q('.gl-card-title'),
    cardElevation: q('.gl-card-elev'),
    cardVertical: q('.gl-card-vert'),
    cardCoords: q('.gl-card-coords'),
    cardMessage: q('.gl-card-msg'),
    cardDrop: q('.gl-drop'),
    cardRetry: q('.gl-retry'),
    cardClose: q('.gl-card-close'),
    status: q('.gl-status'),
    statusTitle: q('.gl-status-title'),
    statusText: q('.gl-status-text'),
    statusActions: q('.gl-status-actions'),
    statusRetry: q('.gl-status-retry'),
    statusBack: q('.gl-status-back'),
    hint: q('.gl-hint'),
    credits: q('.gl-credits'),
    announcer: q('.gl-announcer'),
  };
}

export function formatLatLon(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}° ${ns}, ${Math.abs(lon).toFixed(4)}° ${ew}`;
}
