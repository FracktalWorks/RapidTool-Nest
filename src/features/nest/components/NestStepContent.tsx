import { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Button, Card, Badge } from '@rapidtool/cad-ui';
import { AlertTriangle, CheckCircle2, Sparkles, Plus, Layers } from 'lucide-react';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore, type SheetState } from '@/stores/sheetStore';
import { estimateRequiredSheets } from '@/utils/sheetCalculation';
import { nestUnits } from '@/utils/nestUnits';
import { calculateJobMetrics } from '@/utils/nestMetrics';
import type { NestResult } from '@rapidtool/nest-core';
import { useNest } from '../hooks/useNest';

/**
 * Pure, store-independent version of the tight-fit crop computation —
 * reused from the result/sheet values `applyTightFitAfterNest` reads
 * directly off the store. See that function's own comment for why this
 * runs automatically now instead of waiting for a manual click.
 */
function computeTightFit(result: NestResult | null, sheet: SheetState): { width: number; height: number } | null {
  const jobMetrics = calculateJobMetrics(result, sheet);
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
}

/**
 * Auto-applies the tight-fit crop right after a nest completes, so a sheet
 * never displays a full-span empty band on either axis without the user
 * having to notice and click a fix. Reads store state directly (not React
 * props/state) since this runs immediately after `await generate(...)`
 * resolves, before any re-render. Caller must only invoke this after
 * confirming `generate()`'s own run actually completed (see its call site).
 */
function applyTightFitAfterNest(): void {
  const result = useNestStore.getState().result;
  const sheet = useSheetStore.getState();
  const tightFit = computeTightFit(result, sheet);
  if (!tightFit) return;
  // Placements don't move, only the reported boundary shrinks to hug them —
  // the result stays valid. applyTightenedSheetSize() nulls nestStore.result
  // via AppShell's invalidation subscription same as updateSheet() would;
  // restoring it right after avoids re-nesting a layout that hasn't changed.
  useSheetStore.getState().applyTightenedSheetSize({ width: tightFit.width, height: tightFit.height });
  useNestStore.getState().setResult(result);
}

/**
 * Above this many requested instances, `nestNFP` is no longer auto-routed
 * to by default — its own multi-start search (Phase 2/3) is real time
 * well-spent for a typical shop job (a real 31-part job: ~3s end to end,
 * post Phase 1's clipper2-wasm swap), but its cost grows with instance
 * count in a way `nestBLF`'s shelf-packing doesn't, and nothing has
 * benchmarked this auto-routing choice past the real jobs seen so far.
 * Revisit once real usage data exists for jobs in this size range, per
 * root `CLAUDE.md`'s own "benchmark real job sizes before deciding" note —
 * this is a starting threshold, not a derived optimum.
 */
const NFP_AUTO_ROUTE_MAX_INSTANCES = 40;

export function NestStepContent() {
  const { status, error, generate, cancel } = useNest();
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

  // Counted in nesting units — a nest-sheet export is one rigid block to the
  // engine (src/utils/rigidGroups.ts), not its dozens of member parts.
  const totalRequested = useMemo(
    () => nestUnits(parts).reduce((sum, p) => sum + Math.max(0, p.quantity), 0),
    [parts],
  );

  // Fast Nest is a manual OVERRIDE, not the primary choice anymore —
  // `nestNFP` auto-routes in by default for jobs at or under
  // `NFP_AUTO_ROUTE_MAX_INSTANCES` (real jobs this size are already fast
  // enough post Phase 1-3, and `nestNFP` finds placements `nestBLF`'s
  // shelf/hull model structurally cannot — see this step's own CLAUDE.md
  // Compute Architecture section and `packages/nest-core/CLAUDE.md`).
  // Checking it forces the faster `nestBLF` path regardless of job size,
  // for a user who wants speed over placement quality on a given run.
  // Local, not store-global: a per-click choice for this step's own
  // button(s) only — `Viewport2D`'s live preview and Review's own re-nest
  // must stay on their own independent defaults regardless, since the
  // preview in particular reruns on every input change and can't afford
  // `nestNFP`'s cost there even on a small job.
  const [fastNest, setFastNest] = useState(false);
  const algorithm: 'blf' | 'nfp' | undefined = fastNest
    ? 'blf'
    : totalRequested > 0 && totalRequested <= NFP_AUTO_ROUTE_MAX_INSTANCES
      ? 'nfp'
      : undefined;

  const estimatedSheets = useMemo(
    () => estimateRequiredSheets(parts, sheet, result),
    [parts, sheet, result],
  );

  const isPartial = result && result.placed < result.requested;
  const isFull = result && result.placed === result.requested && result.placed > 0;

  // Scoped to this step's own `generate()` calls, not the shared `useNest()`
  // hook — Viewport2D's live preview and Review's re-nest must not
  // auto-shrink the sheet while the user is still configuring earlier
  // steps. Only tightens when `generate()` reports its own run actually
  // committed a full, non-stale result (see useNest.ts) — a guarded-out
  // double-click or a partial/no-solution result must not shrink the sheet.
  const generateAndTighten = async (sheetCountOverride?: number, algo?: 'blf' | 'nfp') => {
    const completed = await generate(sheetCountOverride, algo);
    if (completed) applyTightFitAfterNest();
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
        <Button className="w-full" onClick={() => generateAndTighten(undefined, algorithm)}>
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
          Nesting… running in the background worker, safe to cancel.
        </p>
      )}
      {status === 'cancelled' && (
        <p className="text-xs text-muted-foreground">Nest cancelled.</p>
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
            could not fit on the current sheet allocation ({sheet.sheetCount} sheet{sheet.sheetCount === 1 ? '' : 's'}).
          </p>

          <div className="pt-1 space-y-2">
            <Button
              className="w-full text-xs gap-1.5 h-8 bg-primary text-primary-foreground hover:bg-primary/90 font-medium cursor-pointer"
              onClick={() => generateAndTighten(estimatedSheets, algorithm)}
              title={`Provision ${estimatedSheets} sheets and re-run nest`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Auto-Add Sheets ({estimatedSheets} Total) & Re-Nest</span>
            </Button>

            <Button
              variant="outline"
              className="w-full text-xs gap-1.5 h-8 border-border hover:bg-secondary cursor-pointer"
              onClick={() => generateAndTighten(sheet.sheetCount + 1, algorithm)}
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
