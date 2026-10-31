import { test, expect } from '@playwright/test';
import { BAUHAUS_FIXTURE } from './fixturePaths';

// Regression test for a real bug found via user testing (session 28): Quick-Load
// never cleared dxfFileCache before loading a new sample set, so anything
// uploaded/quick-loaded earlier in the session kept accumulating and got
// silently re-parsed (with its warnings) on the next "Apply Layer Rules" click.
test.describe('Import step — stale dxfFileCache regression', () => {
  test('Quick-Load purges anything uploaded earlier in the session', async ({ page }) => {
    await page.goto('/');

    const industrialButton = page.getByRole('button', { name: /Industrial Sheet Metal/ });
    await industrialButton.click();
    await expect(page.getByText('5 imported parts')).toBeVisible();

    // Simulate a leftover upload from earlier in the session.
    await page.locator('input[type="file"]').setInputFiles(BAUHAUS_FIXTURE);
    await expect(page.getByText('90 imported parts')).toBeVisible();

    // Re-clicking Quick-Load must fully purge the foreign file, not just
    // append the sample set on top of it.
    await industrialButton.click();
    await expect(page.getByText('5 imported parts')).toBeVisible();
    await expect(page.locator('text=Open contour')).toHaveCount(0);

    // "Apply Layer Rules" re-parses dxfFileCache directly — it must not
    // resurrect the purged file either.
    await page.getByRole('button', { name: 'Apply Layer Rules' }).click();
    await expect(page.getByText('5 imported parts')).toBeVisible();
    await expect(page.locator('text=Open contour')).toHaveCount(0);
  });
});
