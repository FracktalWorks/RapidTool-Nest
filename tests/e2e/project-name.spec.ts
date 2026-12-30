import { readFileSync, writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

// The project name: renamed in the header, saved in the project file, read
// back when it is opened, and the start of every exported file's name.

async function withoutFileSystemAccess(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showSaveFilePicker;
    delete w.showOpenFilePicker;
    delete (Window.prototype as unknown as Record<string, unknown>).showSaveFilePicker;
    delete (Window.prototype as unknown as Record<string, unknown>).showOpenFilePicker;
  });
}

const nameButton = (page: Page) => page.getByRole('button', { name: /^Project name:/ });

async function rename(page: Page, name: string) {
  await nameButton(page).dblclick();
  const field = page.getByLabel('Project name', { exact: true });
  await field.fill(name);
  await field.press('Enter');
}

test.describe('Project name', () => {
  test('double-click renames it, Escape keeps the old name, Enter starts a rename from the keyboard', async ({ page }) => {
    await page.goto('/');
    await expect(nameButton(page)).toHaveText('Untitled');

    await rename(page, '  Bracket job 12  ');
    await expect(nameButton(page)).toHaveText('Bracket job 12');

    await nameButton(page).dblclick();
    await page.getByLabel('Project name', { exact: true }).fill('Something else');
    await page.getByLabel('Project name', { exact: true }).press('Escape');
    await expect(nameButton(page)).toHaveText('Bracket job 12');

    await nameButton(page).focus();
    await page.keyboard.press('Enter');
    await page.getByLabel('Project name', { exact: true }).fill('Keyboard name');
    await page.getByLabel('Project name', { exact: true }).blur();
    await expect(nameButton(page)).toHaveText('Keyboard name');

    // F2 too; Enter hands focus back to the name, and an emptied name keeps the old one.
    await nameButton(page).focus();
    await page.keyboard.press('F2');
    await page.getByLabel('Project name', { exact: true }).fill('   ');
    await page.getByLabel('Project name', { exact: true }).press('Enter');
    await expect(nameButton(page)).toHaveText('Keyboard name');
    await expect(nameButton(page)).toBeFocused();
  });

  test('is saved in the project file, read back when it is opened, and cleared by Reset', async ({ page }, testInfo) => {
    await withoutFileSystemAccess(page);
    page.on('dialog', (dialog) => dialog.accept());
    await loadIndustrialFixture(page);
    await rename(page, 'Bracket job 12');

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download project' }).click()]);
    expect(download.suggestedFilename()).toBe('Bracket-job-12.rtnest');
    const saved = testInfo.outputPath('saved.rtnest');
    await download.saveAs(saved);
    expect(JSON.parse(readFileSync(saved, 'utf-8')).projectName).toBe('Bracket job 12');

    await page.getByRole('button', { name: 'Reset session' }).click();
    await expect(nameButton(page)).toHaveText('Untitled');

    await page.getByLabel('Project file to open').setInputFiles(saved);
    await expect(page.getByText(/· 5 parts/).first()).toBeVisible();
    await expect(nameButton(page)).toHaveText('Bracket job 12');
  });

  test('a project saved before names could be edited opens as Untitled, not "Nest Project"', async ({ page }, testInfo) => {
    await withoutFileSystemAccess(page);
    page.on('dialog', (dialog) => dialog.accept());
    await loadIndustrialFixture(page);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download project' }).click()]);
    const old = testInfo.outputPath('old.rtnest');
    await download.saveAs(old);
    const file = JSON.parse(readFileSync(old, 'utf-8'));
    writeFileSync(old, JSON.stringify({ ...file, projectName: 'Nest Project' }));

    await rename(page, 'Current name');
    await page.getByLabel('Project file to open').setInputFiles(old);
    await expect(page.getByText(/· 5 parts/).first()).toBeVisible();
    await expect(nameButton(page)).toHaveText('Untitled');
  });

  test('exported files start with the project name', async ({ page }) => {
    test.setTimeout(120_000);
    await loadIndustrialFixture(page);
    await rename(page, 'Bracket job 12');
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Next' }).click();
    await page.locator('button.w-full', { hasText: 'Nest' }).click();
    await expect(page.getByText('All Parts Placed', { exact: true })).toBeVisible({ timeout: 60000 });
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: 'Next' }).click();
    const [dxf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download Sheet (DXF)' }).click()]);
    expect(dxf.suggestedFilename()).toBe('Bracket-job-12-sheet.dxf');

    await page.getByRole('button', { name: 'Print Shop Cut Ticket / Traveller' }).click();
    await expect(page.getByTestId('ticket-project-name')).toHaveText('Bracket job 12');
  });
});
