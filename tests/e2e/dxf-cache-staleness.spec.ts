import { test, expect } from '@playwright/test';
import { BAUHAUS_FIXTURE, loadIndustrialFixture } from './fixturePaths';

// Regression test for a real bug found via user testing (session 28): Quick-Load
// never cleared dxfFileCache before loading a new sample set, so anything
// uploaded/quick-loaded earlier in the session kept accumulating and got
// silently re-parsed (with its warnings) on the next "Apply Layer Rules" click.
test.describe('Import step — stale dxfFileCache regression', () => {
  test('Quick-Load purges anything uploaded earlier in the session', async ({ page }) => {
    await loadIndustrialFixture(page);
    const industrialButton = page.getByRole('button', { name: /Industrial Sheet Metal/ });

    // Simulate a leftover upload from earlier in the session.
    await page.locator('input[type="file"][accept=".dxf"]').setInputFiles(BAUHAUS_FIXTURE);
    await expect(page.getByText('6 files · 6 parts').first()).toBeVisible();

    // Re-clicking Quick-Load must fully purge the foreign file, not just
    // append the sample set on top of it.
    await industrialButton.click();
    await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
    await expect(page.locator('text=Open contour')).toHaveCount(0);

    // "Apply Layer Rules" re-parses dxfFileCache directly — it must not
    // resurrect the purged file either.
    await page.getByRole('button', { name: 'Apply Layer Rules' }).click();
    await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
    await expect(page.locator('text=Open contour')).toHaveCount(0);
  });

  // Same bug class, found via a full-codebase audit: the fix above was only
  // ever applied to Quick-Load's own handler — AppHeader's "Reset session"
  // button cleared every Zustand store but never dxfFileCache/layer overrides,
  // so a user-confirmed Reset could be silently undone by one subsequent
  // click of "Apply Layer Rules" (unrelated-looking button, same stale cache).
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
