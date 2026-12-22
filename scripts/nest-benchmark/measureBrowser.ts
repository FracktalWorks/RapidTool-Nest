/**
 * measure-browser — runs a folder of DXF files through the real app in
 * Chromium, as a user would (Import → Quantities → Sheet Setup → Nest), and
 * reports what that user waits for: reading the files, the first layout, the
 * end of the run, how responsive the page stays while nesting, and memory.
 *
 * `--slowdown K` stands in for a computer K times slower than this one.
 * Chrome's own CPU throttling can't do it: it slows the page's main thread
 * but refuses Web Workers ("only supported for pages"), and nesting runs
 * entirely in workers. So:
 *   - the page is throttled K× by Chrome (what renders, parses the DXFs and
 *     receives layouts runs at the slow machine's speed);
 *   - each nesting worker's clock (`Date.now`, `performance.now`) runs K×
 *     fast, so the time-budgeted search does the work a K× slower CPU fits
 *     into the same budget, and the worker's own times are that machine's
 *     times. Its CPU work is the same work, so every worker-side wait is
 *     measured in its clock (real time × K).
 * `--cores N` sets `navigator.hardwareConcurrency`, which decides how many
 * parallel searches the app starts (`nfpSearchCount`).
 *
 * Memory is the renderer process's peak resident memory (working set on
 * Windows), sampled every second: the page, every worker and their WASM
 * memory live in it.
 *
 * Options:
 *   --dir <folder>     DXF folder (required); every .dxf in it is imported
 *   --qty N            set every part's quantity to N (default: as imported, 1 each)
 *   --sheets N         available sheet count (default 100; the app starts at 1, which leaves a multi-sheet job partly placed)
 *   --slowdown K       stand-in CPU slowdown (default 1: this machine)
 *   --cores N          logical cores the page reports (default: this machine's)
 *   --url <url>        a running build to measure; omitted, the app is built
 *                      with sign-in off into the OS temp folder and served
 *   --label <text>     row label in the output
 *   --trace <file>     write a Chrome performance trace of the run, from the
 *                      click on Nest to its end (open in DevTools'
 *                      Performance panel); to name functions in it, measure
 *                      an unminified build with `--url`
 *
 * Usage (needs Playwright's Chromium: `npx playwright install chromium`):
 *   npx tsx scripts/nest-benchmark/measureBrowser.ts --dir <folder> --slowdown 4 --cores 4
 *
 * Prints one JSON line per run (times in seconds, memory in MB). `stopReason`
 * is `time_limit` when any search was cut short by its budget, and
 * `workerErrors` lists searches that failed; a time is null when no search
 * produced one. `landingTasksOver200` and `longestLandingTaskMs` count only
 * the long tasks in which a worker's message arrived (a layout landing),
 * leaving out, for one, the click that sends the job to the workers.
 * `startTaskMs` is that click's task: the one that started the run's
 * workers (0 when it was under 50 ms, the shortest long task).
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium, type Browser, type CDPSession, type Page } from '@playwright/test';

interface Args {
  dir: string;
  qty: number | null;
  sheets: number;
  slowdown: number;
  cores: number | null;
  url: string | null;
  label: string;
  trace: string | null;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const dir = get('--dir');
  if (!dir) throw new Error('--dir <folder of DXF files> is required');
  const num = (flag: string) => {
    const v = get(flag);
    if (v === undefined) return null;
    const n = Number(v);
    if (!(n > 0)) throw new Error(`${flag} wants a positive number`);
    return n;
  };
  return {
    dir: resolve(dir),
    qty: num('--qty'),
    sheets: num('--sheets') ?? 100,
    slowdown: num('--slowdown') ?? 1,
    cores: num('--cores'),
    url: get('--url') ?? null,
    label: get('--label') ?? dir,
    trace: get('--trace') ? resolve(get('--trace')!) : null,
  };
}

const run = promisify(execFile);

interface Served {
  url: string;
  server: ChildProcess;
  outDir: string;
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolvePort(port));
    });
  });
}

/** Builds the app with sign-in off and serves it, as `playwright.headers.config.ts` does; resolves once it answers. Cleans up after itself if it fails. */
async function serveBuild(): Promise<Served> {
  const outDir = mkdtempSync(join(tmpdir(), 'nest-measure-'));
  let server: ChildProcess | null = null;
  try {
    const env = { ...process.env, VITE_DISABLE_AUTH: 'true' };
    // vite's own script under this Node, not `npx` through a shell: a temp path with a space in it stays one argument.
    const vite = fileURLToPath(new URL('../../node_modules/vite/bin/vite.js', import.meta.url));
    await run(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], { env, maxBuffer: 1 << 26 });
    const port = await freePort();
    server = spawn(process.execPath, [vite, 'preview', '--outDir', outDir, '--port', String(port), '--strictPort'], { env, stdio: 'ignore' });
    // `--strictPort` exits if the port was taken meanwhile; without this check another server answering there would be measured.
    let exited = false;
    server.once('exit', () => {
      exited = true;
    });
    const url = `http://localhost:${port}/`;
    for (let i = 0; i < 100 && !exited; i++) {
      try {
        if ((await fetch(url)).ok) {
          // An answer from a server that held the port first arrives before vite's exit is noticed.
          await new Promise((r) => setTimeout(r, 500));
          if (!exited) return { url, server, outDir };
        }
      } catch {
        // not up yet
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(exited ? `vite preview exited before serving on port ${port}` : `the preview server never answered at ${url}`);
  } catch (err) {
    server?.kill();
    rmSync(outDir, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Runs in the page before the app: wraps `Worker` to log when each nesting
 * worker starts and what it sends back, stamps an event-loop lag probe and
 * collects long tasks.
 */
function pageProbe(cores: number | null) {
  if (cores) Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => cores });
  interface Probe {
    workers: ProbeWorker[];
    lags: Array<{ at: number; lag: number }>;
    longTasks: Array<{ at: number; duration: number }>;
  }
  interface ProbeWorker {
    createdAt: number;
    algorithm?: string;
    /** Ended by `terminate()` (a cancelled run or superseded preview) or by an error outside the worker's message handler; either way no reply is coming. */
    ended?: boolean;
    messages: Array<{ type: string; workerMs: number; at: number; placed?: number; requested?: number; sheets?: number; stopReason?: string; error?: string }>;
  }
  const probe: Probe = { workers: [], lags: [], longTasks: [] };
  (window as unknown as { __probe: Probe }).__probe = probe;
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.entry = { createdAt: performance.now(), messages: [] };
      const entry = this.entry;
      probe.workers.push(entry);
      this.addEventListener('error', (e: ErrorEvent) => {
        entry.ended = true;
        entry.messages.push({ type: 'error', workerMs: NaN, at: performance.now(), error: e.message || 'worker failed to start' });
      });
      this.addEventListener('message', (e: MessageEvent) => {
        const d = e.data as { type: string; __workerMs?: number; result?: { placed: number; requested: number; sheets: unknown[] }; stopReason?: string; message?: string };
        entry.messages.push({ type: d.type, workerMs: d.__workerMs ?? NaN, at: performance.now(), placed: d.result?.placed, requested: d.result?.requested, sheets: d.result?.sheets.length, stopReason: d.stopReason, error: d.message });
      });
    }

    private entry: ProbeWorker;

    terminate(): void {
      this.entry.ended = true;
      super.terminate();
    }

    /** The Viewport's pre-nest preview (usePreviewNest) names no engine; a real run always does. */
    postMessage(message: unknown, options?: Transferable[] | StructuredSerializeOptions): void {
      this.entry.algorithm ??= (message as { algorithm?: string }).algorithm ?? 'preview';
      super.postMessage(message, options as StructuredSerializeOptions);
    }
  };
  const PERIOD = 50;
  let last = performance.now();
  setInterval(() => {
    const t = performance.now();
    probe.lags.push({ at: t, lag: Math.max(0, t - last - PERIOD) });
    last = t;
  }, PERIOD);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) probe.longTasks.push({ at: e.startTime, duration: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    // no long-task timing in this browser
  }
}

