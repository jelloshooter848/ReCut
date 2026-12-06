import React, { useEffect, useRef, useState } from 'react';

export interface TextFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'size'> {
  value: string;
  onChange: (value: string) => void;
  /** Called on Enter/blur with the final value (when commitOnBlur). */
  onCommit?: (value: string) => void;
  /** Called when Escape cancels an in-progress edit. */
  onCancel?: () => void;
  /** Keep local state while typing; only call onChange on Enter/blur. */
  commitOnBlur?: boolean;
  size?: 'sm' | 'md';
  invalid?: boolean;
  selectOnFocus?: boolean;
}

export function TextField({ value, onChange, onCommit, onCancel, commitOnBlur, size = 'md', invalid, selectOnFocus, className = '', onKeyDown, onBlur, onFocus, ...rest }: TextFieldProps) {
  const [local, setLocal] = useState(value);
  // Tracks whether Enter or Escape already resolved the edit before blur fires (#179 section 9).
  const closingOutcome = useRef<'commit' | 'cancel' | null>(null);
  useEffect(() => { setLocal(value); }, [value]);
  const commit = (v: string) => { if (commitOnBlur) onChange(v); onCommit?.(v); };
  return (
    <input
      type="text"
      data-dialog-escape={commitOnBlur ? 'local' : undefined}
      className={['input', size === 'sm' ? 'input-sm' : '', invalid ? 'invalid' : '', className].filter(Boolean).join(' ')}
      value={commitOnBlur ? local : value}
      spellCheck={false}
      onChange={(e) => { setLocal(e.target.value); if (!commitOnBlur) onChange(e.target.value); }}
      onFocus={(e) => { closingOutcome.current = null; if (selectOnFocus) e.currentTarget.select(); onFocus?.(e); }}
      onBlur={(e) => {
        const outcome = closingOutcome.current;
        closingOutcome.current = null;
        if (outcome === null) commit(e.currentTarget.value);
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          closingOutcome.current = 'commit';
          commit(e.currentTarget.value);
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closingOutcome.current = 'cancel';
          setLocal(value);
          onCancel?.();
          e.currentTarget.blur();
        }
        onKeyDown?.(e);
      }}
      {...rest}
    />
  );
}
