/**
 * PlacedPart — one placement's rendered shape on the Viewport2D sheet.
 * Split out of Viewport2D/index.tsx and wrapped in React.memo so that
 * hovering/selecting one part doesn't recompute every other placement's
 * rotate/translate/path-string geometry — that work previously ran inline
 * in the parent's render loop, so a single hover event recomputed the
 * transform for every part on the sheet, not just the one under the
 * pointer. The geometry itself is additionally memoized per-instance
 * (keyed on outline/holes/bendLines/placement, not on hover/selection
 * state), so even when this component does re-render for an opacity or
 * stroke-width change, the geometry math is skipped entirely.
 */
import { memo, useMemo } from 'react';
import type { Placement, Point, Polygon } from '@rapidtool/nest-core';
import { placementToBendLines, placementToPathD } from '@/utils/svgPath';

interface PlacedPartProps {
  placement: Placement;
  outline: Polygon;
  holes: Polygon[] | undefined;
  bendLines: { start: Point; end: Point }[] | undefined;
  colorSlot: number;
  isTargeted: boolean;
  opacity: number;
  strokeWidth: number;
  isPreview: boolean;
  onHover: (partId: string | null) => void;
  onSelect: (partId: string) => void;
}

function PlacedPartComponent({
  placement,
  outline,
  holes,
  bendLines,
  colorSlot,
  isTargeted,
  opacity,
  strokeWidth,
  isPreview,
  onHover,
  onSelect,
}: PlacedPartProps) {
  const pathD = useMemo(() => placementToPathD(outline, holes, placement), [outline, holes, placement]);
  const placedBendLines = useMemo(
    () => (bendLines ? placementToBendLines(bendLines, outline, placement) : null),
    [bendLines, outline, placement],
  );

  return (
    <g
      className="pointer-events-auto cursor-pointer transition-opacity"
      onPointerEnter={() => onHover(placement.partId)}
      onPointerLeave={() => onHover(null)}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(placement.partId);
      }}
    >
      <path
        d={pathD}
        fillRule="evenodd"
        style={{ fill: `var(--chart-${colorSlot})`, stroke: `var(--chart-${colorSlot})` }}
        fillOpacity={opacity}
        strokeWidth={strokeWidth}
        strokeDasharray={isPreview ? '4 3' : undefined}
        vectorEffect="non-scaling-stroke"
      />
      {placedBendLines?.map((line, li) => (
        <line
          key={li}
          x1={line.start.x}
          y1={line.start.y}
          x2={line.end.x}
          y2={line.end.y}
          className="stroke-amber-500"
          strokeWidth={isTargeted ? 2 : 1.5}
          strokeDasharray="3 2"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </g>
  );
}

export const PlacedPart = memo(PlacedPartComponent);
