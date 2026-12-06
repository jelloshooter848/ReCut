import React, { useEffect, useRef, useState } from 'react';
import type { Rational } from '@shared/model';
import { formatTimecode, formatSequenceTimecode, parseTimecode, parseSequenceTimecode, expandTimecodeDigits, clamp } from '@shared/time';

export interface TimecodeFieldProps {
  /** Frames at `fps`. */
  value: number;
  fps: Rational;
  onChange: (frames: number) => void;
  onCommit?: (frames: number) => void;
  min?: number;
  max?: number;
  disabled?: boolean;
  /** Allow horizontal drag to scrub frames (default true). */
  scrub?: boolean;
  /** Pixels per frame when scrubbing (default 3). Shift = 10 frames per step. */
  pxPerFrame?: number;
  className?: string;
  title?: string;
  /**
   * Show and enter SMPTE drop-frame (HH:MM:SS;FF) at 29.97 / 59.94: the app-wide rule (default true). False forces
   * non-drop display and entry. Other rates are always non-drop.
   */
  dropIndicator?: boolean;
  /** Dim style for durations/secondary values. */
  tone?: 'playhead' | 'default';
  /** Accessible label for screen readers (falls back to title or "Timecode"). */
  ariaLabel?: string;
}

export { expandTimecodeDigits };

/**
 * Parse typed timecode text the way the field displays it. With `dropIndicator` (the default) this is the
 * app-wide rule, parseSequenceTimecode: at 29.97 / 59.94 the field shows drop-frame, and digit-only shorthand
 * ("1000000") and ':'-separated input ("1:00:00:00") are read as drop-frame labels too, so typing what you see
 * lands on the frame you saw. Without it (a field forced to non-drop) input is non-drop unless it contains ';'.
 * "+N" / "-N" stay frames relative to `current`.
 */
export function parseTimecodeEntry(input: string, fps: Rational, current = 0, dropIndicator = true): number | null {
  return dropIndicator ? parseSequenceTimecode(input, fps, current) : parseTimecode(expandTimecodeDigits(input), fps, current);
}

/** The text a TimecodeField shows for `value` (the app-wide rule, or non-drop when `dropIndicator` is false). */
export function timecodeFieldText(value: number, fps: Rational, dropIndicator = true): string {
  return dropIndicator ? formatSequenceTimecode(value, fps) : formatTimecode(value, fps);
}

/**
 * Timecode display/editor (HH:MM:SS:FF, or HH:MM:SS;FF drop-frame at 29.97 / 59.94). Click to type (accepts
 * "01:00:00:00", "1:00", "1512" = 15 s 12 f, "+24", "-12"), drag to scrub. Typed text is read in the format the
 * field displays: on a drop-frame field "1:00:00:00" / "1000000" mean the label 01:00:00;00 (see parseTimecodeEntry).
 */
export function TimecodeField({ value, fps, onChange, onCommit, min = -Infinity, max = Infinity, disabled, scrub = true, pxPerFrame = 3, className = '', title, dropIndicator = true, tone = 'playhead', ariaLabel }: TimecodeFieldProps) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const closingOutcome = useRef<'commit' | 'cancel' | null>(null);
  const drag = useRef<{ startX: number; startValue: number; moved: boolean; pointerId: number } | null>(null);

  useEffect(() => { if (editing) { closingOutcome.current = null; inputRef.current?.focus(); inputRef.current?.select(); } }, [editing]);
  useEffect(() => () => { drag.current = null; }, []);

  const startEdit = () => { if (disabled) return; closingOutcome.current = null; setText(timecodeFieldText(value, fps, dropIndicator)); setInvalid(false); setEditing(true); };
  const cancelEdit = () => {
    closingOutcome.current = 'cancel';
    setInvalid(false);
    setEditing(false);
  };
  const tryCommit = (rawText: string): boolean => {
    const parsed = parseTimecodeEntry(rawText, fps, value, dropIndicator);
    if (parsed === null) { setInvalid(true); return false; }
    const v = Math.round(clamp(parsed, min, max));
    closingOutcome.current = 'commit';
    setInvalid(false);
    setEditing(false);
    onChange(v);
    onCommit?.(v);
    return true;
  };
  const abortDrag = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.moved && d.startValue !== value) onChange(d.startValue);
  };
  const formatted = timecodeFieldText(value, fps, dropIndicator);
  const accessibleName = ariaLabel ?? title ?? 'Timecode';

  return (
    <div
      className={['numfield', 'tcfield', 'mono', tone === 'default' ? 'text-dim' : '', editing ? 'editing' : '', invalid ? 'invalid' : '', className].filter(Boolean).join(' ')}
      style={{ ...(disabled ? { opacity: 0.45 } : null), ...(scrub ? null : { cursor: 'text' }), ...(tone === 'default' ? { color: 'var(--text)' } : null) }}
      title={title} tabIndex={disabled ? -1 : 0}
      role="spinbutton" aria-label={accessibleName} aria-valuenow={value} aria-valuetext={formatted}
      aria-valuemin={Number.isFinite(min) ? min : undefined} aria-valuemax={Number.isFinite(max) ? max : undefined}
      aria-disabled={disabled || undefined}
      onPointerDown={(e) => {
        if (disabled || editing || e.button !== 0) return;
        e.preventDefault();
        try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
        drag.current = { startX: e.clientX, startValue: value, moved: false, pointerId: e.pointerId };
      }}
      onPointerMove={(e) => {
        const d = drag.current; if (!d || !scrub) return;
        if (e.buttons === 0) { abortDrag(); return; }
        const dx = e.clientX - d.startX;
        if (!d.moved && Math.abs(dx) < 3) return;
        d.moved = true;
        const frames = Math.round(dx / pxPerFrame) * (e.shiftKey ? 10 : 1);
        const v = clamp(d.startValue + frames, min, max);
        if (v !== value) onChange(v);
      }}
      onPointerUp={(e) => {
        const d = drag.current; if (!d) return;
        drag.current = null;
        try { (e.currentTarget as HTMLElement).releasePointerCapture(d.pointerId); } catch { /* ignore */ }
        if (d.moved) onCommit?.(value); else startEdit();
      }}
      onPointerCancel={abortDrag}
      onLostPointerCapture={abortDrag}
      onKeyDown={(e) => {
        if (editing) {
          if (e.key === 'Enter') {
            // Invalid Enter prevents default so a surrounding Dialog does not submit and close (#179 section 9).
            if (!tryCommit(text)) e.preventDefault();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancelEdit();
          }
          e.stopPropagation();
          return;
        }
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startEdit(); }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const step = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1);
          const v = Math.round(clamp(value + step, min, max));
          if (v !== value) { onChange(v); onCommit?.(v); }
        }
      }}
    >
      {editing ? (
        <input
          ref={inputRef} className="mono" aria-label={accessibleName} data-dialog-escape="local" value={text}
          onChange={(e) => { setText(e.target.value); setInvalid(false); }}
          onBlur={(e) => {
            const outcome = closingOutcome.current;
            closingOutcome.current = null;
            if (outcome !== null) return;
            if (!tryCommit(e.currentTarget.value)) {
              // Blur on invalid text cancels back to display instead of stranding unfocused edit mode.
              setInvalid(false);
              setEditing(false);
            }
          }}
          spellCheck={false}
        />
      ) : (
        <span>{formatted}</span>
      )}
    </div>
  );
}
