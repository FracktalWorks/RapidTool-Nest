import { readdirSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { fixturePath } from './fixturePaths';

// The 15 sheet-metal fixtures, one part each (not the Bauhaus pattern).
const SHEET_METAL = readdirSync(fixturePath('')).filter((f) => f.endsWith('.dxf') && !f.startsWith('Abstract')).map(fixturePath);

// A large true-shape job's first pass takes minutes on a slow computer; the
// parts it has placed so far show while it runs, and Stop keeps them, saying
// the rest aren't placed yet rather than that they didn't fit.
test('shows the first pass as it grows, and Stop keeps the parts placed so far', async ({ page }) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(String(err)));

  await page.goto('/');
  await page.locator('input[type="file"][accept=".dxf"]').setInputFiles(SHEET_METAL);
  await expect(page.getByText('15 files · 15 parts').first()).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  // 15 parts × 200 = 3,000, the most that goes to the precise engine: its first pass takes about 40 s on the development machine, so Stop lands inside it.
  const quantities = page.locator('input[type="number"][min="0"]');
  for (let i = 0; i < (await quantities.count()); i++) await quantities.nth(i).fill('200');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.locator('div:has(> label:text-is("Available sheet count")) input').fill('400');
  await page.getByRole('button', { name: 'Next' }).click();

  await page.locator('button.w-full', { hasText: 'Nest' }).click();
  const soFar = page.getByText(/^Placing parts… \d+ of 3000 placed so far, kept if you stop\.$/);
  await expect(soFar).toBeVisible({ timeout: 60_000 });
  const placedText = await page.getByText(/\d+ of 3000 placed so far$/).textContent();
  expect(Number(/(\d+) of 3000/.exec(placedText ?? '')![1])).toBeGreaterThan(0);
  await expect(page.getByText(/^\d+ of 3000 parts still to place$/)).toBeVisible();

  await page.getByRole('button', { name: 'Cancel Nesting' }).first().click();

  await expect(page.getByText('Stopped while placing parts', { exact: true })).toBeVisible();
  const kept = Number((await page.locator('text=/^\\d+ \\/ 3000 placed$/').first().textContent())!.split(' ')[0]);
  expect(kept).toBeGreaterThan(0);
  expect(kept).toBeLessThan(3000);
  await expect(page.getByText(`${3000 - kept} of 3000 parts not placed yet`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nest Again' })).toBeVisible();
  // Not the capacity advice a finished, partial layout gets.
  await expect(page.getByText('Partial Placement')).toHaveCount(0);
  await expect(page.getByText(/Auto-Add Sheets/)).toHaveCount(0);

  // The Review step says so too, and offers to nest again rather than more sheets.
  await page.getByRole('button', { name: 'Next →', exact: true }).click();
  await expect(page.getByText(`Nesting was stopped while placing parts — the other ${3000 - kept} aren't placed yet.`)).toBeVisible();
  await expect(page.getByText(/Auto-Add Sheets/)).toHaveCount(0);

  expect(consoleErrors, consoleErrors.join('; ')).toEqual([]);
});

// Above 3,000 parts the fast engine runs, and its pass reports the same way.
test('a job past the precise engine\'s limit shows parts within seconds, and Stop keeps them', async ({ page }) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  page.on('pageerror', (err) => consoleErrors.push(String(err)));

  await page.goto('/');
  await page.locator('input[type="file"][accept=".dxf"]').setInputFiles(SHEET_METAL);
  await expect(page.getByText('15 files · 15 parts').first()).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  const quantities = page.locator('input[type="number"][min="0"]');
  for (let i = 0; i < (await quantities.count()); i++) await quantities.nth(i).fill('400');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.locator('div:has(> label:text-is("Available sheet count")) input').fill('400');
  await page.getByRole('button', { name: 'Next' }).click();

  await page.locator('button.w-full', { hasText: 'Nest' }).click();
  // The engine reports every 1.5 s and the page draws at most every 2.5 s; the rest is slack for a loaded test machine.
  await expect(page.getByText(/^Placing parts… \d+ of 6000 placed so far, kept if you stop\.$/)).toBeVisible({ timeout: 15_000 });

  await page.getByRole('button', { name: 'Cancel Nesting' }).first().click();
  await expect(page.getByText('Stopped while placing parts', { exact: true })).toBeVisible();
  const kept = Number((await page.locator('text=/^\\d+ \\/ 6000 placed$/').first().textContent())!.split(' ')[0]);
  expect(kept).toBeGreaterThan(0);
  expect(kept).toBeLessThan(6000);
  await expect(page.getByText(`${6000 - kept} of 6000 parts not placed yet`)).toBeVisible();
  await expect(page.getByText(/Auto-Add Sheets/)).toHaveCount(0);

  expect(consoleErrors, consoleErrors.join('; ')).toEqual([]);
});
