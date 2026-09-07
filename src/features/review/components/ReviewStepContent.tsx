import { Badge, Card } from '@rapidtool/cad-ui';
import { useNestStore } from '@/stores/nestStore';

export function ReviewStepContent() {
  const result = useNestStore((s) => s.result);

  if (!result) {
    return <div className="p-4 text-sm text-muted-foreground">Run Nest first.</div>;
  }

  if (result.failureReason) {
    return (
      <div className="p-4">
        <Card className="p-3 space-y-1.5 bg-destructive/5 border-destructive/30">
          <div className="flex items-center gap-2">
            <Badge variant="destructive">
              {result.failureReason === 'plate_too_small' ? 'Plate too small' : 'No solution'}
            </Badge>
          </div>
          <p className="text-xs text-destructive">
            {result.failureReason === 'plate_too_small'
              ? 'Sheet is too small for the parts requested.'
              : 'No solution found — try increasing sheet size or reducing part count.'}
          </p>
          <p className="text-xs text-muted-foreground">
            {result.placed} of {result.requested} parts placed.
          </p>
        </Card>
      </div>
    );
  }

  const allPlaced = result.placed === result.requested;

  return (
    <div className="p-4">
      <Card className={`p-3 space-y-1.5 ${allPlaced ? 'bg-primary/5 border-primary/30' : 'bg-amber-500/5 border-amber-500/30'}`}>
        <div className="flex items-center gap-2">
          <Badge variant={allPlaced ? 'default' : 'secondary'}>
            {allPlaced ? 'All parts placed' : `${result.placed} of ${result.requested} placed`}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {result.sheets.length} sheet{result.sheets.length === 1 ? '' : 's'} used.
        </p>
      </Card>
    </div>
  );
}
