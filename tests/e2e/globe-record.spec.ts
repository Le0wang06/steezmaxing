// Frame-by-frame recording of a world-map flight on a paused clock: orbit,
// search, fly to the mountain, drop in. Only runs with GLOBE_RECORD_DIR set:
//   GLOBE_RECORD_DIR=/path/frames STEEZ_PORT=5183 npx playwright test globe-record
// then encode with ffmpeg (see docs/GLOBE.md).
//
// Imagery arrives over the real network while the clock is paused, so each
// frame waits (in real time, up to a cap) for the tiles in view before the
// screenshot, nudging the clock by 1 ms to redraw. The film shows the globe
// as it looks once its data has arrived, at an exact 30 fps.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type Page } from '@playwright/test';

const dir = process.env['GLOBE_RECORD_DIR'];
const query = process.env['GLOBE_RECORD_QUERY'] ?? 'Matterhorn';
const fps = 30;

test.skip(!dir, 'set GLOBE_RECORD_DIR to record');
test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
test.setTimeout(40 * 60_000);

interface Hook {
  debug(): { mode: string; settled: boolean; selection: { ok: boolean } | null };
}

const state = (page: Page): Promise<ReturnType<Hook['debug']>> =>
  page.evaluate(() => (window as unknown as { __steezGlobe: Hook }).__steezGlobe.debug());

test('record a flight from orbit into a mountain', async ({ page }) => {
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.addInitScript(() => {
    // Hold the spawn: the film ends on the globe's own hold frame.
    window.addEventListener('steez:spawn', (e) => e.stopImmediatePropagation());
  });
  await page.clock.install({ time: new Date('2026-12-07T10:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-07T10:00:01Z'));
  await page.goto('/?globe=1');
  for (let k = 0; k < 600; k++) {
    const ready = await page.evaluate(() => {
      const g = (window as unknown as { __steezGlobe?: Hook }).__steezGlobe;
      return !!g && document.querySelectorAll('.gl-label:not([hidden])').length > 3;
    });
    if (ready) break;
    await page.clock.runFor(16);
    await page.waitForTimeout(50);
  }

  if (!(await page.evaluate(() => !!(window as unknown as { __steezGlobe?: Hook }).__steezGlobe))) {
    throw new Error('The globe never opened (a dev-server reload during start-up can cause this; run again)');
  }

  let frame = 0;
  const shoot = async (): Promise<void> => {
    const step = Math.round(((frame + 1) * 1000) / fps) - Math.round((frame * 1000) / fps);
    await page.clock.runFor(step);
    for (let k = 0; k < 40 && !(await state(page)).settled; k++) {
      await page.waitForTimeout(60);
      await page.clock.runFor(1);
    }
    await page.screenshot({ path: join(dir, `${String(frame).padStart(5, '0')}.png`) });
    frame++;
  };
  const record = async (seconds: number, until?: (s: Awaited<ReturnType<typeof state>>) => boolean): Promise<void> => {
    const max = Math.round(seconds * fps);
    for (let i = 0; i < max; i++) {
      await shoot();
      if (until && until(await state(page))) return;
    }
  };

  // Let the globe finish fading in over the menu before the first frame.
  await page.clock.runFor(300);
  // The opening pull-back and a beat of the whole planet.
  await record(3.4);
  // Search and fly to the mountain.
  const search = page.getByRole('combobox', { name: /search/i });
  await search.fill(query);
  await record(0.5);
  await search.press('Enter');
  await record(8, (s) => s.mode === 'browsing' && !!s.selection?.ok);
  await record(1.6);
  // Drop in: the van Wijk flight down to the slope, then the hold frame.
  await page.getByRole('button', { name: 'Drop in' }).click();
  await record(8, (s) => s.mode === 'holding');
  await record(2.4);
  console.log(`RECORDED ${frame} frames (${(frame / fps).toFixed(1)} s)`);
  if (errors.length) throw new Error(errors.join('\n'));
});
