import { Button } from '@rapidtool/cad-ui';
import { useNest } from '../hooks/useNest';

export function NestStepContent() {
  const { status, error, generate } = useNest();

  return (
    <div className="p-4 space-y-3">
      <Button className="w-full" onClick={generate} disabled={status === 'running'}>
        {status === 'running' ? 'Nesting…' : 'Nest'}
      </Button>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {status === 'success' && <p className="text-xs text-muted-foreground">Nest complete — see Review.</p>}
    </div>
  );
}
