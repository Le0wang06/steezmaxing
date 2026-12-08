// End-to-end checks for the world map (src/globe). Run on its own port:
//   STEEZ_PORT=5183 npx playwright test globe.spec

import { devices, expect, test, type Page } from '@playwright/test';
import { PEAKS } from '../../src/geospatial/peaks.ts';

interface Debug {
  mode: string;
  lat: number;
  lon: number;
  distance: number;
  altitudeKm: number;
  settled: boolean;
  tiles: number;
  mountains: number;
  frameAvgMs: number;
  frameP95Ms: number;
  frames: number;
  selection: { name: string; lat: number; lon: number; ok: boolean; vertical: number | null } | null;
}

interface Hook {
  debug(): Debug;
  lookAt(lat: number, lon: number, km: number, heading?: number): void;
  screenOf(lat: number, lon: number): { x: number; y: number } | null;
  pick(x: number, y: number): { lat: number; lon: number } | null;
  markerAt(x: number, y: number): string | null;
}

type SpawnDetail = { lat: number; lon: number; name: string };

declare global {
  interface Window {
    __steezGlobe?: Hook;
    __spawns?: SpawnDetail[];
    __holdSpawn?: boolean;
  }
}

/** Records every steez:spawn; with __holdSpawn set, also keeps the game from answering it. */
async function watchSpawns(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__spawns = [];
    window.addEventListener('steez:spawn', (e) => {
      window.__spawns!.push((e as CustomEvent<SpawnDetail>).detail);
      if (window.__holdSpawn) e.stopImmediatePropagation();
    });
  });
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

async function openGlobe(page: Page): Promise<void> {
  await page.goto('/?globe=1');
  await page.waitForFunction(() => {
    const d = window.__steezGlobe?.debug();
    return !!d && d.mode === 'browsing' && d.mountains > 1000;
  }, null, { timeout: 60_000 });
}

const debug = (page: Page): Promise<Debug> => page.evaluate(() => window.__steezGlobe!.debug());

async function settle(page: Page, ms = 30_000): Promise<void> {
  await page.waitForTimeout(500);
  await page.waitForFunction(() => window.__steezGlobe!.debug().settled, null, { timeout: ms });
}

async function waitSelectionDone(page: Page): Promise<Debug['selection']> {
  await page.waitForFunction(
    () => {
      const s = window.__steezGlobe!.debug().selection;
      return s !== null && (s.ok || document.querySelector('.gl-card-msg.is-bad') !== null);
    },
    null,
    { timeout: 30_000 },
  );
  return (await debug(page)).selection;
}

/** A point on screen that picks land and is clear of every marker, scanning a grid around the centre. */
async function clearSpot(page: Page): Promise<{ x: number; y: number; lat: number; lon: number }> {
  return page.evaluate(() => {
    const g = window.__steezGlobe!;
    const w = window.innerWidth;
    const h = window.innerHeight;
    for (let ring = 0; ring < 12; ring++) {
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const x = w / 2 + Math.cos(a) * ring * 24;
        const y = h / 2 + Math.sin(a) * ring * 24;
        if (g.markerAt(x, y)) continue;
        const at = g.pick(x, y);
        if (at) return { x, y, lat: at.lat, lon: at.lon };
      }
    }
    throw new Error('no clear spot');
  });
}

