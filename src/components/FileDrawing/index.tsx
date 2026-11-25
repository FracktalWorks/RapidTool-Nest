/**
 * FileDrawing — one DXF file drawn as the file itself: every part extracted
 * from it at its own position in the file's coordinates, in one picture.
 * Parsed outlines are never normalised (parseDXF keeps file coordinates), so
 * a nest-sheet export renders as the whole sheet, exactly as exported.
 */
import { memo } from 'react';
import type { Point, Polygon } from '@rapidtool/nest-core';
import { ringToPathD } from '@/utils/svgPath';

export interface FileDrawingShape {
  outline: Polygon;
  holes?: Polygon[];
  bendLines?: { start: Point; end: Point }[];
}

export interface FileDrawingProps {
  shapes: FileDrawingShape[];
  className?: string;
}

export const FileDrawing = memo(function FileDrawing({ shapes, className }: FileDrawingProps) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { outline } of shapes) {
    for (const p of outline) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return null;

  const width = maxX - minX;
  const height = maxY - minY;
  const pad = Math.max(width, height, 1) * 0.04;

  return (
    <svg
      viewBox={`${minX - pad} ${minY - pad} ${width + pad * 2} ${height + pad * 2}`}
      preserveAspectRatio="xMidYMid meet"
      className={className}
    >
      {/* Domain is Y-up, SVG is Y-down — flip about the drawing's vertical center. */}
      <g transform={`matrix(1,0,0,-1,0,${minY + maxY})`}>
        {shapes.map(({ outline, holes }, i) => (
          <path
            key={i}
            d={[ringToPathD(outline), ...(holes ?? []).map(ringToPathD)].join(' ')}
            fillRule="evenodd"
            className="fill-primary/15 stroke-primary"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {shapes.flatMap(({ bendLines }, i) =>
          (bendLines ?? []).map((line, j) => (
            <line
              key={`${i}-${j}`}
              x1={line.start.x}
              y1={line.start.y}
              x2={line.end.x}
              y2={line.end.y}
              className="stroke-amber-500"
              strokeWidth={1}
              strokeDasharray="3 2"
              vectorEffect="non-scaling-stroke"
            />
          )),
        )}
      </g>
    </svg>
  );
});