/** Evaluated in each nesting worker before its script runs (see the header comment). */
function workerClockSource(k: number): string {
  return `(() => {
    const k = ${k};
    const realDate = Date.now, d0 = realDate();
    Date.now = () => d0 + (realDate() - d0) * k;
    const realPerf = performance.now.bind(performance), p0 = realPerf();
    performance.now = () => p0 + (realPerf() - p0) * k;
    const post = self.postMessage.bind(self);
    self.postMessage = (m, ...rest) => { if (m && typeof m === 'object') m.__workerMs = performance.now(); return post(m, ...rest); };
  })()`;
}

/** Pauses every worker the page starts until its clock is set. Non-flat sessions: Playwright's CDP session can't address flat child sessions. */
async function instrumentWorkers(cdp: CDPSession, slowdown: number): Promise<void> {
  let id = 1;
  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    const send = (method: string, params: object = {}) =>
      cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: id++, method, params }) }).catch(() => {});
    if (targetInfo.type === 'worker') void send('Runtime.evaluate', { expression: workerClockSource(slowdown) });
    void send('Runtime.runIfWaitingForDebugger');
  });
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: false });
}

/** Resident memory of one process in MB, or null once it has exited. */
async function residentMb(pid: number): Promise<number | null> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
      const kb = Number(stdout.split('","').pop()?.replace(/[^\d]/g, ''));
      return Number.isFinite(kb) && kb > 0 ? kb / 1024 : null;
    }
    const { stdout } = await run('ps', ['-o', 'rss=', '-p', String(pid)]);
    const kb = Number(stdout.trim());
    return Number.isFinite(kb) && kb > 0 ? kb / 1024 : null;
  } catch {
    return null;
  }
}

