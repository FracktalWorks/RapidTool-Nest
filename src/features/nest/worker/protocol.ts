/**
 * Message shapes between the main thread and nest.worker.ts. Kept separate
 * from the worker/client files themselves so both sides import the same
 * types without importing each other.
 */
import type { NestResult, NestResultCost, NestStopReason, Part, Polygon, SheetConfig, SqueezeAxis } from '@rapidtool/nest-core';

/** A part as sent to a worker: its outline and holes are polygon numbers in `PackedParts.starts`. */
export type PackedPart = Omit<Part, 'outline' | 'holes'> & { outline: number; holes?: number[] };

/**
 * The job's parts with every outline and hole in one `Float64Array`.
 * Structured clone copies an array of points one object at a time, on the
 * page's thread for each worker, but a typed array as one block: pressing
 * Nest blocked a slower computer's page for that copy (#1534,
 * docs/research/nfp-baseline.md).
 */
export interface PackedParts {
  parts: PackedPart[];
  /** x, y pairs of every distinct polygon, one polygon after another. */
  coords: Float64Array;
  /** Polygon `i` is the points from `starts[i]` up to `starts[i + 1]`. */
  starts: Uint32Array;
}

/**
 * A polygon two parts share is packed once and shared again when unpacked, as structured clone would.
 * Only each point's x and y travel, and every polygon gets its own point objects: points are plain
 * `{ x, y }` (`parseDXF` and `parseProjectFile` build them so), and the engines never rely on a point's identity.
 */
export function packParts(parts: Part[]): PackedParts {
  const indexOf = new Map<Polygon, number>();
  const polygons: Polygon[] = [];
  const ref = (polygon: Polygon): number => {
    let i = indexOf.get(polygon);
    if (i === undefined) {
      i = polygons.length;
      indexOf.set(polygon, i);
      polygons.push(polygon);
    }
    return i;
  };
  const packed = parts.map((part) => {
    // Overwriting keys the spread already set keeps every key where it was.
    const p: PackedPart = { ...part, outline: ref(part.outline), holes: undefined };
    if ('holes' in part) p.holes = part.holes?.map(ref);
    else delete p.holes;
    return p;
  });
  const starts = new Uint32Array(polygons.length + 1);
  for (let i = 0; i < polygons.length; i++) starts[i + 1] = starts[i] + polygons[i].length;
  const coords = new Float64Array(starts[polygons.length] * 2);
  polygons.forEach((polygon, i) => {
    let at = starts[i] * 2;
    for (const point of polygon) {
      coords[at++] = point.x;
      coords[at++] = point.y;
    }
  });
  return { parts: packed, coords, starts };
}

export function unpackParts({ parts, coords, starts }: PackedParts): Part[] {
  const polygons: Polygon[] = [];
  const polygon = (i: number): Polygon => {
    let found = polygons[i];
    if (!found) {
      found = [];
      for (let at = starts[i] * 2, end = starts[i + 1] * 2; at < end; at += 2) found.push({ x: coords[at], y: coords[at + 1] });
      polygons[i] = found;
    }
    return found;
  };
  return parts.map((p) => {
    const part: Part = { ...p, outline: polygon(p.outline), holes: undefined };
    if ('holes' in p) part.holes = p.holes?.map(polygon);
    else delete part.holes;
    return part;
  });
}

export interface NestRequest {
  parts: PackedParts;
  sheet: SheetConfig;
  /** `'blf'` (omitted) runs `nestBLF`'s shelf packing; `'nfp'` runs the precision-over-speed `nestNFP` engine — chosen by `resolveNestAlgorithm` (src/utils/nestRouting.ts) for every full run. */
  algorithm?: 'blf' | 'nfp';
  /** `nestNFP` only — see `NestNFPOptions.seed`. Omitted keeps the default search streams. */
  seed?: number;
  /** The axis to pack along — see `NestNFPOptions.squeezeAxis`. Omitted, `nestNFP` packs along the longer side and `nestBLF` compares both axes itself. */
  squeezeAxis?: SqueezeAxis;
  /** Also report the first pass's layout as it grows (`NestNFPOptions.onFirstPassProgress`, `NestBLFOptions.onFirstPassProgress`). */
  firstPassProgress?: boolean;
}

export type NestWorkerResponse =
  /** `stopReason`: why the search ended (`nestBLF` always runs to completion: `converged`). */
  | { type: 'success'; result: NestResult; cost: NestResultCost; stopReason: NestStopReason }
  /**
   * A better layout found mid-search (`nestNFP` only), or a first pass's layout so far (either engine); more messages follow, ending in `success` or `error`.
   * `unfinished`: the first pass's layout so far — that pass hasn't ended, so parts not in it may still fit.
   */
  | { type: 'progress'; result: NestResult; cost: NestResultCost; unfinished: boolean }
  | { type: 'error'; message: string };
