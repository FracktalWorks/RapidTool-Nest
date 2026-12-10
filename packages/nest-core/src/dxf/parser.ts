/**
 * DXF parser — extracts closed-loop part outlines from an uploaded DXF file.
 *
 * Uses the `dxf` npm package (pure JS, no DOM/Node-only APIs — safe for the
 * isomorphism rule in this package's CLAUDE.md) for entity parsing and
 * per-entity tessellation: it already turns ARC/CIRCLE/ELLIPSE/SPLINE and
 * bulged LWPOLYLINE/POLYLINE segments into flat point arrays, resolving
 * block INSERT transforms along the way (`Helper.toPolylines()`).
 *
 * What this file adds on top: DXF entities that are inherently closed
 * (a closed LWPOLYLINE, a full circle) map 1:1 to a part outline, but a
 * part is often drawn as several open LINE/ARC segments that only form a
 * closed profile when chained end-to-end. `chainIntoClosedLoops` does that
 * chaining by greedy endpoint matching within JOIN_TOLERANCE_MM.
 *
 * Holes: a part with an internal cutout (bolt hole, pocket, or dense
 * decorative/perforated interior geometry) is drawn as two or more nested
 * closed loops, not one. `groupLoopsIntoParts` resolves this two ways, in
 * priority order:
 *
 * 1. **Layer-based (preferred, when present).** Real CAD exports often
 *    tag outer-boundary and interior-cutout geometry on distinct, named
 *    layers — researched directly rather than guessed: Autodesk Inventor's
 *    `WriteFlatPatternAsDXF` defaults to `IV_OUTER_PROFILE`/
 *    `IV_INTERIOR_PROFILES` (customizable, and the convention this
 *    project's own real shop test files use, minus the `IV_` prefix); Solid
 *    Edge uses `"Outer Loop"`/`"Interior Loop"`; Onshape uses `"Cut
 *    outside"`/`"Cut inside"`. Not universal — SolidWorks puts all cut
 *    geometry on one layer by default. An interior-tagged loop is always a
 *    hole. An outer-tagged loop is a part as a root or inside a hole, but a
 *    hole when sitting directly in solid material (two parts can't share
 *    stock — real files export lettering/slots on the outer layer). Only an
 *    explicit user override to "outer" in the Layer Mapping card is a part
 *    unconditionally. Untagged loops fall through to (2).
 * 2. **Geometric fallback (even-odd containment depth)**, the same
 *    convention every real nesting/CAM tool and CAD/SVG fill rule already
 *    uses for nested profiles, and the one this parser applies
 *    unconditionally — no hole-count cap, no "this many nested loops is too
 *    ambiguous to trust" escape hatch. A closed loop fully nested inside
 *    another is cut, period, regardless of how many of them there are or
 *    why they were drawn (a bolt pattern and a decorative mosaic look
 *    identical to a cutting machine: both are material removed from inside
 *    a boundary). Concretely: an even-depth loop (0, 2, 4…) is a solid
 *    boundary and becomes its own `Part`; an odd-depth loop is a hole,
 *    attached to its *direct* (tightest-fitting) solid container via
 *    `Part.holes`. This also correctly handles the rarer case of a solid
 *    "island" sitting inside a hole (depth 2) — it becomes its own separate
 *    `Part`, the physically correct reading (a separate cuttable piece).
 *
 * Containment itself (used by both paths) is decided by testing *every*
 * vertex of the candidate loop, with an early exit on the first miss (see
 * `loopFullyInside`) — this, not a count threshold, is what makes the rule
 * above safe: two genuinely separate, merely-adjacent parts never pass
 * full-vertex containment by accident, so when a loop IS fully contained,
 * it really is nested content, no matter how many siblings it has. A loop
 * that self-intersects or
 * straddles its "parent" isn't handled specially.
 *
 * Bend lines: a sheet-metal part's fold line is drawn as an *open* entity by
 * design (a straight line along the fold axis, never meant to close into a
 * loop) — recognized by the same two signals CAD/CAM tools actually use, per
 * direct research rather than a guess: a **center/dashed linetype** (the
 * standard mechanical-drafting convention for a fold axis, matching a
 * regular centerline) and/or a **layer name containing "bend" or "fold"**
 * (case-insensitive — exact names vary by tool/shop: SolidWorks exports
 * "BEND-UP"/"BEND-DOWN", Fusion 360 uses "BEND_EXTENT", etc., so substring
 * matching is the portable choice, not one exact string). Detected bend
 * entities are pulled out *before* the open-contour chaining logic below
 * ever sees them — a real bend line must never (a) get chained into a
 * spurious closed loop, or (b) trigger an open-contour warning, since it was
 * never meant to close in the first place. Each detected line is assigned
 * to whichever part's outline contains its midpoint (`assignBendLinesToParts`)
 * once parts are known, since bend lines are only meaningful in the context
 * of the part they fold.
 *
 * Round-tripping our own export: `writer.ts` always writes an invisible
 * copy of every part's untouched outline/holes on `RTK_SOURCE_OUTER`/
 * `RTK_SOURCE_INTERIOR`, specifically so that reading a file this app just
 * exported never depends on reconstructing geometry that export may have
 * deliberately damaged (holding-tab gaps, common-line-cut segments moved
 * off the boundary). When either reserved layer is present, the three
 * *ready-to-cut* layers (`OUTER_PROFILES`/`INTERIOR_PROFILES`/
 * `COMMON_CUT`) are ignored for part reconstruction — everything else
 * (BEND, an unrecognized/custom layer, layer "0") is read exactly as it
 * would be otherwise. Parts are read directly off the reserved layers — no
 * containment heuristic, no open-contour chaining, nothing left for
 * tabs/common-cut to break. A third-party DXF (no such layer) is completely
 * unaffected and falls through to the reconstruction described below
 * exactly as before.
 *
 * Units: root CLAUDE.md's mm-everywhere convention means a DXF's raw
 * coordinates need converting if the file wasn't authored in mm. The `dxf`
 * package parses `$INSUNITS` (DXF group code 70 under that header var) but
 * doesn't apply it — `Helper.toPolylines()` returns raw drawing units
 * untouched. Read it ourselves and scale every point to mm. A real
 * shop file hit this: `$INSUNITS = 1` (inches), producing "parts" reported
 * as 0.5mm-7mm when they were actually meant to be 12-180mm — silently a
 * factor of 25.4 too small, harmless-looking in a part list but expanding
 * into an invisible-versus-the-sheet nesting preview. Unitless (`0`) or a
 * missing header falls back to an implicit mm assumption (factor 1),
 * matching this project's prior behavior for files that don't say.
 */
