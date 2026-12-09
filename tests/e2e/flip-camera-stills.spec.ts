// Flips on screen (agent 06).
// - On a phone, in the real game: the Tuck and Brake buttons turn into Front flip and Back flip once the
//   board leaves the snow and back on landing; a slide on the held Ollie winds a flip up; a slide on Grab
//   picks the grab. Always runs.
// - The frame strips (only with FLIP_DIR set): the real ChaseCamera through a synthetic double backflip and
//   cork 720 (tests/unit/flipRide.ts), rendered with a stand-in rider, chase and first person:
//     FLIP_DIR=/path STEEZ_PORT=5206 npx playwright test flip-camera-stills
//   Writes strip-double-back-chase.png, strip-cork-720-chase.png, strip-double-back-first.png and, from
//   the phone test, phone-flip-buttons.png and phone-ollie-slide.png.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devices, expect, test, type Page } from '@playwright/test';

const dir = process.env['FLIP_DIR'];
const HARNESS = '/tests/e2e/flip-camera-harness.ts';
const FPS = 30;

async function frame(page: Page, n = 1): Promise<void> {
  for (let k = 0; k < n; k++) await page.clock.runFor(Math.round(1000 / FPS));
}

async function startRide(page: Page, query: string): Promise<void> {
  await page.clock.install({ time: new Date('2026-12-09T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-09T10:00:01Z'));
  await page.goto(`/?${query}`);
  for (let k = 0; k < 900; k++) {
    if ((await page.evaluate(() => document.body.dataset['state'])) === 'playing') break;
    await page.clock.runFor(50);
    await page.waitForTimeout(100);
  }
  expect(await page.evaluate(() => document.body.dataset['state'])).toBe('playing');
}

async function riderMode(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as { __steez: { rider(): { mode: string } | null } }).__steez.rider()?.mode ?? 'none');
}

async function touch(page: Page, id: string, type: 'pointerdown' | 'pointermove' | 'pointerup', pointerId: number, dy = 0): Promise<void> {
  const box = await page.locator(id).boundingBox();
  if (!box) throw new Error(`no box for ${id}`);
  await page.locator(id).dispatchEvent(type, { pointerId, pointerType: 'touch', isPrimary: pointerId === 1, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 + dy, bubbles: true });
}

const { defaultBrowserType: _browser, ...phoneLandscape } = devices['iPhone 13 landscape'];

test.describe('flip controls on a phone', () => {
  test.use(phoneLandscape);
  test.setTimeout(240_000);

  test('Tuck and Brake become Front flip and Back flip in the air; Ollie and Grab slides pick flips and grabs', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await startRide(page, 'peak=mount-hood');
    await frame(page, 30);
    await expect(page.locator('#touch-tuck')).toHaveText('Tuck');
    await expect(page.locator('#touch-tuck')).not.toHaveAttribute('data-flip');

    // Hold Ollie, slide up: the button says a front flip is wound up.
    await touch(page, '#touch-ollie', 'pointerdown', 3);
    await frame(page, 6);
    await touch(page, '#touch-ollie', 'pointermove', 3, -30);
    await expect(page.locator('#touch-ollie span')).toHaveText('front flip');
    await expect(page.locator('#touch-ollie')).toHaveAttribute('data-slide', 'up');
    await frame(page, 4);
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'phone-ollie-slide.png'), await page.screenshot());
    }
    // Let go: the pop. Wait for the air.
    await touch(page, '#touch-ollie', 'pointerup', 3, -30);
    await expect(page.locator('#touch-ollie')).not.toHaveAttribute('data-slide');
    let mode = await riderMode(page);
    for (let k = 0; k < 20 && mode !== 'air'; k++) {
      await frame(page);
      mode = await riderMode(page);
    }
    expect(mode).toBe('air');
    await frame(page);
    await expect(page.locator('#touch-tuck')).toHaveAttribute('data-flip', '');
    await expect(page.locator('#touch-tuck')).toContainText('Front');
    await expect(page.locator('#touch-brake')).toContainText('Back');
    await expect(page.locator('#touch-tuck')).toHaveAttribute('aria-label', 'Front flip');
    // Hold Back flip, and slide up on Grab for a method.
    await touch(page, '#touch-brake', 'pointerdown', 4);
    await touch(page, '#touch-grab', 'pointerdown', 5);
    await touch(page, '#touch-grab', 'pointermove', 5, -30);
    await expect(page.locator('#touch-grab')).toHaveAttribute('data-grab', 'up');
    await expect(page.locator('#touch-brake')).toHaveAttribute('data-held', '');
    if (dir) writeFileSync(join(dir, 'phone-flip-buttons.png'), await page.screenshot());
    await touch(page, '#touch-grab', 'pointerup', 5, -30);
    await touch(page, '#touch-brake', 'pointerup', 4);
    // Back on the snow (a short ollie may end in a crash once the flip physics is in): the buttons read Tuck and Brake.
    for (let k = 0; k < 120 && (await riderMode(page)) === 'air'; k++) await frame(page);
    expect(await riderMode(page)).not.toBe('air');
    // Past the hit-stop: a crash holds the action for 0.11 s, and the controls are read again after it.
    await frame(page, 10);
    await expect(page.locator('#touch-tuck')).toHaveText('Tuck');
    await expect(page.locator('#touch-brake')).toHaveText('Brake');
    expect(errors, errors.join('\n')).toEqual([]);
  });
});

test.describe('flip camera frame strips', () => {
  test.skip(!dir, 'set FLIP_DIR to render the frame strips');
  test.use({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });

  test('the chase camera through a double backflip and a cork 720, and first person through a double backflip', async ({ page }) => {
    await page.goto('/?peak=mount-hood');
    mkdirSync(dir as string, { recursive: true });
    for (const [trick, view] of [
      ['double-back', 'chase'],
      ['cork-720', 'chase'],
      ['double-back', 'first'],
    ] as const) {
      const url = await page.evaluate(
        async ([harness, t, v]) => {
          const mod = (await import(/* @vite-ignore */ harness)) as { flipStrip(trick: string, view: string): string };
          return mod.flipStrip(t, v);
        },
        [HARNESS, trick, view] as const,
      );
      writeFileSync(join(dir as string, `strip-${trick}-${view}.png`), Buffer.from(url.replace(/^data:image\/png;base64,/, ''), 'base64'));
    }
  });
});
