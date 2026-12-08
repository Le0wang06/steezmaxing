import { expect, test, type Page } from '@playwright/test';
import pngjs from 'pngjs';

interface SteezHook {
  state(): string;
  frameStats(last?: number): { frames: number; avgMs: number; p95Ms: number };
  rider(): { y: number; mode: string; speedKmh: number; drop: number; time: number; discipline: string; model: string } | null;
  terrain(): { min: number; max: number; trees: number; spacing: number } | null;
  gl(): { renderer: string; vendor: string; triangles: number; calls: number };
  benchRender(frames?: number): number;
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

function hook(page: Page): <T>(fn: (h: SteezHook) => T) => Promise<T> {
  return (fn) => page.evaluate((src) => new Function('h', `return (${src})(h)`)((window as unknown as { __steez: SteezHook }).__steez), fn.toString());
}

/** Mean and variance of luminance over a PNG screenshot. */
function lumaStats(png: Buffer): { mean: number; variance: number } {
  const img = pngjs.PNG.sync.read(png);
  let sum = 0;
  let sumSq = 0;
  const n = img.width * img.height;
  for (let i = 0; i < n; i++) {
    const l = 0.2126 * (img.data[i * 4] ?? 0) + 0.7152 * (img.data[i * 4 + 1] ?? 0) + 0.0722 * (img.data[i * 4 + 2] ?? 0);
    sum += l;
    sumSq += l * l;
  }
  const mean = sum / n;
  return { mean, variance: sumSq / n - mean * mean };
}

test('pick a preset, ride it, and the mountain renders without errors', async ({ page }, info) => {
  const errors = collectErrors(page);
  const h = hook(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'steezmaxing' })).toBeVisible();
  await expect(page.locator('.credits')).toContainText('Terrain Tiles');
  await expect(page.locator('.credits')).toContainText('Mapzen');
  // The picker lists every curated mountain (button.peak); the search box is not one of them.
  expect(await page.locator('#peaks button.peak').count()).toBeGreaterThanOrEqual(45);

  await page.getByRole('button', { name: /Mount Hood/ }).click();
  await expect(page.locator('#status')).toBeVisible();
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  await expect(page.locator('#hud')).toBeVisible();

  const terrain = await h((x) => x.terrain());
  expect(terrain).not.toBeNull();
  // Mount Hood's summit is 3429 m; the browser decode must agree with the Node check.
  expect(Math.abs((terrain?.max ?? 0) - 3429)).toBeLessThan(100);

  // Ride: tuck, carve both ways, charge and pop an ollie.
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(1200);
  await page.keyboard.up('KeyW');
  await page.keyboard.down('KeyA');
  await page.waitForTimeout(700);
  await page.keyboard.up('KeyA');
  await page.keyboard.down('KeyD');
  await page.waitForTimeout(700);
  await page.keyboard.up('KeyD');
  await page.keyboard.down('Space');
  await page.waitForTimeout(600);
  await page.keyboard.up('Space');
  await page.waitForTimeout(800);

  const rider = await h((x) => x.rider());
  expect(rider?.time ?? 0).toBeGreaterThan(3);
  expect(rider?.drop ?? 0).toBeGreaterThan(5);

  // Average frame time over the last few seconds of riding.
  const stats = await h((x) => x.frameStats(180));
  const gl = await h((x) => x.gl());
  const renderMs = await h((x) => x.benchRender(60));

  const shot = await page.locator('#view').screenshot();
  const luma = lumaStats(shot);
  expect(luma.variance).toBeGreaterThan(80);
  expect(luma.mean).toBeGreaterThan(20);
  expect(luma.mean).toBeLessThan(250);

  const report = {
    headless: info.project.use.headless !== false,
    renderer: gl.renderer,
    trianglesPerFrame: gl.triangles,
    drawCalls: gl.calls,
    renderMsGpuSynced: Number(renderMs.toFixed(2)),
    frameAvgMs: Number(stats.avgMs.toFixed(2)),
    frameP95Ms: Number(stats.p95Ms.toFixed(2)),
    frames: stats.frames,
    lumaMean: Number(luma.mean.toFixed(1)),
    lumaVariance: Number(luma.variance.toFixed(1)),
    rider,
    terrain,
  };
  console.log(`SMOKE ${JSON.stringify(report)}`);
  info.annotations.push({ type: 'perf', description: JSON.stringify(report) });
  expect(errors, errors.join('\n')).toEqual([]);
});

