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
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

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

export function useSvgPanZoom(svgRef: RefObject<SVGSVGElement | null>, fitWidth: number, fitHeight: number) {
  const [viewBox, setViewBox] = useState<ViewBox>({ x: 0, y: 0, w: fitWidth, h: fitHeight });
  const [isPanning, setIsPanning] = useState(false);
  const dragRef = useRef<{ clientX: number; clientY: number; startVb: ViewBox } | null>(null);

  const fit = useCallback(() => setViewBox({ x: 0, y: 0, w: fitWidth, h: fitHeight }), [fitWidth, fitHeight]);

  // Re-fit whenever the underlying sheet size changes — a stale zoom/pan from
  // a previous, differently-sized sheet would otherwise show the wrong
  // region (or nothing at all) after a sheet-config change. Adjusted during
  // render (React's documented pattern for "reset state when a prop
  // changes") rather than in an effect, which would cause an extra
  // cascading render — see "You Might Not Need an Effect."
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
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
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
    [svgRef, minSpan, maxSpanW, maxSpanH],
  );

  // React's synthetic onWheel prop is registered passively (root-level event
  // delegation), so `preventDefault()` inside it is silently ignored and the
  // page scrolls instead of zooming. A native listener with `passive: false`
  // is the only way to actually stop that default. This is exactly the kind
  // of "subscribe to an external system" case `useEffect` is for.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomAtClient(e.clientX, e.clientY, e.deltaY < 0 ? ZOOM_IN_FACTOR : ZOOM_OUT_FACTOR);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [svgRef, zoomAtClient]);

  const zoomIn = useCallback(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    zoomAtClient(rect.left + rect.width / 2, rect.top + rect.height / 2, ZOOM_IN_FACTOR);
  }, [svgRef, zoomAtClient]);

  const zoomOut = useCallback(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    zoomAtClient(rect.left + rect.width / 2, rect.top + rect.height / 2, ZOOM_OUT_FACTOR);
  }, [svgRef, zoomAtClient]);

  const handlePointerDown = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { clientX: e.clientX, clientY: e.clientY, startVb: viewBox };
    setIsPanning(true);
  }, [viewBox]);

  const handlePointerMove = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    const svg = svgRef.current;
    if (!drag || !svg) return;
    const rect = svg.getBoundingClientRect();
    const { scale } = fitScaleAndOffset(drag.startVb, rect);
    const dx = (e.clientX - drag.clientX) / scale;
    const dy = (e.clientY - drag.clientY) / scale;
    setViewBox({ ...drag.startVb, x: drag.startVb.x - dx, y: drag.startVb.y - dy });
  }, [svgRef]);

  const handlePointerUp = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    if (dragRef.current) e.currentTarget.releasePointerCapture(e.pointerId);
    dragRef.current = null;
    setIsPanning(false);
  }, []);

  return {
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
