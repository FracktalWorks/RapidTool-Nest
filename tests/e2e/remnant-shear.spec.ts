import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

// The shop setting "Remnants cut on a shear" reaches the cut ticket and the
// SVG export, and is kept across sessions; the cut ticket lists each sheet's
// remnant pieces and draws the cuts that free them.

async function nestToReview(page: Page) {
  await loadIndustrialFixture(page);
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Next' }).click();
  await page.locator('button.w-full', { hasText: 'Nest' }).click();
  await expect(page.getByText('All Parts Placed', { exact: true })).toBeVisible({ timeout: 60000 });
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Salvaged Offcut Remnants')).toBeVisible();
}

test.describe('Remnants — shear setting, cut ticket and SVG export', () => {
  // A precise nest plus the export steps: WebKit on a busy machine needs more than 30 s.
  test.setTimeout(120_000);

  test('the shear setting is kept across sessions and reaches the cut ticket', async ({ page }) => {
    await nestToReview(page);
    const shear = page.getByLabel('Remnants cut on a shear (straight through-cuts only)');
    await expect(shear).not.toBeChecked();
    await shear.check();
    await expect(page.getByText('freed with straight through-cuts for a shear')).toBeVisible();

    const stored = await page.evaluate(() => localStorage.getItem('rapidtool-nest-remnants'));
    expect(JSON.parse(stored ?? '{}').state?.remnantsOnShear).toBe(true);

    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: 'Print Shop Cut Ticket / Traveller' }).click();
    const remnants = page.getByTestId('ticket-remnants');
    await expect(remnants).toBeVisible();
    await expect(remnants).toContainText('Cut on a shear: straight through-cuts');
    await expect(remnants.getByText(/^R-1: \d+ × \d+ mm$/)).toBeVisible();
    expect(await page.getByTestId('ticket-remnant-cut').count()).toBeGreaterThan(0);

    // A new page load (nestToReview opens the app afresh) reads the setting back: the box is still ticked on the next job.
    await nestToReview(page);
    await expect(page.getByLabel('Remnants cut on a shear (straight through-cuts only)')).toBeChecked();
  });

  test('the cut ticket says the machine cuts the remnant free by default', async ({ page }) => {
    await nestToReview(page);
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: 'Print Shop Cut Ticket / Traveller' }).click();
    await expect(page.getByTestId('ticket-remnants')).toContainText('Cut free on the machine');
  });

  test('the SVG export carries the remnant cuts on their own layer', async ({ page }) => {
    await nestToReview(page);
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: /SVG \(Laser \/ Vector\)/ }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Sheet (SVG)' }).click()]);
    const svg = readFileSync((await download.path())!, 'utf-8');
    expect(svg).toContain('<g id="remnant-cuts">');
    expect((svg.match(/class="remnant-cut"/g) ?? []).length).toBeGreaterThan(0);
  });
});
