import { writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { BAUHAUS_FIXTURE, loadIndustrialFixture } from './fixturePaths';

// Firefox and Safari have no File System Access API, so the header offers
// "Download project" to save and "Open project" (an ordinary file input) to
// open. Chromium has the API; these tests remove it so the fallback runs in
// every browser the suite covers.
async function withoutFileSystemAccess(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showSaveFilePicker;
    delete w.showOpenFilePicker;
    delete (Window.prototype as unknown as Record<string, unknown>).showSaveFilePicker;
    delete (Window.prototype as unknown as Record<string, unknown>).showOpenFilePicker;
  });
}

test.describe('Project files without the File System Access API', () => {
  test('a downloaded project opens again', async ({ page }, testInfo) => {
    await withoutFileSystemAccess(page);
    page.on('dialog', (dialog) => dialog.accept());
    await loadIndustrialFixture(page);

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download project' }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.rtnest$/);
    const saved = testInfo.outputPath('saved.rtnest');
    await download.saveAs(saved);

    await page.getByRole('button', { name: 'Reset session' }).click();
    await expect(page.getByText(/· 0 parts/).first()).toBeVisible();

    await page.getByLabel('Project file to open').setInputFiles(saved);
    await expect(page.getByText(/· 5 parts/).first()).toBeVisible();
    await expect(page.getByText('saved.rtnest')).toBeVisible();
  });

  test('a damaged project file says it couldn’t be opened', async ({ page }, testInfo) => {
    await withoutFileSystemAccess(page);
    await loadIndustrialFixture(page);
    const broken = testInfo.outputPath('broken.rtnest');
    writeFileSync(broken, '{ this is not json');

    await page.getByLabel('Project file to open').setInputFiles(broken);
    await expect(page.getByText(/Couldn't open broken\.rtnest/)).toBeVisible();
    // The project on screen is untouched.
    await expect(page.getByText(/· 5 parts/).first()).toBeVisible();
  });

  test('a hostile project file is refused with the reason, before anything is restored', async ({ page }, testInfo) => {
    await withoutFileSystemAccess(page);
    await loadIndustrialFixture(page);
    const hostile = testInfo.outputPath('hostile.rtnest');
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
    const part = { id: '__proto__', sourceFileName: '<img src=x onerror=alert(1)>.dxf', outline: square, bbox: { width: 10, height: 10 }, quantity: 1, rotationAllowed: [0] };
    writeFileSync(hostile, JSON.stringify({ version: 1, parts: [part], sheet: { width: 100, height: 100, spacing: 0, borderGap: 0, sheetCount: 1 } }));

    await page.getByLabel('Project file to open').setInputFiles(hostile);
    await expect(page.getByText(/Couldn't open hostile\.rtnest: Part 1 has no usable id/)).toBeVisible();
    await expect(page.getByText(/· 5 parts/).first()).toBeVisible();
  });

  test('a project file of the wrong shape is refused, and later edits still record', async ({ page }, testInfo) => {
    await withoutFileSystemAccess(page);
    await page.goto('/');
    const wrongShape = testInfo.outputPath('wrong-shape.rtnest');
    writeFileSync(wrongShape, '{}');
    await page.getByLabel('Project file to open').setInputFiles(wrongShape);
    await expect(page.getByText(/Couldn't open wrong-shape\.rtnest/)).toBeVisible();

    // A load that failed partway once left undo history switched off for the
    // rest of the session. Two edits, each given time to reach history
    // (recording waits 500 ms), then one Undo must step back one edit, not to
    // the empty start.
    await page.getByRole('button', { name: /Industrial Sheet Metal/ }).click();
    await expect(page.getByText(/· 5 parts/).first()).toBeVisible();
    await page.waitForTimeout(1000);
    await page.locator('input[type="file"][accept=".dxf"]').setInputFiles(BAUHAUS_FIXTURE);
    await expect(page.getByText(/· 6 parts/).first()).toBeVisible();
    await page.waitForTimeout(1000);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText(/· 5 parts/).first()).toBeVisible();
  });
});
