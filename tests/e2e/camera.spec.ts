// Camera and controls (agent 06) in the real game: C switches to the first-person view and back,
// steering keys turn the rider. With CAMERA_RECORD_DIR set it also records the first-person view of an
// autopilot run as 30 fps PNG frames on a paused clock (CAMERA_RECORD_PEAK, CAMERA_RECORD_SECONDS):
//   CAMERA_RECORD_DIR=/path STEEZ_PORT=5206 npx playwright test camera
// The camera module is read through the dev server's own module URL, the instance the game uses.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/** The camera module as the dev server serves it to the game. */
const CAMERA_MODULE = '/src/camera/camera.ts';

interface RiderView {
  x: number;
  z: number;
  mode: string;
}

async function view(page: Page): Promise<string> {
  return page.evaluate(async (url) => {
    const cam = (await import(/* @vite-ignore */ url)) as { cameraOptions(): { view: string } };
    return cam.cameraOptions().view;
  }, CAMERA_MODULE);
}

async function rider(page: Page): Promise<RiderView> {
  return page.evaluate(() => (window as unknown as { __steez: { rider(): RiderView } }).__steez.rider());
}

test('C switches to the first-person view and back; the steering keys turn the rider', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?peak=mount-hood&mode=free');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
  expect(await view(page)).toBe('chase');
  await page.keyboard.press('KeyC');
  expect(await view(page)).toBe('first');
  await page.screenshot({ path: test.info().outputPath('first-person.png') });
  await page.keyboard.press('KeyC');
  expect(await view(page)).toBe('chase');

  // Hold right for a second, then left: the travel line bends one way, then the other.
  const a = await rider(page);
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(1500);
  const b = await rider(page);
  await page.keyboard.down('KeyD');
  await page.waitForTimeout(1000);
  await page.keyboard.up('KeyD');
  const c = await rider(page);
  await page.keyboard.up('KeyW');
  const straight = Math.atan2(b.z - a.z, b.x - a.x);
  const turned = Math.atan2(c.z - b.z, c.x - b.x);
  const bend = Math.atan2(Math.sin(turned - straight), Math.cos(turned - straight));
  // Steering right turns towards +heading (clockwise seen from above with z south).
  expect(bend).toBeGreaterThan(0.05);
  expect(errors).toEqual([]);
});

const dir = process.env['CAMERA_RECORD_DIR'];
const peak = process.env['CAMERA_RECORD_PEAK'] ?? 'cime-caron&mode=race&quality=high';
const seconds = Number(process.env['CAMERA_RECORD_SECONDS'] ?? 10);

test.describe('first-person recording', () => {
  test.skip(!dir, 'set CAMERA_RECORD_DIR to record');
  test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  test.setTimeout(30 * 60_000);

  test('records the first-person view of an autopilot run', async ({ page }) => {
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.clock.install({ time: new Date('2026-12-07T10:00:00Z') });
    await page.clock.pauseAt(new Date('2026-12-07T10:00:01Z'));
    await page.goto(`/?peak=${peak}&autopilot=1`);
    for (let k = 0; k < 600; k++) {
      if ((await page.evaluate(() => document.body.dataset['state'])) === 'playing') break;
      await page.clock.runFor(50);
      await page.waitForTimeout(100);
    }
    expect(await page.evaluate(() => document.body.dataset['state'])).toBe('playing');
    await page.evaluate(async (url) => {
      const cam = (await import(/* @vite-ignore */ url)) as { setCameraOptions(o: { view: string }): unknown };
      cam.setCameraOptions({ view: 'first' });
    }, CAMERA_MODULE);
    const fps = 30;
    for (let f = 0; f < Math.round(seconds * fps); f++) {
      await page.clock.runFor(Math.round(((f + 1) * 1000) / fps) - Math.round((f * 1000) / fps));
      await page.screenshot({ path: join(dir, `${String(f).padStart(5, '0')}.png`) });
    }
    expect(errors).toEqual([]);
  });
});