test.describe('world map', () => {
  test('opens as a lazy chunk with the globe in view and no console errors', async ({ page }) => {
    const errors = collectErrors(page);
    const globeScripts: string[] = [];
    page.on('request', (r) => {
      if (/globeView/.test(r.url())) globeScripts.push(r.url());
    });
    await page.goto('/');
    await page.waitForTimeout(1500);
    // Nothing of the globe view is fetched until it is asked for.
    expect(globeScripts).toEqual([]);
    expect(await page.evaluate(() => window.__steezGlobe)).toBeUndefined();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:open-globe')));
    await page.waitForFunction(() => window.__steezGlobe?.debug().mode === 'browsing', null, { timeout: 60_000 });
    expect(globeScripts.length).toBeGreaterThan(0);
    await expect(page.locator('#globe')).toBeVisible();
    await expect(page.getByRole('combobox', { name: /search/i })).toBeVisible();
    const d = await debug(page);
    expect(d.altitudeKm).toBeGreaterThan(10_000);
    expect(errors).toEqual([]);
  });

  test('search "Whistler", fly there, drop in, spawn at the preset, fade out on ride-ready', async ({ page }) => {
    test.setTimeout(240_000);
    const errors = collectErrors(page);
    await watchSpawns(page);
    await openGlobe(page);
    const search = page.getByRole('combobox', { name: /search/i });
    await search.fill('Whistler');
    const first = page.getByRole('option').first();
    await expect(first).toContainText('Whistler');
    await search.press('Enter');
    await expect(page.locator('.gl-card')).toBeVisible();
    const sel = await waitSelectionDone(page);
    expect(sel?.ok).toBe(true);
    expect(sel?.vertical ?? 0).toBeGreaterThan(500);
    await page.waitForFunction(() => window.__steezGlobe!.debug().mode === 'browsing', null, { timeout: 15_000 });
    await page.getByRole('button', { name: 'Drop in' }).click();
    await page.waitForFunction(() => (window.__spawns?.length ?? 0) > 0, null, { timeout: 15_000 });
    const spawn = (await page.evaluate(() => window.__spawns![0]))!;
    const whistler = PEAKS.find((p) => p.id === 'whistler')!;
    expect(Math.abs(spawn.lat - whistler.lat)).toBeLessThan(0.01);
    expect(Math.abs(spawn.lon - whistler.lon)).toBeLessThan(0.01);
    expect(spawn.name).toContain('Whistler');
    // The ?globe=1 bridge starts the ride; ride-ready fades the globe out.
    await page.waitForFunction(() => window.__steezGlobe!.debug().mode === 'closed', null, { timeout: 180_000 });
    await expect(page.locator('#globe')).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('click to drop a pin on a mountain, Enter drops in', async ({ page }) => {
    const errors = collectErrors(page);
    await watchSpawns(page);
    await openGlobe(page);
    await page.evaluate(() => {
      window.__holdSpawn = true;
      window.__steezGlobe!.lookAt(46.02, 7.72, 70, 0);
    });
    await settle(page);
    const spot = await clearSpot(page);
    await page.mouse.click(spot.x, spot.y);
    const sel = await waitSelectionDone(page);
    expect(sel?.ok).toBe(true);
    await expect(page.locator('.gl-card-kicker')).toHaveText('Dropped pin');
    await expect(page.getByRole('button', { name: 'Drop in' })).toBeEnabled();
    await page.locator('.gl-canvas').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (window.__spawns?.length ?? 0) > 0, null, { timeout: 15_000 });
    const spawn = (await page.evaluate(() => window.__spawns![0]))!;
    expect(Math.abs(spawn.lat - spot.lat)).toBeLessThan(0.01);
    expect(Math.abs(spawn.lon - spot.lon)).toBeLessThan(0.01);
    expect((await debug(page)).mode).toBe('holding');
    expect(errors).toEqual([]);
  });

  test('a click on open water is refused with a friendly message', async ({ page }) => {
    const errors = collectErrors(page);
    await openGlobe(page);
    await page.evaluate(() => window.__steezGlobe!.lookAt(30, -40, 2500, 0));
    await page.waitForTimeout(800);
    const vp = page.viewportSize()!;
    await page.mouse.click(vp.width / 2, vp.height / 2);
    await waitSelectionDone(page);
    await expect(page.locator('.gl-card-msg')).toContainText('open water');
    await expect(page.getByRole('button', { name: 'Drop in' })).toBeHidden();
    expect((await debug(page)).selection?.ok).toBe(false);
    expect(errors).toEqual([]);
  });

  test('flat ground is refused too', async ({ page }) => {
    await openGlobe(page);
    // Central Kansas: farmland with barely any relief.
    await page.evaluate(() => window.__steezGlobe!.lookAt(38.5, -98.5, 300, 0));
    await page.waitForTimeout(800);
    const vp = page.viewportSize()!;
    await page.mouse.click(vp.width / 2, vp.height / 2);
    await waitSelectionDone(page);
    await expect(page.locator('.gl-card-msg')).toContainText('Too flat');
  });

  test('opening over a spot starts close and pulls back to orbit', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:open-globe', { detail: { lat: 45.94, lon: 7.75 } })));
    await page.waitForFunction(() => window.__steezGlobe?.debug().mode === 'flying', null, { timeout: 60_000 });
    const start = await debug(page);
    expect(start.altitudeKm).toBeLessThan(300);
    await page.waitForFunction(() => window.__steezGlobe!.debug().mode === 'browsing', null, { timeout: 20_000 });
    const end = await debug(page);
    expect(end.altitudeKm).toBeGreaterThan(10_000);
    expect(Math.abs(end.lon - 7.75)).toBeLessThan(1);
  });

  test('a ride that never gets ready shows the retry state, and Back returns to the globe', async ({ page }) => {
    test.setTimeout(120_000);
    await watchSpawns(page);
    await openGlobe(page);
    await page.evaluate(() => (window.__holdSpawn = true));
    await page.getByRole('combobox', { name: /search/i }).fill('Mount Hood');
    await page.getByRole('combobox', { name: /search/i }).press('Enter');
    expect((await waitSelectionDone(page))?.ok).toBe(true);
    await page.waitForFunction(() => window.__steezGlobe!.debug().mode === 'browsing', null, { timeout: 15_000 });
    await page.getByRole('button', { name: 'Drop in' }).click();
    await page.waitForFunction(() => window.__steezGlobe!.debug().mode === 'holding', null, { timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 25_000 });
    expect((await debug(page)).mode).toBe('stalled');
    await page.getByRole('button', { name: 'Try again' }).click();
    expect(await page.evaluate(() => window.__spawns!.length)).toBe(2);
    await expect(page.getByRole('button', { name: 'Back to the globe' })).toBeVisible({ timeout: 25_000 });
    await page.getByRole('button', { name: 'Back to the globe' }).click();
    await page.waitForFunction(() => window.__steezGlobe!.debug().mode === 'browsing', null, { timeout: 15_000 });
  });

  test('frame time over the Alps', async ({ page }) => {
    await openGlobe(page);
    await page.evaluate(() => window.__steezGlobe!.lookAt(46.1, 7.6, 60, 0.5));
    await settle(page);
    await page.waitForTimeout(4500);
    const d = await debug(page);
    console.log(`FRAME alps 1280x720: avg ${d.frameAvgMs.toFixed(2)} ms, p95 ${d.frameP95Ms.toFixed(2)} ms over ${d.frames} frames, ${d.tiles} tiles`);
    expect(d.frameAvgMs).toBeLessThan(25);
  });
});

