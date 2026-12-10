// The landing-mode setting (src/ui/screens.ts): Auto, Assisted and Manual in the settings panel, each with its
// one-line description, saved through the settings store and sent to the controls.

import { expect, test } from '@playwright/test';

test('settings: choose Auto, Assisted or Manual landing, with a line saying what each does', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.locator('#menu-settings').click();
  const modes = page.locator('#settings input[name="landingMode"]');
  await expect(modes).toHaveCount(3);
  // The default is Assisted.
  await expect(page.locator('#settings input[name="landingMode"][value="assisted"]')).toBeChecked();
  const help = page.locator('#settings-landing-help');
  await expect(help).toContainText('trimmed');

  const sent = page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        window.addEventListener('steez:landing', (e) => resolve(String((e as CustomEvent<unknown>).detail)), { once: true });
      }),
  );
  await page.locator('#settings label:has(input[name="landingMode"][value="manual"])').click();
  expect(await sent).toBe('manual');
  await expect(help).toContainText('×1.2');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('steez:settings:v1') ?? '{}').landingMode);
  expect(saved).toBe('manual');

  await page.locator('#settings label:has(input[name="landingMode"][value="auto"])').click();
  await expect(help).toContainText('Easiest');
  expect(errors).toEqual([]);
});
