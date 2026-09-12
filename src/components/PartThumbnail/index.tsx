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
import type { Point, Polygon } from '@rapidtool/nest-core';
import { boundingBox, boundingBoxMin } from '@rapidtool/nest-core';

export interface PartThumbnailProps {
  outline: Polygon;
  /** Internal cutouts, if any — rendered as real holes via an evenodd-fill path (Part.holes, packages/nest-core/src/types.ts). */
  holes?: Polygon[];
  /** Fold lines, if any — rendered as a dashed overlay distinct from cut geometry (Part.bendLines). */
  bendLines?: { start: Point; end: Point }[];
  size?: number;
  className?: string;
}

function ringToPathD(ring: Polygon): string {
  if (ring.length === 0) return '';
  const [first, ...rest] = ring;
  return `M ${first.x},${first.y} ${rest.map((p) => `L ${p.x},${p.y}`).join(' ')} Z`;
}

export function PartThumbnail({ outline, holes, bendLines, size = 32, className }: PartThumbnailProps) {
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
}
