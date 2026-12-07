// Stills of the world map at 1920x1080 (and one phone portrait). Only runs with STILLS_DIR set:
//   STILLS_DIR=/path STEEZ_PORT=5183 npx playwright test globe-stills
// STILLS_ONLY=alps limits it to one still while iterating.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { devices, test, type Page } from '@playwright/test';

const dir = process.env['STILLS_DIR'];
const only = process.env['STILLS_ONLY'];

test.skip(!dir, 'set STILLS_DIR to take stills');
test.setTimeout(10 * 60_000);

interface GlobeHook {
  debug(): { mode: string; settled: boolean; tiles: number; altitudeKm: number; mountains: number; selection: { ok: boolean } | null };
  lookAt(lat: number, lon: number, km: number, heading?: number): void;
  screenOf(lat: number, lon: number): { x: number; y: number } | null;
}

async function globe<T>(page: Page, fn: string): Promise<T> {
  return page.evaluate((src) => new Function('g', `return (${src})(g)`)((window as unknown as { __steezGlobe: GlobeHook }).__steezGlobe), fn) as Promise<T>;
}

async function openGlobe(page: Page): Promise<string[]> {
  // Keep the game from answering the spawn, so the hold frame can be photographed.
  await page.addInitScript(() => {
    window.addEventListener('steez:spawn', (e) => {
      if ((window as unknown as { __holdSpawn?: boolean }).__holdSpawn) e.stopImmediatePropagation();
    });
  });
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?globe=1');
  await page.waitForFunction(() => {
    const g = (window as unknown as { __steezGlobe?: GlobeHook }).__steezGlobe;
    return !!g && g.debug().mode === 'browsing' && g.debug().mountains > 100;
  }, null, { timeout: 60_000 });
  return errors;
}

async function settle(page: Page, ms = 25_000): Promise<void> {
  // Let a few frames pick the new tiles before asking whether they have loaded.
  await page.waitForTimeout(600);
  await page.waitForFunction(() => (window as unknown as { __steezGlobe: GlobeHook }).__steezGlobe.debug().settled, null, { timeout: ms }).catch(() => undefined);
  await page.waitForTimeout(700);
}

const want = (name: string): boolean => !only || only.split(',').includes(name);

test.describe('desktop stills', () => {
  test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

  test('globe, Alps, search, pin, mid fly-in', async ({ page }) => {
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const errors = await openGlobe(page);
    if (want('globe')) {
      await globe(page, '(g) => g.lookAt(32, -15, 19500)');
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(dir, 'globe.png') });
    }
    if (want('alps')) {
      await globe(page, '(g) => g.lookAt(46.25, 8.0, 420, 0)');
      await settle(page);
      await page.screenshot({ path: join(dir, 'alps.png') });
    }
    if (want('close')) {
      await globe(page, '(g) => g.lookAt(45.95, 7.70, 22, 0.4)');
      await settle(page);
      await page.screenshot({ path: join(dir, 'close.png') });
    }
    if (want('search')) {
      await globe(page, '(g) => g.lookAt(46.25, 8.0, 900, 0)');
      await page.waitForTimeout(1500);
      await page.getByRole('combobox').fill('zerm');
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(dir, 'search.png') });
      await page.keyboard.press('Escape');
      await page.getByRole('combobox').fill('');
    }
    if (want('pin')) {
      await globe(page, '(g) => g.lookAt(46.3, 7.4, 140, 0)');
      await settle(page);
      await page.mouse.click(1000, 520);
      await page.waitForFunction(() => {
        const s = (window as unknown as { __steezGlobe: GlobeHook }).__steezGlobe.debug().selection;
        return s !== null && (s.ok || document.querySelector('.gl-card-msg.is-bad') !== null);
      }, null, { timeout: 30_000 });
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(dir, 'pin.png') });
    }
    if (want('flyin')) {
      await page.evaluate(() => ((window as unknown as { __holdSpawn?: boolean }).__holdSpawn = true));
      await page.getByRole('button', { name: 'Drop in' }).click();
      await page.waitForTimeout(1900);
      await page.screenshot({ path: join(dir, 'flyin-mid.png') });
      await page.waitForFunction(() => (window as unknown as { __steezGlobe: GlobeHook }).__steezGlobe.debug().mode === 'holding', null, { timeout: 20_000 });
      await settle(page, 20_000);
      await page.screenshot({ path: join(dir, 'hold.png') });
    }
    console.log(`STILLS errors: ${JSON.stringify(errors)}`);
  });
});

test.describe('phone still', () => {
  const { viewport, deviceScaleFactor, isMobile, hasTouch, userAgent } = devices['iPhone 13'];
  test.use({ viewport, deviceScaleFactor, isMobile, hasTouch, userAgent });

  test('phone portrait', async ({ page }) => {
    if (!dir || !want('phone')) return;
    mkdirSync(dir, { recursive: true });
    await openGlobe(page);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(dir, 'phone.png') });
    await globe(page, '(g) => g.lookAt(45.94, 7.75, 60, 0.3)');
    await settle(page);
    await page.screenshot({ path: join(dir, 'phone-close.png') });
  });
});
