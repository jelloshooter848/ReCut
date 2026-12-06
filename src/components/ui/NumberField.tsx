import React, { useEffect, useRef, useState } from 'react';
import { clamp } from '@shared/time';

export interface NumberFieldProps {
  value: number;
  onChange: (value: number) => void;
  /** Fires once at the end of a drag or on commit of typed value. */
  onCommit?: (value: number) => void;
  /** Fires when an in-progress scrub or ArrowUp/Down edit is aborted via Escape, pointercancel, or unmount (#179 sections 2 & 13). */
  onAbort?: () => void;
  min?: number;
  max?: number;
  /** Value change per pixel of drag (default derived from step). */
  step?: number;
  /** Decimal places shown. */
  precision?: number;
  unit?: string;
  label?: string;
  disabled?: boolean;
  className?: string;
  title?: string;
  /** Pixels of drag per step (default 2). */
  pxPerStep?: number;
  /** Show '+' prefix for positive values. */
  signed?: boolean;
  /** Reset to this value on double click (Alt+click also resets). */
  defaultValue?: number;
  /** Override how the value is displayed. */
  format?: (v: number) => string;
  /** Override parsing of typed input; return null to reject. */
  parse?: (text: string) => number | null;
  /** Accessible name when `label` is omitted (falls back to label, title, or unit). */
  ariaLabel?: string;
}

/**
 * Premiere-style scrubbable number: drag horizontally to change the value, click to type.
 * Shift = 10x step, Alt = 0.1x step.
 */
