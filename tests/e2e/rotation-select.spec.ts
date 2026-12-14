import { test, expect } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

test.describe('Quantities step — per-part rotation choice', () => {
  test.beforeEach(async ({ page }) => {
    await loadIndustrialFixture(page);
    await page.getByRole('button', { name: 'Next' }).click();
  });

  test('defaults to 90° turns and switches between all three choices, both surfaces in step', async ({ page }) => {
    const selects = page.getByRole('combobox', { name: 'Rotation' });
    // 5 parts, each shown in the sidebar list and the main card grid.
    await expect(selects).toHaveCount(10);
    for (const s of await selects.all()) await expect(s).toHaveValue('right');

    const first = selects.first();
    await expect(first).toHaveAttribute('title', /0°, 90°, 180° and 270°/);

    await first.selectOption('free');
    await expect(first).toHaveValue('free');
    await expect(first).toHaveAttribute('title', /squares it up/);
    await expect(selects.filter({ has: page.locator('option:checked[value="free"]') })).toHaveCount(2);

    await first.selectOption('fixed');
    await expect(selects.filter({ has: page.locator('option:checked[value="fixed"]') })).toHaveCount(2);
    await expect(first).toHaveAttribute('title', 'Nested exactly as drawn.');
  });
});
