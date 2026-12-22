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

  test('a layer set to Ignore before Quick-Load leaves the parts it loads as a fresh Quick-Load gives', async ({ page }) => {
    // Two loads, a re-read and five step changes, each redrawing every part card: WebKit on a busy machine takes close to the 30 s default.
    test.setTimeout(60_000);
    const quickLoad = page.getByRole('button', { name: /Industrial Sheet Metal/ });
    const role = page.getByLabel('Role of layer INTERIOR_PROFILES', { exact: true });
    const cards = page.getByTestId('part-card');

    await quickLoad.click();
    await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(cards).toHaveCount(5);
    await expect(cards.filter({ hasText: '25 holes' })).toHaveCount(1);
    const fresh = await cards.allTextContents();

    await page.getByRole('button', { name: 'Back' }).click();
    await role.selectOption('ignore');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(cards).toHaveCount(5);
    await expect(cards.filter({ hasText: /\d+ holes?/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Back' }).click();
    await expect(role).toHaveValue('ignore');
    await quickLoad.click();
    await expect(role).toHaveValue('auto');
    await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(cards).toHaveText(fresh);
  });
});
