// Time from choosing a mountain to the first ridden frame (the `steez:ride-ready` event), with and
// without the menu's tile prefetch:
//   cold     a fresh browser context, click the card
//   hovered  a fresh browser context, rest the pointer on the card for HOVER_MS, then click it
// Skipped unless TTR=1. Output: one JSON line per run. Example:
//   TTR=1 STEEZ_PORT=5188 npx playwright test time-to-ride
import { expect, test } from '@playwright/test';

const IDS = (process.env['TTR_IDS'] ?? 'mount-hood,mont-blanc,whistler,mount-fuji,jungfrau').split(',');
const HOVER_MS = Number(process.env['TTR_HOVER_MS'] ?? 2500);
const REPEATS = Number(process.env['TTR_REPEATS'] ?? 2);

test.skip(!process.env['TTR'], 'set TTR=1 to measure');

for (const id of IDS) {
  for (const mode of ['cold', 'hovered'] as const) {
    for (let run = 1; run <= REPEATS; run++) {
      test(`${id} ${mode} #${run}`, async ({ browser }) => {
        test.setTimeout(180_000);
        const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('console', (m) => {
          if (m.type() === 'error') errors.push(m.text());
        });
        await page.goto('/?quality=low');
        await page.waitForFunction(() => document.body.dataset['state'] === 'menu' && !!window.__steez, null, { timeout: 60_000 });
        const card = page.locator(`button.peak[data-peak="${id}"]`);
        await card.scrollIntoViewIfNeeded();
        if (mode === 'hovered') {
          await card.hover();
          await page.waitForTimeout(HOVER_MS);
        }
        const ms = await page.evaluate(
          (peak) =>
            new Promise<number>((resolve) => {
              const t0 = performance.now();
              window.addEventListener('steez:ride-ready', () => resolve(performance.now() - t0), { once: true });
              document.querySelector<HTMLButtonElement>(`button.peak[data-peak="${peak}"]`)?.click();
            }),
          id,
        );
        const tiles = await page.evaluate(() => (window.__steez as { prefetch(): { fetched: number } }).prefetch().fetched);
        console.log(`TTR ${JSON.stringify({ id, mode, run, ms: Math.round(ms), prefetchedTiles: tiles })}`);
        expect(errors).toEqual([]);
        await context.close();
      });
    }
  }
}

declare global {
  interface Window {
    __steez?: unknown;
  }
}
