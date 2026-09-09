import { Button } from '@rapidtool/cad-ui';
import { useNest } from '../hooks/useNest';

export function NestStepContent() {
  const { status, error, generate, cancel } = useNest();

  return (
    <div className="p-4 space-y-3">
      {status === 'running' ? (
        <Button className="w-full" variant="outline" onClick={cancel}>
          Cancel
        </Button>
      ) : (
        <Button className="w-full" onClick={generate}>
          Nest
        </Button>
      )}
      {status === 'running' && (
        <p className="text-xs text-muted-foreground">Nesting… running in the background, safe to cancel.</p>
      )}
      {status === 'cancelled' && <p className="text-xs text-muted-foreground">Nest cancelled.</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}
      {status === 'success' && <p className="text-xs text-muted-foreground">Nest complete — see Review.</p>}
    </div>
  );
}
