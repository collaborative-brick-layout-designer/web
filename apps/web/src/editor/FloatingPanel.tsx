// FloatingPanel — a free-floating panel window rendered into document.body
// via a React portal. Matches Qt's QDockWidget in "floating" mode.
//
// Draggable by the title bar, with a mouse, a pen or a finger; resizable by
// the bottom-right corner handle. Position and size are persisted via
// `setFloatPos` from `dockLayout.ts`.
//
// On a touch screen the whole panel stays on the screen, also once the
// screen is turned or the keyboard opens. That only changes where it shows:
// turned back, or with the keyboard closed, it is where it was put.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DockZone, FloatPos } from './dockLayout';
import { PANEL_HELP, PanelMenu } from './PanelHost';
import { HelpButton } from '../help/HelpButton';
import { keepInside, useVisibleArea, visibleArea } from './floatArea';
import { coarsePointer } from './useViewportSize';

const MIN_W = 180;
const MIN_H = 120;

interface Props {
  panelId: string;
  title: string;
  pos: FloatPos;
  onMove: (panelId: string, zone: DockZone) => void;
  onPosChange: (panelId: string, pos: Partial<FloatPos>) => void;
  children: React.ReactNode;
}

export function FloatingPanel({ panelId, title, pos, onMove, onPosChange, children }: Props) {
  const frameRef = useRef<HTMLDivElement>(null);
  const area = useVisibleArea();
  const touch = coarsePointer();
  /** Where it is while it's dragged; the dock layout gets it when it's let go. */
  const [dragAt, setDragAt] = useState<{ x: number; y: number } | null>(null);
  const placed = dragAt ? { ...pos, ...dragAt } : pos;
  const shown = touch ? keepInside(placed, area) : placed;

  // ── Title-bar drag ──────────────────────────────────────────────────────
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);

  /** On the title bar itself: not its buttons, their menu or the help bubble. */
  function onGrip(e: React.SyntheticEvent): boolean {
    const t = e.target as Element;
    return e.currentTarget.contains(t) && !t.closest('button, [role="menu"]');
  }

  function onTitlePointerDown(e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0 || stopDrag.current || !onGrip(e)) return;
    const { pointerId } = e;
    const inside = touch || e.pointerType !== 'mouse';
    const from = { x: e.clientX - shown.x, y: e.clientY - shown.y };
    const size = { width: pos.width, height: pos.height };
    let at: { x: number; y: number } | null = null;

    function onMove_(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return;
      const to = { x: ev.clientX - from.x, y: ev.clientY - from.y };
      if (inside) {
        const kept = keepInside({ ...to, ...size }, visibleArea());
        to.x = kept.x;
        to.y = kept.y;
      }
      at = to;
      setDragAt(to);
    }
    // (Cancelled, by the system or a call coming in: it stays where the finger had it.)
    function onUp(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return;
      stopDrag.current?.();
      setDragAt(null);
      if (at) onPosChange(panelId, at);
    }
    stopDrag.current = () => {
      stopDrag.current = null;
      window.removeEventListener('pointermove', onMove_);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove_);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  // The keyboard opened and the panel got shorter: the field being typed in stays in sight.
  useLayoutEffect(() => {
    const field = document.activeElement;
    if (touch && field && field !== document.body && frameRef.current?.contains(field)) field.scrollIntoView?.({ block: 'nearest' });
  }, [touch, shown.height]);

  // ── Bottom-right resize handle ──────────────────────────────────────────
  function onResizeMouseDown(e: React.MouseEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = shown.width;
    const startH = shown.height;

    function onMove_(ev: MouseEvent) {
      onPosChange(panelId, {
        width: Math.max(MIN_W, startW + ev.clientX - startX),
        height: Math.max(MIN_H, startH + ev.clientY - startY),
      });
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove_);
      window.removeEventListener('mouseup', onUp);
    }
    window.addEventListener('mousemove', onMove_);
    window.addEventListener('mouseup', onUp);
  }

  const moveTargets: { zone: DockZone; label: string }[] = [
    { zone: 'left', label: 'Dock to left' },
    { zone: 'right', label: 'Dock to right' },
    { zone: 'hidden', label: 'Hide panel' },
  ];

  const panel = (
    <div
      ref={frameRef}
      data-panel={panelId}
      role="group"
      aria-label={title}
      style={{
        position: 'fixed',
        left: shown.x,
        top: shown.y,
        width: shown.width,
        height: shown.height,
        zIndex: 100,
        display: 'flex',
        flexDirection: 'column',
        minWidth: Math.min(MIN_W, shown.width),
        minHeight: Math.min(MIN_H, shown.height),
      }}
      className="rounded-lg border border-border bg-panel shadow-2xl"
    >
      {/* Title bar: what a finger or the mouse moves the panel by. touch-none: the page doesn't scroll meanwhile. */}
      <header
        data-testid="float-grip"
        onPointerDown={onTitlePointerDown}
        // (No text selected, and the field being typed in keeps the focus.)
        onMouseDown={(e) => {
          if (e.button === 0 && onGrip(e)) e.preventDefault();
        }}
        className="theme-chrome flex shrink-0 cursor-move touch-none select-none items-center justify-between border-b border-line bg-panel px-2 py-1 text-xs text-muted [-webkit-touch-callout:none] pointer-coarse:min-h-12"
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span aria-hidden className="hidden shrink-0 text-base leading-none pointer-coarse:inline">⠿</span>
          <span className="truncate font-semibold uppercase tracking-wider">{title}</span>
          {PANEL_HELP[panelId] && <HelpButton helpKey={PANEL_HELP[panelId]} target={`[data-panel="${panelId}"]`} />}
        </span>
        <div className="relative flex gap-1">
          <PanelMenu title={title} targets={moveTargets} onSelect={(z) => onMove(panelId, z)} buttonClassName="rounded-lg px-1.5 py-0.5 text-[10px] hover:bg-soft" />
          <button
            type="button"
            onClick={() => onMove(panelId, 'hidden')}
            className="rounded-lg px-1 py-0.5 text-[10px] leading-none hover:bg-soft"
            title="Close"
            aria-label={`Hide ${title}`}
          >
            ✕
          </button>
        </div>
      </header>

      {/* Panel body */}
      <div className="flex-1 min-h-0 overflow-hidden">{children}</div>

      {/* Resize handle — bottom-right corner */}
      <div
        onMouseDown={onResizeMouseDown}
        className="absolute bottom-0 right-0 h-3 w-3 cursor-se-resize"
        style={{
          backgroundImage:
            'radial-gradient(circle, #555 1px, transparent 1px)',
          backgroundSize: '4px 4px',
          backgroundPosition: '1px 1px',
        }}
      />
    </div>
  );

  return createPortal(panel, document.body);
}
