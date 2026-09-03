/**
 * Bottom-left-fill nesting — the v1 baseline algorithm (docs/PRD.md §9.2).
 * Axis-aligned bounding-box collision checks, 0/90/180/270deg rotation.
 *
 * NOT IMPLEMENTED YET — Phase 1 spike, see PROGRESS.md "What's next" #3.
 * This is the function both the client-worker adapter and the
 * RapidTool-Backend NEST_LAYOUT job runner call — same isomorphism
 * requirement as the DXF parser (root CLAUDE.md Invariant 1).
 */
import type { NestResult, Part, SheetConfig } from '../types';

export function nestBLF(_parts: Part[], _sheet: SheetConfig): NestResult {
  throw new Error('nestBLF: not implemented — Phase 1 spike, see docs/PRD.md §9.2');
}
