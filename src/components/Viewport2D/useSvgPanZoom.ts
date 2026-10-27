/**
 * Pan/zoom for Viewport2D's SVG. Nest-specific (a sheet is a flat 2D layout,
 * not a 3D scene), so this stays local rather than living in cad-ui — same
 * "promote only once a second product needs it" rule as Viewport2D itself
 * (packages/cad-ui/CLAUDE.md).
 *
 * Operates entirely on the outer `viewBox` rect, independent of the domain's
 * bottom-left-origin/Y-up convention — that flip happens inside the content
 * `<g>` Viewport2D renders, one level below the viewBox itself, so pan/zoom
 * math here never needs to account for it.
 *
 * Accounts for `preserveAspectRatio="xMidYMid meet"` letterboxing when
 * converting a pointer's client (px) position into SVG viewBox coordinates —
 * skipping that would make "zoom toward the cursor" drift off-target
 * whenever the sheet's aspect ratio doesn't match the container's.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const ZOOM_IN_FACTOR = 0.88;
const ZOOM_OUT_FACTOR = 1 / ZOOM_IN_FACTOR;
const MIN_ZOOM = 20; // max zoom-in: view spans 1/20th of the fitted sheet size
const MAX_ZOOM = 1 / 5; // max zoom-out: view spans 5x the fitted sheet size
const DRAG_THRESHOLD_PX = 4; // minimum movement before treating as a pan drag

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function fitScaleAndOffset(vb: ViewBox, rect: { width: number; height: number; left: number; top: number }) {
  const scale = Math.min(rect.width / vb.w, rect.height / vb.h) || 1;
  const renderedW = vb.w * scale;
  const renderedH = vb.h * scale;
  return {
    scale,
    offsetX: rect.left + (rect.width - renderedW) / 2,
    offsetY: rect.top + (rect.height - renderedH) / 2,
  };
}

function clientToSvgPoint(
  vb: ViewBox,
  rect: { width: number; height: number; left: number; top: number },
  clientX: number,
  clientY: number,
) {
  const { scale, offsetX, offsetY } = fitScaleAndOffset(vb, rect);
  return { x: vb.x + (clientX - offsetX) / scale, y: vb.y + (clientY - offsetY) / scale };
}

export function useSvgPanZoom(fitWidth: number, fitHeight: number) {
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const [viewBox, setViewBox] = useState<ViewBox>({ x: 0, y: 0, w: fitWidth, h: fitHeight });
  const [isPanning, setIsPanning] = useState(false);

  const containerRef = useCallback((node: HTMLDivElement | null) => {
    setContainerEl(node);
  }, []);

  const dragRef = useRef<{
    clientX: number;
    clientY: number;
    startVb: ViewBox;
    isDragging: boolean;
    pointerId: number;
  } | null>(null);

  const fit = useCallback(() => setViewBox({ x: 0, y: 0, w: fitWidth, h: fitHeight }), [fitWidth, fitHeight]);

  // Re-fit whenever the underlying sheet size changes
  const [prevFit, setPrevFit] = useState({ w: fitWidth, h: fitHeight });
  if (prevFit.w !== fitWidth || prevFit.h !== fitHeight) {
    setPrevFit({ w: fitWidth, h: fitHeight });
    setViewBox({ x: 0, y: 0, w: fitWidth, h: fitHeight });
  }

  const minSpan = Math.min(fitWidth, fitHeight) / MIN_ZOOM;
  const maxSpanW = fitWidth / MAX_ZOOM;
  const maxSpanH = fitHeight / MAX_ZOOM;

  const zoomAtClient = useCallback(
    (clientX: number, clientY: number, factor: number) => {
      if (!containerEl) return;
      const rect = containerEl.getBoundingClientRect();
      setViewBox((vb) => {
        const anchor = clientToSvgPoint(vb, rect, clientX, clientY);
        const newW = clamp(vb.w * factor, minSpan, maxSpanW);
        const newH = clamp(vb.h * factor, minSpan, maxSpanH);
        return {
          x: anchor.x - (anchor.x - vb.x) * (newW / vb.w),
          y: anchor.y - (anchor.y - vb.y) * (newH / vb.h),
          w: newW,
          h: newH,
        };
      });
    },
    [containerEl, minSpan, maxSpanW, maxSpanH],
  );

  // Subscribe non-passively to wheel events on the container DOM element so
  // preventDefault() actually stops page scroll and enables smooth zooming.
  // Using containerEl as a dependency ensures listeners are attached immediately
  // whenever the viewport mounts (e.g. transitioning from import/quantities to sheet-setup).
  useEffect(() => {
    if (!containerEl) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? ZOOM_IN_FACTOR : ZOOM_OUT_FACTOR;
      zoomAtClient(e.clientX, e.clientY, factor);
    };
    containerEl.addEventListener('wheel', onWheel, { passive: false });
    return () => containerEl.removeEventListener('wheel', onWheel);
  }, [containerEl, zoomAtClient]);

  const zoomIn = useCallback(() => {
    if (!containerEl) return;
    const rect = containerEl.getBoundingClientRect();
    zoomAtClient(rect.left + rect.width / 2, rect.top + rect.height / 2, ZOOM_IN_FACTOR);
  }, [containerEl, zoomAtClient]);

  const zoomOut = useCallback(() => {
    if (!containerEl) return;
    const rect = containerEl.getBoundingClientRect();
    zoomAtClient(rect.left + rect.width / 2, rect.top + rect.height / 2, ZOOM_OUT_FACTOR);
  }, [containerEl, zoomAtClient]);

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    // Only respond to left button (0) or middle button / wheel click (1)
    if (e.button !== 0 && e.button !== 1) return;

    const isMiddleClick = e.button === 1;
    if (isMiddleClick) {
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignored if capture unsupported
      }
      setIsPanning(true);
    }

    dragRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      startVb: viewBox,
      isDragging: isMiddleClick,
      pointerId: e.pointerId,
    };
  }, [viewBox]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !containerEl) return;

    if (!drag.isDragging) {
      const dist = Math.hypot(e.clientX - drag.clientX, e.clientY - drag.clientY);
      if (dist < DRAG_THRESHOLD_PX) return;

      drag.isDragging = true;
      setIsPanning(true);
      try {
        e.currentTarget.setPointerCapture(drag.pointerId);
      } catch {
        // Ignored
      }
    }

    const rect = containerEl.getBoundingClientRect();
    const { scale } = fitScaleAndOffset(drag.startVb, rect);
    const dx = (e.clientX - drag.clientX) / scale;
    const dy = (e.clientY - drag.clientY) / scale;
    setViewBox({
      ...drag.startVb,
      x: drag.startVb.x - dx,
      y: drag.startVb.y - dy,
    });
  }, [containerEl]);

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag) {
      if (drag.isDragging) {
        try {
          e.currentTarget.releasePointerCapture(drag.pointerId);
        } catch {
          // Ignored
        }
      }
      dragRef.current = null;
    }
    setIsPanning(false);
  }, []);

  return {
    containerRef,
    viewBox,
    isPanning,
    fit,
    zoomIn,
    zoomOut,
    handlers: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerLeave: handlePointerUp,
    },
  };
}
