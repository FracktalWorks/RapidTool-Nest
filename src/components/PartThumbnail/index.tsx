/**
 * PartThumbnail — small SVG render of one part's outline. Fixture's actual
 * part list (RapidTool-Fixture/src/components/PartItemAccordion.tsx) shows
 * real per-part thumbnails via its cad-ui PartThumbnail (a 3D mesh snapshot);
 * this is the 2D-outline equivalent for Nest, since a DXF part has no mesh
 * to render — SoftJaws' own part list has no thumbnail at all, just a
 * generic file icon.
 *
 * Same bbox-fit + Y-flip approach as Viewport2D, generalized for an outline
 * whose bbox doesn't start at the origin (Viewport2D's sheet always does;
 * an arbitrary DXF part's own coordinates usually don't).
 */
import { memo } from 'react';
import type { Point, Polygon } from '@rapidtool/nest-core';
import { boundingBox, boundingBoxMin } from '@rapidtool/nest-core';
import { ringToPathD } from '@/utils/svgPath';

export interface PartThumbnailProps {
  outline: Polygon;
  /** Internal cutouts, if any — rendered as real holes via an evenodd-fill path (Part.holes, packages/nest-core/src/types.ts). */
  holes?: Polygon[];
  /** Fold lines, if any — rendered as a dashed overlay distinct from cut geometry (Part.bendLines). */
  bendLines?: { start: Point; end: Point }[];
  size?: number;
  className?: string;
}

/**
 * Memoized: the part list this renders in re-renders on every store commit
 * (quantity edits, importing more files, etc.), but `outline`/`holes`/
 * `bendLines` are stable references from `geometryCache`/`holesCache`/
 * `bendLinesCache` (Invariant 2, root CLAUDE.md) for any part that itself
 * hasn't changed — skipping this component's SVG-path rebuild for those is
 * what actually matters once a list holds dozens of parts, not just doing
 * less work per unchanged item while still re-rendering every one of them.
 */
export const PartThumbnail = memo(function PartThumbnail({ outline, holes, bendLines, size = 32, className }: PartThumbnailProps) {
  if (outline.length === 0) return null;

  const { x: minX, y: minY } = boundingBoxMin(outline);
  const { width, height } = boundingBox(outline);
  const pad = Math.max(width, height, 1) * 0.1;
  const viewBox = `${minX - pad} ${minY - pad} ${width + pad * 2} ${height + pad * 2}`;
  // A single path with outline + holes as separate subpaths, evenodd-filled,
  // punches real holes regardless of each ring's winding direction.
  const pathD = [ringToPathD(outline), ...(holes ?? []).map(ringToPathD)].join(' ');

  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBox}
      preserveAspectRatio="xMidYMid meet"
      className={className}
    >
      {/* Flip Y about the bbox's own vertical center — domain is Y-up, SVG is Y-down. */}
      <g transform={`matrix(1,0,0,-1,0,${2 * minY + height})`}>
        <path
          d={pathD}
          fillRule="evenodd"
          className="fill-primary/15 stroke-primary"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
        {/* Dashed, distinct color — a bend line is never a cut, never rendered like one. */}
        {(bendLines ?? []).map((line, i) => (
          <line
            key={i}
            x1={line.start.x}
            y1={line.start.y}
            x2={line.end.x}
            y2={line.end.y}
            className="stroke-amber-500"
            strokeWidth={1.5}
            strokeDasharray="3 2"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </g>
    </svg>
  );
});
