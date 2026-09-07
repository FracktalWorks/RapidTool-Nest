/**
 * Viewport2D — flat sheet-layout viewer (docs/PRD.md §7 step 5). Phase 0
 * placeholder; real SVG/canvas pan-zoom rendering of a NestResult is Phase 1.
 * Promote to cad-ui only once a second RapidTool product wants a 2D layout
 * viewer too (packages/cad-ui/CLAUDE.md).
 */
import { useShallow } from 'zustand/react/shallow';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';

export function Viewport2D() {
  const partCount = useNestStore((s) => s.parts.length);
  const result = useNestStore((s) => s.result);
  const { width, height } = useSheetStore(useShallow((s) => ({ width: s.width, height: s.height })));

  return (
    <div className="w-full h-full flex items-center justify-center bg-secondary/30">
      <div className="text-center text-muted-foreground max-w-sm px-6">
        <p className="text-sm font-medium text-foreground mb-1">2D viewport — not built yet</p>
        <p className="text-xs">
          {partCount} part{partCount === 1 ? '' : 's'} imported · sheet {width}×{height} mm
          {result ? ` · last nest: ${result.placed}/${result.requested} placed` : ''}
        </p>
        <p className="text-xs mt-2">Real sheet rendering lands in Phase 1 (PROGRESS.md).</p>
      </div>
    </div>
  );
}
