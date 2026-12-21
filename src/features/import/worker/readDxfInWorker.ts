/**
 * Every DXF the Import step reads goes through here: `parseDXF` in a Web
 * Worker (dxfRead.worker.ts), stopped by `terminate()` at the time limit or
 * on Cancel. Stopping from outside is the only way: one long synchronous
 * step of the parse can't be interrupted from inside (docs/SECURITY.md
 * finding 5).
 *
 * One worker reads a whole batch, since each new worker loads the parser
 * again (one per file made a 5-file Quick-Load take over 5 s under the dev
 * server); a stopped worker is replaced for the next file.
 *
 * Results come back by structured clone, not transferred typed arrays: the
 * points are `{x, y}` objects, the shape geometryCache keeps, so rebuilding
 * them would cost what a transfer saves. A 47 MB nest-sheet export (278,000
 * points) clones in about 0.3 s, against several seconds to parse.
 */
import type { DxfLayerInfo, ParsedDXF } from '@rapidtool/nest-core';
import type { DxfReadRequest, DxfReadResponse } from './protocol';

/**
 * Longest a file may take to read. The largest real shop DXFs read in under
 * 0.2 s; the slowest legitimate input the 50 MB upload limit lets through, a
 * nest-sheet export of about 47 MB (217 parts with their holes), reads in
 * about 8 s on a desktop, so about 30 s on a machine four times slower.
 */
export const DXF_READ_TIME_LIMIT_MS = 60_000;

export type DxfReadOutcome =
  | { status: 'parsed'; parsed: ParsedDXF }
  | { status: 'failed'; message: string; layers?: DxfLayerInfo[] }
  | { status: 'timed-out' }
  | { status: 'cancelled' };

/** The part of `Worker` this adapter uses, so tests can stand in a fake. */
export interface DxfWorkerLike {
  onmessage: ((event: MessageEvent<DxfReadResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage: (message: DxfReadRequest) => void;
  terminate: () => void;
}

export interface DxfReader {
  /** Reads one file; one at a time. Resolves, never rejects. After `cancel()`, resolves `cancelled` at once. */
  read: (request: DxfReadRequest) => Promise<DxfReadOutcome>;
  /** Stops the file being read and every later `read`. */
  cancel: () => void;
  /** Ends the worker once the batch is read. */
  close: () => void;
}

export interface DxfReaderOptions {
  timeLimitMs?: number;
  createWorker?: () => DxfWorkerLike;
}

function spawnDxfWorker(): DxfWorkerLike {
  return new Worker(new URL('./dxfRead.worker.ts', import.meta.url), { type: 'module' });
}

export function createDxfReader({ timeLimitMs = DXF_READ_TIME_LIMIT_MS, createWorker = spawnDxfWorker }: DxfReaderOptions = {}): DxfReader {
  let cancelled = false;
  let worker: DxfWorkerLike | null = null;
  let stopCurrent: (() => void) | null = null;

  const dropWorker = () => {
    worker?.terminate();
    worker = null;
  };

  const read = (request: DxfReadRequest): Promise<DxfReadOutcome> => {
    if (cancelled) return Promise.resolve({ status: 'cancelled' });
    return new Promise((resolve) => {
      let current: DxfWorkerLike;
      try {
        current = worker ??= createWorker();
      } catch (err) {
        resolve({ status: 'failed', message: `Couldn't read "${request.fileName}": ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
      let done = false;
      const finish = (outcome: DxfReadOutcome, keepWorker = false) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        current.onmessage = null;
        current.onerror = null;
        current.onmessageerror = null;
        if (!keepWorker) dropWorker();
        stopCurrent = null;
        resolve(outcome);
      };
      const timer = setTimeout(() => finish({ status: 'timed-out' }), timeLimitMs);
      stopCurrent = () => finish({ status: 'cancelled' });
      current.onmessage = (event) => {
        const data = event.data;
        finish(data.type === 'parsed' ? { status: 'parsed', parsed: data.parsed } : { status: 'failed', message: data.message, layers: data.layers }, true);
      };
      current.onerror = (event) => {
        event.preventDefault();
        finish({ status: 'failed', message: `Couldn't read "${request.fileName}": ${event.message || 'the file reader stopped unexpectedly.'}` });
      };
      current.onmessageerror = () => {
        finish({ status: 'failed', message: `Couldn't read "${request.fileName}": the file reader's answer couldn't be passed back to the page.` });
      };
      current.postMessage(request);
    });
  };

  return {
    read,
    cancel: () => {
      cancelled = true;
      stopCurrent?.();
      dropWorker();
    },
    close: dropWorker,
  };
}
