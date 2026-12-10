import { test, expect } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

// Confirms the clipper2-wasm swap (nfpConstruct.ts's Minkowski-sum/offset
// calls) actually loads and executes inside a REAL browser Web Worker, not
// just under Node/Vitest — the one risk a bundle-level `vite build` check
// can't rule out on its own. `nestNFP` now auto-routes in by default for
// any job at or under `NFP_AUTO_ROUTE_MAX_INSTANCES` (src/utils/nestRouting.ts)
// threshold (the 5-part Industrial Sheet Metal fixture is comfortably under
// it), so a plain Nest click already exercises the real nestNFP/clipper2-wasm
// path — no "Fast Nest" checkbox interaction needed to reach it anymore.
test('nestNFP auto-routes in by default and completes with clipper2-wasm loaded in the real browser Worker', async ({ page }) => {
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

  // "Fast Nest" left unchecked — confirms the DEFAULT path (auto-routed
  // nestNFP for this small a job), not an opt-in.
  await page.locator('button.w-full', { hasText: 'Nest' }).click();

  await expect(page.getByText('All Parts Placed', { exact: true })).toBeVisible({ timeout: 30000 });
  // The run says how it ended: on its own, or on the time budget.
  await expect(page.getByText(/^Finished in [\d.]+ s/)).toBeVisible();

  expect(consoleErrors, `Console/page errors during a real nestNFP run: ${consoleErrors.join('; ')}`).toEqual([]);
});
