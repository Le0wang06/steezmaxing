// The curated mountains end to end: the picker on the menu (search, groups, phone), a mountain that was
// never one of the five presets ridden to the finish by the autopilot, and the globe's ski-town search.
//   STEEZ_PORT=5188 npx playwright test mountains
import { devices, expect, test, type Page } from '@playwright/test';
import { MOUNTAINS } from '../../src/config/mountains.ts';

interface RaceView {
  finished: boolean;
  gates: string[];
  time: number;
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

interface Hook {
  prefetch(): { fetched: number };
  race(): RaceView | null;
  start(): { x: number; z: number; fallLine: number[][] } | null;
}

const hook = <T>(page: Page, fn: (h: Hook) => T): Promise<T> => page.evaluate(`(${fn.toString()})(window.__steez)`) as Promise<T>;

test('the menu lists every curated mountain by region and searches by name, ski town and range', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await expect(page.locator('#menu')).toBeVisible();
  await expect(page.locator('button.peak')).toHaveCount(MOUNTAINS.length);
  expect(await page.locator('.picker-group').count()).toBeGreaterThanOrEqual(8);
  await expect(page.locator('.picker-heading').first()).toContainText('Alps');

  const search = page.getByRole('searchbox', { name: /search mountains/i });
  await search.fill('kitzbühel');
  await expect(page.locator('button.peak:visible')).toHaveCount(1);
  await expect(page.locator('button.peak:visible')).toContainText('Hahnenkamm');
  await search.fill('zermatt');
  await expect(page.locator('button.peak:visible').first()).toBeVisible();
  expect(await page.locator('button.peak:visible').count()).toBeGreaterThanOrEqual(2);
  await search.fill('nowhere at all');
  await expect(page.locator('#peaks-empty')).toBeVisible();
  await search.fill('');
  await expect(page.locator('button.peak:visible')).toHaveCount(MOUNTAINS.length);

  // Digits typed in the search box are letters of a search, not number-key shortcuts.
  await search.fill('1');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.body.dataset['state'])).toBe('menu');
  expect(errors).toEqual([]);
});

test('hovering a card warms its tiles', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await page.waitForFunction(() => !!window.__steez);
  const before = await hook(page, (h) => h.prefetch().fetched);
  expect(before).toBe(0);
  await page.locator('button.peak[data-peak="hahnenkamm"]').hover();
  await page.waitForFunction(() => ((window.__steez as { prefetch(): { fetched: number } }).prefetch().fetched ?? 0) > 5, null, { timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('pick a mountain that was never a preset from the menu and the autopilot finishes its race', async ({ page }) => {
  test.setTimeout(420_000);
  const errors = collectErrors(page);
  await page.goto('/?autopilot=1&mode=race&quality=low');
  await expect(page.locator('#menu')).toBeVisible();
  const search = page.getByRole('searchbox', { name: /search mountains/i });
  await search.fill('kitzbuhel');
  await page.getByRole('button', { name: /Hahnenkamm/ }).click();
  await expect(page.locator('#status')).toBeVisible();
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
  await expect(page.locator('#hud')).toBeVisible();
  const race0 = await hook(page, (h) => h.race());
  expect(race0).not.toBeNull();
  // The race runs until the results screen is up.
  await page.waitForFunction(() => document.body.dataset['state'] === 'results', null, { timeout: 360_000, polling: 1000 });
  await expect(page.locator('#results')).toBeVisible();
  const race = await hook(page, (h) => h.race());
  expect(race?.finished).toBe(true);
  const passed = race?.gates.filter((g) => g === 'passed').length ?? 0;
  const total = race?.gates.length ?? 0;
  expect(total).toBeGreaterThanOrEqual(3);
  expect(passed).toBeGreaterThanOrEqual(Math.ceil(total * 0.7));
  console.log(`AUTOPILOT Hahnenkamm ${JSON.stringify({ passed, total, time: race?.time })}`);
  expect(errors).toEqual([]);
});

test('the number keys still start the first five, from the curated starts', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/?quality=low');
  await expect(page.locator('#menu')).toBeVisible();
  await page.keyboard.press('Digit4');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
  const start = await hook(page, (h) => h.start());
  expect(start).not.toBeNull();
  expect(start?.fallLine.length ?? 0).toBeGreaterThan(20);
  expect(errors).toEqual([]);
});

test('the picker fits a phone held sideways: search, groups and a card to tap', async ({ browser }) => {
  const context = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 844, height: 390 } });
  const page = await context.newPage();
  const errors = collectErrors(page);
  await page.goto('/');
  await expect(page.locator('#menu')).toBeVisible();
  const search = page.getByRole('searchbox', { name: /search mountains/i });
  await search.scrollIntoViewIfNeeded();
  await expect(search).toBeInViewport();
  const box = await page.locator('#menu .panel').boundingBox();
  expect(box?.width ?? 9999).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await search.fill('whistler');
  const card = page.locator('button.peak:visible').first();
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeInViewport();
  const cardBox = await card.boundingBox();
  expect(cardBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(errors).toEqual([]);
  await context.close();
});

test.describe('globe search for ski towns', () => {
  test('searching "zermatt" finds the town and the mountains above it', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto('/?globe=1');
    await page.waitForFunction(
      () => {
        const g = (window as unknown as { __steezGlobe?: { debug(): { mode: string; mountains: number } } }).__steezGlobe;
        const d = g?.debug();
        return !!d && d.mode === 'browsing' && d.mountains > 1000;
      },
      null,
      { timeout: 60_000 },
    );
    const search = page.getByRole('combobox', { name: /search/i });
    await search.fill('zermatt');
    const options = page.getByRole('option');
    await expect(options.first()).toContainText(/zermatt/i);
    const texts = await options.allTextContents();
    expect(texts.some((t) => /zermatt/i.test(t))).toBe(true);
    expect(texts.some((t) => /Matterhorn|Breithorn|Monte Rosa/.test(t))).toBe(true);
    for (const q of ['st moritz', 'chamonix']) {
      await search.fill(q);
      await expect(page.getByRole('option').first()).toContainText(new RegExp(q === 'st moritz' ? 'moritz' : 'chamonix', 'i'));
    }
    expect(errors).toEqual([]);
  });
});
