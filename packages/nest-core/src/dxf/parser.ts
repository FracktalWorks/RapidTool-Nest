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
 * Holes: a part with an internal cutout (bolt hole, pocket) is drawn as two
 * or more nested closed loops, not one. `groupLoopsIntoParts` resolves this
 * two ways, in priority order:
 *
 * 1. **Layer-based (authoritative, when present).** Real CAD exports often
 *    tag outer-boundary and interior-cutout geometry on distinct, named
 *    layers — researched directly rather than guessed: Autodesk Inventor's
 *    `WriteFlatPatternAsDXF` defaults to `IV_OUTER_PROFILE`/
 *    `IV_INTERIOR_PROFILES` (customizable, and the convention this
 *    project's own real shop test files use, minus the `IV_` prefix); Solid
 *    Edge uses `"Outer Loop"`/`"Interior Loop"`; Onshape uses `"Cut
 *    outside"`/`"Cut inside"`. Not universal — SolidWorks puts all cut
 *    geometry on one layer by default — so a loop whose layer matches
 *    `OUTER_LAYER_KEYWORDS`/`INTERIOR_LAYER_KEYWORDS` is trusted outright
 *    (always a part / always a hole, regardless of geometric nesting),
 *    falling through to (2) only when no such tag is present.
 * 2. **Geometric fallback (even-odd containment depth)**, the same
 *    convention CAD/SVG fill rules already use for nested profiles: an
 *    even-depth loop (0, 2, 4…) is a solid boundary and becomes its own
 *    `Part`; an odd-depth loop is a hole, attached to its *direct*
 *    (tightest-fitting) solid container via `Part.holes`. This also
 *    correctly handles the rarer case of a solid "island" sitting inside a
 *    hole (depth 2) — it becomes its own separate `Part`, the physically
 *    correct reading (a separate cuttable piece).
 *
 * Containment itself (used by both paths) is decided by testing *every*
 * vertex of the candidate loop, with an early exit on the first miss (see
 * `loopFullyInside`) — correct for the overwhelming majority of real shop
 * files, where holes cleanly nest without crossing their parent's boundary;
 * a loop that self-intersects or straddles its "parent" isn't handled
 * specially.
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
import type { DxfLayer } from 'dxf';
import type { Part, Point, Polygon } from '../types';
import { area, boundingBox, boundingBoxMin, pointInPolygon } from '../geometry/polygon';
import { COMMON_CUT_LAYER_NAME } from './writer';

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

export type LayerRole = 'outer' | 'interior' | 'unknown';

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
  if (OUTER_LAYER_KEYWORDS.some((kw) => name.includes(kw))) return 'outer';
  if (INTERIOR_LAYER_KEYWORDS.some((kw) => name.includes(kw))) return 'interior';
  return 'unknown';
}

/** Degenerate loops smaller than this (mm^2) are dropped as parsing noise, not real parts. */
const MIN_LOOP_AREA_MM2 = 1e-4;

/**
 * See `groupLoopsIntoParts`'s comment where this is used. Scoped to loops
 * with no recognized outer/interior layer tag (`LayerRole === 'unknown'`)
 * only — an explicitly-tagged loop's role is authoritative and never bails
 * out regardless of its real hole count. For untagged loops, a real
 * mechanical part's hole count staying under this is the assumption that
 * makes hole-vs-independent-part disambiguation safe from geometry alone.
 */