import { Helper } from 'dxf';
import type { DxfLayer, DxfPolyline } from 'dxf';
import type { BendDirection, BendLine, Part, Point, Polygon } from '../types';
import { area, boundingBox, boundingBoxMin, pointInPolygon } from '../geometry/polygon';
import {
  COMMON_CUT_LAYER_NAME,
  REMNANT_CUT_LAYER_NAME,
  OUTER_LAYER_NAME,
  INTERIOR_LAYER_NAME,
  SOURCE_OUTER_LAYER_NAME,
  SOURCE_INTERIOR_LAYER_NAME,
  SHEET_BOUNDARY_LAYER_NAME,
  SHEET_BOUNDARY_PHYSICAL_LAYER_NAME,
  SHEET_OUTLINE_LAYER_NAME,
  RESERVED_SOURCE_LAYER_NAMES,
} from './writer';

const RESERVED_SOURCE_LAYER_NAMES_LOWER = new Set(RESERVED_SOURCE_LAYER_NAMES.map((n) => n.toLowerCase()));

/** Endpoints within this distance (mm) are treated as the same point when chaining segments. */
const JOIN_TOLERANCE_MM = 0.01;

/** Case-insensitive substrings of a layer *name* that mark a bend/fold line — see this file's header comment for why these two specific tools' conventions were used, not a guess. */
const BEND_LAYER_KEYWORDS = ['bend', 'fold'];

/** Case-insensitive substrings of a layer's *linetype* name that mark a bend/fold line — the center/dashed convention. */
const BEND_LINETYPE_KEYWORDS = ['center', 'dash', 'phantom', 'hidden'];

function isBendLineLayer(layer: DxfLayer | undefined): boolean {
  if (!layer) return false;
  const name = (layer.name ?? '').toLowerCase();
  const lineType = (layer.lineTypeName ?? '').toLowerCase();
  return BEND_LAYER_KEYWORDS.some((kw) => name.includes(kw)) || BEND_LINETYPE_KEYWORDS.some((kw) => lineType.includes(kw));
}

/**
 * Which way a bend folds, read from its layer name the way CAD tools mark it:
 * SolidWorks writes BEND-UP/BEND-DOWN, others BEND_UP, UP_BEND, BEND DN.
 * Whole words only, so a name like GROUP never reads as up. Undefined when
 * the name doesn't say.
 */
function bendDirectionOf(layer: DxfLayer | undefined): BendDirection | undefined {
  const words = (layer?.name ?? '').toLowerCase().split(/[^a-z]+/).flatMap((w) => (w.startsWith('bend') && w.length > 4 ? ['bend', w.slice(4)] : [w]));
  if (words.includes('down') || words.includes('dn')) return 'down';
  if (words.includes('up')) return 'up';
  return undefined;
}

/**
 * Sheet-metal flat-pattern reference layers that are neither cut geometry
 * nor a bend line — e.g. `BEND_EXTENT` (closed rectangles marking each flat
 * face between bends) and Inventor's `IV_TANGENT` (bend-zone boundary
 * lines). Checked before `isBendLineLayer`, which would otherwise claim
 * `BEND_EXTENT` by its "bend" substring. Real shop files hit this: a
 * `BEND_EXTENT` face rectangle read as cut geometry became a 755×495mm fake
 * hole in a chassis, flipping every mounting hole inside it into a fake
 * separate part.
 */
// Substring match, so e.g. a "Tangential_Cut" layer would also be skipped —
// accepted: no CAD convention researched names cut geometry that way, and
// the user can force any layer back via the Layer Mapping card.
const ANNOTATION_LAYER_KEYWORDS = ['extent', 'tangent'];

