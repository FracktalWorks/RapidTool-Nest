/**
 * useNest — the compute-hook for Step 4 (src/features/CLAUDE.md's
 * "Compute-hook pattern"). Not implemented yet: nestBLF in @rapidtool/
 * nest-core throws until Phase 1's algorithm spike lands, and the
 * client-worker / backend-job path split (root CLAUDE.md "Compute
 * architecture") doesn't exist yet either — this is a straight synchronous
 * call for now so the rest of the shell has something to wire against.
 */
import { useCallback, useState } from 'react';
import { nestBLF } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { geometryCache } from '@/stores/geometryCache';

type Status = 'idle' | 'running' | 'success' | 'error';

export function useNest() {
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const parts = useNestStore((s) => s.parts);
  const setResult = useNestStore((s) => s.setResult);
  const sheet = useSheetStore((s) => ({
    width: s.width,
    height: s.height,
    spacing: s.spacing,
    sheetCount: s.sheetCount,
  }));

  const generate = useCallback(() => {
    if (parts.length === 0) {
      setStatus('error');
      setError('No parts imported.');
      return;
    }
    if (!parts.some((p) => p.quantity > 0)) {
      setStatus('error');
      setError('All quantities are zero.');
      return;
    }

    setStatus('running');
    setError(null);
    try {
      const fullParts = parts.map((meta) => ({
        ...meta,
        outline: geometryCache.get(meta.id) ?? [],
      }));
      const result = nestBLF(fullParts, sheet);
      setResult(result);
      setStatus('success');
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [parts, sheet, setResult]);

  return { status, error, generate };
}
