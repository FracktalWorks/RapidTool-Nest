import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));

export function fixturePath(fileName: string): string {
  return FIXTURES_DIR + fileName;
}

export const BAUHAUS_FIXTURE = fixturePath(
  'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf',
);

/** A plate (25 holes, 4 bend lines) and four Z-frame brackets: five files, one part each. */
export const INDUSTRIAL_FIXTURES = [
  'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf',
  'Z_Frame 1_T_1.2mm.dxf',
  'Z_Frame_2_T_1.2mm.dxf',
  'Z_Frame_3_T_1.2mm.dxf',
  'Z_Frame_4_T_1.2mm.dxf',
].map(fixturePath);

/** Uploads {@link INDUSTRIAL_FIXTURES} through the Import step's file input. */
export async function uploadIndustrialFixtures(page: Page): Promise<void> {
  await page.locator('input[type="file"][accept=".dxf"]').setInputFiles(INDUSTRIAL_FIXTURES);
  await expect(page.getByText('5 files · 5 parts').first()).toBeVisible();
  // Real shop files: each reads as one closed part, with no open contours.
  await expect(page.locator('text=Open contour')).toHaveCount(0);
}

/** Opens the app and uploads {@link INDUSTRIAL_FIXTURES}: the usual starting point for specs past the Import step. */
export async function loadIndustrialFixture(page: Page): Promise<void> {
  await page.goto('/');
  await uploadIndustrialFixtures(page);
}
