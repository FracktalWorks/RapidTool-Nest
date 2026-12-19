/**
 * PlacedPart — one placement's rendered shape on the Viewport2D sheet.
 * Split out of Viewport2D/index.tsx and wrapped in React.memo so that
 * hovering/selecting one part doesn't re-render every other placement.
 * The part's path is drawn in its own coordinates (`partPath`, cached per
 * part) and moved into place by an SVG transform, so a newly arrived layout
 * changes one short attribute per placement instead of rebuilding and
 * re-parsing every outline's vertices (#1527).
 */
import { memo } from 'react';
import type { Placement, Point, Polygon } from '@rapidtool/nest-core';
import { partPath, placementTransform } from '@/utils/svgPath';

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
  const { d, pivot } = partPath(outline, holes);

  return (
    <g
      className="pointer-events-auto cursor-pointer transition-opacity"
      transform={placementTransform(placement, pivot)}
      onPointerEnter={() => onHover(placement.partId)}
      onPointerLeave={() => onHover(null)}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(placement.partId);
      }}
    >
      <path
        d={d}
        fillRule="evenodd"
        style={{ fill: `var(--chart-${colorSlot})`, stroke: `var(--chart-${colorSlot})` }}
        fillOpacity={opacity}
        strokeWidth={strokeWidth}
        strokeDasharray={isPreview ? '4 3' : undefined}
        vectorEffect="non-scaling-stroke"
      />
      {bendLines?.map((line, li) => (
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
