import { test, expect, type Page } from '@playwright/test';

// Changing a layer rule re-reads every file. It used to give every part of a
// file the last part's quantity and rotation, silently changing what a shop cuts.
type Pt = [number, number];

function lwpolyline(layer: string, pts: Pt[]): string[] {
  return ['0', 'LWPOLYLINE', '8', layer, '90', String(pts.length), '70', '1', ...pts.flatMap(([x, y]) => ['10', String(x), '20', String(y)])];
}

function square(x: number, size: number): Pt[] {
  return [[x, 0], [x + size, 0], [x + size, size], [x, size]];
}

const BRACKETS_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  ...lwpolyline('PARTS', square(0, 10)),
  ...lwpolyline('EXTRA', square(100, 40)),
  ...lwpolyline('PARTS', square(200, 20)),
  ...lwpolyline('PARTS', square(300, 30)),
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

function partCard(page: Page, size: number) {
  return page.locator('[class*="grid-cols-[repeat"] > *').filter({ hasText: `${size}.0 × ${size}.0 mm` });
}

function quantity(page: Page, size: number) {
  return partCard(page, size).locator('input[type="number"]');
}

function rotation(page: Page, size: number) {
  return partCard(page, size).getByRole('combobox', { name: 'Rotation' });
}

async function setLayerRole(page: Page, layer: string, role: string) {
  const row = page
    .locator('div')
    .filter({ has: page.getByTitle(layer, { exact: true }) })
    .filter({ has: page.locator('select') })
    .last();
  await row.locator('select').selectOption(role);
}

test.describe('Import step — re-reading the files keeps each part’s own settings', () => {
  test('a layer rule that removes a part, then brings it back, leaves every other part’s quantity and rotation as set', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[type="file"][accept=".dxf"]').setInputFiles({ name: 'brackets.dxf', mimeType: 'application/dxf', buffer: Buffer.from(BRACKETS_DXF) });
    await expect(page.getByText('1 file · 4 parts').first()).toBeVisible();

    await page.getByRole('button', { name: 'Next' }).click();
    await quantity(page, 30).fill('50');
    await quantity(page, 40).fill('7');
    await rotation(page, 20).selectOption('fixed');
    await expect(page.getByText('59 instances total')).toBeVisible();

    await page.getByRole('button', { name: 'Back' }).click();
    await setLayerRole(page, 'EXTRA', 'ignore');
    await expect(page.getByText('1 file · 3 parts').first()).toBeVisible();

    await page.getByRole('button', { name: 'Next' }).click();
    await expect(quantity(page, 10)).toHaveValue('1');
    await expect(quantity(page, 20)).toHaveValue('1');
    await expect(quantity(page, 30)).toHaveValue('50');
    await expect(rotation(page, 20)).toHaveValue('fixed');
    await expect(rotation(page, 10)).toHaveValue('right');
    await expect(page.getByText('52 instances total')).toBeVisible();

    // The part the rule brings back is new to this re-read: it starts at the default.
    await page.getByRole('button', { name: 'Back' }).click();
    await setLayerRole(page, 'EXTRA', 'auto');
    await expect(page.getByText('1 file · 4 parts').first()).toBeVisible();

    await page.getByRole('button', { name: 'Next' }).click();
    await expect(quantity(page, 40)).toHaveValue('1');
    await expect(quantity(page, 30)).toHaveValue('50');
    await expect(rotation(page, 20)).toHaveValue('fixed');
    await expect(page.getByText('53 instances total')).toBeVisible();
  });
});
