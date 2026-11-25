/**
 * Parametric synthetic part-shape generators for the nest-simulation tool
 * (scripts/nest-simulation/). Pure functions — consume only nest-core's own
 * geometry primitives, no app/store coupling, so these outlines are exactly
 * as valid an input to `nestBLF`/`nestNFP` as a real DXF-parsed part.
 *
 * Every family returns CCW-wound outlines (nest-core's own convention —
 * `area()` positive for CCW, see packages/nest-core/src/geometry/polygon.ts)
 * via `ensureCCW`, so no generator below has to hand-verify its own winding.
 */
import type { Point, Polygon } from '../../packages/nest-core/src/types';
import { area } from '../../packages/nest-core/src/geometry/polygon';

export type ShapeFamily =
  | 'rectangle'
  | 'l-bracket'
  | 't-bracket'
  | 'u-channel'
  | 'disc'
  | 'mounting-plate'
  | 'trapezoid'
  | 'star'
  | 'truss';

export const ALL_FAMILIES: ShapeFamily[] = [
  'rectangle',
  'l-bracket',
  't-bracket',
  'u-channel',
  'disc',
  'mounting-plate',
  'trapezoid',
  'star',
  'truss',
];

/** Families with a genuine left/right- or up/down-handed asymmetry — the ones worth generating a mirrored counterpart for. */
export const MIRRORABLE_FAMILIES: ShapeFamily[] = ['l-bracket', 'truss'];

export interface GeneratedShape {
  family: ShapeFamily;
  outline: Polygon;
  holes: Polygon[];
  /** True when this is the mirrored twin of a sibling instance of the same family — reported separately in the simulation summary. */
  isMirror: boolean;
}

function ensureCCW(points: Polygon): Polygon {
  return area(points) < 0 ? [...points].reverse() : points;
}

function regularPolygon(cx: number, cy: number, radius: number, sides: number): Polygon {
  const pts: Point[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides;
    pts.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
  }
  return ensureCCW(pts);
}

/** Mirrors a shape left-right about its own bounding-box center. Flipping reverses winding, so re-apply `ensureCCW`. */
function mirrorHorizontal(shape: { outline: Polygon; holes: Polygon[] }): { outline: Polygon; holes: Polygon[] } {
  let minX = Infinity;
  let maxX = -Infinity;
  for (const p of shape.outline) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
  }
  const flip = (poly: Polygon): Polygon => poly.map((p) => ({ x: minX + maxX - p.x, y: p.y }));
  return {
    outline: ensureCCW(flip(shape.outline)),
    holes: shape.holes.map((h) => ensureCCW(flip(h))),
  };
}

export function rectangle(w: number, h: number): Polygon {
  return ensureCCW([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]);
}

/** Full w×h rectangle with a notch removed from the top-right corner — the classic handed bracket (c.f. this project's real `XY_Block_Sheetmetal LEFT/RIGHT` fixtures). */
export function lBracket(w: number, h: number, notchW: number, notchH: number): Polygon {
  const nw = Math.min(notchW, w * 0.7);
  const nh = Math.min(notchH, h * 0.7);
  return ensureCCW([
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h - nh },
    { x: w - nw, y: h - nh },
    { x: w - nw, y: h },
    { x: 0, y: h },
  ]);
}

/** A "T": a full-width top bar over a centered vertical stem. */
export function tBracket(w: number, h: number, stemWidth: number, barHeight: number): Polygon {
  const sw = Math.min(stemWidth, w * 0.6);
  const bh = Math.min(barHeight, h * 0.6);
  const x0 = (w - sw) / 2;
  const x1 = x0 + sw;
  return ensureCCW([
    { x: x0, y: 0 },
    { x: x1, y: 0 },
    { x: x1, y: h - bh },
    { x: w, y: h - bh },
    { x: w, y: h },
    { x: 0, y: h },
    { x: 0, y: h - bh },
    { x: x0, y: h - bh },
  ]);
}

/** Full rect with a notch removed from the middle of the top edge, leaving two side walls — a squared-off "U". */
export function uChannel(w: number, h: number, notchWidth: number, notchDepth: number): Polygon {
  const nw = Math.min(notchWidth, w * 0.7);
  const nd = Math.min(notchDepth, h * 0.7);
  const x0 = (w - nw) / 2;
  const x1 = x0 + nw;
  return ensureCCW([
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: x1, y: h },
    { x: x1, y: h - nd },
    { x: x0, y: h - nd },
    { x: x0, y: h },
    { x: 0, y: h },
  ]);
}

