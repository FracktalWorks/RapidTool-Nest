import { test, expect } from '@playwright/test';

test.describe('Import step — Quick-Load sample fixtures', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Quick-Load Sample DXF Fixtures')).toBeVisible();
  });

  test('offers only the Industrial Sheet Metal sample, not Bauhaus Mosaic', async ({ page }) => {
    await expect(page.getByRole('button', { name: /Industrial Sheet Metal/ })).toBeVisible();
    await expect(page.getByText('Bauhaus', { exact: false })).toHaveCount(0);
  });

  test('loads exactly 5 parts (1 plate + 4 brackets)', async ({ page }) => {
    await page.getByRole('button', { name: /Industrial Sheet Metal/ }).click();

    // Main-workspace grid header (ImportThumbnailGrid) and sidebar count (ImportStepContent).
    await expect(page.getByText('5 files · 5 parts')).toHaveCount(2);
    await expect(page.locator('div.grid > div[role="button"]')).toHaveCount(5);

    await expect(page.locator('text=Open contour')).toHaveCount(0);
  });
});
