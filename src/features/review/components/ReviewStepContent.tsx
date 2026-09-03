import { useNestStore } from '@/stores/nestStore';

export function ReviewStepContent() {
  const result = useNestStore((s) => s.result);

  if (!result) {
    return <div className="p-4 text-sm text-muted-foreground">Run Nest first.</div>;
  }

  if (result.failureReason) {
    return (
      <div className="p-4 text-sm space-y-1">
        <p className="text-destructive font-medium">
          {result.failureReason === 'plate_too_small'
            ? 'Sheet is too small for the parts requested.'
            : 'No solution found — try increasing sheet size or reducing part count.'}
        </p>
        <p className="text-muted-foreground">{result.placed} of {result.requested} parts placed.</p>
      </div>
    );
  }

  return (
    <div className="p-4 text-sm space-y-1">
      <p className="text-foreground">{result.sheets.length} sheet(s) used.</p>
      <p className="text-muted-foreground">
        {result.placed === result.requested
          ? 'All parts placed.'
          : `${result.placed} of ${result.requested} parts placed.`}
      </p>
    </div>
  );
}
