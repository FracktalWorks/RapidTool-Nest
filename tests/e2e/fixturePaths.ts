import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));

export function fixturePath(fileName: string): string {
  return FIXTURES_DIR + fileName;
}

export const BAUHAUS_FIXTURE = fixturePath(
  'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf',
);

/**
 * Navigates to the app and loads the Industrial Sheet Metal Quick-Load
 * sample (5 parts: Top Plate + 4 Z-Frame brackets) — the standard starting
 * point for most Import-step-and-beyond specs. Previously repeated
 * near-verbatim across four spec files; `quick-load-fixtures.spec.ts`'s own
 * "what does the Quick-Load panel offer before anything is clicked" tests
 * deliberately don't use this (they need the pre-load state), so it isn't
 * a blanket `test.beforeEach` — called explicitly where a loaded state is
 * actually the setup, not the thing under test.
 */
export async function loadIndustrialFixture(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: /Industrial Sheet Metal/ }).click();
  await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
}
