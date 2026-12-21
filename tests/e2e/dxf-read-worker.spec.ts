import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { parseDXF } from '../../packages/nest-core/src/dxf/parser';
import { fixturePath, loadIndustrialFixture } from './fixturePaths';

// DXF files are read in a worker (src/features/import/worker/), so a file
// that takes minutes to read leaves the page working, can be cancelled, and
// is stopped at a time limit (docs/SECURITY.md finding 5).

// One at a time: each test keeps a worker busy on a slow parse, which would
// slow the specs running alongside it.
test.describe.configure({ mode: 'serial' });

const pair = (code: number, value: string | number) => `${code}\n${value}\n`;
const entities = (body: string) => pair(0, 'SECTION') + pair(2, 'ENTITIES') + body + pair(0, 'ENDSEC') + pair(0, 'EOF');

/** Every outline inside every other: grouping them into parts grows with the square of their number. About 0.2 MB. */
function concentricCircles(count: number): string {
  let body = '';
  for (let i = 1; i <= count; i++) body += pair(0, 'CIRCLE') + pair(8, '0') + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(40, i);
  return entities(body);
}

/** Separate triangles in one polyface mesh: drawing its outline grows with the square of its faces. About 1.7 MB, read in over 10 s. */
function polyfaceMesh(faces: number): string {
  let body = pair(0, 'POLYLINE') + pair(8, '0') + pair(66, 1) + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(70, 64) + pair(71, faces * 3) + pair(72, faces);
  for (let i = 0; i < faces; i++) {
    const x = (i % 200) * 3;
    const y = Math.floor(i / 200) * 3;
    for (const [px, py] of [[x, y], [x + 1, y], [x, y + 1]]) body += pair(0, 'VERTEX') + pair(8, '0') + pair(10, px) + pair(20, py) + pair(30, 0) + pair(70, 192);
  }
  for (let i = 0; i < faces; i++) body += pair(0, 'VERTEX') + pair(8, '0') + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(70, 128) + pair(71, i * 3 + 1) + pair(72, i * 3 + 2) + pair(73, i * 3 + 3);
  return entities(body + pair(0, 'SEQEND'));
}

const HOSTILE = [
  { name: 'concentric.dxf', contents: () => concentricCircles(3000) },
  { name: 'polyface-mesh.dxf', contents: () => polyfaceMesh(10000) },
];

const dxfInput = (page: Page) => page.locator('input[type="file"][accept=".dxf"]');
/** The file's row in the Import step's file list. */
const fileRow = (page: Page, fileName: string) => page.locator(`span.font-mono[title="${fileName}"]`).locator('..');

/** The page answers within moments: it isn't stuck in the file being read. */
async function expectResponsive(page: Page) {
  const started = Date.now();
  // A plain round trip: timers and frames run on page.clock in some tests.
  await page.evaluate(() => document.title);
  expect(Date.now() - started).toBeLessThan(3000);
}

for (const hostile of HOSTILE) {
  test(`${hostile.name}: Cancel stops reading it and leaves the parts already imported as they were`, async ({ page }) => {
    await loadIndustrialFixture(page);
    const undo = page.getByRole('button', { name: 'Undo' });
    await expect(undo).toBeEnabled();
    await dxfInput(page).setInputFiles({ name: hostile.name, mimeType: 'application/dxf', buffer: Buffer.from(hostile.contents()) });

    const status = page.getByRole('status').filter({ hasText: `Reading ${hostile.name}…` });
    await expect(status).toBeVisible();
    await expect(page.getByText('Reading…', { exact: true })).toBeVisible();
    // The batch commits on top of whatever the session holds when it ends, so undo waits for it.
    await expect(undo).toBeDisabled();
    await expectResponsive(page);
    // A click elsewhere on the page is handled while the file is read.
    await fileRow(page, 'Z_Frame_4_T_1.2mm.dxf').getByLabel('Remove Z_Frame_4_T_1.2mm.dxf').click();
    await expect(page.getByText('4 files · 4 parts').first()).toBeVisible();
    await expect(status).toBeVisible();

    await status.getByRole('button', { name: 'Cancel' }).click();
    await expect(status).toBeHidden({ timeout: 2000 });
    await expect(page.getByText('Click or drop DXF file(s)')).toBeVisible();
    await expect(page.getByText('4 files · 4 parts').first()).toBeVisible();
    await expect(fileRow(page, hostile.name)).toHaveCount(0);
    await expect(page.locator('li.text-destructive')).toHaveCount(0);
    await expect(undo).toBeEnabled();
  });

  test(`${hostile.name}: still reading at the time limit, it is stopped with a message naming it, and the rest of the batch imports`, async ({ page }) => {
    // The page's own clock, so the 60 s limit can be passed without waiting;
    // the worker reading the file runs on real time.
    await page.clock.install();
    await page.goto('/');
    await dxfInput(page).setInputFiles([
      { name: hostile.name, mimeType: 'application/dxf', buffer: Buffer.from(hostile.contents()) },
      { name: 'Z_Frame_2_T_1.2mm.dxf', mimeType: 'application/dxf', buffer: readFileSync(fixturePath('Z_Frame_2_T_1.2mm.dxf')) },
    ]);
    const status = page.getByRole('status').filter({ hasText: `Reading ${hostile.name}… (1 of 2)` });
    await expect(status).toBeVisible();
    await expectResponsive(page);

    await page.clock.fastForward(61_000);
    await expect(page.getByText(`${hostile.name}: reading stopped after 60 s, so it was not imported. The drawing is too complex to read in time.`)).toBeVisible();
    await expect(page.getByRole('status')).toBeHidden();
    await expect(page.getByText('1 file · 1 part').first()).toBeVisible();
    await expect(fileRow(page, 'Z_Frame_2_T_1.2mm.dxf')).toBeVisible();
    await expect(fileRow(page, hostile.name)).toHaveCount(0);
  });
}

