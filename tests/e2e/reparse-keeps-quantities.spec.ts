import { test, expect, type Page } from '@playwright/test';

// Changing a layer rule or a file's units re-reads every file. It used to give every
// part of a file the last part's quantity and rotation, silently changing what a shop cuts.
// The file states no units ($INSUNITS), so it is read as mm and offers a units choice.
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
  return page.getByTestId('part-card').filter({ hasText: `${size.toFixed(1)} × ${size.toFixed(1)} mm` });
}

function quantity(page: Page, size: number) {
  return partCard(page, size).getByRole('spinbutton');
}

function rotation(page: Page, size: number) {
  return partCard(page, size).getByRole('combobox', { name: 'Rotation' });
}

async function setLayerRole(page: Page, layer: string, role: string) {
  await page.getByLabel(`Role of layer ${layer}`, { exact: true }).selectOption(role);
}

async function uploadBrackets(page: Page) {
  await page.goto('/');
  await page.locator('input[type="file"][accept=".dxf"]').setInputFiles({ name: 'brackets.dxf', mimeType: 'application/dxf', buffer: Buffer.from(BRACKETS_DXF) });
  await expect(page.getByText('1 file · 4 parts').first()).toBeVisible();
}

test.describe('Import step — re-reading the files keeps each part’s own settings', () => {
  // Several step changes, each redrawing every part card: WebKit on a busy machine takes close to the 30 s default.
  test.describe.configure({ timeout: 60_000 });

  test('a layer rule that removes a part, then brings it back, leaves every other part’s quantity and rotation as set', async ({ page }) => {
    await uploadBrackets(page);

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

  test('choosing the file’s units scales every part 25.4× and leaves each its own quantity and rotation', async ({ page }) => {
    await uploadBrackets(page);

    await page.getByRole('button', { name: 'Next' }).click();
    await quantity(page, 10).fill('3');
    await quantity(page, 30).fill('50');
    await quantity(page, 40).fill('7');
    await rotation(page, 20).selectOption('fixed');
    await rotation(page, 40).selectOption('free');
    await expect(page.getByText('61 instances total')).toBeVisible();

    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByLabel('Units of brackets.dxf').selectOption('in');
    await expect(page.getByText('1 file · 4 parts').first()).toBeVisible();

    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByTestId('part-card')).toHaveCount(4);
    for (const [mm, qty, rot] of [[10, '3', 'right'], [20, '1', 'fixed'], [30, '50', 'right'], [40, '7', 'free']] as const) {
      await expect(quantity(page, mm * 25.4)).toHaveValue(qty);
      await expect(rotation(page, mm * 25.4)).toHaveValue(rot);
    }
    await expect(page.getByText('61 instances total')).toBeVisible();
  });
});
