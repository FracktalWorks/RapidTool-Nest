import { test, expect } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

test.describe('Import step — click-to-view file preview', () => {
  test.beforeEach(async ({ page }) => {
    await loadIndustrialFixture(page);
  });

  function firstCard(page: import('@playwright/test').Page) {
    // The main-workspace grid (ImportThumbnailGrid), not the sidebar list —
    // distinguished by its larger min-height card shape.
    return page.locator('div.grid > div[role="button"]').first();
  }

  test('hovering a part card shows a highlight ring', async ({ page }) => {
    const card = firstCard(page);
    const before = await card.evaluate((el) => getComputedStyle(el).boxShadow);
    await card.hover();
    const after = await card.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(after).not.toBe(before);
    expect(after).not.toBe('none');
  });

  test('clicking a card opens a modal with its details', async ({ page }) => {
    const card = firstCard(page);
    const fileName = await card.locator('p[title]').first().getAttribute('title');
    const qtyText = await card.getByText(/Qty \d+$/).textContent();

    await card.click();

    const modal = page.locator('.fixed.inset-0.z-50');
    await expect(modal).toBeVisible();
    await expect(modal.getByText(fileName!, { exact: true })).toBeVisible();
    await expect(modal.locator('svg[preserveAspectRatio]')).toBeVisible();
    await expect(modal.getByText('Dimensions')).toBeVisible();
    await expect(modal.getByText('Parts', { exact: true })).toBeVisible();
    await expect(modal.getByText('Quantity')).toBeVisible();
    await expect(modal.getByText('Rotation allowed')).toBeVisible();
    await expect(modal.getByText('Holes')).toBeVisible();
    await expect(modal.getByText('Bend lines')).toBeVisible();

    const expectedQty = qtyText!.match(/Qty (\d+)$/)![1];
    await expect(modal.getByText(expectedQty, { exact: true }).first()).toBeVisible();
  });

  test('closes via backdrop click', async ({ page }) => {
    await firstCard(page).click();
    const modal = page.locator('.fixed.inset-0.z-50');
    await expect(modal).toBeVisible();

    // Click a corner far from both the centered modal card and any fixed
    // app header/sidebar chrome, so it lands on the backdrop itself.
    const viewport = page.viewportSize()!;
    await page.mouse.click(viewport.width - 20, viewport.height - 20);
    await expect(modal).toHaveCount(0);
  });

  test('closes via the X button', async ({ page }) => {
    await firstCard(page).click();
    const modal = page.locator('.fixed.inset-0.z-50');
    await expect(modal).toBeVisible();

    await modal.locator('button').first().click();
    await expect(modal).toHaveCount(0);
  });
});
