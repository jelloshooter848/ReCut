import React, { useEffect, useRef, useState } from 'react';

export interface SplitterProps {
  /** 'h' = vertical bar separating left/right (col-resize); 'v' = horizontal bar separating top/bottom. */
  direction: 'h' | 'v';
  /** Called with the pointer delta (px) relative to drag start. */
  onDrag: (delta: number) => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onDoubleClick?: () => void;
  className?: string;
  ariaLabel?: string;
}

export function Splitter({ direction, onDrag, onDragStart, onDragEnd, onDoubleClick, className = '', ariaLabel }: SplitterProps) {
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef(false);
  const start = useRef(0);

  const finishDrag = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    document.body.classList.remove('resizing-h', 'resizing-v');
    onDragEnd?.();
  };

  useEffect(() => () => {
    if (draggingRef.current) {
      draggingRef.current = false;
      document.body.classList.remove('resizing-h', 'resizing-v');
    }
  }, []);

  const stepKey = (delta: number) => {
    onDragStart?.();
    onDrag(delta);
    onDragEnd?.();
  };

  return (
    <div
      className={['splitter', direction, dragging ? 'dragging' : '', className].filter(Boolean).join(' ')}
      role="separator" tabIndex={0}
      aria-orientation={direction === 'h' ? 'vertical' : 'horizontal'}
      aria-label={ariaLabel ?? (direction === 'h' ? 'Resize panels horizontally' : 'Resize panels vertically')}
      onDoubleClick={onDoubleClick}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 16;
        if (direction === 'h' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault();
          stepKey(e.key === 'ArrowRight' ? step : -step);
        } else if (direction === 'v' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          stepKey(e.key === 'ArrowDown' ? step : -step);
        } else if ((e.key === 'Enter' || e.key === 'Home') && onDoubleClick) {
          e.preventDefault();
          onDoubleClick();
        }
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        start.current = direction === 'h' ? e.clientX : e.clientY;
        draggingRef.current = true;
        setDragging(true);
        document.body.classList.add(direction === 'h' ? 'resizing-h' : 'resizing-v');
        onDragStart?.();
      }}
      onPointerMove={(e) => {
        if (!draggingRef.current) return;
        if (e.buttons === 0) { finishDrag(); return; }
        const pos = direction === 'h' ? e.clientX : e.clientY;
        onDrag(pos - start.current);
      }}
      onPointerUp={(e) => {
        if (!draggingRef.current) return;
        try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        finishDrag();
      }}
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
    />
  );
}
