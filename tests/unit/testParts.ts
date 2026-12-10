import { boundingBox } from '../../packages/nest-core/src/geometry/polygon';
import type { Part, Polygon } from '../../packages/nest-core/src/types';

/** A complete `Part` for engine tests: bounding box from the outline, file name from the id. */
export function testPart(
  id: string,
  outline: Polygon,
  quantity: number,
  rotationAllowed: Part['rotationAllowed'] = [0, 90, 180, 270],
  holes?: Polygon[],
): Part {
  return { id, sourceFileName: `${id}.dxf`, outline, holes, bbox: boundingBox(outline), quantity, rotationAllowed };
}

/** An axis-aligned w × h rectangle with its corner at the origin. */
export function rectOutline(w: number, h: number): Polygon {
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}
