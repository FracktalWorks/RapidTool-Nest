/**
 * Shared outline/hole-to-SVG-path-string geometry — previously hand-rolled
 * three separate times (PartThumbnail, Viewport2D/PlacedPart, CutTicketModal),
 * which already caused one real, independently-discovered bug: CutTicketModal's
 * own copy was missing the Y-axis flip the other two already had (fixed
 * separately). One shared implementation means a future fix (precision,
 * winding, holes-vs-outline handling) only has to land once.
 */
import { centroid, rotateAbout, translate } from '@rapidtool/nest-core';
import type { Placement, Point, Polygon } from '@rapidtool/nest-core';

export function ringToPathD(ring: Polygon): string {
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
 * (the outline's own centroid) is what makes holes rotate in lockstep
 * with the outline instead of independently drifting.
 */
export function placementToPathD(outline: Polygon, holes: Polygon[] | undefined, placement: Placement): string {
  const pivot = centroid(outline);
  const placedOutline = translate(rotateAbout(outline, placement.rotationDeg, pivot), placement.x, placement.y);
  const placedHoles = (holes ?? []).map((h) => translate(rotateAbout(h, placement.rotationDeg, pivot), placement.x, placement.y));
  return [ringToPathD(placedOutline), ...placedHoles.map(ringToPathD)].join(' ');
}

const partPathCache = new WeakMap<Polygon, { holes: Polygon[] | undefined; d: string; pivot: Point }>();

/**
 * A part's outline and holes as one evenodd path in the part's own
 * coordinates, with the outline's centroid that `placementTransform` turns
 * it about. Cached per outline: a part's geometry doesn't change between
 * layouts, only where it sits, so a new layout needn't rebuild the string.
 */
export function partPath(outline: Polygon, holes: Polygon[] | undefined): { d: string; pivot: Point } {
  const cached = partPathCache.get(outline);
  if (cached && cached.holes === holes) return cached;
  // An empty outline has no centroid; the origin keeps the transform valid for a path that draws nothing.
  const pivot = outline.length > 0 ? centroid(outline) : { x: 0, y: 0 };
  const entry = { holes, d: [ringToPathD(outline), ...(holes ?? []).map(ringToPathD)].join(' '), pivot };
  partPathCache.set(outline, entry);
  return entry;
}

/**
 * The SVG transform that places geometry in a part's own coordinates
 * (`partPath`, bend lines) where `placementToPathD` puts it: rotated about
 * the outline's centroid, then translated. SVG applies the rightmost
 * transform first, and in this y-up space its `rotate` is the same
 * counter-clockwise matrix as `rotateAbout`, so holes and bend lines turn
 * about the shared pivot as above.
 */
export function placementTransform(placement: Placement, pivot: Point): string {
  const move = `translate(${placement.x} ${placement.y})`;
  return placement.rotationDeg === 0 ? move : `${move} rotate(${placement.rotationDeg} ${pivot.x} ${pivot.y})`;
}