export function NumberField({
  value, onChange, onCommit, onAbort, min = -Infinity, max = Infinity, step = 1, precision = 0, unit, label, disabled, className = '', title,
  pxPerStep = 2, signed, defaultValue, format, parse, ariaLabel,
}: NumberFieldProps) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [scrubbing, setScrubbing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const drag = useRef<{ startX: number; startValue: number; moved: boolean; pointerId: number; lastX: number; acc: number } | null>(null);
  const closingOutcome = useRef<'commit' | 'cancel' | null>(null);
  const editSessionRef = useRef<{ startValue: number; liveChanged: boolean; openedAt: number; userTyped: boolean } | null>(null);
  const onAbortRef = useRef(onAbort);
  onAbortRef.current = onAbort;

  const round = (v: number) => { const f = Math.pow(10, precision); return Math.round(v * f) / f; };
  const display = (v: number) => {
    if (format) return format(v);
    const s = v.toFixed(precision);
    return signed && v > 0 ? `+${s}` : s;
  };

  /** Set when editing started from a typed character: keep the caret after it instead of selecting all. */
  const typedStart = useRef(false);
  useEffect(() => {
    if (!editing) return;
    const el = inputRef.current; if (!el) return;
    el.focus();
    if (typedStart.current) { typedStart.current = false; const n = el.value.length; el.setSelectionRange(n, n); } else el.select();
  }, [editing]);

  // Abort any in-progress scrub or transient arrow edit on unmount so transactions never strand (#179 section 2).
  useEffect(() => () => {
    if (drag.current?.moved || editSessionRef.current?.liveChanged) {
      drag.current = null;
      editSessionRef.current = null;
      onAbortRef.current?.();
    }
  }, []);

  const startEdit = (initial?: string) => {
    if (disabled) return;
    closingOutcome.current = null;
    typedStart.current = initial !== undefined;
    editSessionRef.current = { startValue: value, liveChanged: false, openedAt: performance.now(), userTyped: initial !== undefined };
    setText(initial ?? (precision > 0 ? value.toFixed(precision) : String(round(value))));
    setEditing(true);
  };
  const cancelEdit = () => {
    const sess = editSessionRef.current;
    editSessionRef.current = null;
    closingOutcome.current = 'cancel';
    setEditing(false);
    if (sess?.liveChanged) {
      if (onAbort) onAbort();
      else onChange(sess.startValue);
    }
  };
  const commitText = () => {
    const sess = editSessionRef.current;
    editSessionRef.current = null;
    closingOutcome.current = 'commit';
    setEditing(false);
    let v: number | null;
    if (parse) v = parse(text);
    else {
      const t = text.trim().replace(unit ?? '', '').trim();
      // allow simple relative input: "+5" / "-5" / "*2"
      if (/^[+-]\s*\d/.test(t) && t !== text.trim()) v = value + parseFloat(t);
      else { const n = parseFloat(t); v = Number.isFinite(n) ? n : null; }
    }
    if (v === null || !Number.isFinite(v)) {
      if (sess?.liveChanged) {
        if (onAbort) onAbort();
        else onChange(sess.startValue);
      }
      return;
    }
    v = round(clamp(v, min, max));
    onChange(v); onCommit?.(v);
  };

  const abortDrag = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.moved) {
      setScrubbing(false);
      if (onAbort) onAbort();
      else onChange(d.startValue);
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (disabled || e.button !== 0) return;
    // Double-click reset (#179 section 9): first click enters edit mode immediately, so if a second click
    // arrives within 350ms before the user has typed anything, treat it as a double-click reset.
    if (editing && defaultValue !== undefined && editSessionRef.current && !editSessionRef.current.userTyped && performance.now() - editSessionRef.current.openedAt < 350) {
      e.preventDefault();
      e.stopPropagation();
      editSessionRef.current = null;
      closingOutcome.current = 'commit';
      setEditing(false);
      onChange(defaultValue);
      onCommit?.(defaultValue);
      return;
    }
    if (editing) return;
    if (e.altKey && defaultValue !== undefined) { onChange(defaultValue); onCommit?.(defaultValue); return; }
    e.preventDefault();
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* ignore */ }
    drag.current = { startX: e.clientX, startValue: value, moved: false, pointerId: e.pointerId, lastX: e.clientX, acc: 0 };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    if (e.buttons === 0) { abortDrag(); return; }
    const dx = e.clientX - d.startX;
    if (!d.moved && Math.abs(dx) < 3) return;
    if (!d.moved) { d.moved = true; setScrubbing(true); }
    const mul = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
    const delta = (e.clientX - d.lastX) / pxPerStep * step * mul;
    d.lastX = e.clientX; d.acc += delta;
    const v = round(clamp(d.startValue + d.acc, min, max));
    if (v !== value) onChange(v);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    drag.current = null;
    try { (e.currentTarget as HTMLElement).releasePointerCapture(d.pointerId); } catch { /* ignore */ }
    if (d.moved) { setScrubbing(false); onCommit?.(round(clamp(d.startValue + d.acc, min, max))); }
    else startEdit();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editing) {
      // No preventDefault on Enter: a surrounding Dialog runs its primary action after the commit (Enter = Apply).
      if (e.key === 'Enter') commitText();
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelEdit(); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const mul = e.shiftKey ? 10 : 1;
        const n = parseFloat(text); if (!Number.isFinite(n)) return;
        const v = round(clamp(n + (e.key === 'ArrowUp' ? 1 : -1) * step * mul, min, max));
        if (editSessionRef.current) editSessionRef.current.liveChanged = true;
        setText(precision > 0 ? v.toFixed(precision) : String(v)); onChange(v);
      }
      e.stopPropagation();
      return;
    }
    if (scrubbing && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); abortDrag(); return; }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startEdit(); }
    else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && /[0-9.+\-]/.test(e.key)) {
      // Typing a number on a focused field starts editing with that character (keyboard-first dialogs).
      e.preventDefault(); e.stopPropagation(); startEdit(e.key);
    }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const mul = e.shiftKey ? 10 : 1;
      const v = round(clamp(value + (e.key === 'ArrowUp' ? 1 : -1) * step * mul, min, max));
      onChange(v); onCommit?.(v);
    }
  };

  const accessibleName = ariaLabel ?? label ?? title ?? (unit ? `Value (${unit})` : 'Number');
  const displayed = display(value);
  return (
    <div
      className={['numfield', editing ? 'editing' : '', scrubbing ? 'scrubbing' : '', className].filter(Boolean).join(' ')}
      title={title} tabIndex={disabled ? -1 : 0} role="spinbutton"
      aria-label={accessibleName}
      aria-valuenow={value}
      aria-valuetext={unit ? `${displayed} ${unit}` : format ? displayed : undefined}
      aria-valuemin={Number.isFinite(min) ? min : undefined} aria-valuemax={Number.isFinite(max) ? max : undefined}
      aria-disabled={disabled || undefined}
      style={disabled ? { opacity: 0.45 } : undefined}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      onPointerCancel={abortDrag} onLostPointerCapture={abortDrag}
      onDoubleClick={() => { if (defaultValue !== undefined && !editing) { onChange(defaultValue); onCommit?.(defaultValue); } }}
      onKeyDown={onKeyDown}
    >
      {label ? <span className="nf-label">{label}</span> : null}
      {editing ? (
        <input
          ref={inputRef} aria-label={accessibleName} data-dialog-escape="local" value={text}
          onChange={(e) => { if (editSessionRef.current) editSessionRef.current.userTyped = true; setText(e.target.value); }}
          onBlur={() => {
            const outcome = closingOutcome.current;
            closingOutcome.current = null;
            if (outcome === null) commitText();
          }}
          spellCheck={false}
        />
      ) : (
        <span>{displayed}</span>
      )}
      {unit && !editing ? <span className="unit">{unit}</span> : null}
    </div>
  );
}
