import { devices, expect, test, type Page } from '@playwright/test';

// The race loop, settings, the discipline switch, the globe hand-off and touch play.

interface RaceView {
  mode: 'race' | 'free';
  time: number;
  gates: string[];
  finished: boolean;
}

interface Hook {
  state(): string;
  race(): RaceView | null;
  finishRace(): void;
  terrain(): { max: number } | null;
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

async function call<T>(page: Page, name: keyof Hook): Promise<T> {
  return page.evaluate((n) => (window as unknown as { __steez: Record<string, () => unknown> }).__steez[n]?.(), name) as Promise<T>;
}

async function waitPlaying(page: Page): Promise<void> {
  await page.waitForFunction(() => document.body.dataset['state'] === 'playing', null, { timeout: 90_000 });
}

/** Records every steez:* window event, from before the page's own scripts run. */
async function recordEvents(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const log: { type: string; detail: unknown }[] = [];
    (window as unknown as { __events: typeof log }).__events = log;
    for (const type of ['steez:discipline', 'steez:quality', 'steez:open-globe', 'steez:ride-ready']) {
      window.addEventListener(type, (e) => log.push({ type, detail: (e as CustomEvent<unknown>).detail }));
    }
  });
}

async function events(page: Page, type: string): Promise<unknown[]> {
  return page.evaluate(
    (t) => (window as unknown as { __events: { type: string; detail: unknown }[] }).__events.filter((e) => e.type === t).map((e) => e.detail),
    type,
  );
}

test('a race: the autopilot takes a gate, the finish shows results, Enter rides again', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/?peak=mount-hood&autopilot=1&mode=race');
  await waitPlaying(page);
  await expect(page.locator('#hud')).toHaveAttribute('data-mode', 'race');

  // On Mount Hood the autopilot reaches the first gate about 9 s in.
  await page.waitForFunction(
    () => ((window as unknown as { __steez: { race(): RaceView | null } }).__steez.race()?.gates ?? []).includes('passed'),
    null,
    { timeout: 60_000 },
  );
  const mid = await call<RaceView>(page, 'race');
  expect(mid.mode).toBe('race');
  expect(mid.time).toBeGreaterThan(1);
  await expect(page.locator('#hud-gate')).toContainText('2');

  await call(page, 'finishRace');
  await expect(page.locator('#results')).toBeVisible({ timeout: 5_000 });
  expect(await call<string>(page, 'state')).toBe('results');
  await expect(page.locator('#results-time')).toHaveText(/\d:\d\d\.\d\d/);
  await expect(page.locator('#results-stats')).toContainText('Gates');
  await expect(page.locator('#results-stats')).toContainText('Top speed');
  await expect(page.locator('#results-goals li')).toHaveCount(3);
  await expect(page.locator('#results-time-best')).toContainText('Autopilot run, not saved');
  await expect(page.locator('#results-again')).toBeFocused();

  await page.keyboard.press('Enter');
  await waitPlaying(page);
  const again = await call<RaceView>(page, 'race');
  expect(again.finished).toBe(false);
  expect(again.time).toBeLessThan(3);
  expect(again.gates.every((g) => g === 'pending' || g === 'passed')).toBe(true);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('settings persist and the quality choice is announced to the renderer', async ({ page }) => {
  const errors = collectErrors(page);
  await recordEvents(page);
  await page.goto('/');
  await page.locator('#menu-settings').click();
  await expect(page.locator('#settings')).toBeVisible();
  await page.locator('#settings input[name="quality"][value="low"] + span').click();
  await page.getByLabel('Invert steering').check();
  await page.getByLabel('Show frames per second').check();
  expect(await events(page, 'steez:quality')).toEqual(['auto', 'low']);
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings')).toBeHidden();

  await page.reload();
  expect(await events(page, 'steez:quality')).toEqual(['low']);
  await page.locator('#menu-settings').click();
  await expect(page.locator('#settings input[name="quality"][value="low"]')).toBeChecked();
  await expect(page.getByLabel('Invert steering')).toBeChecked();
  await expect(page.getByLabel('Show frames per second')).toBeChecked();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('switching to ski fires steez:discipline, survives a reload and is sent before the ride', async ({ page }) => {
  const errors = collectErrors(page);
  await recordEvents(page);
  await page.goto('/');
  await expect(page.locator('#menu input[name="discipline"][value="snowboard"]')).toBeChecked();
  expect(await events(page, 'steez:discipline')).toEqual(['snowboard']);

  await page.locator('#menu input[name="discipline"][value="ski"] + span').click();
  expect(await events(page, 'steez:discipline')).toEqual(['snowboard', 'ski']);

  await page.reload();
  await expect(page.locator('#menu input[name="discipline"][value="ski"]')).toBeChecked();
  expect(await events(page, 'steez:discipline')).toEqual(['ski']);

  await page.getByRole('button', { name: /Mount Hood/ }).click();
  await waitPlaying(page);
  expect(await events(page, 'steez:discipline')).toEqual(['ski', 'ski']);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the globe hand-off: open-globe from the menu and pause, steez:spawn starts a ride there', async ({ page }) => {
  const errors = collectErrors(page);
  await recordEvents(page);
  await page.goto('/');
  await page.locator('#menu-globe').click();
  expect(await events(page, 'steez:open-globe')).toEqual([{}]);
  // The real globe opens over the menu; Back returns to the menu.
  await expect(page.locator('#globe')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#menu')).toBeHidden();
  await page.locator('#globe .gl-back').click();
  await expect(page.locator('#menu')).toBeVisible();
  await expect(page.locator('#globe')).toBeHidden();

  // Mount Hood, as the globe would pick it.
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('steez:spawn', { detail: { lat: 45.3736, lon: -121.696, name: 'Mount Hood from the globe' } })),
  );
  await waitPlaying(page);
  const ready = await events(page, 'steez:ride-ready');
  expect(ready).toEqual([{ lat: 45.3736, lon: -121.696, name: 'Mount Hood from the globe' }]);
  const terrain = await call<{ max: number } | null>(page, 'terrain');
  expect(Math.abs((terrain?.max ?? 0) - 3429)).toBeLessThan(100);

  await page.keyboard.press('Escape');
  await page.locator('#pause-globe').click();
  expect(await events(page, 'steez:open-globe')).toEqual([{}, { lat: 45.3736, lon: -121.696 }]);

  // Bad spawns are ignored.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:spawn', { detail: { lat: 123, lon: 0 } })));
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('steez:spawn', { detail: 'nowhere' })));
  await page.waitForTimeout(300);
  expect(await events(page, 'steez:ride-ready')).toHaveLength(1);
  expect(errors, errors.join('\n')).toEqual([]);
});

