import { useNest } from '../hooks/useNest';

export function NestStepContent() {
  const { status, error, generate } = useNest();

  return (
    <div className="p-4 space-y-3">
      <button
        type="button"
        onClick={generate}
        disabled={status === 'running'}
        className="w-full py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
      >
        {status === 'running' ? 'Nesting…' : 'Nest'}
      </button>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {status === 'success' && <p className="text-xs text-muted-foreground">Nest complete — see Review.</p>}
    </div>
  );
}