function isAnnotationLayer(layer: DxfLayer | undefined): boolean {
  if (!layer) return false;
  const name = (layer.name ?? '').toLowerCase();
  return ANNOTATION_LAYER_KEYWORDS.some((kw) => name.includes(kw));
}

/**
 * `Helper.toPolylines()` resolves each polyline's layer by looking the
 * entity's layer NAME up in the file's LAYER table — a file whose entities
 * reference layers it never declared there (real shop exports: only layer
 * "0" declared, every entity still on OUTER_PROFILES/INTERIOR_PROFILES/
 * BEND/...) comes back with `layer: undefined` on every polyline, silently
 * discarding all role and bend tagging. `helper.denormalised` is the exact
 * entity list `toPolylines()` maps 1:1 in order, so the name is recovered
 * from there whenever the table lookup came back empty.
 */
function polylinesWithEntityLayers(helper: Helper): DxfPolyline[] {
  const { polylines } = helper.toPolylines();
  const entities = helper.denormalised;
  if (entities.length !== polylines.length) return polylines;
  return polylines.map((p, i) => {
    const entityLayerName = entities[i].layer;
    return p.layer || !entityLayerName ? p : { ...p, layer: { name: entityLayerName } };
  });
}

/** `'forced-outer'` comes only from an explicit user override in the Layer Mapping card — unlike a layer-name-detected `'outer'`, it stays a part boundary even inside solid material (see `groupLoopsIntoParts`). */
export type LayerRole = 'outer' | 'forced-outer' | 'interior' | 'unknown';

export type LayerRoleOverride = 'auto' | 'outer' | 'interior' | 'bend' | 'mark' | 'ignore';
export type LayerOverrides = Record<string, LayerRoleOverride>;

export interface DxfLayerInfo {
  name: string;
  entityCount: number;
  detectedRole: LayerRoleOverride;
}

/**
 * Case-insensitive substrings of a layer name marking an authoritative
 * outer-boundary loop. Sourced from real CAD export conventions, not
 * guessed: Autodesk Inventor's `WriteFlatPatternAsDXF` defaults to
 * `IV_OUTER_PROFILE` (customizable, and the convention this project's own
 * real shop test files use, minus the `IV_` prefix); Solid Edge uses
 * `"Outer Loop"`; Onshape uses `"Cut outside"`. Not universal — SolidWorks
 * puts all cut geometry on one layer by default — so this is a signal to
 * prefer when present, not assume; see `groupLoopsIntoParts`.
 */
const OUTER_LAYER_KEYWORDS = ['outer', 'outside'];

/**
 * Case-insensitive substrings of a layer name marking an authoritative
 * hole/cutout loop — same sourcing as `OUTER_LAYER_KEYWORDS` (Inventor's
 * `IV_INTERIOR_PROFILES`, Solid Edge's `"Interior Loop"`, Onshape's `"Cut
 * inside"`); `inner` included as a zero-collision synonym, same spirit as
 * `BEND_LAYER_KEYWORDS` covering both `bend` and `fold`.
 */
const INTERIOR_LAYER_KEYWORDS = ['interior', 'inner', 'inside'];

function classifyLayerRole(layer: DxfLayer | undefined): LayerRole {
  if (!layer) return 'unknown';
  const name = (layer.name ?? '').toLowerCase();
  if (name === SOURCE_OUTER_LAYER_NAME.toLowerCase()) return 'outer';
  if (name === SOURCE_INTERIOR_LAYER_NAME.toLowerCase()) return 'interior';
  if (OUTER_LAYER_KEYWORDS.some((kw) => name.includes(kw))) return 'outer';
  if (INTERIOR_LAYER_KEYWORDS.some((kw) => name.includes(kw))) return 'interior';
  return 'unknown';
}

/** Degenerate loops smaller than this (mm^2) are dropped as parsing noise, not real parts. */
const MIN_LOOP_AREA_MM2 = 1e-4;

/**
 * Inspects all unique layers and entity counts from a DXF string before or
 * during import. Deliberately swallows parse errors and returns `[]`
 * instead of throwing — unlike `parseDXF`, which is the authoritative
 * "did this file actually parse" signal and does throw with real error
 * detail. This function's only consumer merges layer info across
 * potentially many files for a best-effort UI hint (which layers exist,
 * what role they're likely to play); one corrupt file among several
 * shouldn't abort that merge for every other file, and the user already
 * gets a real, detailed error from `parseDXF` for the corrupt file itself.
 */
/** Per-layer entity counts + detected role from an already-tessellated `polylines` array — shared by `inspectDXFLayers` and `parseDXF`'s `layers` field so neither needs its own extra `Helper.toPolylines()` pass. */
function buildLayerInfo(polylines: { layer?: DxfLayer }[]): DxfLayerInfo[] {
  const countMap = new Map<string, number>();
  const layerMap = new Map<string, DxfLayer | undefined>();

  for (const { layer } of polylines) {
    const name = layer?.name || '0';
    if (RESERVED_SOURCE_LAYER_NAMES_LOWER.has(name.toLowerCase())) continue; // internal round-trip bookkeeping, not user-mappable
    countMap.set(name, (countMap.get(name) ?? 0) + 1);
    if (!layerMap.has(name)) {
      layerMap.set(name, layer);
    }
  }

  const result: DxfLayerInfo[] = [];
  for (const [name, count] of countMap.entries()) {
    const layer = layerMap.get(name);
    let detectedRole: LayerRoleOverride = 'auto';
    if (isAnnotationLayer(layer)) {
      detectedRole = 'ignore';
    } else if (isBendLineLayer(layer)) {
      detectedRole = 'bend';
    } else {
      const role = classifyLayerRole(layer);
      if (role === 'outer') detectedRole = 'outer';
      else if (role === 'interior') detectedRole = 'interior';
    }
    result.push({ name, entityCount: count, detectedRole });
  }

  return result.sort((a, b) => b.entityCount - a.entityCount);
}

