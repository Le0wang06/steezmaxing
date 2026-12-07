// Stills of the curated mountains at 1920x1080: the picker, the globe with its featured markers, and the
// ride start of mountains on different continents (each must face a real downhill).
// Skipped unless STILLS_DIR is set.
//   STILLS_DIR=/path STEEZ_PORT=5188 npx playwright test mountain-stills
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { devices, expect, test, type Page } from '@playwright/test';

const DIR = process.env['STILLS_DIR'] ?? '';
const IDS = (process.env['STILLS_IDS'] ?? 'mont-blanc,mount-hood,denali,aconcagua,everest,aoraki,kilimanjaro,mount-fuji').split(',');

test.skip(DIR === '', 'set STILLS_DIR to take stills');
test.use({ viewport: { width: 1920, height: 1080 } });

interface StartView {
  x: number;
  y: number;
  z: number;
  heading: number;
  fallLine: number[][];
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

test.beforeAll(() => {
  if (DIR) mkdirSync(DIR, { recursive: true });
});

test('the picker, wide and narrow', async ({ page, browser }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await expect(page.locator('#menu')).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(DIR, 'picker.png') });
  await page.getByRole('searchbox', { name: /search mountains/i }).fill('zermatt');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(DIR, 'picker-search.png') });
  const phone = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 844, height: 390 } });
  const p = await phone.newPage();
  await p.goto('/');
  await expect(p.locator('#menu')).toBeVisible();
  await p.waitForTimeout(600);
  await p.screenshot({ path: join(DIR, 'picker-phone.png') });
  await phone.close();
  expect(errors).toEqual([]);
});

test('the globe with the featured markers', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/?globe=1');
  await page.waitForFunction(
    () => {
      const d = (window as unknown as { __steezGlobe?: { debug(): { mode: string; mountains: number; settled: boolean } } }).__steezGlobe?.debug();
      return !!d && d.mode === 'browsing' && d.mountains > 1000;
    },
    null,
    { timeout: 60_000 },
  );
  const look = (lat: number, lon: number, km: number): Promise<void> =>
    page.evaluate(([a, b, c]) => (window as unknown as { __steezGlobe: { lookAt(a: number, b: number, c: number): void } }).__steezGlobe.lookAt(a!, b!, c!), [lat, lon, km]);
  await look(30, 10, 14000);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(DIR, 'globe-orbit.png') });
  await look(46.3, 8.2, 900);
  await page.waitForTimeout(4000);
  await page.screenshot({ path: join(DIR, 'globe-alps.png') });
  await look(40, -118, 2800);
  await page.waitForTimeout(3500);
  await page.screenshot({ path: join(DIR, 'globe-west.png') });
  await page.getByRole('combobox', { name: /search/i }).fill('zermatt');
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(DIR, 'globe-search-zermatt.png') });
  expect(errors).toEqual([]);
});

for (const id of IDS) {
  test(`ride start: ${id}`, async ({ page }) => {
    test.setTimeout(180_000);
    const errors = collectErrors(page);
    await page.goto(`/?peak=${id}&quality=high`);
    await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
    await page.waitForTimeout(2500);
    const start = (await page.evaluate(() => (window.__steez as { start(): StartView | null }).start())) as StartView | null;
    expect(start).not.toBeNull();
    // Ahead of the nose the ground must fall away: 120 m along the heading is at least 15 m lower.
    const ahead = (await page.evaluate(
      ([x, z, h]) => (window.__steez as { heightAt(x: number, z: number): number | null }).heightAt(x! + Math.cos(h!) * 120, z! + Math.sin(h!) * 120),
      [start!.x, start!.z, start!.heading],
    )) as number | null;
    expect((start!.y - (ahead ?? start!.y)), `${id}: ground 120 m ahead of the nose`).toBeGreaterThan(15);
    await page.screenshot({ path: join(DIR, `start-${id}.png`) });
    expect(errors).toEqual([]);
  });
}

declare global {
  interface Window {
    __steez?: unknown;
  }
}