/**
 * A plate drawn round 3,000 concentric circles on Defpoints, which is read as
 * Ignore: quick to read until that layer is given a cut role.
 */
function plateWithSlowLayer(): string {
  let body = pair(0, 'LWPOLYLINE') + pair(8, '0') + pair(90, 4) + pair(70, 1);
  for (const [x, y] of [[-5000, -5000], [5000, -5000], [5000, 5000], [-5000, 5000]]) body += pair(10, x) + pair(20, y);
  for (let i = 1; i <= 3000; i++) body += pair(0, 'CIRCLE') + pair(8, 'Defpoints') + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(40, i);
  return entities(body);
}

for (const stop of ['Cancel', 'time limit'] as const) {
  test(`a layer rule whose re-read is stopped (${stop}) leaves the parts and the rule as they were`, async ({ page }) => {
    if (stop === 'time limit') await page.clock.install();
    await page.goto('/');
    await dxfInput(page).setInputFiles({ name: 'plate.dxf', mimeType: 'application/dxf', buffer: Buffer.from(plateWithSlowLayer()) });
    await expect(fileRow(page, 'plate.dxf')).toContainText('10000.0 × 10000.0 mm · Qty 1');
    const role = page.getByLabel('Role of layer Defpoints');
    await expect(role).toHaveValue('auto');

    await role.selectOption('interior');
    const status = page.getByRole('status').filter({ hasText: 'Reading plate.dxf…' });
    await expect(status).toBeVisible();
    await expectResponsive(page);
    if (stop === 'Cancel') {
      await status.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.locator('li.text-destructive')).toHaveCount(0);
    } else {
      await page.clock.fastForward(61_000);
      await expect(page.getByText('plate.dxf: reading stopped after 60 s, so no file was re-read and the parts are as they were. The drawing is too complex to read in time.')).toBeVisible();
    }
    await expect(status).toBeHidden();
    await expect(role).toHaveValue('auto');
    await expect(page.getByText('1 file · 1 part').first()).toBeVisible();
    await expect(fileRow(page, 'plate.dxf')).toContainText('10000.0 × 10000.0 mm · Qty 1');
  });
}

test('real files import through the worker exactly as parseDXF reads them', async ({ page }) => {
  const paths = [
    'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf',
    'Z_Frame 1_T_1.2mm.dxf',
    'Z_Frame_2_T_1.2mm.dxf',
    'XY_Stage_Sheetmetal_T_1.2mm.dxf',
    'public-dxf/dxf/alu-profile.dxf',
    'public-dxf/ezdxf/uncommon.dxf',
    'public-dxf/dxf/openscad_export.dxf',
  ].map(fixturePath);
  const expectedRows: string[] = [];
  const expectedMessages: string[] = [];
  let expectedParts = 0;
  for (const path of paths) {
    const name = basename(path);
    const { parts, warnings } = parseDXF(readFileSync(path, 'utf-8'), name);
    expectedParts += parts.length;
    if (parts.length > 1) expectedRows.push(`${parts.length} parts`);
    else expectedRows.push(`${parts[0].bbox.width.toFixed(1)} × ${parts[0].bbox.height.toFixed(1)} mm · Qty ${parts[0].quantity}`);
    expectedMessages.push(...warnings.map((w) => `${name}: ${w}`));
  }

  await page.goto('/');
  await dxfInput(page).setInputFiles(paths);
  await expect(page.getByText(`${paths.length} files · ${expectedParts} parts`).first()).toBeVisible();
  for (const [i, path] of paths.entries()) {
    const row = fileRow(page, basename(path));
    await expect(row).toContainText(expectedRows[i]);
  }
  await expect(page.locator('li.text-destructive')).toHaveCount(0);
  await expect(page.locator('li.text-amber-700')).toHaveText(expectedMessages);
});
