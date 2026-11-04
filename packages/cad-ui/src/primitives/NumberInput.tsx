/**
 * NumberInput - Specialized numeric input with axis color support
 * 
 * Used throughout transform/position controls with consistent styling.
 * Standalone component with inline styles - no external CSS dependencies.
 * 
 * @module @rapidtool/cad-ui/primitives
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '../utils/utils';

export type AxisColor = 'x' | 'y' | 'z' | 'none';

// CSS-variable-first, same defensive fallback pattern already used
// correctly elsewhere in this package (e.g. sidebar/SidebarIcon.tsx) — the
// hex only renders if the variable is genuinely undefined. `none` matters
// in practice: it's the only value Nest itself ever actually uses (it never
// sets `axis` to 'x'/'y'/'z' — this app has no 3D coordinate concept), and
// was previously a raw, non-theme-aware hex with no var() wrapper at all —
// the one genuine "hardcoded color" violation this package's own forbidden-
// imports rule exists to catch, found via a full-codebase audit (session
// 29). Routed through the app's real `--muted-foreground` token so a
// NumberInput label now actually follows dark/light theme like the rest of
// the app's muted text, instead of staying a fixed gray regardless of theme.
const AXIS_COLORS: Record<AxisColor, string> = {
  x: 'var(--number-input-axis-x, #ef4444)', // red-500
  y: 'var(--number-input-axis-y, #22c55e)', // green-500
  z: 'var(--number-input-axis-z, #3b82f6)', // blue-500
  none: 'hsl(var(--muted-foreground, 215.4 16.3% 46.9%))',
};

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  label: {
    fontSize: '10px',
    fontFamily: 'monospace',
    fontWeight: 500,
  },
  inputWrapper: {
    position: 'relative',
  },
  input: {
    height: '28px',
    padding: '4px 8px',
    fontSize: '11px',
    fontFamily: 'monospace',
    border: '1px solid var(--border, #e5e7eb)',
    borderRadius: '4px',
    backgroundColor: 'var(--input-bg, #ffffff)',
    color: 'var(--input-text, #1f2937)',
    outline: 'none',
    width: '100%',
  },
  unit: {
    position: 'absolute',
    right: '8px',
    top: '50%',
    transform: 'translateY(-50%)',
    fontSize: '10px',
    color: 'hsl(var(--muted-foreground, 220 9% 46%))',
    pointerEvents: 'none',
  },
};

export interface NumberInputProps {
  /** Current value */
  value: number;
  /** Change handler */
  onChange: (value: number) => void;
  /** Input label */
  label?: string;
  /** Axis for color styling */
  axis?: AxisColor;
  /** Decimal places for display */
  decimals?: number;
  /** Step increment */
  step?: number;
  /** Minimum value */
  min?: number;
  /** Maximum value */
  max?: number;
  /** Additional class names */
  className?: string;
  /** Unit suffix to display */
  unit?: string;
  /** Whether input is disabled */
  disabled?: boolean;
}

/**
 * Numeric input with axis-aware color styling
 */
export const NumberInput: React.FC<NumberInputProps> = ({
  value,
  onChange,
  label,
  axis = 'none',
  decimals = 1,
  step = 0.5,
  min,
  max,
  className,
  unit,
  disabled = false,
}) => {
  // Deriving the displayed string straight from `value.toFixed(decimals)` on
  // every render made typing feel "strict" — the input is fully controlled,
  // so React force-sets `input.value` to that freshly-rounded string after
  // every keystroke, and browsers reset the caret to the end whenever the
  // assigned value differs from what's currently there. Since `toFixed`
  // *rounds* (not truncates), it very often does differ mid-type — typing
  // "10.25" with `decimals=1` snaps to "10.3" the instant the "5" lands,
  // throwing the cursor to the far right exactly as reported. Keeping the
  // editable text as local state — synced from `value` only while the input
  // isn't focused, and only reformatted to canonical precision on blur —
  // means what's on screen while typing is always exactly what was typed,
  // never a reformatted stand-in.
  const [text, setText] = useState(() => value.toFixed(decimals));
  const isFocused = useRef(false);

  useEffect(() => {
    if (!isFocused.current) setText(value.toFixed(decimals));
  }, [value, decimals]);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      setText(raw);
      const parsed = parseFloat(raw);
      if (!Number.isNaN(parsed)) onChange(parsed);
    },
    [onChange],
  );

  const handleFocus = useCallback(() => {
    isFocused.current = true;
  }, []);

  const handleBlur = useCallback(() => {
    isFocused.current = false;
    const parsed = parseFloat(text);
    const numValue = Number.isNaN(parsed) ? 0 : parsed;
    setText(numValue.toFixed(decimals));
    onChange(numValue);
  }, [text, decimals, onChange]);

  const labelColor = AXIS_COLORS[axis];

  return (
    <div style={styles.container} className={cn(className)}>
      {label && (
        <label style={{ ...styles.label, color: labelColor }}>
          {label}
        </label>
      )}
      <div style={styles.inputWrapper}>
        <input
          type="number"
          value={text}
          onChange={handleChange}
          onFocus={handleFocus}
          onBlur={handleBlur}
          style={unit ? { ...styles.input, paddingRight: '32px' } : styles.input}
          step={step}
          min={min}
          max={max}
          disabled={disabled}
        />
        {unit && <span style={styles.unit}>{unit}</span>}
      </div>
    </div>
  );
};

export default NumberInput;
