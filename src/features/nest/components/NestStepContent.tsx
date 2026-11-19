import { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Button, Card, Badge } from '@rapidtool/cad-ui';
import { AlertTriangle, CheckCircle2, Sparkles, Plus, Layers, Shrink } from 'lucide-react';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { estimateRequiredSheets } from '@/utils/sheetCalculation';
import { calculateJobMetrics } from '@/utils/nestMetrics';
import { useNest } from '../hooks/useNest';

export function NestStepContent() {
  const { status, error, generate, cancel } = useNest();
  // Manual opt-in only (no auto-routing) — the user's own explicit rollout
  // choice for the new NFP engine. Local, not store-global: this is a
  // per-click choice for the Nest step's own button(s), not a setting other
  // `useNest()` instances (Viewport2D's live preview, Review's own re-nest)
  // need to inherit — the preview in particular must stay on the fast
  // default regardless, since it reruns on every input change.
  const [precise, setPrecise] = useState(false);
  const algorithm = precise ? 'nfp' : undefined;
  const result = useNestStore((s) => s.result);
  const parts = useNestStore((s) => s.parts);
  // Store-global (src/stores/nestStore.ts) — a run started from Viewport2D's
  // or the Review step's own `useNest()` instance wouldn't otherwise show up
  // in this component's own `status`.
  const isNestingGlobally = useNestStore((s) => s.isNesting);
  // Selector (config fields only, not the store's action functions) instead
  // of a whole-store subscription — re-renders only when a value this
  // component actually reads changes, not on every store update.
  const sheet = useSheetStore(
    useShallow((s) => ({
      width: s.width,
      height: s.height,
      spacing: s.spacing,
      borderGap: s.borderGap,
      sheetCount: s.sheetCount,
      bendClearance: s.bendClearance,
    })),
  );

  const totalRequested = useMemo(
    () => parts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0),
    [parts],
  );

  const estimatedSheets = useMemo(
    () => estimateRequiredSheets(parts, sheet, result),
    [parts, sheet, result],
  );

  const isPartial = result && result.placed < result.requested;
  const isFull = result && result.placed === result.requested && result.placed > 0;

  // Grounded in the actual placed geometry (reuses the same true rotated/
  // translated bounds the remnant feature already computes — not a fresh
  // estimate), not a pre-nest guess: the tight crop line that contains
  // every real placement on every sheet in this job, with no full-span
  // empty band left on either axis. One global SheetConfig covers every
  // sheet in a multi-sheet job, so the crop must satisfy all of them —
  // hence the max() across sheets rather than per-sheet dimensions.
  const jobMetrics = useMemo(() => calculateJobMetrics(result ?? null, sheet), [result, sheet]);
  const tightFit = useMemo(() => {
    if (!jobMetrics || jobMetrics.sheets.length === 0) return null;
    let tightW = 0;
    let tightH = 0;
    for (const sm of jobMetrics.sheets) {
      if (!sm.remnant) return null;
      tightW = Math.max(tightW, sm.remnant.verticalCutX);
      tightH = Math.max(tightH, sm.remnant.horizontalCutY);
    }
    if (tightW <= 0 || tightH <= 0) return null;
    // Round up to a clean 10mm increment (shop-practical, matches the
    // rounding style of the existing Auto-Expand action) without ever
    // exceeding the sheet as currently configured.
    const roundedW = Math.min(sheet.width, Math.ceil(tightW / 10) * 10);
    const roundedH = Math.min(sheet.height, Math.ceil(tightH / 10) * 10);
    const shrinksEnough = roundedW <= sheet.width * 0.98 || roundedH <= sheet.height * 0.98;
    return shrinksEnough ? { width: roundedW, height: roundedH } : null;
  }, [jobMetrics, sheet.width, sheet.height]);

  const applyTightFit = () => {
    if (!tightFit) return;
    // The placements themselves don't move — only the reported sheet
    // boundary shrinks to hug them — so the just-computed NestResult is
    // still perfectly valid. updateSheet() below runs through AppShell's
    // cross-store subscription (src/CLAUDE.md's invalidation contract),
    // which nulls nestStore.result synchronously; restoring it right after
    // avoids a pointless re-nest of a layout that hasn't actually changed.
    const prevResult = useNestStore.getState().result;
    useSheetStore.getState().updateSheet({ width: tightFit.width, height: tightFit.height });
    useNestStore.getState().setResult(prevResult);
  };

  return (
    <div className="p-4 space-y-3.5">
      {/* Primary Nest Action Button — gated on the store-global flag, not
          this instance's own `status`, so this Cancel button also covers a
          run started from Viewport2D's "Run Nest" or Review's "Re-Nest"
          (cancel() stops whichever instance owns the run, see useNest.ts). */}
      {isNestingGlobally ? (
        <Button className="w-full" variant="outline" onClick={cancel}>
          Cancel Nesting
        </Button>
      ) : (
        <Button className="w-full" onClick={() => generate(undefined, algorithm)}>
          {result ? 'Re-Nest' : 'Nest'}
        </Button>
      )}

      {!isNestingGlobally && (
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
          <input
            type="checkbox"
            checked={precise}
            onChange={(e) => setPrecise(e.target.checked)}
            className="accent-primary"
          />
          Precise Nest (slower, tighter packing — true no-fit-polygon placement)
        </label>
      )}

      {isNestingGlobally && (
        <p className="text-xs text-muted-foreground animate-pulse">
          Nesting… running in the background worker, safe to cancel.
        </p>
      )}
      {status === 'cancelled' && (
        <p className="text-xs text-muted-foreground">Nest cancelled.</p>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}

      {/* Tighten Sheet to Fit — surfaced whenever the current sheet leaves a
          real full-span gap beyond the actual placed footprint, on either
          axis. Shown for both partial and full results (even a partial
          placement's real footprint is worth tightening to), hidden only
          while nesting. */}
      {tightFit && !isNestingGlobally && (
        <Card className="p-3 space-y-2 bg-primary/5 border-primary/20">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Shrink className="h-3.5 w-3.5 text-primary shrink-0" />
            <span>Sheet Leaves Unused Space</span>
          </div>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            Placed parts only need{' '}
            <span className="font-mono font-medium text-foreground">
              {tightFit.width} × {tightFit.height} mm
            </span>{' '}
            of this {sheet.width} × {sheet.height} mm sheet — tightening removes the empty band
            without moving any placed part.
          </p>
          <Button
            variant="outline"
            className="w-full text-xs gap-1.5 h-8 border-primary/40 hover:bg-primary/10 cursor-pointer"
            onClick={applyTightFit}
          >
            <Shrink className="h-3.5 w-3.5" />
            <span>Tighten Sheet to Fit ({tightFit.width} × {tightFit.height} mm)</span>
          </Button>
        </Card>
      )}

      {/* Partial Placement Action Card — hidden while ANY instance is
          nesting (global flag), not just this one, so it can't show
          alongside the Cancel button above during a run started elsewhere. */}
      {isPartial && !isNestingGlobally && (
        <Card className="p-3.5 space-y-3 bg-amber-500/10 border-amber-500/30">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
              <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                Partial Placement
              </span>
            </div>
            <Badge variant="secondary" className="text-[10px] font-mono">
              {result.placed} / {result.requested} placed
            </Badge>
          </div>

          <p className="text-xs text-muted-foreground leading-relaxed">
            <span className="font-medium text-foreground">
              {result.requested - result.placed} of {result.requested} parts
            </span>{' '}
            could not fit on the current sheet allocation ({sheet.sheetCount} sheet{sheet.sheetCount === 1 ? '' : 's'}).
          </p>

          <div className="pt-1 space-y-2">
            <Button
              className="w-full text-xs gap-1.5 h-8 bg-primary text-primary-foreground hover:bg-primary/90 font-medium cursor-pointer"
              onClick={() => generate(estimatedSheets, algorithm)}
              title={`Provision ${estimatedSheets} sheets and re-run nest`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Auto-Add Sheets ({estimatedSheets} Total) & Re-Nest</span>
            </Button>

            <Button
              variant="outline"
              className="w-full text-xs gap-1.5 h-8 border-border hover:bg-secondary cursor-pointer"
              onClick={() => generate(sheet.sheetCount + 1, algorithm)}
              title="Add 1 additional sheet and re-nest"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>+1 Sheet ({sheet.sheetCount + 1} Total) & Re-Nest</span>
            </Button>
          </div>
        </Card>
      )}

      {/* Complete Placement Success Card — same global-flag gating as above. */}
      {isFull && !isNestingGlobally && (
        <Card className="p-3.5 space-y-2 bg-primary/10 border-primary/30">
          <div className="flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />
            <span className="text-xs font-semibold text-primary">
              All Parts Placed
            </span>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Successfully placed all {result.placed} parts across {result.sheets.length} sheet{result.sheets.length === 1 ? '' : 's'}.
          </p>
          <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-mono pt-0.5">
            <Layers className="h-3 w-3 text-primary" />
            <span>{result.sheets.length} sheet{result.sheets.length === 1 ? '' : 's'} utilized · Proceed to Review</span>
          </div>
        </Card>
      )}

      {/* Pre-nest info if not yet nested — also hidden while a run started
          from a different instance is in flight, same as the result cards above. */}
      {!result && status === 'idle' && !isNestingGlobally && totalRequested > 0 && (
        <div className="rounded-md border border-border/60 bg-muted/20 p-2.5 text-xs space-y-1 text-muted-foreground">
          <div className="flex items-center justify-between">
            <span>Requested parts:</span>
            <span className="font-mono font-medium text-foreground">{totalRequested}</span>
          </div>
          <div className="flex items-center justify-between">
            <span>Configured sheets:</span>
            <span className="font-mono font-medium text-foreground">{sheet.sheetCount}</span>
          </div>
          {estimatedSheets > sheet.sheetCount && (
            <div className="text-[11px] text-amber-600 dark:text-amber-400 pt-1 border-t border-border/40">
              Note: Current batch may require ~{estimatedSheets} sheets to fit completely.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