test('Esc pauses with Resume, Restart, Settings and Quit; R restarts at the top', async ({ page }) => {
  const errors = collectErrors(page);
  const h = hook(page);
  await page.goto('/?peak=whistler');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  const startY = (await h((x) => x.rider()))?.y ?? 0;
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(2000);
  await page.keyboard.up('KeyW');
  expect((await h((x) => x.rider()))?.drop ?? 0).toBeGreaterThan(0.5);
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(100);
  expect(Math.abs(((await h((x) => x.rider()))?.y ?? 0) - startY)).toBeLessThan(1.5);

  await page.keyboard.press('Escape');
  await expect(page.locator('#pause')).toBeVisible();
  expect(await h((x) => x.state())).toBe('paused');
  for (const id of ['#pause-resume', '#pause-restart', '#pause-settings', '#pause-quit']) await expect(page.locator(id)).toBeVisible();
  await expect(page.locator('#pause-resume')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#pause')).toBeHidden();
  expect(await h((x) => x.state())).toBe('playing');

  // P pauses too; Quit goes back to the mountain list.
  await page.keyboard.press('KeyP');
  await expect(page.locator('#pause')).toBeVisible();
  await page.locator('#pause-quit').click();
  await expect(page.locator('#menu')).toBeVisible();
  expect(await h((x) => x.state())).toBe('menu');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('skis: ride them from the URL, then switch to the board at the next restart', async ({ page }, info) => {
  const errors = collectErrors(page);
  const h = hook(page);
  await page.goto('/?peak=whistler&discipline=ski');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  const start = await h((x) => x.rider());
  expect(start?.discipline).toBe('ski');
  expect(start?.model).toBe('ski');
  // Tuck, carve both ways (pole plants), snowplough, pop.
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(1200);
  await page.keyboard.up('KeyW');
  for (const key of ['KeyA', 'KeyD', 'KeyA']) {
    await page.keyboard.down(key);
    await page.waitForTimeout(700);
    await page.keyboard.up(key);
  }
  await page.keyboard.down('Space');
  await page.waitForTimeout(600);
  await page.keyboard.up('Space');
  await page.waitForTimeout(800);
  const rider = await h((x) => x.rider());
  expect(rider?.drop ?? 0).toBeGreaterThan(3);
  const stats = await h((x) => x.frameStats(180));
  const gl = await h((x) => x.gl());
  const renderMs = await h((x) => x.benchRender(60));
  const report = { discipline: 'ski', drawCalls: gl.calls, trianglesPerFrame: gl.triangles, renderMsGpuSynced: Number(renderMs.toFixed(2)), frameAvgMs: Number(stats.avgMs.toFixed(2)), frameP95Ms: Number(stats.p95Ms.toFixed(2)), frames: stats.frames, rider };
  console.log(`SMOKE ${JSON.stringify(report)}`);
  info.annotations.push({ type: 'perf', description: JSON.stringify(report) });

  // The menu's discipline event takes effect on the next restart: model, physics and tracks together.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:discipline', { detail: 'snowboard' })));
  expect((await h((x) => x.rider()))?.model).toBe('ski');
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(200);
  const board = await h((x) => x.rider());
  expect(board?.discipline).toBe('snowboard');
  expect(board?.model).toBe('snowboard');
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a failed tile load shows an error with a working retry', async ({ page }) => {
  let blocked = true;
  await page.route('**/elevation-tiles-prod/**', (route) => (blocked ? route.abort('failed') : route.continue()));
  await page.goto('/');
  await page.getByRole('button', { name: /Mount Fuji/ }).click();
  await page.waitForFunction(() => document.body.dataset['state'] === 'error', null, { timeout: 60_000 });
  await expect(page.locator('#status-title')).toContainText('Could not build Mount Fuji');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  blocked = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
});

test('the any-spot form rejects bad coordinates and accepts good ones', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Latitude').fill('95');
  await page.getByLabel('Longitude').fill('7.7');
  await page.getByRole('button', { name: 'Ride here' }).click();
  await expect(page.locator('#spot-error')).toContainText('Latitude must be between');
  await expect(page.getByLabel('Latitude')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Latitude').fill('46.5582');
  await page.getByLabel('Longitude').fill('8,5612');
  await page.getByRole('button', { name: 'Ride here' }).click();
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
});