const MAX_HOLES_PER_PART = 20;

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
export function inspectDXFLayers(fileContents: string): DxfLayerInfo[] {
  try {
    const helper = new Helper(fileContents);
    const polylines = helper.toPolylines().polylines;
    const countMap = new Map<string, number>();
    const layerMap = new Map<string, DxfLayer | undefined>();

    for (const { layer } of polylines) {
      const name = layer?.name || '0';
      countMap.set(name, (countMap.get(name) ?? 0) + 1);
      if (!layerMap.has(name)) {
        layerMap.set(name, layer);
      }
    }

    const result: DxfLayerInfo[] = [];
    for (const [name, count] of countMap.entries()) {
      const layer = layerMap.get(name);
      let detectedRole: LayerRoleOverride = 'auto';
      if (isBendLineLayer(layer)) {
        detectedRole = 'bend';
      } else {
        const role = classifyLayerRole(layer);
        if (role === 'outer') detectedRole = 'outer';
        else if (role === 'interior') detectedRole = 'interior';
      }
      result.push({ name, entityCount: count, detectedRole });
    }

    return result.sort((a, b) => b.entityCount - a.entityCount);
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
 * (see `classifyLayerRole`) are resolved authoritatively; untagged loops
 * fall back to the even-odd containment-depth rule described in this file's
 * header comment. Also returns `warnings` for the one case this can still
 * get wrong: an untagged container with more untagged nested loops than
 * `MAX_HOLES_PER_PART` (see that constant's comment).
 */
function groupLoopsIntoParts(
  loopEntries: { polygon: Polygon; role: LayerRole }[],
  collapseAmbiguousArtwork = false,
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
  // no cycles), letting an explicit layer tag override at that node and
  // otherwise flipping from the immediate parent's resolved state. The
  // flip-based fallback is provably identical to the old `depth[i] % 2`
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

    if (roles[i] === 'outer') {
      resolvedState[i] = 'solid'; // authoritative — two outer-tagged loops nested for efficient material use both resolve independently, not as part+hole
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
    const certainHoleIdx = holeIndices.filter((j) => roles[j] === 'interior');
    const uncertainHoleIdx = holeIndices.filter((j) => roles[j] === 'unknown');

    if (roles[i] === 'unknown' && uncertainHoleIdx.length > MAX_HOLES_PER_PART) {
      // This container itself has no layer tag, and geometry alone can't
      // tell "25 real bolt holes" from "a decorative frame wrongly
      // containing 25 independent tiles" past this count — the exact real
      // 85-part shop file this threshold was built for. Authoritatively
      // tagged holes (certainHoleIdx) are never ambiguous, so they stay
      // attached even while bailing on the untagged ones; only the
      // uncertain loops get peeled into independent parts. Unlike before,
      // this is never silent.
      //
      // `collapseAmbiguousArtwork` is the user-opt-in alternative resolution
      // for this same ambiguous case: discard the uncertain loops entirely
      // instead of peeling them into parts, for files that are one
      // decorative/artwork panel rather than many real parts. Deliberately
      // never automatic — a legitimate perforated/mesh panel can have the
      // same "many nested loops, large combined area" signature as artwork,
      // and auto-collapsing would silently discard its real holes, which is
      // worse than today's noisy-but-safe default. Only this explicit flag
      // (threaded from a user-controlled toggle, see dxfFileCache.ts) picks
      // this branch.
      if (collapseAmbiguousArtwork) {
        result.push({ outline: loops[i], holes: certainHoleIdx.map((j) => loops[j]) });
        warnings.push(formatDecorativeCollapseWarning(loops[i], uncertainHoleIdx, areas));
        continue;
      }
      result.push({ outline: loops[i], holes: certainHoleIdx.map((j) => loops[j]) });
      for (const j of uncertainHoleIdx) result.push({ outline: loops[j], holes: [] });
      warnings.push(formatHoleBailoutWarning(loops[i], uncertainHoleIdx.length));
      continue;
    }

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
  // in both cases now. Position/size included (matching
  // `formatHoleBailoutWarning`'s style) so a genuinely mistagged real part
  // can still be found and fixed in the source file instead of vanishing
  // into an unlabeled count.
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

function formatHoleBailoutWarning(containerLoop: Polygon, uncertainHoleCount: number): string {
  const min = boundingBoxMin(containerLoop);
  const { width, height } = boundingBox(containerLoop);
  return (
    `A loop near (${min.x.toFixed(2)}, ${min.y.toFixed(2)}), ${width.toFixed(2)}×${height.toFixed(2)}mm, geometrically ` +
    `contains ${uncertainHoleCount} nested loops with no "outer"/"interior" layer signal to disambiguate — more than the ` +
    `${MAX_HOLES_PER_PART}-hole safety threshold, so each was treated as an independent part instead of a hole. If these ` +
    `should be holes, tag the container's DXF layer with "outer" (or the holes' layers with "interior") to force correct grouping.`
  );
}

function formatDecorativeCollapseWarning(containerLoop: Polygon, uncertainHoleIdx: number[], loopAreas: number[]): string {
  const min = boundingBoxMin(containerLoop);
  const { width, height } = boundingBox(containerLoop);
  const containerArea = Math.abs(area(containerLoop));
  const uncertainAreaSum = uncertainHoleIdx.reduce((sum, j) => sum + loopAreas[j], 0);
  const coveragePct = containerArea > 0 ? (100 * uncertainAreaSum) / containerArea : 0;
  return (
    `A loop near (${min.x.toFixed(2)}, ${min.y.toFixed(2)}), ${width.toFixed(2)}×${height.toFixed(2)}mm, geometrically ` +
    `contains ${uncertainHoleIdx.length} nested loops (covering ${coveragePct.toFixed(0)}% of its area) with no ` +
    `"outer"/"interior" layer signal to disambiguate. "Treat ambiguous decorative/artwork panels as one part" is ` +
    `on, so this was imported as one part and the ${uncertainHoleIdx.length} nested loops were discarded as ` +
    `non-functional interior artwork, not imported as separate parts or holes. If this container actually has real ` +
    `holes or real separate parts nested inside it, turn that setting off and re-import.`
  );
}

interface RawBendLine {
  start: Point;
  end: Point;
}

/**
 * A bend line only means something in the context of the part it folds, but
 * parts aren't known until after `groupLoopsIntoParts` runs — so bend
 * detection happens first (while entities are still being scanned) and
 * assignment happens after, matching each line to whichever part's outline
 * contains its midpoint. A line whose midpoint lands in no part (e.g. a
 * bend drawn fractionally outside a since-adjusted outline) is dropped
 * rather than guessed at.
 */
function assignBendLinesToParts(bendLines: RawBendLine[], outlines: Polygon[]): RawBendLine[][] {
  const assigned: RawBendLine[][] = outlines.map(() => []);
  for (const line of bendLines) {
    const midpoint = { x: (line.start.x + line.end.x) / 2, y: (line.start.y + line.end.y) / 2 };
    const partIndex = outlines.findIndex((outline) => pointInPolygon(midpoint, outline));
    if (partIndex !== -1) assigned[partIndex].push(line);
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
  /** Non-fatal — open contours (possibly real gaps, possibly intentional non-part geometry like a dimension line), degenerate-loop counts, and hole-grouping bailouts (an untagged container with more nested loops than `MAX_HOLES_PER_PART` could disambiguate from geometry alone). Empty when nothing was skipped. */
  warnings: string[];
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
  collapseAmbiguousArtwork?: boolean,
): ParsedDXF {
  let polylines: { vertices: [number, number][]; layer?: DxfLayer }[];
  let scale: number;
  try {
    const helper = new Helper(fileContents);
    polylines = helper.toPolylines().polylines;
    scale = mmScaleFromInsUnits(helper.parsed.header?.insUnits);
  } catch (err) {
    throw new Error(
      `Failed to parse "${sourceFileName}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const closedLoops: { polygon: Polygon; role: LayerRole }[] = [];
  const openSegments: { points: Point[]; role: LayerRole; isCommonCut: boolean }[] = [];
  const rawBendLines: RawBendLine[] = [];

  for (const { vertices, layer } of polylines) {
    if (vertices.length < 2) continue;

    const rawLayerName = layer?.name ?? '0';
    const rawOverride = layerOverrides
      ? (layerOverrides[rawLayerName.toLowerCase()] ?? layerOverrides[rawLayerName])
      : undefined;
    const override = rawOverride === 'auto' ? undefined : rawOverride;

    // User chose to exclude annotations, title blocks, or mark lines from cut generation
    if (override === 'ignore' || override === 'mark') continue;

    const points = vertices.map(([x, y]): Point => ({ x: x * scale, y: y * scale }));
    const isBend = override === 'bend' || (!override && isBendLineLayer(layer));

    if (isBend) {
      // A bend line is open by design — pulled out here, before it can be
      // mistaken for a real open-contour gap below.
      rawBendLines.push({ start: points[0], end: points[points.length - 1] });
    } else {
      let role: LayerRole = 'unknown';
      if (override === 'outer') {
        role = 'outer';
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

  const { parts: groupedParts, warnings: holeGroupingWarnings } = groupLoopsIntoParts(significantLoops, collapseAmbiguousArtwork);
  const bendLinesByPart = assignBendLinesToParts(
    rawBendLines,
    groupedParts.map((p) => p.outline),
  );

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
  // explain. A gap, a too-small loop, or a hole-grouping bailout all already
  // produce a specific warning below, which is strictly more useful than
  // this generic message, so any one of them is enough to skip the throw
  // even with zero real parts.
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

  return { parts, warnings };
}
