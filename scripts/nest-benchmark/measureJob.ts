/**
 * measure-job — runs `nestNFP` on a folder of DXF files at equal work and
 * reports what the shop keeps: placed parts, sheets, the last sheet's used
 * extent and its reusable offcut (the stepped remnant). For judging an engine
 * change on a real job that can't be committed (a customer's DXFs stay in
 * their own folder; nothing here reads a fixed path).
 *
 * Every DXF in --dir is imported as the app imports it, each part allowed
 * 0/90/180/270°. A quantity is read from the file name with --qty (a regex
 * whose first group is the count; default `QTY\s*=?\s*(\d+)`, 1 when absent)
 * and multiplied by --mult.
 *
 * Options:
 *   --dir <folder>       DXF folder (required)
 *   --sheet WxH          sheet in mm (default 1250x2500)
 *   --spacing MM         part spacing (default 3)
 *   --border MM          border gap (default 5)
 *   --sheets N           sheets available (default 100); fewer leaves parts unplaced, as a capped job in the app does
 *   --mult N             quantity multiplier (default 1)
 *   --qty REGEX          quantity pattern in file names
 *   --work L/A           layouts / compaction attempts, clock frozen (default 20/150)
 *   --seeds a,b,…        seeds to run (default 1,2,3,4)
 *   --svg <folder>       also write the last sheet of each run, with its remnant pieces
 *
 * Usage:
 *   npm run bench:job -- --dir "C:/jobs/acrylic" --sheet 1250x2500 --seeds 1,2,3,4 --svg out/acrylic
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { calculateSheetRemnant, nestNFP, nestResultCost, parseDXF } from '../../packages/nest-core/src/index.ts';
import type { NestResult, Part, SheetConfig } from '../../packages/nest-core/src/types.ts';
import { area, centroid, rotateAbout } from '../../packages/nest-core/src/geometry/polygon.ts';

interface Args {
  dir: string;
  sheet: SheetConfig;
  mult: number;
  qty: RegExp;
  layouts: number;
  attempts: number;
  seeds: number[];
  svgDir: string | null;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const dir = get('--dir');
  if (!dir) throw new Error('--dir <folder of DXF files> is required');
  const [width, height] = (get('--sheet') ?? '1250x2500').split('x').map(Number);
  const [layouts, attempts] = (get('--work') ?? '20/150').split('/').map(Number);
  if (![width, height, layouts, attempts].every(Number.isFinite)) throw new Error('--sheet wants WxH and --work wants L/A');
  return {
    dir: resolve(dir),
    sheet: { width, height, spacing: Number(get('--spacing') ?? 3), borderGap: Number(get('--border') ?? 5), sheetCount: Number(get('--sheets') ?? 100), bendClearance: 0 },
    mult: Number(get('--mult') ?? 1),
    qty: new RegExp(get('--qty') ?? 'QTY\\s*=?\\s*(\\d+)', 'i'),
    layouts,
    attempts,
    seeds: (get('--seeds') ?? '1,2,3,4').split(',').map(Number),
    svgDir: get('--svg') ? resolve(get('--svg')!) : null,
  };
}

function loadParts(args: Args): Part[] {
  const parts: Part[] = [];
  for (const file of readdirSync(args.dir).filter((f) => f.toLowerCase().endsWith('.dxf')).sort()) {
    const quantity = Number(args.qty.exec(file)?.[1] ?? 1) * args.mult;
    parseDXF(readFileSync(join(args.dir, file), 'utf8'), file).parts.forEach((p, i) => {
      parts.push({ ...p, id: `${file}#${i}`, quantity, rotationAllowed: [0, 90, 180, 270] });
    });
  }
  if (parts.length === 0) throw new Error(`no DXF parts found in ${args.dir}`);
  return parts;
}

function placedOutline(part: Part, pl: { x: number; y: number; rotationDeg: number }) {
  return rotateAbout(part.outline, pl.rotationDeg, centroid(part.outline)).map((q) => ({ x: q.x + pl.x, y: q.y + pl.y }));
}

function lastSheetSvg(result: NestResult, byId: Map<string, Part>, sheet: SheetConfig): string {
  const lastIdx = result.sheets.length - 1;
  const last = result.sheets[lastIdx];
  const outlines = last.placements.map((pl) => placedOutline(byId.get(pl.partId)!, pl));
  const partArea = outlines.reduce((sum, o) => sum + Math.abs(area(o)), 0);
  const remnant = calculateSheetRemnant(last, lastIdx, sheet, (id) => byId.get(id)?.outline, partArea);
  const scale = 800 / Math.max(sheet.width, sheet.height);
  const w = sheet.width * scale;
  const h = sheet.height * scale;
  const pt = (x: number, y: number) => `${(x * scale).toFixed(1)},${(h - y * scale).toFixed(1)}`;
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(0)}" height="${h.toFixed(0)}" viewBox="0 0 ${w} ${h}">`;
  svg += `<rect width="${w}" height="${h}" fill="#f4f4f4" stroke="#999"/>`;
  for (const p of [remnant?.primaryRemnant, remnant?.secondaryRemnant]) {
    if (!p) continue;
    svg += `<rect x="${(p.x * scale).toFixed(1)}" y="${(h - (p.y + p.height) * scale).toFixed(1)}" width="${(p.width * scale).toFixed(1)}" height="${(p.height * scale).toFixed(1)}" fill="#9db" fill-opacity="0.35" stroke="#2a7" stroke-dasharray="6 3"/>`;
  }
  for (const o of outlines) svg += `<path d="M${o.map((q) => pt(q.x, q.y)).join('L')}Z" fill="#7fa3e0" fill-opacity="0.75" stroke="#222" stroke-width="0.5"/>`;
  return `${svg}</svg>`;
}

function cpuSeconds(): number {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1e6;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const parts = loadParts(args);
  const byId = new Map(parts.map((p) => [p.id, p]));
  const instances = parts.reduce((sum, p) => sum + p.quantity, 0);
  console.log(`${args.dir}: ${parts.length} parts, ${instances} instances, sheet ${args.sheet.width}×${args.sheet.height}, work ${args.layouts}/${args.attempts}`);
  if (args.svgDir) mkdirSync(args.svgDir, { recursive: true });

  const offcuts: number[] = [];
  for (const seed of args.seeds) {
    const start = cpuSeconds();
    const result = await nestNFP(parts, args.sheet, { seed, clock: () => 0, workLimits: { layouts: args.layouts, compactionAttempts: args.attempts } });
    const cpu = cpuSeconds() - start;
    const cost = nestResultCost(result, parts, args.sheet);
    offcuts.push(cost.offcutArea);
    console.log(
      `seed ${seed}: placed ${result.placed}/${result.requested}, ${result.sheets.length} sheet(s), last sheet ${cost.usedLength.toFixed(1)} long × ${cost.usedAcross.toFixed(1)} across, offcut ${(cost.offcutArea / 1e6).toFixed(4)} m², ${cpu.toFixed(1)} s CPU`,
    );
    if (args.svgDir) writeFileSync(join(args.svgDir, `seed-${seed}.svg`), lastSheetSvg(result, byId, args.sheet));
  }
  const mean = offcuts.reduce((a, b) => a + b, 0) / offcuts.length;
  console.log(`mean offcut ${(mean / 1e6).toFixed(4)} m² over ${offcuts.length} seed(s)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
