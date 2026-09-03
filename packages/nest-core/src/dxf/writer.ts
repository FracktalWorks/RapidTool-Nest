/**
 * DXF writer — writes a NestResult's placements back out as per-sheet DXF,
 * preserving original part geometry (not re-tessellated/lossy).
 *
 * NOT IMPLEMENTED YET — Phase 1, see docs/PRD.md §9.3.
 */
import type { NestResult, Part } from '../types';

export function writeDXF(_result: NestResult, _parts: Part[], _sheetIndex: number): string {
  throw new Error('writeDXF: not implemented — Phase 1, see docs/PRD.md §9.3');
}
