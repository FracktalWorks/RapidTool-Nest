/**
 * 2D polygon math. No THREE.* types — this is a pure 2D domain, and this
 * module must stay isomorphic (browser Worker + Node job runner).
 */
import type { Point, Polygon } from '../types';

export function boundingBox(polygon: Polygon): { width: number; height: number } {
  if (polygon.length === 0) return { width: 0, height: 0 };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { width: maxX - minX, height: maxY - minY };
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
