/**
 * Click-to-view overlay for one uploaded DXF: the whole file drawn large,
 * exactly as it is, plus what was read from it. Same hand-rolled modal shape
 * as CutTicketModal (no shared Dialog primitive exists in cad-ui yet).
 */
import { useMemo } from 'react';
import { X } from 'lucide-react';
import { Button } from '@rapidtool/cad-ui';
import type { PartMeta } from '@/stores/nestStore';
import { FileDrawing } from '@/components/FileDrawing';
import { fileExtent, fileShapes } from '../utils/groupPartsByFile';

interface FileDetailModalProps {
  fileName: string | null;
  parts: PartMeta[];
  onClose: () => void;
}

function formatRotation(rotationAllowed: number[] | 'free'): string {
  if (rotationAllowed === 'free') return '90° + square-up';
  if (rotationAllowed.length <= 1) return 'None (0°)';
  return rotationAllowed.map((d) => `${d}°`).join(' / ');
}

export function FileDetailModal({ fileName, parts, onClose }: FileDetailModalProps) {
  const shapes = useMemo(() => fileShapes(parts), [parts]);
  if (!fileName || parts.length === 0) return null;

  const { width, height } = fileExtent(shapes);
  const holes = shapes.reduce((n, s) => n + (s.holes?.length ?? 0), 0);
  const bends = shapes.reduce((n, s) => n + (s.bendLines?.length ?? 0), 0);
  const single = parts.length === 1 ? parts[0] : null;

  const stats: [string, string][] = [
    ['Dimensions', `${width.toFixed(1)} × ${height.toFixed(1)} mm`],
    ['Parts', String(parts.length)],
    ['Holes', String(holes)],
    ['Bend lines', String(bends)],
    ...(single
      ? ([
          ['Quantity', String(single.quantity)],
          ['Rotation allowed', formatRotation(single.rotationAllowed)],
        ] as [string, string][])
      : []),
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <p className="truncate text-sm font-semibold" title={fileName}>
            {fileName}
          </p>
          <Button variant="ghost" size="icon" onClick={onClose} className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex min-h-0 flex-1 items-center justify-center bg-background p-4">
          <FileDrawing shapes={shapes} className="h-[60vh] w-full" />
        </div>

        <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border p-4 text-sm sm:grid-cols-3">
          {stats.map(([label, value]) => (
            <div key={label}>
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="font-medium tabular-nums">{value}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
