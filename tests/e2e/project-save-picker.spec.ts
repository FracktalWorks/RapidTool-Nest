import { test, expect, type Page } from '@playwright/test';
import { loadIndustrialFixture } from './fixturePaths';

// With the File System Access API (Chrome, Edge) the project file is written
// through a handle from the save picker. A stand-in picker returns a handle
// that records every write, in every browser, so what reaches the file can be
// checked. Its methods sit on the prototype: the app stores the handle in
// IndexedDB, which can't store functions.
async function withRecordingSavePicker(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __writes: string[]; __pickerNames: string[]; showSaveFilePicker: unknown };
    w.__writes = [];
    w.__pickerNames = [];
    class RecordingHandle {
      kind = 'file';
      constructor(public name: string) {}
      async createWritable() {
        return { write: async (data: unknown) => { w.__writes.push(String(data)); }, close: async () => {} };
      }
      async queryPermission() { return 'granted'; }
      async requestPermission() { return 'granted'; }
      async getFile() { return new File([w.__writes.at(-1) ?? ''], this.name); }
    }
    w.showSaveFilePicker = async (options?: { suggestedName?: string }) => {
      const name = options?.suggestedName ?? 'project.rtnest';
      w.__pickerNames.push(name);
      return new RecordingHandle(name);
    };
  });
}

const writes = (page: Page) => page.evaluate(() => (window as unknown as { __writes: string[] }).__writes.map((text) => JSON.parse(text)));

test.describe('Project file with the save picker', () => {
  test('Save with no file attached asks where to save, offers the project name and keeps the project', async ({ page }) => {
    await withRecordingSavePicker(page);
    await loadIndustrialFixture(page);
    await page.getByRole('button', { name: /^Project name:/ }).dblclick();
    await page.getByLabel('Project name', { exact: true }).fill('Bracket job 12');
    await page.getByLabel('Project name', { exact: true }).press('Enter');

    await page.getByRole('button', { name: 'Save project' }).click();
    await expect(page.getByText('Bracket-job-12.rtnest')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __pickerNames: string[] }).__pickerNames)).toEqual(['Bracket-job-12.rtnest']);
    const saved = (await writes(page)).at(-1);
    expect(saved.projectName).toBe('Bracket job 12');
    expect(saved.parts).toHaveLength(5);
    await expect(page.getByText(/· 5 parts/).first()).toBeVisible();

    // A rename after that is written to the file too.
    await page.getByRole('button', { name: /^Project name:/ }).dblclick();
    await page.getByLabel('Project name', { exact: true }).fill('Renamed job');
    await page.getByLabel('Project name', { exact: true }).press('Enter');
    await expect.poll(async () => (await writes(page)).at(-1).projectName).toBe('Renamed job');
  });

  for (const action of ['Reset session', 'New project'] as const) {
    test(`${action} leaves the saved project file as it was`, async ({ page }) => {
      await withRecordingSavePicker(page);
      page.on('dialog', (dialog) => dialog.accept());
      await loadIndustrialFixture(page);
      await page.getByRole('button', { name: 'Save project' }).click();
      await expect(page.getByText('nest-project.rtnest')).toBeVisible();
      const before = (await writes(page)).length;

      await page.getByRole('button', { name: action }).click();
      await expect(page.getByText(/· 0 parts/).first()).toBeVisible();
      await page.waitForTimeout(1000);
      const after = await writes(page);
      // New project opens the picker for its new file, which is written once, empty; nothing else is.
      const extra = action === 'New project' ? 1 : 0;
      expect(after).toHaveLength(before + extra);
      expect(after.slice(0, before).every((file) => file.parts.length === 5)).toBe(true);
    });
  }
});
