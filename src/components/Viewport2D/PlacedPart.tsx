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
import { centroid, rotateAbout, translate } from '@rapidtool/nest-core';
import type { Placement, Point, Polygon } from '@rapidtool/nest-core';

function ringToPathD(ring: Polygon): string {
  if (ring.length === 0) return '';
  const [first, ...rest] = ring;
  return `M ${first.x},${first.y} ${rest.map((p) => `L ${p.x},${p.y}`).join(' ')} Z`;
}

/**
 * Outline + any holes, both transformed identically, as one evenodd-fill
 * path — real cutouts, not a solid shape. Holes must rotate about the
 * *outline's* centroid, not their own — a hole is usually off-center
 * within its part (a bolt hole near one corner, say), and `rotate()`
 * derives its pivot from whatever points it's given, so rotating a hole
 * standalone would pivot it around its own small centroid instead of the
 * part's actual rotation center, landing it far from where the part's own
 * rotation actually puts it. `rotateAbout` with an explicit shared pivot
 * (the outline's own centroid) is what makes holes and bend lines rotate
 * in lockstep with the outline instead of independently drifting.
 */
function placementToPathD(outline: Polygon, holes: Polygon[] | undefined, placement: Placement): string {
  const pivot = centroid(outline);
  const placedOutline = translate(rotateAbout(outline, placement.rotationDeg, pivot), placement.x, placement.y);
  const placedHoles = (holes ?? []).map((h) => translate(rotateAbout(h, placement.rotationDeg, pivot), placement.x, placement.y));
  return [ringToPathD(placedOutline), ...placedHoles.map(ringToPathD)].join(' ');
}

/** Same shared-pivot requirement as holes above — a bend line's two endpoints must rotate about the outline's centroid, not their own midpoint. */
function placementToBendLines(
  bendLines: { start: Point; end: Point }[],
  outline: Polygon,
  placement: Placement,
): { start: Point; end: Point }[] {
  const pivot = centroid(outline);
  return bendLines.map((line) => {
    const rotated = rotateAbout([line.start, line.end], placement.rotationDeg, pivot);
    const [start, end] = translate(rotated, placement.x, placement.y);
    return { start, end };
  });
}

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