/** A tessellated disc (32-gon) with `holeCount` small bolt holes scattered inside it. */
export function disc(radius: number, holeCount: number, holeRadius: number, rand: () => number): { outline: Polygon; holes: Polygon[] } {
  const outline = regularPolygon(radius, radius, radius, 32);
  const holes: Polygon[] = [];
  for (let i = 0; i < holeCount; i++) {
    const a = rand() * 2 * Math.PI;
    const r = radius * (0.3 + rand() * 0.45); // keep holes clear of the rim
    holes.push(regularPolygon(radius + r * Math.cos(a), radius + r * Math.sin(a), holeRadius, 16));
  }
  return { outline, holes };
}

/** A rectangular plate with a regular grid of bolt holes — a common real mounting-bracket shape. */
export function mountingPlate(w: number, h: number, rows: number, cols: number, holeRadius: number, margin: number): { outline: Polygon; holes: Polygon[] } {
  const outline = rectangle(w, h);
  const holes: Polygon[] = [];
  const innerW = w - 2 * margin;
  const innerH = h - 2 * margin;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = margin + (cols === 1 ? innerW / 2 : (innerW * c) / (cols - 1));
      const cy = margin + (rows === 1 ? innerH / 2 : (innerH * r) / (rows - 1));
      holes.push(regularPolygon(cx, cy, holeRadius, 12));
    }
  }
  return { outline, holes };
}

/** Symmetric trapezoid — bottom edge `wBottom` wide, top edge `wTop` wide, centered. */
export function trapezoid(wBottom: number, wTop: number, h: number): Polygon {
  const topX0 = (wBottom - wTop) / 2;
  return ensureCCW([
    { x: 0, y: 0 },
    { x: wBottom, y: 0 },
    { x: topX0 + wTop, y: h },
    { x: topX0, y: h },
  ]);
}

/** A regular `points`-pointed star (outer/inner radius alternation). */
export function star(outerRadius: number, innerRadius: number, points: number): Polygon {
  const n = points * 2;
  const pts: Point[] = [];
  for (let i = 0; i < n; i++) {
    const r = i % 2 === 0 ? outerRadius : innerRadius;
    const a = (2 * Math.PI * i) / n;
    pts.push({ x: outerRadius + r * Math.cos(a), y: outerRadius + r * Math.sin(a) });
  }
  return ensureCCW(pts);
}

/**
 * An elongated truss/lattice bar: flat bottom edge, saw-toothed top edge
 * (triangular notches cut inward at regular intervals), plus bolt holes
 * along the centerline — modeled on this project's real `Side_Brace`
 * geometry (a jagged truss web that this session's brute-force rotation
 * spike confirmed is intrinsically hard to pack regardless of rotation).
 * The asymmetry (jagged top, flat bottom) is exactly what makes this family
 * worth mirroring — see `MIRRORABLE_FAMILIES`.
 */
export function truss(length: number, width: number, panels: number, notchDepth: number, holeCount: number, holeRadius: number, rand: () => number): { outline: Polygon; holes: Polygon[] } {
  const depth = Math.min(notchDepth, width * 0.6);
  const panelW = length / panels;
  // Apex-only zigzag (no duplicated panel-boundary points at full width) —
  // the two end corners below already sit at full width, so the ring is a
  // clean, non-self-intersecting polyline: corner -> apex -> apex -> ... -> corner.
  const apexes: Point[] = [];
  for (let i = panels - 1; i >= 0; i--) {
    apexes.push({ x: i * panelW + panelW / 2, y: width - depth });
  }
  const outline = ensureCCW([
    { x: 0, y: 0 },
    { x: length, y: 0 },
    { x: length, y: width },
    ...apexes,
    { x: 0, y: width },
  ]);
  const holes: Polygon[] = [];
  for (let i = 0; i < holeCount; i++) {
    const cx = length * ((i + 0.5) / holeCount) + (rand() - 0.5) * panelW * 0.3;
    const cy = width * (0.25 + rand() * 0.2);
    holes.push(regularPolygon(cx, cy, holeRadius, 10));
  }
  return { outline, holes };
}

export { mirrorHorizontal };
