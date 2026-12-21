/**
 * Import step's Web Worker: runs nest-core's `parseDXF` off the page's
 * thread, so a slow file can't freeze the page and can be stopped from
 * outside (`readDxfInWorker` terminates it). `self` is typed narrowly for
 * the same reason as src/features/nest/worker/nest.worker.ts.
 */
import { inspectDXFLayers, parseDXF } from '@rapidtool/nest-core';
import type { DxfReadRequest, DxfReadResponse } from './protocol';

interface DedicatedWorkerScope {
  onmessage: ((event: MessageEvent<DxfReadRequest>) => void) | null;
  postMessage: (message: DxfReadResponse) => void;
}

const ctx = self as unknown as DedicatedWorkerScope;

ctx.onmessage = (event) => {
  const { contents, fileName, overrides, options, layersOnError } = event.data;
  let response: DxfReadResponse;
  try {
    response = { type: 'parsed', parsed: parseDXF(contents, fileName, overrides, options) };
  } catch (err) {
    response = {
      type: 'failed',
      message: err instanceof Error ? err.message : String(err),
      layers: layersOnError ? inspectDXFLayers(contents) : undefined,
    };
  }
  ctx.postMessage(response);
};
