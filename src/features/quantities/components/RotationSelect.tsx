import { ROTATION_MODES, rotationAllowedFor, rotationMode } from '../hooks/useQuantities';

export function RotationSelect({
  value,
  onChange,
  className = '',
}: {
  value: number[] | 'free';
  onChange: (rotationAllowed: number[] | 'free') => void;
  className?: string;
}) {
  const mode = rotationMode(value);
  return (
    <select
      aria-label="Rotation"
      value={mode}
      title={ROTATION_MODES.find((m) => m.value === mode)?.detail}
      onChange={(e) => onChange(rotationAllowedFor(e.target.value as typeof mode))}
      className={`h-7 rounded border border-border bg-card px-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary ${className}`}
    >
      {ROTATION_MODES.map((m) => (
        <option key={m.value} value={m.value} title={m.detail}>
          {m.label}
        </option>
      ))}
    </select>
  );
}
