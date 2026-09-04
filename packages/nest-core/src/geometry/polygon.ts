/**
 * 2D polygon math. No THREE.* types — this is a pure 2D domain, and this
 * module must stay isomorphic (browser Worker + Node job runner).
 */
import type { Point, Polygon } from '../types';

/** Signed area (shoelace formula) — positive for CCW winding, negative for CW. */
export function area(polygon: Polygon): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

function extents(polygon: Polygon): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function boundingBox(polygon: Polygon): { width: number; height: number } {
  if (polygon.length === 0) return { width: 0, height: 0 };
  const { minX, minY, maxX, maxY } = extents(polygon);
  return { width: maxX - minX, height: maxY - minY };
}

/** Bounding box's bottom-left corner — needed alongside boundingBox() to place a rotated outline at an absolute sheet position. */
export function boundingBoxMin(polygon: Polygon): Point {
  if (polygon.length === 0) return { x: 0, y: 0 };
  const { minX, minY } = extents(polygon);
  return { x: minX, y: minY };
}

/** Rotate about the polygon's own centroid, counter-clockwise-positive (root CLAUDE.md convention). */
export function rotate(polygon: Polygon, degrees: number): Polygon {
  if (degrees === 0) return polygon;
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = polygon.reduce((sum, p) => sum + p.x, 0) / polygon.length;
  const cy = polygon.reduce((sum, p) => sum + p.y, 0) / polygon.length;
  return polygon.map((p): Point => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    return {
      x: cx + dx * cos - dy * sin,
      y: cy + dx * sin + dy * cos,
    };
  });
}

/** Translate — call AFTER rotate (root CLAUDE.md: rotate about centroid, then translate). */
export function translate(polygon: Polygon, dx: number, dy: number): Polygon {
  return polygon.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}
