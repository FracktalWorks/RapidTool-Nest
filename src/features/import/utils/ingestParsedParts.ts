/**
 * Shared "turn one parsed DXF file into stored parts + classified messages"
 * step — previously repeated near-verbatim three times in
 * `ImportStepContent.tsx` (`handleFiles`, `reparseAllFiles`,
 * `handleLoadFixtures`), each independently building the same
 * `{id, sourceFileName, bbox, quantity, rotationAllowed}` meta object per
 * extracted part and running the same "no parts + has warnings -> treat as
 * errors" classification. One shared helper means the next field added
 * alongside `holes`/`bendLines` only needs updating in one place.
 */
import type { Part, Point, Polygon } from '@rapidtool/nest-core';
import type { PartMeta } from '@/stores/nestStore';

type AddPart = (meta: PartMeta, outline: Polygon, holes?: Polygon[], bendLines?: { start: Point; end: Point }[]) => void;

export interface IngestResult {
  errors: string[];
  warnings: string[];
}

/**
 * Adds every part in `extractedParts` via `addPart`, then classifies
 * `fileWarnings` as errors (if nothing from this file placed at all — the
 * user needs to know the whole file failed, not just see a warning they
 * might miss) or warnings (partial success — real parts came out, these are
 * advisory). `resolveConfig`, when given, overrides each part's own
 * quantity/rotation (used by re-parse, which restores the user's existing
 * settings for a file instead of resetting them to the freshly-parsed
 * defaults).
 */
export function ingestParsedParts(
  fileName: string,
  extractedParts: Part[],
  fileWarnings: string[],
  addPart: AddPart,
  resolveConfig?: (part: Part) => { quantity: number; rotationAllowed: Part['rotationAllowed'] },
): IngestResult {
  for (const part of extractedParts) {
    const config = resolveConfig?.(part) ?? { quantity: part.quantity, rotationAllowed: part.rotationAllowed };
    addPart(
      {
        id: part.id,
        sourceFileName: part.sourceFileName,
        bbox: part.bbox,
        quantity: config.quantity,
        rotationAllowed: config.rotationAllowed,
      },
      part.outline,
      part.holes,
      part.bendLines,
    );
  }

  if (extractedParts.length === 0 && fileWarnings.length > 0) {
    return { errors: fileWarnings.map((w) => `${fileName}: ${w}`), warnings: [] };
  }
  return { errors: [], warnings: fileWarnings.map((w) => `${fileName}: ${w}`) };
}
