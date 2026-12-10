/**
 * nest-benchmark — measures `nestNFP` on fixed public jobs, so an engine
 * change is judged by numbers from a clean checkout, not by eye or by a
 * private DXF folder.
 *
 * Jobs:
 *   - ESICUP strip-packing instances (albano, jakobs1, jakobs2, shapes0,
 *     shapes1), downloaded once from the jagua-rs repo at a pinned commit
 *     into scripts/nest-benchmark/.cache/ (gitignored). Mapped onto
 *     SheetConfig as: height = strip height, a sheet long enough that the
 *     engine packs along X, spacing 0, border 0 — the academic density
 *     definition. Each instance is scaled so the strip is --strip-mm tall
 *     (default 2000): the engine has fixed millimetre tolerances (1 µm NFP
 *     grid, 1 mm tie band, 30 mm edge-alignment minimum), and the JAKOBS and
 *     SHAPES strips are only 40 units tall. `--strip-mm native` keeps the
 *     file's own units.
 *   - `fixtures`: every sheet-metal DXF in tests/fixtures (the Bauhaus art
 *     file excluded), `QTY<n>` in a file name read as its quantity, on the
 *     app's default 1219×2438 sheet, spacing 3, border 5.
 *
 * Every job packs along the sheet's longer side (`squeezeAxis`): density is
 * measured along one fixed axis, so the engine's own choice of axis stays
 * out of the numbers.
 *
 * Stop modes:
 *   --work L/A[,L/A…]  L layouts and A compaction attempts, with the clock
 *                      frozen — the same seed gives the same layout on any
 *                      machine. The mode to compare engine changes in.
 *   --time MS[,MS…]    wall-clock budget in ms, as the app runs it (not
 *                      reproducible: one more or one fewer iteration sends
 *                      the search down a different path).
 *   --cpu MS[,MS…]     the same budget measured in this process's CPU time,
 *                      so runs sharing a machine get equal work. The mode to
 *                      compare changes that alter how costly each step is.
 * --seeds N runs seeds 1..N per job and mode and reports the mean and range;
 * --repeat 2 re-runs each work-mode seed and reports whether the results
 * were byte-identical.
 *
 * Usage:
 *   npx tsx scripts/nest-benchmark/runBenchmark.ts --jobs albano,jakobs1,shapes0,fixtures --work 5/20 --seeds 3
 *   (--out <file> also writes the table). The recorded baseline and the exact
 *   commands behind it: docs/research/nfp-baseline.md.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { longerSideAxis, nestNFP, nestResultCost, parseDXF } from '../../packages/nest-core/src/index.ts';
import type { NestResult, Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types.ts';
import { area, boundingBox } from '../../packages/nest-core/src/geometry/polygon.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = join(HERE, '..', '..');
const CACHE_DIR = join(HERE, '.cache');
/** jagua-rs commit the five instances were last changed in (2026-10-01) — pinned so the data can't move under a recorded baseline. */
const ESICUP_COMMIT = '760849329d7395241d8d78a83e42868069df1d3d';
const ESICUP_BASE = `https://raw.githubusercontent.com/JeroenGar/jagua-rs/${ESICUP_COMMIT}/assets`;
const ESICUP_JOBS = ['albano', 'jakobs1', 'jakobs2', 'shapes0', 'shapes1'];

interface Job {
  name: string;
  parts: Part[];
  sheet: SheetConfig;
}

interface EsicupItem {
  id: number;
  demand: number;
  orientation?: { rotation?: { mode: string; angles?: number[] } };
  shape: { type: string; data: [number, number][] };
}

type Mode = { kind: 'work'; layouts: number; attempts: number } | { kind: 'time'; ms: number } | { kind: 'cpu'; ms: number };

