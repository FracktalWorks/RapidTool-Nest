import { test, expect, type Page } from '@playwright/test';

// Undo and Redo put back the layer rules the parts were read with, and the
// files they were read from, so the Layer Mapping card always matches the
// parts and a later re-read (Apply Layer Rules) uses those rules.

// History records an edit 500 ms after it settles.
const settle = (page: Page) => page.waitForTimeout(1000);

test.describe('Import step — Undo and Redo keep the layer rules with the parts', () => {
  // Several loads and re-reads, each redrawing every part card: WebKit on a busy machine needs more than 30 s.
  test.setTimeout(90_000);

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Quick-Load Sample DXF Fixtures')).toBeVisible();
  });

  /** The part cards on the Quantities step, once they show `holes` ('some') or no hole count ('none'). */
  const parts = async (page: Page, holes: 'some' | 'none') => {
    await page.getByRole('button', { name: 'Next' }).click();
    const cards = page.getByTestId('part-card');
    await expect(cards).toHaveCount(5);
    const withHoles = cards.filter({ hasText: /\d+ holes?/ });
    if (holes === 'some') await expect(withHoles).toHaveCount(5);
    else await expect(withHoles).toHaveCount(0);
    const texts = await cards.allTextContents();
    await page.getByRole('button', { name: 'Back' }).click();
    return texts;
  };

  const expectParts = async (page: Page, texts: string[]) => {
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByTestId('part-card')).toHaveText(texts);
    await page.getByRole('button', { name: 'Back' }).click();
  };

  const loadSamples = async (page: Page) => {
    await page.getByRole('button', { name: /Industrial Sheet Metal/ }).click();
    await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
  };

  test('a layer rule change, undone and redone, brings its rule back with its parts', async ({ page }) => {
    const role = page.getByLabel('Role of layer INTERIOR_PROFILES', { exact: true });
    await loadSamples(page);
    const auto = await parts(page, 'some');
    expect(auto.filter((t) => t.includes('25 holes'))).toHaveLength(1);
    await settle(page);

    await role.selectOption('ignore');
    await expect(role).toHaveValue('ignore');
    const ignored = await parts(page, 'none');
    await settle(page);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(role).toHaveValue('auto');
    await expectParts(page, auto);

    await page.getByRole('button', { name: 'Redo' }).click();
    await expect(role).toHaveValue('ignore');
    await expectParts(page, ignored);

    // A re-read reads with the rule the card shows, and undoing it keeps card and parts together.
    await page.getByRole('button', { name: 'Apply Layer Rules' }).click();
    await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
    await expectParts(page, ignored);
    await settle(page);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(role).toHaveValue('ignore');
    await expectParts(page, ignored);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(role).toHaveValue('auto');
    await expectParts(page, auto);
  });

  test('an Undo pressed right after a re-read lands undoes that re-read', async ({ page }) => {
    const role = page.getByLabel('Role of layer INTERIOR_PROFILES', { exact: true });
    await loadSamples(page);
    const auto = await parts(page, 'some');
    await settle(page);

    await role.selectOption('ignore');
    await expect(page.getByRole('status').filter({ hasText: 'Reading' })).toHaveCount(0);
    // Inside the 500 ms before history records the re-read.
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(role).toHaveValue('auto');
    await expectParts(page, auto);
    await page.getByRole('button', { name: 'Redo' }).click();
    await expect(role).toHaveValue('ignore');
    await parts(page, 'none');
  });

  test('undoing a Quick-Load puts back the rules the earlier parts were read with', async ({ page }) => {
    const role = page.getByLabel('Role of layer INTERIOR_PROFILES', { exact: true });
    await loadSamples(page);
    await settle(page);
    await role.selectOption('ignore');
    const ignored = await parts(page, 'none');
    await settle(page);

    await loadSamples(page);
    await expect(role).toHaveValue('auto');
    await settle(page);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(role).toHaveValue('ignore');
    await expectParts(page, ignored);

    await page.getByRole('button', { name: 'Apply Layer Rules' }).click();
    await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
    await expectParts(page, ignored);
  });

  test('undoing Clear all puts back the files, so they can be re-read', async ({ page }) => {
    const role = page.getByLabel('Role of layer INTERIOR_PROFILES', { exact: true });
    await loadSamples(page);
    await settle(page);
    await role.selectOption('ignore');
    const ignored = await parts(page, 'none');
    await settle(page);

    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(page.getByText(/· 0 parts/).first()).toBeVisible();
    await expect(role).toHaveCount(0);
    await settle(page);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
    await expect(role).toHaveValue('ignore');

    await page.getByRole('button', { name: 'Apply Layer Rules' }).click();
    await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
    await expectParts(page, ignored);
  });
});
