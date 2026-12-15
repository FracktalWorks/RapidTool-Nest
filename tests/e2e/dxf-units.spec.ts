import { test, expect } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

// A DXF that doesn't state its units (every R12 file) is read as millimetres.
// The Import step's file list lets the user say what it was drawn in.
const UNITLESS_DXF = [
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
  '10', '0', '20', '0', '10', '4', '20', '0', '10', '4', '20', '2', '10', '0', '20', '2',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

test.describe('Import step — units for a file that doesn’t state them', () => {
  test('choosing inches rescales the file, and the rescaled parts survive Save/Open', async ({ page }, testInfo) => {
    // Save/Open through the download/file-input path, which every engine has.
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      delete w.showSaveFilePicker;
      delete w.showOpenFilePicker;
      delete (Window.prototype as unknown as Record<string, unknown>).showSaveFilePicker;
      delete (Window.prototype as unknown as Record<string, unknown>).showOpenFilePicker;
    });
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto('/');
    await page.locator('input[type="file"][accept=".dxf"]').setInputFiles({ name: 'old-part.dxf', mimeType: 'application/dxf', buffer: Buffer.from(UNITLESS_DXF) });

    const units = page.getByLabel('Units of old-part.dxf');
    await expect(units).toHaveValue('mm');
    await expect(page.getByText('4.0 × 2.0 mm').first()).toBeVisible();

    await units.selectOption('in');
    await expect(page.getByText('101.6 × 50.8 mm').first()).toBeVisible();
    await expect(units).toHaveValue('in');

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download project' }).click()]);
    const saved = testInfo.outputPath('inch-part.rtnest');
    await download.saveAs(saved);
    await page.getByRole('button', { name: 'Reset session' }).click();
    await expect(page.getByText(/· 0 parts/).first()).toBeVisible();

    await page.getByLabel('Project file to open').setInputFiles(saved);
    await expect(page.getByText('101.6 × 50.8 mm').first()).toBeVisible();
  });

  test('undoing a units choice undoes the choice too, so re-reading the files keeps it undone', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[type="file"][accept=".dxf"]').setInputFiles({ name: 'old-part.dxf', mimeType: 'application/dxf', buffer: Buffer.from(UNITLESS_DXF) });
    await expect(page.getByText('4.0 × 2.0 mm').first()).toBeVisible();
    // History records an edit 500 ms after it settles.
    await page.waitForTimeout(1000);

    const units = page.getByLabel('Units of old-part.dxf');
    await units.selectOption('in');
    await expect(page.getByText('101.6 × 50.8 mm').first()).toBeVisible();
    await page.waitForTimeout(1000);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('4.0 × 2.0 mm').first()).toBeVisible();
    await expect(units).toHaveValue('mm');

    // Re-reading every file (what Apply Layer Rules does) must not bring the undone inches back.
    await page.getByRole('button', { name: 'Apply Layer Rules' }).click();
    await expect(page.getByText('4.0 × 2.0 mm').first()).toBeVisible();
    await expect(page.getByText('101.6 × 50.8 mm')).toHaveCount(0);
  });

  test('files that state their units get no units choice', async ({ page }) => {
    await loadIndustrialFixture(page);
    await expect(page.getByLabel(/^Units of /)).toHaveCount(0);
  });
});
