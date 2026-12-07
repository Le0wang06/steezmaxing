// Frame-by-frame recording of an autopilot run on a paused clock.
// Only runs with RECORD_DIR set:
//   RECORD_DIR=/path/to/frames RECORD_PEAK=mount-hood RECORD_SECONDS=20 [RECORD_DISCIPLINE=ski] npx playwright test record
// then encode with ffmpeg (see README).

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '@playwright/test';

const dir = process.env['RECORD_DIR'];
const peak = process.env['RECORD_PEAK'] ?? 'mount-hood';
const discipline = process.env['RECORD_DISCIPLINE'] ?? 'snowboard';
const seconds = Number(process.env['RECORD_SECONDS'] ?? 20);
const fps = 30;

test.skip(!dir, 'set RECORD_DIR to record');
test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
test.setTimeout(30 * 60_000);

test('record an autopilot run', async ({ page }) => {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.clock.install({ time: new Date('2026-12-07T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-07T10:00:01Z'));
  await page.goto(`/?peak=${peak}&autopilot=1&discipline=${discipline}`);
  // Tiles load over the real network; nudge the paused clock until the ride starts.
  for (let k = 0; k < 600; k++) {
    if ((await page.evaluate(() => document.body.dataset['state'])) === 'playing') break;
    await page.clock.runFor(50);
    await page.waitForTimeout(100);
  }
  if ((await page.evaluate(() => document.body.dataset['state'])) !== 'playing') throw new Error('Ride never started');
  const total = Math.round(seconds * fps);
  for (let f = 0; f < total; f++) {
    const step = Math.round(((f + 1) * 1000) / fps) - Math.round((f * 1000) / fps);
    await page.clock.runFor(step);
    await page.screenshot({ path: join(dir, `${String(f).padStart(5, '0')}.png`) });
  }
  const rider = await page.evaluate(() => (window as unknown as { __steez: { rider(): unknown } }).__steez.rider());
  console.log(`RECORDED ${total} frames, rider ${JSON.stringify(rider)}`);
  if (errors.length) throw new Error(errors.join('\n'));
});
