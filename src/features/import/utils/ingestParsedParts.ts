/**
 * Shared "turn one parsed DXF file into part entries + classified messages"
 * step — previously repeated near-verbatim three times in
 * `ImportStepContent.tsx` (`handleFiles`, `reparseAllFiles`,
 * `handleLoadFixtures`), each independently building the same
 * `{id, sourceFileName, bbox, quantity, rotationAllowed}` meta object per
 * extracted part and running the same "no parts + has warnings -> treat as
 * errors" classification. One shared helper means the next field added
 * alongside `holes`/`bendLines` only needs updating in one place.
 *
 * Returns entries rather than calling a store action directly: importing a
 * 10-20 file batch used to call `nestStore.addPart` once per extracted part,
 * each call its own Zustand `set()` — triggering a full re-render (and a
 * non-memoized `PartThumbnail` SVG rebuild for every part already in the
 * list, not just the new one) per part, during a single import. Collecting
 * entries here lets every caller accumulate across the whole file batch and
 * commit via `nestStore.addParts` exactly once.
 */
import type { BendLine, Part, Polygon } from '@rapidtool/nest-core';
import type { PartMeta } from '@/stores/nestStore';

export interface PartEntry {
  meta: PartMeta;
  outline: Polygon;
  holes?: Polygon[];
  bendLines?: BendLine[];
}

export interface IngestResult {
  errors: string[];
  warnings: string[];
  entries: PartEntry[];
}

/**
 * Builds one `PartEntry` per part in `extractedParts`, then classifies
 * `fileWarnings` as errors (if nothing from this file placed at all — the
 * user needs to know the whole file failed, not just see a warning they
 * might miss) or warnings (partial success — real parts came out, these are
 * advisory). `resolveConfig`, when given, overrides a part's own
 * quantity/rotation wherever it returns settings (used by re-parse, which
 * restores the user's existing settings for each part it can match instead
 * of resetting them to the freshly-parsed defaults).
 */
export function ingestParsedParts(
  fileName: string,
  extractedParts: Part[],
  fileWarnings: string[],
  resolveConfig?: (part: Part, index: number) => { quantity: number; rotationAllowed: Part['rotationAllowed'] } | undefined,
): IngestResult {
  const entries: PartEntry[] = extractedParts.map((part, index) => {
    const config = resolveConfig?.(part, index) ?? { quantity: part.quantity, rotationAllowed: part.rotationAllowed };
    return {
      meta: {
        id: part.id,
        sourceFileName: part.sourceFileName,
        bbox: part.bbox,
        quantity: config.quantity,
        rotationAllowed: config.rotationAllowed,
      },
      outline: part.outline,
      holes: part.holes,
      bendLines: part.bendLines,
    };
  });

  if (extractedParts.length === 0 && fileWarnings.length > 0) {
    return { errors: fileWarnings.map((w) => `${fileName}: ${w}`), warnings: [], entries };
  }
  return { errors: [], warnings: fileWarnings.map((w) => `${fileName}: ${w}`), entries };
}
