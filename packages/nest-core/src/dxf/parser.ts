/**
 * DXF parser — extracts closed-loop part outlines from an uploaded DXF file.
 *
 * NOT IMPLEMENTED YET. This is Phase 1's riskiest spike (PROGRESS.md,
 * "What's next" #2) — arc/polyline/spline tessellation into Polygon[], one
 * Part per closed loop. Evaluate an existing JS DXF library before hand-
 * rolling this; see docs/PRD.md §9.3.
 */
import type { Part } from '../types';

export function parseDXF(_fileContents: string, _sourceFileName: string): Part[] {
  throw new Error('parseDXF: not implemented — Phase 1 spike, see docs/PRD.md §9.3');
}
