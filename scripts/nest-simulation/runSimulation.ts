/**
 * nest-simulation CLI — generates a synthetic job (shapeCatalog.ts +
 * buildSyntheticJob.ts: hundreds of varied shapes, sizes, mirror pairs),
 * runs it through the real `nestBLF` and `nestNFP` engines (same functions
 * the app itself calls — see packages/nest-core/src/index.ts's barrel),
 * and writes a visual, inspectable report to `scripts/nest-simulation/output/<label>/`.
 *
 * Usage:
 *   npx tsx scripts/nest-simulation/runSimulation.ts --width 1250 --height 2500 --instances 250 --label standard-sheet
 *
 * Rerun with different --width/--height to cover other sheet dimensions —
 * no code changes needed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { nestBLF, nestNFP, writeSVG } from '../../packages/nest-core/src/index.ts';
import type { NestResult, Part, SheetConfig } from '../../packages/nest-core/src/types.ts';
import { area } from '../../packages/nest-core/src/geometry/polygon.ts';
import { buildSyntheticJob } from './buildSyntheticJob.ts';

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

function parseArgs(argv: string[]): { width: number; height: number; instances: number; label: string; seed: number } {
  const get = (flag: string, fallback: string): string => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
  };
  return {
    width: Number(get('--width', '1250')),
    height: Number(get('--height', '2500')),
    instances: Number(get('--instances', '250')),
    label: get('--label', 'run'),
    seed: Number(get('--seed', '42')),
  };
}

function netPartArea(part: Part): number {
  const outlineArea = Math.abs(area(part.outline));
  const holesArea = (part.holes ?? []).reduce((sum, h) => sum + Math.abs(area(h)), 0);
  return Math.max(0, outlineArea - holesArea);
}

interface EngineSummary {
  engine: 'nfp' | 'blf';
  requested: number;
  placed: number;
  sheetCount: number;
  yieldPct: number;
  failureReason: string | null;
  durationMs: number;
}

function summarizeEngine(engine: 'nfp' | 'blf', result: NestResult, partsById: Map<string, Part>, sheetConfig: SheetConfig, durationMs: number): EngineSummary {
  let netPlacedArea = 0;
  for (const sheet of result.sheets) {
    for (const placement of sheet.placements) {
      const part = partsById.get(placement.partId);
      if (part) netPlacedArea += netPartArea(part);
    }
  }
  const sheetArea = sheetConfig.width * sheetConfig.height;
  const yieldPct = result.sheets.length > 0 ? (netPlacedArea / (result.sheets.length * sheetArea)) * 100 : 0;
  return {
    engine,
    requested: result.requested,
    placed: result.placed,
    sheetCount: result.sheets.length,
    yieldPct,
    failureReason: result.failureReason ?? null,
    durationMs,
  };
}

function familyBreakdown(parts: Part[], meta: Map<string, { family: string; isMirror: boolean }>, result: NestResult): { family: string; requested: number; placed: number }[] {
  const placedCount = new Map<string, number>();
  for (const sheet of result.sheets) {
    for (const p of sheet.placements) {
      placedCount.set(p.partId, (placedCount.get(p.partId) ?? 0) + 1);
    }
  }
  const byFamily = new Map<string, { requested: number; placed: number }>();
  for (const part of parts) {
    const m = meta.get(part.id);
    const family = m ? m.family + (m.isMirror ? ' (mirror)' : '') : 'unknown';
    const entry = byFamily.get(family) ?? { requested: 0, placed: 0 };
    entry.requested += part.quantity;
    entry.placed += placedCount.get(part.id) ?? 0;
    byFamily.set(family, entry);
  }
  return [...byFamily.entries()].map(([family, v]) => ({ family, ...v })).sort((a, b) => a.family.localeCompare(b.family));
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const sheetConfig: SheetConfig = { width: args.width, height: args.height, spacing: 3, borderGap: 5, sheetCount: 20, bendClearance: 0 };

  console.log(`Building synthetic job: target ${args.instances} instances, seed ${args.seed}...`);
  const job = buildSyntheticJob(args.instances, args.seed);
  const partsById = new Map(job.parts.map((p) => [p.id, p]));
  console.log(`Built ${job.parts.length} unique part templates, ${job.totalInstances} total instances.`);

  console.log(`Running nestBLF on ${sheetConfig.width}x${sheetConfig.height}mm sheet...`);
  const blfStart = Date.now();
  const blfResult = nestBLF(job.parts, sheetConfig);
  const blfSummary = summarizeEngine('blf', blfResult, partsById, sheetConfig, Date.now() - blfStart);
  console.log(`  BLF: ${blfSummary.placed}/${blfSummary.requested} placed, ${blfSummary.sheetCount} sheet(s), ${blfSummary.yieldPct.toFixed(1)}% yield, ${blfSummary.durationMs}ms`);

  console.log(`Running nestNFP on ${sheetConfig.width}x${sheetConfig.height}mm sheet...`);
  const nfpStart = Date.now();
  const nfpResult = await nestNFP(job.parts, sheetConfig);
  const nfpSummary = summarizeEngine('nfp', nfpResult, partsById, sheetConfig, Date.now() - nfpStart);
  console.log(`  NFP: ${nfpSummary.placed}/${nfpSummary.requested} placed, ${nfpSummary.sheetCount} sheet(s), ${nfpSummary.yieldPct.toFixed(1)}% yield, ${nfpSummary.durationMs}ms`);

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = join(REPO_ROOT, 'scripts', 'nest-simulation', 'output', `${args.label}-${timestamp}`);
  mkdirSync(join(outDir, 'nfp'), { recursive: true });
  mkdirSync(join(outDir, 'blf'), { recursive: true });

  const svgOptions = { sheetWidth: sheetConfig.width, sheetHeight: sheetConfig.height, borderGap: sheetConfig.borderGap, includeSheetBoundary: true };

  const writeSheets = (result: NestResult, engineDir: string): string[] => {
    const files: string[] = [];
    for (let i = 0; i < result.sheets.length; i++) {
      const svg = writeSVG(result, job.parts, i, svgOptions);
      const fileName = `sheet-${String(i + 1).padStart(2, '0')}.svg`;
      writeFileSync(join(outDir, engineDir, fileName), svg, 'utf-8');
      files.push(`${engineDir}/${fileName}`);
    }
    return files;
  };

  const blfFiles = writeSheets(blfResult, 'blf');
  const nfpFiles = writeSheets(nfpResult, 'nfp');

  writeFileSync(
    join(outDir, 'nest-result.json'),
    JSON.stringify(
      {
        sheetConfig,
        totalInstances: job.totalInstances,
        uniquePartTemplates: job.parts.length,
        blf: { summary: blfSummary, result: blfResult },
        nfp: { summary: nfpSummary, result: nfpResult },
        parts: job.parts,
      },
      null,
      2,
    ),
    'utf-8',
  );

  const blfFamilies = familyBreakdown(job.parts, job.meta, blfResult);
  const nfpFamilies = familyBreakdown(job.parts, job.meta, nfpResult);

  const summaryRow = (label: string, s: EngineSummary) => `
    <tr>
      <td>${label}</td>
      <td>${s.requested}</td>
      <td>${s.placed}</td>
      <td>${s.sheetCount}</td>
      <td>${s.yieldPct.toFixed(1)}%</td>
      <td>${s.failureReason ?? '—'}</td>
      <td>${s.durationMs}ms</td>
    </tr>`;

  const familyTable = (title: string, rows: { family: string; requested: number; placed: number }[]) => `
    <h3>${escapeHtml(title)}</h3>
    <table>
      <thead><tr><th>Family</th><th>Requested</th><th>Placed</th></tr></thead>
      <tbody>
        ${rows.map((r) => `<tr><td>${escapeHtml(r.family)}</td><td>${r.requested}</td><td>${r.placed}</td></tr>`).join('\n        ')}
      </tbody>
    </table>`;

  const sheetGallery = (title: string, files: string[]) => `
    <h3>${escapeHtml(title)} — ${files.length} sheet(s)</h3>
    <div class="gallery">
      ${files
        .map(
          (f) =>
            `<figure><figcaption>${escapeHtml(f)} (click to zoom — vector, scales cleanly)</figcaption><a href="${f}" target="_blank"><img src="${f}" alt="${escapeHtml(f)}" /></a></figure>`,
        )
        .join('\n      ')}
    </div>`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Nest simulation — ${escapeHtml(args.label)}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; color: #1e293b; background: #f8fafc; }
  h1 { margin-bottom: 4px; }
  .meta { color: #64748b; margin-bottom: 24px; }
  table { border-collapse: collapse; margin: 12px 0 24px; background: #fff; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 12px; text-align: right; font-size: 13px; }
  th:first-child, td:first-child { text-align: left; }
  .gallery { display: flex; flex-wrap: wrap; gap: 16px; margin-bottom: 32px; }
  figure { margin: 0; background: #fff; border: 1px solid #cbd5e1; padding: 8px; }
  figcaption { font-size: 12px; color: #64748b; margin-bottom: 4px; }
  img { width: 520px; height: auto; background: #fff; display: block; }
</style>
</head>
<body>
  <h1>Nest simulation — ${escapeHtml(args.label)}</h1>
  <div class="meta">${sheetConfig.width}×${sheetConfig.height}mm sheet · ${job.parts.length} unique part templates · ${job.totalInstances} total instances · seed ${args.seed}</div>

  <table>
    <thead><tr><th>Engine</th><th>Requested</th><th>Placed</th><th>Sheets</th><th>Yield</th><th>Failure</th><th>Time</th></tr></thead>
    <tbody>
      ${summaryRow('nestNFP', nfpSummary)}
      ${summaryRow('nestBLF', blfSummary)}
    </tbody>
  </table>

  ${familyTable('nestNFP — shape family breakdown', nfpFamilies)}
  ${familyTable('nestBLF — shape family breakdown', blfFamilies)}

  ${sheetGallery('nestNFP sheets', nfpFiles)}
  ${sheetGallery('nestBLF sheets', blfFiles)}
</body>
</html>`;

  const reportPath = join(outDir, 'report.html');
  writeFileSync(reportPath, html, 'utf-8');

  console.log('Capturing report.png screenshot via headless Chromium...');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
  await page.goto(pathToFileURL(reportPath).toString());
  await page.screenshot({ path: join(outDir, 'report.png'), fullPage: true });
  await browser.close();

  console.log(`\nDone. Output written to:\n  ${outDir}\n  - report.html (open in a browser)\n  - report.png (screenshot, for quick visual review)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