function parseArgs(argv: string[]) {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const list = (v: string | undefined) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);
  const modes: Mode[] = [
    ...list(get('--work')).map((w): Mode => {
      const [layouts, attempts] = w.split('/').map(Number);
      if (!Number.isFinite(layouts) || !Number.isFinite(attempts)) throw new Error(`--work wants layouts/attempts, got "${w}"`);
      return { kind: 'work', layouts, attempts };
    }),
    ...list(get('--time')).map((ms): Mode => ({ kind: 'time', ms: Number(ms) })),
    ...list(get('--cpu')).map((ms): Mode => ({ kind: 'cpu', ms: Number(ms) })),
  ];
  return {
    jobs: list(get('--jobs') ?? [...ESICUP_JOBS, 'fixtures'].join(',')),
    modes: modes.length > 0 ? modes : [{ kind: 'work', layouts: 5, attempts: 20 } as Mode],
    seeds: Math.max(1, Number(get('--seeds') ?? '3')),
    repeat: Math.max(1, Number(get('--repeat') ?? '1')),
    stripMm: get('--strip-mm') === 'native' ? ('native' as const) : Number(get('--strip-mm') ?? '2000'),
    out: get('--out'),
  };
}

async function loadEsicup(name: string, stripSetting: number | 'native'): Promise<Job> {
  if (!ESICUP_JOBS.includes(name)) throw new Error(`unknown job "${name}" (ESICUP: ${ESICUP_JOBS.join(', ')}, or fixtures)`);
  mkdirSync(CACHE_DIR, { recursive: true });
  const file = join(CACHE_DIR, `${name}.json`);
  if (!existsSync(file)) {
    const res = await fetch(`${ESICUP_BASE}/${name}.json`);
    if (!res.ok) throw new Error(`download ${name}: HTTP ${res.status}`);
    writeFileSync(file, await res.text());
  }
  const data = JSON.parse(readFileSync(file, 'utf8')) as { strip_height: number; items: EsicupItem[] };
  const stripMm = stripSetting === 'native' ? data.strip_height : stripSetting;
  const scale = stripMm / data.strip_height;
  const parts: Part[] = data.items.map((item) => {
    if (item.shape.type !== 'simple_polygon') throw new Error(`${name} item ${item.id}: unsupported shape ${item.shape.type}`);
    let outline: Polygon = item.shape.data.map(([x, y]) => ({ x: x * scale, y: y * scale }));
    const first = outline[0];
    const last = outline[outline.length - 1];
    if (first.x === last.x && first.y === last.y) outline = outline.slice(0, -1);
    if (area(outline) < 0) outline = outline.reverse();
    const rotation = item.orientation?.rotation;
    return {
      id: `${name}-${item.id}`,
      sourceFileName: `${name}-${item.id}`,
      outline,
      bbox: boundingBox(outline),
      quantity: item.demand,
      rotationAllowed: rotation?.mode === 'discrete' && rotation.angles ? rotation.angles : 'free',
    };
  });
  const areaLength = parts.reduce((sum, p) => sum + Math.abs(area(p.outline)) * p.quantity, 0) / stripMm;
  const widest = Math.max(...parts.map((p) => Math.max(p.bbox.width, p.bbox.height)));
  return {
    name: stripSetting === 'native' ? `${name} (native)` : `${name} (${stripMm} mm)`,
    parts,
    sheet: { width: Math.max(3 * areaLength, widest * 2, stripMm * 1.01), height: stripMm, spacing: 0, borderGap: 0, sheetCount: 1, bendClearance: 0 },
  };
}

function loadFixtures(): Job {
  const dir = join(REPO_ROOT, 'tests', 'fixtures');
  const parts: Part[] = [];
  for (const file of readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.dxf') && !f.startsWith('Abstract')).sort()) {
    const quantity = Number(/QTY(\d+)/i.exec(file)?.[1] ?? '1');
    parseDXF(readFileSync(join(dir, file), 'utf8'), file).parts.forEach((p, i) => {
      parts.push({ ...p, id: `${file}#${i}`, sourceFileName: file, quantity, rotationAllowed: [0, 90, 180, 270] });
    });
  }
  return { name: 'fixtures', parts, sheet: { width: 1219, height: 2438, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } };
}

function netArea(part: Part): number {
  return Math.abs(area(part.outline)) - (part.holes ?? []).reduce((s, h) => s + Math.abs(area(h)), 0);
}

interface Run {
  placed: number;
  requested: number;
  sheets: number;
  usedLength: number;
  densityPct: number;
  layouts: number;
  cpuSeconds: number;
  fingerprint: string;
}