export function inspectDXFLayers(fileContents: string): DxfLayerInfo[] {
  try {
    const helper = new Helper(fileContents);
    return buildLayerInfo(polylinesWithEntityLayers(helper));
  } catch {
    return [];
  }
}

/** DXF `$INSUNITS` group-70 codes (per the DXF spec) mapped to their mm conversion factor. */
const INSUNITS_TO_MM: Record<number, number> = {
  0: 1, // unitless — assume mm, this project's existing default
  1: 25.4, // inches
  2: 304.8, // feet
  3: 1609344, // miles
  4: 1, // millimeters
  5: 10, // centimeters
  6: 1000, // meters
  7: 1000000, // kilometers
  8: 0.0000254, // microinches
  9: 0.0254, // mils
  10: 914.4, // yards
  13: 0.001, // microns
  14: 100, // decimeters
  21: 304.800609601219, // US survey feet
  22: 25.4000508001016, // US survey inches
};

function mmScaleFromInsUnits(insUnits: unknown): number {
  return typeof insUnits === 'number' && insUnits in INSUNITS_TO_MM ? INSUNITS_TO_MM[insUnits] : 1;
}

let idCounter = 0;
function generatePartId(): string {
  idCounter += 1;
  return `part-${Date.now().toString(36)}-${idCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function pointsClose(a: Point, b: Point, tolerance: number): boolean {
  return Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance;
}

function isClosed(points: Point[], tolerance: number): boolean {
  return points.length >= 3 && pointsClose(points[0], points[points.length - 1], tolerance);
}

/** One segment chain that never closed into a loop — reported, not silently dropped (see `chainIntoClosedLoops`). */
export interface OpenContourGap {
  /** The two loose ends of the unclosed chain — literally where the gap is. */
  start: Point;
  end: Point;
  /** Straight-line distance between them, mm. */
  gapDistanceMM: number;
}

/** A chained loop's role degrades to `'unknown'` the moment two contributing segments disagree — a wrong guess at outer/interior is worse than falling back to the geometric heuristic for that one loop. */
function mergeRole(a: LayerRole, b: LayerRole): LayerRole {
  return a === b ? a : 'unknown';
}

/**
 * Greedily chains open point-sequences end-to-end (matching either endpoint,
 * reversing segments as needed) into closed loops. A chain that never closes
 * isn't a valid part outline and is excluded from `loops` — but unlike
 * before, its endpoints are reported in `gaps` rather than vanishing
 * silently. This matters because it's not always obvious which case a real
 * file falls into: sometimes it's genuine non-part geometry (a dimension
 * line, a construction reference) that's fine to ignore, and sometimes it's
 * a real part's outline with an honest gap from an imperfect CAD export —
 * only the person who knows the file can tell the difference, so the parser
 * reports it and lets the Import step surface it instead of guessing.
 *
 * A `COMMON_CUT`-layer segment (our own CLC export, see `writer.ts`) is
 * physically one cut but geometrically borders *two* parts at once — a
 * one-shot "consume and remove" match would let whichever part's chain
 * reaches it first close, while the other is left permanently short by
 * exactly that segment, however it's fragmented. Such a segment is allowed
 * to be consumed by up to two independent chains; everything else is still
 * a one-shot match, exactly as before.
 */
function chainIntoClosedLoops(
  openSegments: { points: Point[]; role: LayerRole; isCommonCut: boolean }[],
  tolerance: number,
): { loops: { polygon: Polygon; role: LayerRole }[]; gaps: OpenContourGap[] } {
  type PoolEntry = { id: number; points: Point[]; role: LayerRole; isCommonCut: boolean };
  const entries: PoolEntry[] = openSegments.map((s, id) => ({ id, points: s.points, role: s.role, isCommonCut: s.isCommonCut }));
  const remaining: PoolEntry[] = entries.map((e) => ({ ...e, points: e.points.slice() }));
  const usesLeft = new Map<number, number>(entries.filter((e) => e.isCommonCut).map((e) => [e.id, 2]));

  const loops: { polygon: Polygon; role: LayerRole }[] = [];
  const gaps: OpenContourGap[] = [];

  while (remaining.length > 0) {
    const seed = remaining.shift()!;
    let chain: { points: Point[]; role: LayerRole } = { points: seed.points, role: seed.role };
    const consumedCommonCutIds: number[] = [];
    if (seed.isCommonCut) {
      consumedCommonCutIds.push(seed.id);
      usesLeft.set(seed.id, usesLeft.get(seed.id)! - 1);
    }

    let extended = true;
    while (extended && !isClosed(chain.points, tolerance)) {
      extended = false;
      const head = chain.points[0];
      const tail = chain.points[chain.points.length - 1];
      for (let i = 0; i < remaining.length; i++) {
        const seg = remaining[i];
        let newPoints: Point[] | null = null;
        if (pointsClose(seg.points[0], tail, tolerance)) {
          newPoints = chain.points.concat(seg.points.slice(1));
        } else if (pointsClose(seg.points[seg.points.length - 1], tail, tolerance)) {
          newPoints = chain.points.concat(seg.points.slice(0, -1).reverse());
        } else if (pointsClose(seg.points[seg.points.length - 1], head, tolerance)) {
          newPoints = seg.points.slice(0, -1).concat(chain.points);
        } else if (pointsClose(seg.points[0], head, tolerance)) {
          newPoints = seg.points.slice(1).reverse().concat(chain.points);
        } else {
          continue;
        }
        chain = { points: newPoints, role: mergeRole(chain.role, seg.role) };
        if (seg.isCommonCut) {
          consumedCommonCutIds.push(seg.id);
          usesLeft.set(seg.id, usesLeft.get(seg.id)! - 1);
        }
        remaining.splice(i, 1);
        extended = true;
        break;
      }
    }
    const closed = isClosed(chain.points, tolerance);
    if (closed) {
      loops.push({ polygon: chain.points.slice(0, -1), role: chain.role }); // drop the duplicated closing point
    } else if (chain.points.length >= 2) {
      const start = chain.points[0];
      const end = chain.points[chain.points.length - 1];
      gaps.push({ start, end, gapDistanceMM: Math.hypot(end.x - start.x, end.y - start.y) });
    }

    // Any common-cut segment this attempt consumed is still available to
    // close the other part that legitimately shares it, as long as it has a
    // use left — it borders exactly two parts, not one. Only release it back
    // on a successful close: releasing it after a failed attempt too would
    // let one broken chain reseed a second doomed attempt off the same
    // segment, reporting the same gap twice instead of once.
    if (closed) {
      for (const id of consumedCommonCutIds) {
        if ((usesLeft.get(id) ?? 0) > 0) {
          const original = entries[id];
          remaining.push({ id, points: original.points.slice(), role: original.role, isCommonCut: true });
        }
      }
    }
  }

  return { loops, gaps };
}

interface LoopBbox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function loopBbox(loop: Polygon): LoopBbox {
  const min = boundingBoxMin(loop);
  const { width, height } = boundingBox(loop);
  return { minX: min.x, minY: min.y, maxX: min.x + width, maxY: min.y + height };
}

/** Necessary (not sufficient) pre-filter — a real container's bbox must enclose the candidate's. Cheap, avoids the O(vertices) `pointInPolygon` call for obviously-unrelated loop pairs. */
function bboxContains(outer: LoopBbox, inner: LoopBbox): boolean {
  return outer.minX <= inner.minX && outer.minY <= inner.minY && outer.maxX >= inner.maxX && outer.maxY >= inner.maxY;
}

/**
 * True nesting means every vertex of `inner` lies inside `outer` — a hole
 * doesn't cross its parent's boundary. Testing only one representative
 * point (e.g. `inner`'s first vertex) is not safe: a real 85-part shop file
 * (tightly-tessellated adjacent mosaic tiles, not nested) produced false
 * positives from single-point testing — one tile's first vertex happening
 * to land inside an unrelated *adjacent* tile purely by coincidence of
 * shape and proximity, collapsing 85 real parts down to 1. Testing every
 * vertex, with an early exit on the first miss, costs little in the common
 * case (an unrelated adjacent shape typically fails on an early vertex) and
 * is the actual, correct definition of containment for two simple polygons
 * that don't cross.
 */
function loopFullyInside(inner: Polygon, outer: Polygon): boolean {
  for (const v of inner) {
    if (!pointInPolygon(v, outer)) return false;
  }
  return true;
}

/**
 * Groups closed loops into `{ outline, holes }` pairs — layer-tagged loops
 * (see `classifyLayerRole` and the header comment's rule (1) for exactly
 * when an outer tag is honored); untagged loops
 * fall back to the even-odd containment-depth rule described in this file's
 * header comment, applied unconditionally (no hole-count cap — see that
 * comment for why this is safe).
 */
function groupLoopsIntoParts(
  loopEntries: { polygon: Polygon; role: LayerRole }[],
): { parts: { outline: Polygon; holes: Polygon[] }[]; warnings: string[] } {
  const loops = loopEntries.map((e) => e.polygon);
  const roles = loopEntries.map((e) => e.role);
  const areas = loops.map((loop) => Math.abs(area(loop)));
  const bboxes = loops.map(loopBbox);
  const n = loops.length;

  // containers[j] = indices of loops that strictly contain loop j.
  const containers: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j || areas[i] <= areas[j]) continue;
      if (!bboxContains(bboxes[i], bboxes[j])) continue;
      if (loopFullyInside(loops[j], loops[i])) containers[j].push(i);
    }
  }

  const depth = containers.map((list) => list.length);
  const directParent: (number | null)[] = containers.map((list) => {
    if (list.length === 0) return null;
    return list.reduce((tightest, i) => (areas[i] < areas[tightest] ? i : tightest), list[0]);
  });

  // Resolve each loop's solid/hole state parents-before-children (valid
  // order since containment on simple polygons is a strict partial order —
  // no cycles), letting an interior tag or a user-forced outer tag override
  // at that node and otherwise flipping from the immediate parent's
  // resolved state. The flip-based fallback is provably identical to the old `depth[i] % 2`
  // rule by induction (depth 0's parent is conceptually 'hole', flipping an
  // untagged root to 'solid'; each further level flips again) — a file
  // where every loop is 'unknown' (no recognized layer tag anywhere, e.g. a
  // SolidWorks export or anything on layer "0") resolves exactly as before.
  type ResolvedState = 'solid' | 'hole';
  const order = loops.map((_, i) => i).sort((a, b) => depth[a] - depth[b]);
  const resolvedState: ResolvedState[] = new Array(n);
  const attachTo: (number | null)[] = new Array(n).fill(null);

  for (const i of order) {
    const parent = directParent[i];
    const parentState: ResolvedState = parent === null ? 'hole' : resolvedState[parent];

    if (roles[i] === 'forced-outer') {
      resolvedState[i] = 'solid'; // the user explicitly said so in the Layer Mapping card — honored even inside solid material
    } else if (roles[i] === 'outer') {
      // A layer-NAME-detected outer tag is a part as a root or inside a hole
      // (a part nested in another's cutout), but never directly inside solid
      // material: two parts can't occupy the same stock, so a closed contour
      // there is a cut-out regardless of its layer name. Real shop files hit
      // this — lettering and slot outlines exported on OUTER_PROFILES inside
      // a chassis panel came out as 20 tiny fake parts instead of holes.
      resolvedState[i] = parentState === 'solid' ? 'hole' : 'solid';
    } else if (roles[i] === 'interior') {
      resolvedState[i] = 'hole'; // authoritative
    } else {
      resolvedState[i] = parentState === 'solid' ? 'hole' : 'solid';
    }

    if (resolvedState[i] === 'hole') {
      // Walk up past any hole ancestors — flattens an interior-tagged loop
      // nested inside another interior-tagged loop to one real container,
      // instead of alternating solid/hole per nesting level.
      let anc = parent;
      while (anc !== null && resolvedState[anc] !== 'solid') anc = directParent[anc];
      attachTo[i] = anc; // null only for a malformed file — see the guard below
    }
  }

  const warnings: string[] = [];
  const result: { outline: Polygon; holes: Polygon[] }[] = [];

  for (const i of order) {
    if (resolvedState[i] !== 'solid') continue;

    const holeIndices = loops.map((_, j) => j).filter((j) => resolvedState[j] === 'hole' && attachTo[j] === i);
    result.push({ outline: loops[i], holes: holeIndices.map((j) => loops[j]) });
  }

  // An 'interior'-tagged loop with no enclosing solid loop anywhere above it.
  // This used to be resurrected as its own independent part ("rather than
  // silently dropped") on the assumption that it's rare and caused by a
  // mistagged external file — but a self-exported tabbed DXF (holding
  // tabs/micro-joints, writer.ts's `TabConfig`) hits this constantly and
  // isn't rare at all: tabs deliberately leave the outer boundary open (the
  // gap is the point — a machine operator snaps the part free after
  // cutting), so that boundary correctly fails to chain into a closed loop
  // and never makes it into `loops[]` as a container, orphaning every one of
  // its holes. A hole-shaped loop is never valid nestable content regardless
  // of why it's orphaned, so it's reported — not imported as a fake part —
  // in both cases now. Position/size included so a genuinely mistagged real
  // part can still be found and fixed in the source file instead of
  // vanishing into an unlabeled count.
  for (const i of order) {
    if (resolvedState[i] === 'hole' && attachTo[i] === null) {
      const min = boundingBoxMin(loops[i]);
      const { width, height } = boundingBox(loops[i]);
      warnings.push(
        `An interior/cutout-layer loop near (${min.x.toFixed(2)}, ${min.y.toFixed(2)}), ${width.toFixed(2)}×${height.toFixed(2)}mm, had no enclosing outer boundary and was skipped (not imported as a part — a hole has no material of its own to cut). ` +
          'If this came from a DXF exported with holding tabs enabled, that file is a ready-to-cut cut path, not a round-trippable source — re-export without tabs if you need to re-import it. ' +
          'Otherwise, check this loop’s layer and nesting in the source file.',
      );
    }
  }

  return { parts: result, warnings };
}

/**
 * A bend line only means something in the context of the part it folds, but
 * parts aren't known until after `groupLoopsIntoParts` runs — so bend
 * detection happens first (while entities are still being scanned) and
 * assignment happens after, matching each line to whichever part's material
 * (inside its outline, outside its holes) contains its midpoint. A line whose midpoint lands in no part (e.g. a
 * bend drawn fractionally outside a since-adjusted outline) is dropped
 * rather than guessed at.
 */
const BEND_SAMPLES = 9;

function assignBendLinesToParts(bendLines: BendLine[], parts: { outline: Polygon; holes: Polygon[] }[]): BendLine[][] {
  const assigned: BendLine[][] = parts.map(() => []);
  for (const line of bendLines) {
    // Owner = the part with the most of the line on its material (inside its
    // outline, outside its holes). Outline-only containment is not enough: a
    // part sitting in another part's hole (pre-nested files, re-imported nest
    // sheets) lies inside that host's outline too. Several samples, not just
    // the midpoint, because a real bend may cross a slot in its own part.
    let best = -1;
    let bestHits = 0;
    parts.forEach(({ outline, holes }, i) => {
      let hits = 0;
      for (let k = 1; k <= BEND_SAMPLES; k++) {
        const t = k / (BEND_SAMPLES + 1);
        const pt = { x: line.start.x + (line.end.x - line.start.x) * t, y: line.start.y + (line.end.y - line.start.y) * t };
        if (pointInPolygon(pt, outline) && !holes.some((hole) => pointInPolygon(pt, hole))) hits++;
      }
      if (hits > bestHits) {
        best = i;
        bestHits = hits;
      }
    });
    if (best !== -1) assigned[best].push(line);
  }
  return assigned;
}

/**
 * `parseDXF`'s result. "No silent partial results" — the same discipline
 * `NestResult` already holds nesting to (root CLAUDE.md, this package's own
 * CLAUDE.md) — applies just as much to import: a file that parses to fewer
 * parts than it visually contains should say why, not just report a lower
 * count than expected with no explanation.
 */
export interface ParsedDXF {
  parts: Part[];
  /** Non-fatal — open contours (possibly real gaps, possibly intentional non-part geometry like a dimension line), degenerate-loop counts, and interior-tagged loops with no enclosing boundary. Empty when nothing was skipped. */
  warnings: string[];
  /** Same shape `inspectDXFLayers` returns, from this call's own parse pass — read this instead of also calling `inspectDXFLayers` on the same contents, which would parse the file a second time for nothing. */
  layers: DxfLayerInfo[];
  /** True when this file carries the `RTK_SOURCE_OUTER`/`RTK_SOURCE_INTERIOR` round-trip layers (writer.ts) — i.e. this is this app's own nest-sheet export being re-imported, not a fresh raw part file. The app nests such a file's parts as one rigid block (src/utils/rigidGroups.ts) and, when a project is made only of these, restores the exported layout as-is. */
  isReimportedNestSheet: boolean;
  /** Present when this file carries the `RTK_SHEET_BOUNDARY` round-trip rectangle (writer.ts) — the sheet size this export's placements were actually nested against. The Import step applies this to `sheetStore` so re-importing restores the correct Sheet Setup dimensions automatically. */
  reimportedSheetSize?: { width: number; height: number };
  /** Present when this file carries the `RTK_SHEET_BOUNDARY_PHYSICAL` round-trip rectangle (writer.ts) — the physical stock size. The Import step restores this as the sheet size, so an export from a version that cropped the sheet after nesting comes back on its real stock. */
  reimportedPhysicalSheetSize?: { width: number; height: number };
}

function formatGapWarning(gap: OpenContourGap): string {
  const { start, end, gapDistanceMM } = gap;
  return (
    `Open contour between (${start.x.toFixed(2)}, ${start.y.toFixed(2)}) and (${end.x.toFixed(2)}, ${end.y.toFixed(2)}) ` +
    `— a ${gapDistanceMM.toFixed(3)}mm gap kept this from forming a closed part, so it was skipped. If this was ` +
    `meant to be a part, close the gap in your CAD software and re-import; if it's construction/reference ` +
    `geometry, this can be ignored.`
  );
}

