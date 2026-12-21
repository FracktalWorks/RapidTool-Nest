/**
 * Message shapes between the main thread and dxfRead.worker.ts, kept apart
 * from both so each side imports the same types without importing the other.
 */
import type { DxfLayerInfo, LayerOverrides, ParseDXFOptions, ParsedDXF } from '@rapidtool/nest-core';

export interface DxfReadRequest {
  contents: string;
  fileName: string;
  overrides?: LayerOverrides;
  options?: ParseDXFOptions;
  /** When `parseDXF` throws, also scan the file's layers (`inspectDXFLayers`), so a file with no parts still lists its layers. */
  layersOnError?: boolean;
}

export type DxfReadResponse =
  | { type: 'parsed'; parsed: ParsedDXF }
  /** `parseDXF` threw: `message` is its error's. */
  | { type: 'failed'; message: string; layers?: DxfLayerInfo[] };
