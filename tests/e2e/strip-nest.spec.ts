import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

test('strip/coil stock: nest along the coil, see the length used, export the strip cut off there', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(String(err)));

  await loadIndustrialFixture(page);
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();

  // Sheet Setup: switch the stock to a coil; sheet-only controls go away.
  await page.getByRole('radio', { name: 'Strip / coil' }).click();
  await expect(page.getByRole('radio', { name: 'Strip / coil' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('Coil width')).toBeVisible();
  await expect(page.getByText('Available sheet count')).toHaveCount(0);
  await expect(page.getByText('as the job needs')).toBeVisible();

  await page.getByRole('button', { name: 'Next' }).click();
  await page.locator('button.w-full', { hasText: 'Nest' }).click();
  await expect(page.getByText('All Parts Placed', { exact: true })).toBeVisible({ timeout: 60000 });
  await expect(page.getByText(/^Successfully placed all 5 parts on the strip\.$/)).toBeVisible();
  const usedText = await page.getByText(/^\d+ mm of coil used/).textContent();
  const used = Number(/^(\d+)/.exec(usedText ?? '')![1]);
  expect(used).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByTestId('stock-used')).toHaveText(`${used} mm of 1250 mm coil`);
  await expect(page.getByText(`strip 1250 mm wide · ${used} mm of coil used`)).toBeVisible();

  await page.getByRole('button', { name: 'Next' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download Sheet (DXF)' }).click(),
  ]);
  const dxf = readFileSync((await download.path())!, 'utf8');
  // The round-trip sheet boundary is the strip as cut: used length × coil width.
  // Group code 8 names an entity's layer; the boundary is one closed polyline up to its SEQEND.
  const boundary = /\n\s*8\r?\nRTK_SHEET_BOUNDARY\r?\n([\s\S]*?)SEQEND/.exec(dxf)?.[1] ?? '';
  expect(boundary).toContain(used.toFixed(6));
  expect(boundary).toContain((1250).toFixed(6));

  expect(consoleErrors, consoleErrors.join('; ')).toEqual([]);
});
