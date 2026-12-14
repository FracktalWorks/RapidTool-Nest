/**
 * Computes the "Pre-Nest Preview" `Viewport2D` shows before a real
 * `NestResult` exists, via the same `runNestInWorker` the real Step 4 Nest
 * uses (root CLAUDE.md's compute architecture: heavy nest compute belongs
 * in the worker, not the render path). Debounced against rapid input
 * changes (e.g. dragging a spacing field); an in-flight run is cancelled
 * if inputs change again before it resolves.
 *
 * Every committed result is tagged with the input signature it was computed
 * for, and the hook only ever returns placements whose signature matches
 * the *current* signature — never a layout computed for a previous sheet
 * size/spacing/part-set/rotation-setting, even mid-recompute.
 */
import { useEffect, useRef, useState } from 'react';
import type { Placement, SheetConfig } from '@rapidtool/nest-core';
import type { PartMeta } from '@/stores/nestStore';
import { buildFullParts } from '@/stores/buildFullParts';
import { runNestInWorker } from '@/features/nest/worker/runNestInWorker';

const PREVIEW_DEBOUNCE_MS = 250;

interface PreviewState {
  signature: string;
  placements: Placement[];
  isComputing: boolean;
}

const IDLE_STATE: PreviewState = { signature: '', placements: [], isComputing: false };

// Keyed on every field the worker run's result actually depends on, not
// just identity. The exact `quantity` is excluded deliberately, since the
// preview always forces a requested part's quantity to 1 regardless of the
// real value (see the `.filter`+`.map` below) — but WHETHER it's requested
// at all (`quantity > 0`) does change which parts are previewed, so that's
// a boolean in the key, not the raw number.
function partsKey(parts: PartMeta[]): string {
  return parts
    .map((p) => `${p.id}:${Array.isArray(p.rotationAllowed) ? p.rotationAllowed.join('-') : p.rotationAllowed}:${p.quantity > 0}`)
    .join(',');
}

type PreviewSheet = Pick<SheetConfig, 'width' | 'height' | 'spacing' | 'borderGap' | 'bendClearance'>;

/** `strip`: `sheet` is a strip (src/utils/stock.ts) — nested along its length, an open one sized to the preview's parts. */
export function usePreviewNest(parts: PartMeta[], sheet: PreviewSheet, enabled: boolean, strip = false) {
  const [state, setState] = useState<PreviewState>(IDLE_STATE);
  const cancelRef = useRef<(() => void) | null>(null);

  const signature = `${enabled}|${strip}|${partsKey(parts)}|${sheet.width}|${sheet.height}|${sheet.spacing}|${sheet.borderGap}|${sheet.bendClearance}`;

  // Mirrors the latest `parts`/`sheet` for the effect below to read without
  // depending on their identity — `quantity` isn't part of `signature` (the
  // preview always forces it to 1), so a quantity-only edit changes `parts`'
  // reference without changing anything the computation actually depends
  // on, and shouldn't cancel an in-flight run or restart the debounce. A
  // ref can't be written during render, so a plain unconditional effect
  // (no dependency array — runs after every commit) keeps it current.
  const latestRef = useRef({ parts, sheet, strip });
  useEffect(() => {
    latestRef.current = { parts, sheet, strip };
  });

  useEffect(() => {
    if (!enabled) {
      cancelRef.current?.();
      cancelRef.current = null;
      return;
    }

    // Belt-and-suspenders alongside `cancelRef.current?.()`: guards the
    // callbacks below against running after this effect was superseded.
    let supersededOrUnmounted = false;

    const debounceTimer = setTimeout(() => {
      if (supersededOrUnmounted) return;
      setState({ signature, placements: [], isComputing: true });

      const { parts: currentParts, sheet: currentSheet, strip: currentStrip } = latestRef.current;
      const previewParts = buildFullParts(currentParts.filter((p) => p.quantity > 0))
        .map((p) => ({ ...p, quantity: 1 }))
        .filter((p) => p.outline.length > 0);

      if (previewParts.length === 0) {
        setState({ signature, placements: [], isComputing: false });
        return;
      }

      const sheetConfig: SheetConfig = {
        width: currentSheet.width,
        height: currentSheet.height,
        spacing: Math.max(currentSheet.spacing, 1),
        borderGap: Math.max(currentSheet.borderGap, 0),
        sheetCount: 1,
        bendClearance: currentSheet.bendClearance,
      };

      const run = runNestInWorker(previewParts, sheetConfig, undefined, undefined, { strip: currentStrip });
      cancelRef.current = run.cancel;
      run.promise
        .then((res) => {
          if (supersededOrUnmounted) return;
          setState({ signature, placements: res.sheets[0]?.placements ?? [], isComputing: false });
        })
        .catch((err) => {
          if (supersededOrUnmounted) return;
          console.warn('Preview nest computation failed, falling back to an empty preview:', err);
          setState({ signature, placements: [], isComputing: false });
        })
        .finally(() => {
          cancelRef.current = null;
        });
    }, PREVIEW_DEBOUNCE_MS);

    return () => {
      supersededOrUnmounted = true;
      clearTimeout(debounceTimer);
      cancelRef.current?.();
      cancelRef.current = null;
    };
  }, [enabled, signature]);

  if (!enabled) return IDLE_STATE;
  const isStale = state.signature !== signature;
  return {
    placements: isStale ? [] : state.placements,
    isComputing: isStale || state.isComputing,
  };
}