export function parseDXF(
  fileContents: string,
  sourceFileName: string,
  layerOverrides?: LayerOverrides,
): ParsedDXF {
  let polylines: { vertices: [number, number][]; layer?: DxfLayer }[];
  let scale: number;
  try {
    const helper = new Helper(fileContents);
    polylines = polylinesWithEntityLayers(helper);
    scale = mmScaleFromInsUnits(helper.parsed.header?.insUnits);
  } catch (err) {
    throw new Error(
      `Failed to parse "${sourceFileName}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const closedLoops: { polygon: Polygon; role: LayerRole }[] = [];
  const openSegments: { points: Point[]; role: LayerRole; isCommonCut: boolean }[] = [];
  const rawBendLines: BendLine[] = [];

  // This app's own lossless round-trip layers (see this file's header
  // comment and writer.ts's SOURCE_OUTER_LAYER_NAME). When present, they're
  // exclusive — every entity on the ready-to-cut layers is skipped below so
  // tabs/common-line-cut damage on those layers can never produce a part,
  // a duplicate, or a stray warning.
  const hasSourceLayers = polylines.some(({ layer }) => RESERVED_SOURCE_LAYER_NAMES_LOWER.has((layer?.name ?? '').toLowerCase()));
  const readyToCutLayerNames = new Set(
    [OUTER_LAYER_NAME, INTERIOR_LAYER_NAME, COMMON_CUT_LAYER_NAME, REMNANT_CUT_LAYER_NAME, SHEET_OUTLINE_LAYER_NAME].map((n) => n.toLowerCase()),
  );

  // `RTK_SHEET_BOUNDARY` (writer.ts) — a single rectangle at (0,0)-(width,
  // height), the sheet size this export's placements were actually nested
  // against. Never a part outline, so captured and skipped unconditionally,
  // independent of `hasSourceLayers`/ready-to-cut exclusion below.
  let reimportedSheetSize: { width: number; height: number } | undefined;
  let reimportedPhysicalSheetSize: { width: number; height: number } | undefined;

  for (const { vertices, layer } of polylines) {
    if (vertices.length < 2) continue;

    const rawLayerName = layer?.name ?? '0';
    if (rawLayerName.toLowerCase() === SHEET_BOUNDARY_LAYER_NAME.toLowerCase()) {
      const pts = vertices.map(([x, y]): Point => ({ x: x * scale, y: y * scale }));
      const { width, height } = boundingBox(pts);
      reimportedSheetSize = { width, height };
      continue;
    }
    if (rawLayerName.toLowerCase() === SHEET_BOUNDARY_PHYSICAL_LAYER_NAME.toLowerCase()) {
      const pts = vertices.map(([x, y]): Point => ({ x: x * scale, y: y * scale }));
      const { width, height } = boundingBox(pts);
      reimportedPhysicalSheetSize = { width, height };
      continue;
    }
    if (hasSourceLayers && readyToCutLayerNames.has(rawLayerName.toLowerCase())) continue;

    const rawOverride = layerOverrides
      ? (layerOverrides[rawLayerName.toLowerCase()] ?? layerOverrides[rawLayerName])
      : undefined;
    const override = rawOverride === 'auto' ? undefined : rawOverride;

    // User chose to exclude annotations, title blocks, or mark lines from cut generation
    if (override === 'ignore' || override === 'mark') continue;
    if (!override && isAnnotationLayer(layer)) continue;

    const points = vertices.map(([x, y]): Point => ({ x: x * scale, y: y * scale }));
    const isBend = override === 'bend' || (!override && isBendLineLayer(layer));

    if (isBend) {
      // A bend line is open by design — a closed shape on a bend-ish layer
      // is a region annotation (a bend-zone/face outline under some name
      // `ANNOTATION_LAYER_KEYWORDS` doesn't cover), not a fold line, and not
      // cut geometry either. Recording it as start->end would fabricate a
      // bend along one of its own edges.
      if (!override && isClosed(points, JOIN_TOLERANCE_MM) && points.length > 3) continue;
      // Pulled out here, before it can be mistaken for a real open-contour
      // gap below.
      const direction = bendDirectionOf(layer);
      rawBendLines.push({ start: points[0], end: points[points.length - 1], ...(direction ? { direction } : {}) });
    } else {
      let role: LayerRole = 'unknown';
      if (override === 'outer') {
        role = 'forced-outer';
      } else if (override === 'interior') {
        role = 'interior';
      } else {
        role = classifyLayerRole(layer);
      }

      if (isClosed(points, JOIN_TOLERANCE_MM)) {
        closedLoops.push({ polygon: points.slice(0, -1), role });
      } else {
        const isCommonCut = rawLayerName.toLowerCase() === COMMON_CUT_LAYER_NAME.toLowerCase();
        openSegments.push({ points, role, isCommonCut });
      }
    }
  }

  const { loops: chainedLoops, gaps } = chainIntoClosedLoops(openSegments, JOIN_TOLERANCE_MM);
  closedLoops.push(...chainedLoops);

  const significantLoops = closedLoops.filter((entry) => Math.abs(area(entry.polygon)) >= MIN_LOOP_AREA_MM2);
  const degenerateCount = closedLoops.length - significantLoops.length;

  const { parts: groupedParts, warnings: holeGroupingWarnings } = groupLoopsIntoParts(significantLoops);
  const bendLinesByPart = assignBendLinesToParts(rawBendLines, groupedParts);

  const parts: Part[] = groupedParts.map(({ outline, holes }, i) => ({
    id: generatePartId(),
    sourceFileName,
    outline,
    holes: holes.length > 0 ? holes : undefined,
    bendLines: bendLinesByPart[i].length > 0 ? bendLinesByPart[i] : undefined,
    bbox: boundingBox(outline),
    quantity: 1,
    rotationAllowed: [0, 90, 180, 270],
  }));

  // Only throw for the truly silent case — nothing at all was found to
  // explain. A gap, a too-small loop, or an orphaned interior loop all
  // already produce a specific warning below, which is strictly more useful
  // than this generic message, so any one of them is enough to skip the
  // throw even with zero real parts.
  if (parts.length === 0 && gaps.length === 0 && degenerateCount === 0 && holeGroupingWarnings.length === 0) {
    throw new Error(`No closed part outlines found in "${sourceFileName}"`);
  }

  const warnings = [
    ...gaps.map(formatGapWarning),
    ...(degenerateCount > 0
      ? [`${degenerateCount} degenerate loop(s) smaller than ${MIN_LOOP_AREA_MM2}mm² were ignored as parsing noise.`]
      : []),
    ...holeGroupingWarnings,
  ];

  return { parts, warnings, layers: buildLayerInfo(polylines), isReimportedNestSheet: hasSourceLayers, reimportedSheetSize, reimportedPhysicalSheetSize };
}