async function runOnce(job: Job, mode: Mode, seed: number): Promise<Run> {
  let passes = 0;
  const cpu0 = process.cpuUsage();
  const result: NestResult = await nestNFP(job.parts, job.sheet, {
    seed,
    squeezeAxis: longerSideAxis(job.sheet),
    onPassComplete: () => passes++,
    ...(mode.kind === 'work'
      ? { clock: () => 0, workLimits: { layouts: mode.layouts, compactionAttempts: mode.attempts } }
      : mode.kind === 'cpu'
        ? { timeBudgetMs: mode.ms, clock: cpuClock }
        : { timeBudgetMs: mode.ms }),
  });
  const cpu = process.cpuUsage(cpu0);
  const byId = new Map(job.parts.map((p) => [p.id, p]));
  const usedLength = nestResultCost(result, job.parts, job.sheet).usedLength;
  let placedArea = 0;
  for (const sheet of result.sheets) for (const pl of sheet.placements) placedArea += netArea(byId.get(pl.partId)!);
  const across = job.sheet.width > job.sheet.height ? job.sheet.height : job.sheet.width;
  return {
    placed: result.placed,
    requested: result.requested,
    sheets: result.sheets.length,
    usedLength,
    densityPct: usedLength > 0 ? (placedArea / (usedLength * across)) * 100 : 0,
    layouts: Math.max(0, passes - 1),
    cpuSeconds: (cpu.user + cpu.system) / 1e6,
    fingerprint: createHash('sha1').update(JSON.stringify(result)).digest('hex'),
  };
}

/** This process's CPU time in ms — a budget clock that other load on the machine doesn't eat into. */
function cpuClock(): number {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function spread(xs: number[], digits: number, unit = ''): string {
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  return xs.length === 1 || lo === hi ? `${lo.toFixed(digits)}${unit}` : `${mean(xs).toFixed(digits)}${unit} (${lo.toFixed(digits)}–${hi.toFixed(digits)})`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const jobs: Job[] = [];
  for (const name of args.jobs) jobs.push(name === 'fixtures' ? loadFixtures() : await loadEsicup(name, args.stripMm));

  const lines = [
    `| Job | Instances | Stop mode | Seeds | Placed | Used length | Density | Layouts run | CPU (s) | Repeat |`,
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  console.log(lines.join('\n'));
  for (const job of jobs) {
    const instances = job.parts.reduce((s, p) => s + p.quantity, 0);
    for (const mode of args.modes) {
      const runs: Run[] = [];
      let repeatNote = '—';
      for (let seed = 1; seed <= args.seeds; seed++) {
        const run = await runOnce(job, mode, seed);
        runs.push(run);
        if (mode.kind === 'work' && args.repeat > 1) {
          let same = true;
          for (let r = 1; r < args.repeat; r++) same = same && (await runOnce(job, mode, seed)).fingerprint === run.fingerprint;
          repeatNote = repeatNote === 'differs' || !same ? 'differs' : `${args.repeat}× identical`;
        }
      }
      const placed = runs.every((r) => r.placed === r.requested) ? `${runs[0].requested}/${runs[0].requested}` : runs.map((r) => `${r.placed}/${r.requested}`).join(', ');
      const modeLabel = mode.kind === 'work' ? `${mode.layouts} layouts / ${mode.attempts} attempts` : `${mode.ms} ms ${mode.kind === 'cpu' ? 'CPU' : 'wall'}`;
      const line = `| ${job.name} | ${instances} | ${modeLabel} | ${args.seeds} | ${placed} | ${spread(runs.map((r) => r.usedLength), 1)} | ${spread(runs.map((r) => r.densityPct), 2, '%')} | ${spread(runs.map((r) => r.layouts), 0)} | ${spread(runs.map((r) => r.cpuSeconds), 1)} | ${repeatNote} |`;
      lines.push(line);
      console.log(line);
    }
  }
  if (args.out) {
    writeFileSync(join(REPO_ROOT, args.out), `${lines.join('\n')}\n`);
    console.log(`wrote ${args.out}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
