import { useMemo } from 'react';
import { Button, Card, Badge } from '@rapidtool/cad-ui';
import { AlertTriangle, CheckCircle2, Sparkles, Plus, Layers } from 'lucide-react';
import { useNestStore } from '@/stores/nestStore';
import { useStockSheet, useStockState } from '@/hooks/useStockSheet';
import { estimateRequiredSheets } from '@/utils/sheetCalculation';
import { NFP_AUTO_ROUTE_MAX_INSTANCES, requestedInstances } from '@/utils/nestRouting';
import { useNest } from '../hooks/useNest';

function formatSeconds(seconds: number): string {
  return seconds < 10 ? `${seconds.toFixed(1)} s` : `${Math.round(seconds)} s`;
}

export function NestStepContent() {
  const { status, error, generate, cancel, hasRunLayout } = useNest();
  const result = useNestStore((s) => s.result);
  // The first pass's layout so far: it hadn't ended, so the parts missing from it may still fit.
  const unfinished = useNestStore((s) => s.result !== null && s.resultUnfinished);
  const parts = useNestStore((s) => s.parts);
  // Store-global (src/stores/nestStore.ts) — a run started from Viewport2D's
  // or the Review step's own `useNest()` instance wouldn't otherwise show up
  // in this component's own `status`.
  const isNestingGlobally = useNestStore((s) => s.isNesting);
  const runFinish = useNestStore((s) => s.runFinish);
  // Selector (config fields only, not the store's action functions) instead
  // of a whole-store subscription — re-renders only when a value this
  // component actually reads changes, not on every store update.
  const sheet = useStockState();
  const isStrip = sheet.stockMode === 'strip';
  const stripPlacements = isStrip ? (result?.sheets[0]?.placements ?? null) : null;
  const stockSheet = useStockSheet(stripPlacements);

  const totalRequested = useMemo(() => requestedInstances(parts), [parts]);

  // A manual override: forces `nestBLF` regardless of job size. Store-global
  // so Viewport2D's and Review's re-nest buttons honour it too — `useNest`
  // resolves the engine itself (src/utils/nestRouting.ts).
  const fastNest = useNestStore((s) => s.fastNest);
  const setFastNest = useNestStore((s) => s.setFastNest);

  const estimatedSheets = useMemo(
    () => estimateRequiredSheets(parts, sheet, result),
    [parts, sheet, result],
  );

  const isPartial = result && result.placed < result.requested && !unfinished;
  const isFull = result && result.placed === result.requested && result.placed > 0;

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
        <Button className="w-full" onClick={() => generate()}>
          {result ? 'Re-Nest' : 'Nest'}
        </Button>
      )}

      {!isNestingGlobally && (
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
          <input
            type="checkbox"
            checked={fastNest}
            onChange={(e) => setFastNest(e.target.checked)}
            className="accent-primary"
          />
          Fast Nest (skip precise placement — use the quicker engine)
        </label>
      )}
      {!isNestingGlobally && !fastNest && totalRequested > NFP_AUTO_ROUTE_MAX_INSTANCES && (
        <p className="text-[11px] text-muted-foreground">
          This batch ({totalRequested} parts) is large enough to use the faster engine automatically.
        </p>
      )}

      {isNestingGlobally && (
        <p className="text-xs text-muted-foreground animate-pulse">
          {unfinished && result
            ? `Placing parts… ${result.placed} of ${result.requested} placed so far, kept if you stop.`
            : hasRunLayout
              ? 'Improving… the best layout so far is shown, and kept if you stop.'
              : 'Nesting… running in the background worker, safe to cancel.'}
        </p>
      )}
      {status === 'cancelled' && !(unfinished && result) && (
        <p className="text-xs text-muted-foreground">
          {hasRunLayout ? 'Stopped — kept the best layout found so far.' : 'Nest cancelled.'}
        </p>
      )}
      {unfinished && result && !isNestingGlobally && (
        <Card className="p-3.5 space-y-2.5 bg-muted/30 border-border">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-foreground">Stopped while placing parts</span>
            <Badge variant="secondary" className="text-[10px] font-mono">
              {result.placed} / {result.requested} placed
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            The layout keeps the {result.placed} parts placed so far. The other {result.requested - result.placed} aren't placed yet — nest again to place them.
          </p>
        </Card>
      )}
      {runFinish && result && !isNestingGlobally && (
        <p className="text-xs text-muted-foreground">
          {runFinish.reason === 'converged'
            ? `Finished in ${formatSeconds(runFinish.seconds)} — no further improvement found.`
            : `Finished in ${formatSeconds(runFinish.seconds)} at the time budget — this is the best layout found.`}
        </p>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}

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
            {isStrip
              ? sheet.stripLength !== null
                ? `could not fit on the ${sheet.stripLength} mm of coil available — raise or remove the length limit in Sheet Setup.`
                : 'could not fit across the coil — check the coil width in Sheet Setup.'
              : `could not fit on the current sheet allocation (${sheet.sheetCount} sheet${sheet.sheetCount === 1 ? '' : 's'}).`}
          </p>

          {!isStrip && (
          <div className="pt-1 space-y-2">
            <Button
              className="w-full text-xs gap-1.5 h-8 bg-primary text-primary-foreground hover:bg-primary/90 font-medium cursor-pointer"
              onClick={() => generate(estimatedSheets)}
              title={`Provision ${estimatedSheets} sheets and re-run nest`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Auto-Add Sheets ({estimatedSheets} Total) & Re-Nest</span>
            </Button>

            <Button
              variant="outline"
              className="w-full text-xs gap-1.5 h-8 border-border hover:bg-secondary cursor-pointer"
              onClick={() => generate(sheet.sheetCount + 1)}
              title="Add 1 additional sheet and re-nest"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>+1 Sheet ({sheet.sheetCount + 1} Total) & Re-Nest</span>
            </Button>
          </div>
          )}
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
            {isStrip
              ? `Successfully placed all ${result.placed} parts on the strip.`
              : `Successfully placed all ${result.placed} parts across ${result.sheets.length} sheet${result.sheets.length === 1 ? '' : 's'}.`}
          </p>
          <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-mono pt-0.5">
            <Layers className="h-3 w-3 text-primary" />
            <span>
              {isStrip
                ? `${stockSheet.width} mm of coil used`
                : `${result.sheets.length} sheet${result.sheets.length === 1 ? '' : 's'} utilized`}{' '}
              · Proceed to Review
            </span>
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
          {isStrip ? (
            <div className="flex items-center justify-between">
              <span>Coil width:</span>
              <span className="font-mono font-medium text-foreground">{sheet.stripWidth} mm</span>
            </div>
          ) : (
          <div className="flex items-center justify-between">
            <span>Configured sheets:</span>
            <span className="font-mono font-medium text-foreground">{sheet.sheetCount}</span>
          </div>
          )}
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
