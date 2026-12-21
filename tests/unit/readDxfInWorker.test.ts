import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseDXF, type ParsedDXF } from '@rapidtool/nest-core';
import { createDxfReader, DXF_READ_TIME_LIMIT_MS, type DxfWorkerLike } from '@/features/import/worker/readDxfInWorker';
import type { DxfReadRequest, DxfReadResponse } from '@/features/import/worker/protocol';

/** A stand-in Worker: records what it was sent and answers only when told to. */
class FakeWorker implements DxfWorkerLike {
  onmessage: DxfWorkerLike['onmessage'] = null;
  onerror: DxfWorkerLike['onerror'] = null;
  onmessageerror: DxfWorkerLike['onmessageerror'] = null;
  sent: DxfReadRequest[] = [];
  terminated = false;
  postMessage(message: DxfReadRequest) {
    this.sent.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  reply(data: DxfReadResponse) {
    this.onmessage?.({ data } as MessageEvent<DxfReadResponse>);
  }
  crash(message: string) {
    this.onerror?.({ message, preventDefault: () => {} } as ErrorEvent);
  }
  undeliverable() {
    this.onmessageerror?.({ data: null } as MessageEvent);
  }
}

function fakeWorkers() {
  const workers: FakeWorker[] = [];
  const createWorker = () => {
    const w = new FakeWorker();
    workers.push(w);
    return w;
  };
  return { workers, createWorker };
}

const request = (fileName = 'part.dxf'): DxfReadRequest => ({ contents: '0\nEOF\n', fileName });
const parsed = { parts: [], warnings: [], layers: [], isReimportedNestSheet: false, units: { stated: false, unit: 'mm', chosen: false } } as ParsedDXF;

afterEach(() => {
  vi.useRealTimers();
});

describe('createDxfReader', () => {
  it('reads a batch one file after another in one worker, ended by close', async () => {
    const { workers, createWorker } = fakeWorkers();
    const reader = createDxfReader({ createWorker });
    const first = reader.read(request('a.dxf'));
    expect(workers[0].sent).toEqual([request('a.dxf')]);
    workers[0].reply({ type: 'parsed', parsed });
    await expect(first).resolves.toEqual({ status: 'parsed', parsed });
    const second = reader.read(request('b.dxf'));
    expect(workers).toHaveLength(1);
    expect(workers[0].sent).toEqual([request('a.dxf'), request('b.dxf')]);
    workers[0].reply({ type: 'failed', message: 'bad' });
    await expect(second).resolves.toEqual({ status: 'failed', message: 'bad', layers: undefined });
    expect(workers[0].terminated).toBe(false);
    reader.close();
    expect(workers[0].terminated).toBe(true);
  });

  it('passes on a parse error and the layers found without parts', async () => {
    const { workers, createWorker } = fakeWorkers();
    const pending = createDxfReader({ createWorker }).read(request());
    const layers = [{ name: '0', entityCount: 2, detectedRole: 'auto' as const }];
    workers[0].reply({ type: 'failed', message: 'Failed to parse "part.dxf": bad', layers });
    await expect(pending).resolves.toEqual({ status: 'failed', message: 'Failed to parse "part.dxf": bad', layers });
  });

  it('stops a file that runs past the time limit, and ignores an answer after it', async () => {
    vi.useFakeTimers();
    const { workers, createWorker } = fakeWorkers();
    const pending = createDxfReader({ createWorker }).read(request());
    let outcome: unknown;
    void pending.then((o) => (outcome = o));
    await vi.advanceTimersByTimeAsync(DXF_READ_TIME_LIMIT_MS - 1);
    expect(outcome).toBeUndefined();
    expect(workers[0].terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toEqual({ status: 'timed-out' });
    expect(workers[0].terminated).toBe(true);
    workers[0].reply({ type: 'parsed', parsed });
    await Promise.resolve();
    expect(outcome).toEqual({ status: 'timed-out' });
  });

  it('takes a shorter limit, and reads the next file in a fresh worker after one is stopped', async () => {
    vi.useFakeTimers();
    const { workers, createWorker } = fakeWorkers();
    const reader = createDxfReader({ createWorker, timeLimitMs: 50 });
    const first = reader.read(request('slow.dxf'));
    await vi.advanceTimersByTimeAsync(50);
    await expect(first).resolves.toEqual({ status: 'timed-out' });
    expect(workers[0].terminated).toBe(true);
    const second = reader.read(request('next.dxf'));
    expect(workers).toHaveLength(2);
    expect(workers[1].sent).toEqual([request('next.dxf')]);
    workers[1].reply({ type: 'parsed', parsed });
    await expect(second).resolves.toEqual({ status: 'parsed', parsed });
  });

  it('cancel stops the file being read and every later one, without starting another worker', async () => {
    vi.useFakeTimers();
    const { workers, createWorker } = fakeWorkers();
    const reader = createDxfReader({ createWorker });
    const pending = reader.read(request());
    reader.cancel();
    await expect(pending).resolves.toEqual({ status: 'cancelled' });
    expect(workers[0].terminated).toBe(true);
    await expect(reader.read(request('later.dxf'))).resolves.toEqual({ status: 'cancelled' });
    expect(workers).toHaveLength(1);
    // The cancelled read's timer is cleared, not left to fire.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a worker that dies reads as a failure naming the file', async () => {
    const { workers, createWorker } = fakeWorkers();
    const pending = createDxfReader({ createWorker }).read(request('broken.dxf'));
    workers[0].crash('');
    await expect(pending).resolves.toEqual({ status: 'failed', message: 'Couldn\'t read "broken.dxf": the file reader stopped unexpectedly.' });
    expect(workers[0].terminated).toBe(true);
  });

  it('an answer that cannot be passed back reads as a failure at once, not a timeout', async () => {
    vi.useFakeTimers();
    const { workers, createWorker } = fakeWorkers();
    const reader = createDxfReader({ createWorker });
    const pending = reader.read(request('big.dxf'));
    workers[0].undeliverable();
    await expect(pending).resolves.toEqual({ status: 'failed', message: 'Couldn\'t read "big.dxf": the file reader\'s answer couldn\'t be passed back to the page.' });
    expect(workers[0].terminated).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    const next = reader.read(request('next.dxf'));
    expect(workers).toHaveLength(2);
    workers[1].reply({ type: 'parsed', parsed });
    await expect(next).resolves.toEqual({ status: 'parsed', parsed });
  });

  it('a worker that cannot start reads as a failure, not a rejection', async () => {
    const reader = createDxfReader({
      createWorker: () => {
        throw new Error('Workers are not supported');
      },
    });
    await expect(reader.read(request('a.dxf'))).resolves.toEqual({ status: 'failed', message: 'Couldn\'t read "a.dxf": Workers are not supported' });
  });
});

const message = (data: DxfReadRequest) => ({ data }) as MessageEvent<DxfReadRequest>;

describe('dxfRead.worker', () => {
  it('answers with what parseDXF gives on the page thread, through a structured clone', async () => {
    const posted: DxfReadResponse[] = [];
    const scope: { onmessage: ((event: MessageEvent<DxfReadRequest>) => void) | null; postMessage: (m: DxfReadResponse) => void } = {
      onmessage: null,
      postMessage: (m) => posted.push(structuredClone(m)),
    };
    vi.stubGlobal('self', scope);
    try {
      await import('@/features/import/worker/dxfRead.worker');
      const contents = readFileSync(join(__dirname, '..', 'fixtures', 'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf'), 'utf-8');
      const overrides = { '0': 'auto' as const };
      scope.onmessage!(message({ contents, fileName: 'plate.dxf', overrides, options: { units: 'mm' } }));
      scope.onmessage!(message({ contents: 'not a dxf', fileName: 'junk.dxf', layersOnError: true }));

      const direct = parseDXF(contents, 'plate.dxf', overrides, { units: 'mm' });
      const withoutIds = (r: ParsedDXF) => ({ ...r, parts: r.parts.map(({ id: _id, ...rest }) => rest) });
      expect(posted[0].type).toBe('parsed');
      const viaWorker = (posted[0] as Extract<DxfReadResponse, { type: 'parsed' }>).parsed;
      expect(viaWorker.parts.length).toBeGreaterThan(0);
      expect(withoutIds(viaWorker)).toEqual(withoutIds(direct));

      let directError = '';
      try {
        parseDXF('not a dxf', 'junk.dxf');
      } catch (err) {
        directError = (err as Error).message;
      }
      expect(posted[1]).toEqual({ type: 'failed', message: directError, layers: [] });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