/** Peak resident memory of the browser's renderer processes, sampled once a second until `stop`. */
function sampleRendererMemory(pids: number[]): { stop: () => Promise<number> } {
  let peak = 0;
  let running = true;
  const loop = (async () => {
    while (running) {
      let sum = 0;
      for (const pid of pids) sum += (await residentMb(pid)) ?? 0;
      peak = Math.max(peak, sum);
      await new Promise((r) => setTimeout(r, 1000));
    }
  })();
  return {
    stop: async () => {
      running = false;
      await loop;
      return peak;
    },
  };
}

async function gotoNestStep(page: Page, qty: number | null, sheets: number): Promise<void> {
  await page.getByRole('button', { name: 'Next' }).click();
  if (qty !== null) {
    const inputs = page.locator('input[type="number"][min="0"]');
    const count = await inputs.count();
    for (let i = 0; i < count; i++) await inputs.nth(i).fill(String(qty));
  }
  await page.getByRole('button', { name: 'Next' }).click();
  const sheetCount = page.locator('div:has(> label:text-is("Available sheet count")) input');
  await sheetCount.fill(String(sheets));
  await sheetCount.blur();
  await page.getByRole('button', { name: 'Next' }).click();
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const files = readdirSync(args.dir).filter((f) => f.toLowerCase().endsWith('.dxf')).map((f) => join(args.dir, f));
  if (files.length === 0) throw new Error(`no .dxf files in ${args.dir}`);

  let served: Served | null = null;
  let browser: Browser | null = null;
  try {
    served = args.url ? null : await serveBuild();
    const url = args.url ?? served!.url;
    browser = await chromium.launch();
    const context = await browser.newContext({ baseURL: url, viewport: { width: 1440, height: 900 } });
    // tsx compiles functions with calls to an `__name` helper the page doesn't have.
    await context.addInitScript({ content: 'globalThis.__name ??= (f) => f;' });
    await context.addInitScript(pageProbe, args.cores);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const cdp = await context.newCDPSession(page);
    await instrumentWorkers(cdp, args.slowdown);
    await page.goto('/');
    await page.locator('input[type="file"][accept=".dxf"]').waitFor({ state: 'attached' });
    if (args.slowdown !== 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: args.slowdown });

    const browserCdp = await browser.newBrowserCDPSession();
    const { processInfo } = (await browserCdp.send('SystemInfo.getProcessInfo')) as { processInfo: Array<{ type: string; id: number }> };
    const memory = sampleRendererMemory(processInfo.filter((p) => p.type === 'renderer').map((p) => p.id));

    const importStart = Date.now();
    await page.locator('input[type="file"][accept=".dxf"]').setInputFiles(files);
    await page.getByText(new RegExp(`^${files.length} files? · \\d+ parts?`)).first().waitFor({ timeout: 600_000 });
    const importSeconds = (Date.now() - importStart) / 1000;

    await gotoNestStep(page, args.qty, args.sheets);
    // Let the Viewport's pre-nest preview (a one-copy-each layout, 250 ms after the last setup change) finish first, so it doesn't share the CPU with the run.
    await page.waitForTimeout(1500);
    await page.waitForFunction(
      () => (window as unknown as { __probe: { workers: Array<{ messages: unknown[]; ended?: boolean }> } }).__probe.workers.every((w) => w.messages.length > 0 || w.ended),
      undefined,
      { timeout: 600_000 },
    );
    if (args.trace) {
      await browser.startTracing(page, {
        path: args.trace,
        categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8.execute', 'disabled-by-default-v8.cpu_profiler', 'blink.user_timing'],
      });
    }
    const clickAt = await page.evaluate(() => performance.now());
    // The step bar's "Nest" buttons are icons with an accessible name; only the run button has the text.
    await page.locator('button', { hasText: /^Nest$/ }).click();
    type RunWorkers = { __probe: { workers: Array<{ createdAt: number; algorithm?: string; ended?: boolean; messages: Array<{ type: string; at: number }> }> } };
    await page.waitForFunction(
      (since) => (window as unknown as RunWorkers).__probe.workers.some((w) => w.createdAt >= since && w.algorithm !== 'preview'),
      clickAt,
      { timeout: 60_000 },
    );
    // The run is over when every search it started has answered or ended.
    await page.waitForFunction(
      (since) =>
        (window as unknown as RunWorkers).__probe.workers
          .filter((w) => w.createdAt >= since && w.algorithm !== 'preview')
          .every((w) => w.ended || w.messages.some((m) => m.type === 'success' || m.type === 'error')),
      clickAt,
      { timeout: 3_600_000, polling: 250 },
    );
    const endAt = await page.evaluate(
      (since) => Math.max(...(window as unknown as RunWorkers).__probe.workers.filter((w) => w.createdAt >= since && w.algorithm !== 'preview').flatMap((w) => w.messages.map((m) => m.at)), since),
      clickAt,
    );
    const peakMb = await memory.stop();
    if (args.trace) await browser.stopTracing();

    const probe = await page.evaluate(() => (window as unknown as { __probe: unknown }).__probe) as {
      workers: Array<{ createdAt: number; algorithm?: string; messages: Array<{ type: string; workerMs: number; at: number; placed?: number; requested?: number; sheets?: number; stopReason?: string; error?: string }> }>;
      lags: Array<{ at: number; lag: number }>;
      longTasks: Array<{ at: number; duration: number }>;
    };
    const nestWorkers = probe.workers.filter((w) => w.createdAt >= clickAt && w.algorithm !== 'preview');
    // Main-thread wait before a worker starts (real, throttled) plus the worker's own clock.
    const waitTo = (w: (typeof nestWorkers)[number], m: (typeof nestWorkers)[number]['messages'][number]) =>
      (w.createdAt - clickAt) / 1000 + m.workerMs / 1000;
    const layoutTimes = nestWorkers.flatMap((w) => w.messages.filter((m) => m.type !== 'error').map((m) => waitTo(w, m)));
    const finals = nestWorkers.flatMap((w) => w.messages.filter((m) => m.type === 'success').map((m) => ({ ...m, wait: waitTo(w, m) })));
    const best = [...finals].sort((a, b) => (b.placed ?? 0) - (a.placed ?? 0) || (a.sheets ?? 0) - (b.sheets ?? 0))[0];
    const during = probe.lags.filter((l) => l.at >= clickAt && l.at <= endAt).map((l) => l.lag);
    const longTasksDuring = probe.longTasks.filter((t) => t.at >= clickAt && t.at <= endAt);
    const longDuring = longTasksDuring.map((t) => t.duration);
    // The probe stamps a worker's message in the same task as the app's handler, so a task holding a stamp is a layout arriving.
    const arrivals = nestWorkers.flatMap((w) => w.messages.map((m) => m.at));
    const landingDuring = longTasksDuring.filter((t) => arrivals.some((at) => at >= t.at && at <= t.at + t.duration)).map((t) => t.duration);
    const startTask = longTasksDuring.find((t) => nestWorkers.some((w) => w.createdAt >= t.at && w.createdAt <= t.at + t.duration));

    const workerErrors = nestWorkers.flatMap((w) => w.messages.filter((m) => m.type === 'error').map((m) => m.error ?? 'unknown error'));
    const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
    const orNull = (values: number[], pick: (...v: number[]) => number) => (values.length > 0 ? round(pick(...values)) : null);
    console.log(JSON.stringify({
      label: args.label,
      slowdown: args.slowdown,
      cores: args.cores ?? 'native',
      engine: nestWorkers[0]?.algorithm,
      searches: nestWorkers.length,
      requested: best?.requested,
      placed: best?.placed,
      sheets: best?.sheets,
      importS: round(importSeconds),
      firstLayoutS: orNull(layoutTimes, Math.min),
      finishS: orNull(finals.map((f) => f.wait), Math.max),
      stopReason: finals.length === 0 ? null : finals.some((f) => f.stopReason === 'time_limit') ? 'time_limit' : 'converged',
      lagP95Ms: round(percentile(during, 0.95), 0),
      lagMaxMs: round(Math.max(0, ...during), 0),
      longTasksOver200: longDuring.filter((d) => d > 200).length,
      longestTaskMs: round(Math.max(0, ...longDuring), 0),
      // [seconds after the click, ms]
      longTasksOver200At: longTasksDuring.filter((t) => t.duration > 200).map((t) => [round((t.at - clickAt) / 1000), round(t.duration, 0)]),
      landingTasksOver200: landingDuring.filter((d) => d > 200).length,
      longestLandingTaskMs: round(Math.max(0, ...landingDuring), 0),
      startTaskMs: round(startTask?.duration ?? 0, 0),
      peakRendererMb: round(peakMb, 0),
      workerErrors,
      errors,
    }));
  } finally {
    await browser?.close().catch(() => {});
    if (served) {
      served.server.kill();
      rmSync(served.outDir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
