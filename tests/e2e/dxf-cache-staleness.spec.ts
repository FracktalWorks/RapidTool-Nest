import { test, expect } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

test.describe('Import step — stale dxfFileCache regression', () => {
  // AppHeader's "Reset session" button once cleared every Zustand store but
  // never dxfFileCache/layer overrides, so a user-confirmed Reset could be
  // silently undone by one later click of "Apply Layer Rules".
  test('Reset session purges dxfFileCache so "Apply Layer Rules" cannot resurrect cleared parts', async ({ page }) => {
    page.on('dialog', (dialog) => dialog.accept());
    await loadIndustrialFixture(page);

    await page.getByRole('button', { name: 'Reset session' }).click();
    await expect(page.getByText('0 files · 0 parts').first()).toBeVisible();

    // The stale-cache bug surfaces specifically via "Apply Layer Rules" —
    // if dxfFileCache wasn't cleared, this resurrects all 5 parts.
    const applyLayerRules = page.getByRole('button', { name: 'Apply Layer Rules' });
    if (await applyLayerRules.isVisible().catch(() => false)) {
      await applyLayerRules.click();
    }
    await expect(page.getByText('0 files · 0 parts').first()).toBeVisible();
  });
});
