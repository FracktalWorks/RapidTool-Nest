import { afterEach, describe, it, expect } from 'vitest';
import { geometryCache } from '@/stores/geometryCache';
import { partTooBigForSheet } from '@/utils/sheetFit';
import { boundingBox, centroid, rotateAbout } from '../../packages/nest-core/src/geometry/polygon';
import { rectOutline } from './testParts';

// A 300 × 100 bar drawn at 45°: its drawn bounding box is about 283 mm square.
const drawn = rotateAbout(rectOutline(300, 100), 45, centroid(rectOutline(300, 100)));
const bar = (rotationAllowed: number[] | 'free') => ({ id: 'bar', bbox: boundingBox(drawn), rotationAllowed });

describe('partTooBigForSheet', () => {
  afterEach(() => geometryCache.clear());

  it('lets a free-rotation part through when only its squared-up box fits', () => {
    geometryCache.set('bar', drawn);
    expect(partTooBigForSheet([bar('free')], 310, 110)).toBeNull();
  });

  it('refuses the same part when it may only turn by right angles', () => {
    geometryCache.set('bar', drawn);
    expect(partTooBigForSheet([bar([0, 90, 180, 270])], 310, 110)?.id).toBe('bar');
  });

  it('falls back to the bounding box when the outline is not cached', () => {
    expect(partTooBigForSheet([bar('free')], 310, 110)?.id).toBe('bar');
  });
});
