// The trick feed on a real ride (game systems, agent 10): a free ride on Mount Hood with human keys. The first
// ride shows the pop, spin, flip and grab hints; a jump shows the live readout in the air and a graded callout
// on landing; the score chip carries the combo line and the free-ride session line. In the air the left earning
// stack is the one running total: the trick card on the right names the trick and coaches, with no points of its own.
// STILLS_DIR=/some/dir keeps screenshots of each state.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const OUT = process.env['STILLS_DIR'];

async function still(page: Page, name: string): Promise<void> {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: join(OUT, `trick-feed-${name}.png`) });
}

const rider = (page: Page) => page.evaluate(() => (window as unknown as { __steez: { rider(): { mode: string } } }).__steez.rider());

async function grounded(page: Page): Promise<void> {
  await expect.poll(async () => (await rider(page)).mode, { timeout: 20_000 }).toBe('ground');
  await page.waitForTimeout(400);
}

test('first ride: trick hints, a live air readout, a graded landing, the combo and session lines', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?peak=mount-hood&mode=free');
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 120_000 });
  await page.waitForTimeout(2000);

  // The hints say how to pop, spin, flip and grab, and the session line says what to reach.
  const hints = page.locator('.trick-hint');
  await expect(hints).toHaveCount(4);
  await expect(hints.nth(0)).toContainText('pop');
  await expect(hints.nth(1)).toContainText('spin');
  await expect(hints.nth(2)).toContainText('flip');
  await expect(hints.nth(3)).toContainText('grab');
  await expect(page.locator('.hud-session')).toContainText('next Bronze');
  await still(page, '1-hints');

  // Pop, spin, grab. The readout shows while airborne and names the trick.
  let sawReadout = false;
  let sawTotal = false;
  for (let attempt = 0; attempt < 3 && !(await page.locator('#hud-callouts .callout[data-grade]').count()); attempt++) {
    await grounded(page);
    await page.keyboard.down('Space');
    await page.waitForTimeout(450);
    await page.keyboard.up('Space');
    await page.waitForTimeout(150);
    await page.keyboard.down('d');
    await page.waitForTimeout(420);
    await page.keyboard.up('d');
    await page.keyboard.down('j');
    for (let k = 0; k < 40 && (await rider(page)).mode === 'air'; k++) {
      if (await page.locator('.hud-air:not([hidden])').count()) {
        sawReadout = true;
        if ((await page.locator('.air-title').textContent())?.length) await still(page, '2-air');
        // One score readout: the left stack has the running total, and the card draws none.
        await expect(page.locator('.hud-air .air-points')).toHaveCount(0);
        await expect(page.locator('.hud-air')).not.toContainText(/\+\d/);
        if (await page.locator('.hud-earn:not([hidden]) .earn-value').count()) {
          sawTotal = true;
          await expect(page.locator('.hud-earn .earn-value')).toHaveText(/^\+[\d,]+$/);
        }
      }
      await page.waitForTimeout(60);
    }
    await page.keyboard.up('j');
    await page.waitForTimeout(500);
  }
  expect(sawReadout).toBe(true);
  expect(sawTotal).toBe(true);
  const grade = await page.locator('#hud-callouts .callout[data-grade]').first().getAttribute('data-grade');
  expect(['perfect', 'clean', 'sketchy']).toContain(grade);
  await still(page, '3-landing');
  // A perfect landing names its chain and what it paid: "PERFECT LANDING ×n" and "+X".
  if (grade === 'perfect') {
    const pill = page.locator('#hud-callouts .callout[data-grade="perfect"] .callout-pill').first();
    await expect(pill.locator('span')).toHaveText(/^PERFECT LANDING ×[1-5]$/);
    await expect(pill.locator('b')).toHaveText(/^\+[\d,]+$/);
  }
  // The score chip shows the chain after a landing; the pop and the spin are no longer hinted.
  await expect(page.locator('.hud-chain')).toBeVisible();
  await expect(page.locator('.trick-hint[data-hint="pop"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});
