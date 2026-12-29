import { test, expect } from '@playwright/test';
import { fixturePath, loadIndustrialFixture } from './fixturePaths';

test.describe('Import step — stale dxfFileCache regression', () => {
  // AppHeader's "Reset session" button once cleared every Zustand store but
  // never dxfFileCache/layer overrides, so a user-confirmed Reset could be
  // silently undone by one later click of "Apply Layer Rules".
  test('Reset session purges dxfFileCache so "Apply Layer Rules" cannot resurrect cleared parts', async ({ page }) => {
    page.on('dialog', (dialog) => dialog.accept());
    await loadIndustrialFixture(page);

    await page.getByRole('button', { name: 'Reset session' }).click();
    await expect(page.getByText('0 files · 0 parts').first()).toBeVisible();

    // Apply Layer Rules re-reads every file in dxfFileCache, and it shows only
    // once a file is in: upload one, then re-read. A cache Reset left full
    // would bring the other four files back.
    await page.locator('input[type="file"][accept=".dxf"]').setInputFiles(fixturePath('Z_Frame_2_T_1.2mm.dxf'));
    await expect(page.getByText('1 file · 1 part').first()).toBeVisible();
    await page.getByRole('button', { name: 'Apply Layer Rules' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Reading' })).toHaveCount(0);
    await expect(page.getByText('1 file · 1 part').first()).toBeVisible();
  });
});
