import { test, expect } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

// Confirms the clipper2-wasm swap (nfpConstruct.ts's Minkowski-sum/offset
// calls) actually loads and executes inside a REAL browser Web Worker, not
// just under Node/Vitest — the one risk a bundle-level `vite build` check
// can't rule out on its own. "Precise Nest" is the only UI path that routes
// through `nestNFP`, hence `clipper2-wasm`.
test('Precise Nest (nestNFP) completes successfully with clipper2-wasm loaded in the real browser Worker', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(String(err)));

  await loadIndustrialFixture(page);

  // Import -> Quantities -> Sheet Setup -> Nest: three clicks.
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();

  await page.getByText('Precise Nest', { exact: false }).click();
  await page.locator('button.w-full', { hasText: 'Nest' }).click();

  await expect(page.getByText('All Parts Placed', { exact: true })).toBeVisible({ timeout: 30000 });

  expect(consoleErrors, `Console/page errors during a real nestNFP run: ${consoleErrors.join('; ')}`).toEqual([]);
});