const { defaultBrowserType: _browser, ...phoneLandscape } = devices['iPhone 13 landscape'];

test.describe('on a phone', () => {
  test.use(phoneLandscape);

  test('touch controls replace the keyboard, pause works by tap, portrait asks to rotate', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto('/?peak=mount-hood');
    await waitPlaying(page);
    await expect(page.locator('body')).toHaveAttribute('data-touch', 'true');
    await expect(page.locator('#touch')).toBeVisible();
    for (const id of ['#touch-steer', '#touch-ollie', '#touch-tuck', '#touch-brake', '#touch-grab', '#touch-pause']) {
      await expect(page.locator(id)).toBeVisible();
    }
    await expect(page.locator('#hud-hints')).toContainText('Slide the pad');

    // Hold tuck with a finger: the hint for it fades once used.
    await page.locator('#touch-tuck').dispatchEvent('pointerdown', { pointerId: 7, pointerType: 'touch', isPrimary: true });
    await page.waitForTimeout(700);
    await page.locator('#touch-tuck').dispatchEvent('pointerup', { pointerId: 7, pointerType: 'touch', isPrimary: true });
    await expect(page.locator('#hud-hints')).not.toContainText('for speed', { timeout: 3_000 });

    await page.locator('#touch-pause').tap();
    await expect(page.locator('#pause')).toBeVisible();
    await page.locator('#pause-resume').tap();
    await expect(page.locator('#pause')).toBeHidden();

    await page.setViewportSize({ width: 390, height: 664 });
    await expect(page.locator('#rotate')).toBeVisible();
    await page.setViewportSize({ width: 664, height: 390 });
    await expect(page.locator('#rotate')).toBeHidden();
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