test.describe('phone', () => {
  const { viewport, deviceScaleFactor, isMobile, hasTouch, userAgent } = devices['iPhone 13'];
  test.use({ viewport, deviceScaleFactor, isMobile, hasTouch, userAgent });

  test('portrait: search by tap, card as a sheet, drop in, no console errors', async ({ page }) => {
    const errors = collectErrors(page);
    await watchSpawns(page);
    await openGlobe(page);
    await page.evaluate(() => (window.__holdSpawn = true));
    const search = page.getByRole('combobox', { name: /search/i });
    await search.tap();
    await search.fill('fuji');
    await page.getByRole('option').first().tap();
    const sel = await waitSelectionDone(page);
    expect(sel?.ok).toBe(true);
    const card = page.locator('.gl-card');
    await expect(card).toBeVisible();
    const box = (await card.boundingBox())!;
    // A bottom sheet the width of the screen (less the gutters).
    expect(box.width).toBeGreaterThan(viewport.width - 40);
    expect(box.y + box.height).toBeGreaterThan(viewport.height - 40);
    const drop = page.getByRole('button', { name: 'Drop in' });
    const dropBox = (await drop.boundingBox())!;
    expect(dropBox.height).toBeGreaterThanOrEqual(44);
    await page.waitForFunction(() => window.__steezGlobe!.debug().mode === 'browsing', null, { timeout: 15_000 });
    await drop.tap();
    await page.waitForFunction(() => (window.__spawns?.length ?? 0) > 0, null, { timeout: 15_000 });
    const fuji = PEAKS.find((p) => p.id === 'mount-fuji')!;
    const spawn = (await page.evaluate(() => window.__spawns![0]))!;
    expect(Math.abs(spawn.lat - fuji.lat)).toBeLessThan(0.01);
    expect(errors).toEqual([]);
  });

  test('landscape still fits the search and back button', async ({ page }) => {
    await page.setViewportSize({ width: viewport.height, height: viewport.width });
    await openGlobe(page);
    await expect(page.getByRole('combobox', { name: /search/i })).toBeInViewport();
    await expect(page.locator('.gl-back')).toBeInViewport();
  });
});
