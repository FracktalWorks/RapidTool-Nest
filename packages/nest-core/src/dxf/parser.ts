/**
 * DXF parser — extracts closed-loop part outlines from an uploaded DXF file.
 *
 * Uses the `dxf` npm package (pure JS, no DOM/Node-only APIs — safe for the
 * isomorphism rule in this package's CLAUDE.md) for entity parsing and
 * tessellation: it turns ARC/CIRCLE/ELLIPSE/SPLINE and bulged
 * LWPOLYLINE/POLYLINE segments into flat point arrays. `entities.ts` feeds it
 * one model-space entity at a time, expanding block INSERTs itself, and
 * reports what it couldn't read.
 *
 * What this file adds on top: DXF entities that are inherently closed
 * (a closed LWPOLYLINE, a full circle) map 1:1 to a part outline, but a
 * part is often drawn as several open LINE/ARC segments that only form a
 * closed profile when chained end-to-end. `chainIntoClosedLoops` does that
 * chaining by greedy endpoint matching within JOIN_TOLERANCE_MM;
 * `closeSmallGaps` then joins ends still up to GAP_CLOSE_TOLERANCE_MM apart.
 * An outline drawn twice is kept once, and a leftover line lying along an
 * outline already found is dropped; both are reported.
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
import type { DxfLayer } from 'dxf';
import type { BendDirection, BendLine, Part, Point, Polygon } from '../types';
import { area, boundingBox, boundingBoxMin, pointInPolygon } from '../geometry/polygon';
import { entityReportWarnings, readEntityPolylines, type EntityPolyline, type EntityReadReport } from './entities';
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

/**
 * Contour ends still apart after chaining are joined when this close (mm),
 * and the warning says so. Real exports leave such gaps where an inch file
 * rounds, or where a spline meets a line; 0.1 mm is under a laser's kerf, so
 * closing it changes no cut.
 */
const GAP_CLOSE_TOLERANCE_MM = 0.1;

/** Open contour warnings listed one by one before the rest are summed up in one line. */
const MAX_LISTED_GAPS = 10;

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
// Also drawing furniture: a title block or border drawn in model space
// (AutoCAD's sample drawings put it on "Title Block") encloses every part and
// would read as one giant part with the real parts as its holes; AutoCAD's
// "Defpoints" layer holds dimension definition points and never plots.
// Substring match, so e.g. a "Tangential_Cut" layer would also be skipped —
// accepted: no CAD convention researched names cut geometry that way, and
// the user can force any layer back via the Layer Mapping card.
const ANNOTATION_LAYER_KEYWORDS = ['extent', 'tangent', 'title', 'border', 'defpoints'];

function isAnnotationLayer(layer: DxfLayer | undefined): boolean {
  if (!layer) return false;
  const name = (layer.name ?? '').toLowerCase();
  return ANNOTATION_LAYER_KEYWORDS.some((kw) => name.includes(kw));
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
    return buildLayerInfo(readEntityPolylines(new Helper(fileContents), fileContents).polylines);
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

/** The drawing units a user can choose for a file that doesn't state its own. */
export type DxfLengthUnit = 'mm' | 'cm' | 'in' | 'ft' | 'm';

export const DXF_LENGTH_UNIT_TO_MM: Record<DxfLengthUnit, number> = { mm: 1, cm: 10, in: 25.4, ft: 304.8, m: 1000 };

const INSUNITS_TO_LENGTH_UNIT: Partial<Record<number, DxfLengthUnit>> = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' };

export interface ParseDXFOptions {
  /**
   * The file's drawing units, chosen by the user. Replaces `$INSUNITS` —
   * for a file that doesn't state its units (every R12 file, many older
   * exporters), which is otherwise read as millimetres.
   */
  units?: DxfLengthUnit;
}

/** How a file's coordinates were scaled to millimetres. */
export interface DxfUnits {
  /** True when the file states its units: `$INSUNITS` present and nonzero (0 means unitless). */
  stated: boolean;
  /** The units the file was read in: the chosen ones, else the stated ones, else millimetres. Absent when the file states a unit outside `DxfLengthUnit` (yards, microns…) and none was chosen. */
  unit?: DxfLengthUnit;
  /** True when `ParseDXFOptions.units` set the scale. */
  chosen: boolean;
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

function mergeLayers(a: string[], b: string[]): string[] {
  return b.every((name) => a.includes(name)) ? a : [...a, ...b.filter((name) => !a.includes(name))];
}

/** A closed contour, with the layers of the entities it was drawn from. */
interface Loop {
  polygon: Polygon;
  role: LayerRole;
  layers: string[];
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
  openSegments: (OpenChain & { isCommonCut: boolean })[],
  tolerance: number,
): { loops: Loop[]; openChains: OpenChain[] } {
  type PoolEntry = OpenChain & { id: number; isCommonCut: boolean };
  const entries: PoolEntry[] = openSegments.map((s, id) => ({ id, points: s.points, role: s.role, layers: s.layers, isCommonCut: s.isCommonCut }));
  const remaining: PoolEntry[] = entries.map((e) => ({ ...e, points: e.points.slice() }));
  const usesLeft = new Map<number, number>(entries.filter((e) => e.isCommonCut).map((e) => [e.id, 2]));

  const loops: Loop[] = [];
  const openChains: OpenChain[] = [];

  while (remaining.length > 0) {
    const seed = remaining.shift()!;
    let chain: OpenChain = { points: seed.points, role: seed.role, layers: seed.layers };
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
        chain = { points: newPoints, role: mergeRole(chain.role, seg.role), layers: mergeLayers(chain.layers, seg.layers) };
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
      loops.push({ polygon: chain.points.slice(0, -1), role: chain.role, layers: chain.layers }); // drop the duplicated closing point
    } else if (chain.points.length >= 2) {
      openChains.push(chain);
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
          remaining.push({ id, points: original.points.slice(), role: original.role, layers: original.layers, isCommonCut: true });
        }
      }
    }
  }

  return { loops, openChains };
}

/** A segment chain left open by `chainIntoClosedLoops`. */
interface OpenChain {
  points: Point[];
  role: LayerRole;
  layers: string[];
}

/** Every point within `tolerance` of the first: a zero-length line or a point drawn as a line, not a contour. */
function isDegenerateSegment(points: Point[], tolerance: number): boolean {
  return points.every((p) => pointsClose(p, points[0], tolerance));
}

/**
 * Joins contour ends that `chainIntoClosedLoops` left apart by more than
 * its own tolerance but less than `tolerance`, closest pairs first, each end
 * used once: two chains whose ends meet become one, and a chain whose own
 * ends meet closes. Returns the gaps it closed so the caller can say so.
 */
function closeSmallGaps(
  chains: OpenChain[],
  tolerance: number,
): { loops: Loop[]; open: OpenChain[]; closedGaps: number[] } {
  // End id 2i is chain i's start, 2i + 1 its end.
  const endPoint = (id: number) => {
    const pts = chains[id >> 1].points;
    return id & 1 ? pts[pts.length - 1] : pts[0];
  };
  const cell = (v: number) => Math.floor(v / tolerance);
  const grid = new Map<string, number[]>();
  for (let id = 0; id < chains.length * 2; id++) {
    const p = endPoint(id);
    const key = `${cell(p.x)},${cell(p.y)}`;
    const list = grid.get(key);
    if (list) list.push(id);
    else grid.set(key, [id]);
  }
  const candidates: { a: number; b: number; d: number }[] = [];
  for (let a = 0; a < chains.length * 2; a++) {
    const p = endPoint(a);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const b of grid.get(`${cell(p.x) + dx},${cell(p.y) + dy}`) ?? []) {
          if (b <= a) continue;
          // A chain closing on itself needs three points to be a polygon.
          if (b >> 1 === a >> 1 && chains[a >> 1].points.length < 3) continue;
          const q = endPoint(b);
          const d = Math.hypot(p.x - q.x, p.y - q.y);
          if (d <= tolerance) candidates.push({ a, b, d });
        }
      }
    }
  }
  if (candidates.length === 0) return { loops: [], open: chains, closedGaps: [] };
  candidates.sort((x, y) => x.d - y.d);
  const partner = new Map<number, number>();
  const closedGaps: number[] = [];
  for (const { a, b, d } of candidates) {
    if (partner.has(a) || partner.has(b)) continue;
    partner.set(a, b);
    partner.set(b, a);
    closedGaps.push(d);
  }

  const loops: Loop[] = [];
  const open: OpenChain[] = [];
  const visited = new Set<number>();
  // Walks from end `entry` through its chain and on across each joined gap; returns whether it came back round.
  const walk = (entry: number): OpenChain & { closed: boolean } => {
    const points: Point[] = [];
    let role: LayerRole | null = null;
    let layers: string[] = [];
    let at = entry;
    for (;;) {
      const i = at >> 1;
      visited.add(i);
      const pts = at & 1 ? chains[i].points.slice().reverse() : chains[i].points;
      for (const p of pts) points.push(p);
      role = role === null ? chains[i].role : mergeRole(role, chains[i].role);
      layers = mergeLayers(layers, chains[i].layers);
      const next = partner.get(at ^ 1);
      if (next === undefined) return { points, role, layers, closed: false };
      if (next === entry) return { points, role, layers, closed: true };
      at = next;
    }
  };
  // Open paths first, from an end that joins nothing; whatever is left joins up in rings.
  for (let id = 0; id < chains.length * 2; id++) {
    if (visited.has(id >> 1) || partner.has(id)) continue;
    const { points, role, layers } = walk(id);
    open.push({ points, role, layers });
  }
  for (let i = 0; i < chains.length; i++) {
    if (visited.has(i)) continue;
    const { points, role, layers } = walk(2 * i);
    loops.push({ polygon: points, role, layers });
  }
  return { loops, open, closedGaps };
}

/**
 * The same outline twice in the same place (an entity duplicated in the
 * source file) is one part: equal bounding box and area within `tolerance`,
 * and every vertex of each on the other's outline — a mirror image with the
 * same box and area is a different shape and stays.
 */
function removeDuplicateLoops<T extends { polygon: Polygon }>(loops: T[], tolerance: number): { kept: T[]; removed: number } {
  const kept: T[] = [];
  const cellSize = tolerance * 10;
  const cell = (v: number) => Math.round(v / cellSize);
  const seen = new Map<string, { polygon: Polygon; bbox: LoopBbox; area: number }[]>();
  let removed = 0;
  for (const loop of loops) {
    const bbox = loopBbox(loop.polygon);
    const a = Math.abs(area(loop.polygon));
    const cx = cell(bbox.minX);
    const cy = cell(bbox.minY);
    let same = false;
    // Neighbouring cells too: a copy within tolerance can round into the next one.
    for (let dx = -1; dx <= 1 && !same; dx++) {
      for (let dy = -1; dy <= 1 && !same; dy++) {
        same = (seen.get(`${cx + dx},${cy + dy}`) ?? []).some(
          (o) =>
            Math.abs(o.bbox.minX - bbox.minX) <= tolerance &&
            Math.abs(o.bbox.minY - bbox.minY) <= tolerance &&
            Math.abs(o.bbox.maxX - bbox.maxX) <= tolerance &&
            Math.abs(o.bbox.maxY - bbox.maxY) <= tolerance &&
            Math.abs(o.area - a) <= Math.max(1e-6, a * 1e-6) &&
            loop.polygon.every((p) => onLoopBoundary(p, o.polygon, tolerance)) &&
            o.polygon.every((p) => onLoopBoundary(p, loop.polygon, tolerance)),
        );
      }
    }
    if (same) {
      removed++;
      continue;
    }
    const key = `${cx},${cy}`;
    const bucket = seen.get(key) ?? [];
    bucket.push({ polygon: loop.polygon, bbox, area: a });
    seen.set(key, bucket);
    kept.push(loop);
  }
  return { kept, removed };
}

/**
 * How far a HATCH boundary may sit from the drawn outline it fills, as a
 * share of the loop's diagonal. Both are tessellated, and not alike: a fill's
 * polyline path draws its arcs from bulges, a drawn ARC in 5° steps from its
 * own start, so a vertex of one can sit a chord's sagitta off the other (0.05%
 * of the diagonal measured on ezdxf's hatches_1.dxf). That holds for the 5°
 * steps the package draws arcs in; a coarser tessellation would need more.
 */
const HATCH_MATCH_FRACTION = 0.001;

/** A shape covering more grid cells than this is kept aside and checked against everything, so one huge outline doesn't fill the grid. */
const MAX_GRID_CELLS_PER_SHAPE = 4096;

/** An outline as the hatch checks compare against it. */
interface Shape {
  polygon: Polygon;
  box: LoopBbox;
}

function shapeOf(polygon: Polygon): Shape {
  return { polygon, box: loopBbox(polygon) };
}

function hatchTolerance(box: LoopBbox): number {
  return Math.max(JOIN_TOLERANCE_MM, HATCH_MATCH_FRACTION * Math.hypot(box.maxX - box.minX, box.maxY - box.minY));
}

/** Whether two outlines are one shape: the same box, and every vertex of each on the other's outline, to within `tolerance`. */
function sameShape(a: Shape, b: Shape, tolerance: number): boolean {
  return (
    Math.abs(a.box.minX - b.box.minX) <= tolerance &&
    Math.abs(a.box.minY - b.box.minY) <= tolerance &&
    Math.abs(a.box.maxX - b.box.maxX) <= tolerance &&
    Math.abs(a.box.maxY - b.box.maxY) <= tolerance &&
    a.polygon.every((p) => onLoopBoundary(p, b.polygon, tolerance)) &&
    b.polygon.every((p) => onLoopBoundary(p, a.polygon, tolerance))
  );
}

/**
 * Shapes bucketed by a grid over their boxes, so each hatch check visits only
 * the shapes near it: with thousands of small fills, testing every pair runs
 * into billions. The cell is the median shape size.
 */
class ShapeGrid<T extends Shape> {
  private readonly cells = new Map<string, T[]>();
  private readonly large: T[] = [];
  private readonly size: number;

  constructor(private readonly shapes: T[]) {
    const sizes = shapes.map((s) => Math.max(s.box.maxX - s.box.minX, s.box.maxY - s.box.minY)).sort((a, b) => a - b);
    this.size = Math.max(sizes[Math.floor(sizes.length / 2)] ?? 1, 1e-6);
    for (const shape of shapes) {
      const r = this.range(shape.box, 0);
      if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > MAX_GRID_CELLS_PER_SHAPE) {
        this.large.push(shape);
        continue;
      }
      for (let x = r.x0; x <= r.x1; x++) {
        for (let y = r.y0; y <= r.y1; y++) {
          const key = `${x},${y}`;
          const cell = this.cells.get(key);
          if (cell) cell.push(shape);
          else this.cells.set(key, [shape]);
        }
      }
    }
  }

  private range(box: LoopBbox, margin: number) {
    return {
      x0: Math.floor((box.minX - margin) / this.size),
      x1: Math.floor((box.maxX + margin) / this.size),
      y0: Math.floor((box.minY - margin) / this.size),
      y1: Math.floor((box.maxY + margin) / this.size),
    };
  }

  /** The shapes whose boxes may come within `margin` of `box`. */
  near(box: LoopBbox, margin: number): T[] {
    const r = this.range(box, margin);
    if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > MAX_GRID_CELLS_PER_SHAPE) return this.shapes;
    const found = new Set<T>(this.large);
    for (let x = r.x0; x <= r.x1; x++) {
      for (let y = r.y0; y <= r.y1; y++) for (const shape of this.cells.get(`${x},${y}`) ?? []) found.add(shape);
    }
    return [...found];
  }
}

/** The two boxes' overlap grown by `margin`, or null where they don't meet. */
function overlapOf(a: LoopBbox, b: LoopBbox, margin: number): LoopBbox | null {
  const o = { minX: Math.max(a.minX, b.minX) - margin, minY: Math.max(a.minY, b.minY) - margin, maxX: Math.min(a.maxX, b.maxX) + margin, maxY: Math.min(a.maxY, b.maxY) + margin };
  return o.minX > o.maxX || o.minY > o.maxY ? null : o;
}

/**
 * Whether `a` reaches inside `b` farther than `depth` from its outline,
 * judged at `a`'s vertices and at quarters along its edges within `box`
 * (two bars crossing as a plus sign have no vertex inside each other, but
 * their edges' middles are). Only points in the overlap are tested, so a big
 * outline doesn't cost its every point against every point of another.
 */
function reachesInsideWithin(a: Polygon, b: Polygon, box: LoopBbox, depth: number): boolean {
  for (let i = 0; i < a.length; i++) {
    const p = a[i];
    const q = a[(i + 1) % a.length];
    for (const t of [0, 0.25, 0.5, 0.75]) {
      const s = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
      if (s.x < box.minX || s.x > box.maxX || s.y < box.minY || s.y > box.maxY) continue;
      if (pointInPolygon(s, b) && !onLoopBoundary(s, b, depth)) return true;
    }
  }
  return false;
}

/**
 * Whether a fill-only outline is clear to read as a part: it neither
 * overlaps nor surrounds any drawn outline, nor reaches into another hatch's
 * fill. A fill inside a drawn part, or inside another fill, can mark an area
 * of it (a label, a zone), and read as an outline it would become a hole cut
 * out of the part; one round drawn outlines can be a background, and would
 * turn the parts into its holes. Those are left out, with a warning, rather
 * than guessed at. A hatch's own islands are its holes, so loops of one hatch
 * aren't tested against each other. Every outline counts as the solid it
 * bounds: a fill or drawn outline inside another hatch's island counts as
 * inside that hatch, and is left out too — a part nested in a hole drawn only
 * as fills is rare, and refusing it loudly beats guessing which loop is which.
 */
function fillIsClear(fill: Shape & { hatch: number }, drawn: ShapeGrid<Shape>, fills: ShapeGrid<Shape & { hatch: number }>): boolean {
  const depth = hatchTolerance(fill.box);
  for (const d of drawn.near(fill.box, depth)) {
    const box = overlapOf(fill.box, d.box, depth);
    if (!box) continue;
    if (reachesInsideWithin(fill.polygon, d.polygon, box, depth) || reachesInsideWithin(d.polygon, fill.polygon, box, depth)) return false;
    // One that hugs the fill's outline (a chamfer the fill doesn't have) reaches in by less than the tolerance, but is still inside it.
    if (bboxContains(fill.box, d.box) && loopFullyInside(d.polygon, fill.polygon)) return false;
  }
  for (const other of fills.near(fill.box, depth)) {
    if (other.hatch === fill.hatch) continue;
    const box = overlapOf(fill.box, other.box, depth);
    if (box && reachesInsideWithin(fill.polygon, other.polygon, box, depth)) return false;
  }
  return true;
}

function orientation(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/** The segments cross at a point inside both; touching, sharing an end or running along each other doesn't count. */
function segmentsCrossProperly(a: Point, b: Point, c: Point, d: Point): boolean {
  const eps = 1e-9 * Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(d.x - c.x, d.y - c.y)) ** 2;
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps));
}

/** Some vertex of `a` lies inside `b`, farther than `depth` from its outline. */
function reachesInside(a: Polygon, b: Polygon, depth: number): boolean {
  return a.some((v) => pointInPolygon(v, b) && !onLoopBoundary(v, b, depth));
}

/** Edges of `loop` whose box meets `box`. */
function edgesIn(loop: Polygon, box: LoopBbox): [Point, Point][] {
  const out: [Point, Point][] = [];
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    if (Math.max(a.x, b.x) < box.minX || Math.min(a.x, b.x) > box.maxX || Math.max(a.y, b.y) < box.minY || Math.min(a.y, b.y) > box.maxY) continue;
    out.push([a, b]);
  }
  return out;
}

/**
 * Closed contours whose outlines cross another's: neither nested nor apart,
 * so the even-odd grouping keeps each as its own part (an ArchiCAD export's
 * screw circles straddling a panel edge came out as 11 small discs). The
 * smaller of each crossing pair is counted.
 */
function countCrossingLoops(loops: Polygon[], boxes: LoopBbox[]): number {
  const crossing = new Set<number>();
  const areas = loops.map((l) => Math.abs(area(l)));
  // Sweep along x: only loops whose x-ranges overlap are compared.
  const byMinX = loops.map((_, k) => k).sort((p, q) => boxes[p].minX - boxes[q].minX);
  for (let si = 0; si < byMinX.length; si++) {
    const i = byMinX[si];
    for (let sj = si + 1; sj < byMinX.length && boxes[byMinX[sj]].minX <= boxes[i].maxX; sj++) {
      const j = byMinX[sj];
      const a = boxes[i];
      const b = boxes[j];
      const overlap = { minX: Math.max(a.minX, b.minX), minY: Math.max(a.minY, b.minY), maxX: Math.min(a.maxX, b.maxX), maxY: Math.min(a.maxY, b.maxY) };
      if (overlap.minX > overlap.maxX || overlap.minY > overlap.maxY) continue;
      const smaller = areas[i] <= areas[j] ? i : j;
      if (crossing.has(smaller)) continue;
      const ei = edgesIn(loops[i], overlap);
      const ej = edgesIn(loops[j], overlap);
      if (!ei.some(([p, q]) => ej.some(([r, s]) => segmentsCrossProperly(p, q, r, s)))) continue;
      // A curve tangent to an edge can cross it by a hair once both are tessellated: only a real overlap counts.
      if (reachesInside(loops[i], loops[j], JOIN_TOLERANCE_MM) || reachesInside(loops[j], loops[i], JOIN_TOLERANCE_MM)) crossing.add(smaller);
    }
  }
  return crossing.size;
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function onLoopBoundary(p: Point, loop: Polygon, tolerance: number): boolean {
  for (let i = 0; i < loop.length; i++) {
    if (distanceToSegment(p, loop[i], loop[(i + 1) % loop.length]) <= tolerance) return true;
  }
  return false;
}

/**
 * An open chain lying wholly along one closed loop's boundary (a line drawn
 * twice, or one overlapping an edge) adds no cut. Checked at each vertex and
 * at points along each segment, so a chord between two boundary points
 * doesn't count.
 */
function liesOnSomeLoop(chain: Point[], loops: Polygon[], loopBoxes: LoopBbox[], tolerance: number): boolean {
  const box = loopBbox(chain);
  const samples: Point[] = [];
  for (let i = 0; i + 1 < chain.length; i++) {
    for (const t of [0, 0.25, 0.5, 0.75]) samples.push({ x: chain[i].x + (chain[i + 1].x - chain[i].x) * t, y: chain[i].y + (chain[i + 1].y - chain[i].y) * t });
  }
  samples.push(chain[chain.length - 1]);
  return loops.some((loop, k) => {
    const b = loopBoxes[k];
    if (box.minX < b.minX - tolerance || box.maxX > b.maxX + tolerance || box.minY < b.minY - tolerance || box.maxY > b.maxY + tolerance) return false;
    return samples.every((p) => onLoopBoundary(p, loop, tolerance));
  });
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
  const t = JOIN_TOLERANCE_MM;
  return outer.minX - t <= inner.minX && outer.minY - t <= inner.minY && outer.maxX + t >= inner.maxX && outer.maxY + t >= inner.maxY;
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
  // A vertex on the outline counts as inside: a square inscribed in a circle
  // touches it at its corners, and read strictly it came out as a second,
  // overlapping part instead of a hole.
  const within = (p: Point) => pointInPolygon(p, outer) || onLoopBoundary(p, outer, JOIN_TOLERANCE_MM);
  for (const v of inner) {
    if (!within(v)) return false;
  }
  // Every vertex on a concave outline can still leave the loop outside it
  // (a triangle spanning a U's opening), so the edges' midpoints must be in too.
  for (let i = 0; i < inner.length; i++) {
    const a = inner[i];
    const b = inner[(i + 1) % inner.length];
    if (!within({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })) return false;
  }
  return true;
}

/** Edges this close (mm) count as touching: containment's own tolerance, so a cell that meets the frame's edge is also a loop inside it. */
const FRAME_TOUCH_TOLERANCE_MM = JOIN_TOLERANCE_MM;

/** A border ring's inner rectangle sits at most this fraction of the outer one's shorter side in from each of its edges. */
const BORDER_RING_MAX_INSET = 0.1;

function nearBoxEdge(p: Point, box: LoopBbox, tol: number): boolean {
  if (p.x < box.minX - tol || p.x > box.maxX + tol || p.y < box.minY - tol || p.y > box.maxY + tol) return false;
  return Math.abs(p.x - box.minX) <= tol || Math.abs(p.x - box.maxX) <= tol || Math.abs(p.y - box.minY) <= tol || Math.abs(p.y - box.maxY) <= tol;
}

function isAxisAlignedRectangle(loop: Polygon, box: LoopBbox, loopArea: number): boolean {
  const tol = FRAME_TOUCH_TOLERANCE_MM;
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  return w > tol && h > tol && loopArea >= 0.999 * w * h && loop.every((p) => nearBoxEdge(p, box, tol));
}

/** A title block has a cell for each of name, date, scale, drawing number…; one or two rectangles at an edge are notches drawn as loops of their own. */
const MIN_TITLE_BLOCK_CELLS = 3;

/** A title block sits in a corner and stays within this fraction of the frame's width and of its height. */
const TITLE_BLOCK_MAX_SPAN = 0.5;

/** Cells sharing edges cover their block's box; scattered cut-outs that happen to touch don't. */
const TITLE_BLOCK_MIN_FILL = 0.98;

function sharesEdge(a: LoopBbox, b: LoopBbox, tol: number): boolean {
  const xOverlap = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const yOverlap = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  const meetX = Math.abs(a.maxX - b.minX) <= tol || Math.abs(b.maxX - a.minX) <= tol;
  const meetY = Math.abs(a.maxY - b.minY) <= tol || Math.abs(b.maxY - a.minY) <= tol;
  return (meetX && yOverlap > tol) || (meetY && xOverlap > tol);
}

/**
 * The cells of a title block drawn as closed rectangles inside `frame`: at
 * least `MIN_TITLE_BLOCK_CELLS` empty rectangles joined edge to edge, tiling
 * a block that fills one of its corners and spans at most
 * `TITLE_BLOCK_MAX_SPAN` of it each way. Empty when there is none.
 */
function findTitleBlockCells(frame: LoopBbox, candidates: number[], bboxes: LoopBbox[], areas: number[]): number[] {
  if (candidates.length < MIN_TITLE_BLOCK_CELLS) return [];
  const tol = FRAME_TOUCH_TOLERANCE_MM;
  const root = candidates.map((_, k) => k);
  const find = (k: number): number => {
    while (root[k] !== k) k = root[k] = root[root[k]];
    return k;
  };
  // Two boxes share an edge only where one's max meets the other's min, so
  // index the mins: each box looks up just the boxes starting where it ends.
  const key = (v: number) => Math.round(v / tol);
  const byMinX = new Map<number, number[]>();
  const byMinY = new Map<number, number[]>();
  const add = (map: Map<number, number[]>, at: number, k: number) => {
    const list = map.get(at);
    if (list) list.push(k);
    else map.set(at, [k]);
  };
  candidates.forEach((j, k) => {
    add(byMinX, key(bboxes[j].minX), k);
    add(byMinY, key(bboxes[j].minY), k);
  });
  candidates.forEach((j, k) => {
    const a = bboxes[j];
    for (let d = -1; d <= 1; d++) {
      for (const m of [...(byMinX.get(key(a.maxX) + d) ?? []), ...(byMinY.get(key(a.maxY) + d) ?? [])]) {
        if (sharesEdge(a, bboxes[candidates[m]], tol)) root[find(k)] = find(m);
      }
    }
  });
  const groups = new Map<number, number[]>();
  candidates.forEach((j, k) => {
    const g = find(k);
    const list = groups.get(g);
    if (list) list.push(j);
    else groups.set(g, [j]);
  });
  for (const cells of groups.values()) {
    if (cells.length < MIN_TITLE_BLOCK_CELLS) continue;
    const block = { ...bboxes[cells[0]] };
    for (const j of cells) {
      block.minX = Math.min(block.minX, bboxes[j].minX);
      block.minY = Math.min(block.minY, bboxes[j].minY);
      block.maxX = Math.max(block.maxX, bboxes[j].maxX);
      block.maxY = Math.max(block.maxY, bboxes[j].maxY);
    }
    const w = block.maxX - block.minX;
    const h = block.maxY - block.minY;
    const inCorner =
      (Math.abs(block.minX - frame.minX) <= tol || Math.abs(block.maxX - frame.maxX) <= tol) &&
      (Math.abs(block.minY - frame.minY) <= tol || Math.abs(block.maxY - frame.maxY) <= tol);
    if (!inCorner) continue;
    if (w > TITLE_BLOCK_MAX_SPAN * (frame.maxX - frame.minX) || h > TITLE_BLOCK_MAX_SPAN * (frame.maxY - frame.minY)) continue;
    if (cells.reduce((s, j) => s + areas[j], 0) < TITLE_BLOCK_MIN_FILL * w * h) continue;
    return cells;
  }
  return [];
}

interface DrawingFrame {
  index: number;
  /** Cut-outs directly inside the frame that hold a part. */
  holdingCount: number;
  /** Layers of every loop but the frame and its title-block cells. */
  otherLayers: Set<string>;
}

/**
 * Rectangles that look like a drawing frame round the parts: a frame on a
 * plain layer reads as one part with the real parts as its cut-outs. Only
 * reported, never skipped: a real blank with corner reliefs or tabs and a
 * part nested in a cut-out has exactly the same geometry, at any size.
 */
function findDrawingFrames(
  tree: {
    loops: Polygon[];
    roles: LayerRole[];
    areas: number[];
    bboxes: LoopBbox[];
    directParent: (number | null)[];
    resolvedState: ('solid' | 'hole')[];
  },
  layersOf: (i: number) => string[],
): DrawingFrame[] {
  const { loops, roles, areas, bboxes, directParent, resolvedState } = tree;
  const n = loops.length;
  const children: number[][] = Array.from({ length: n }, () => []);
  const holdsSolid: boolean[] = new Array(n).fill(false);
  for (let k = 0; k < n; k++) {
    const p = directParent[k];
    if (p === null) continue;
    children[p].push(k);
    if (resolvedState[k] === 'solid') holdsSolid[p] = true;
  }

  const frames: DrawingFrame[] = [];
  for (let i = 0; i < n; i++) {
    if (directParent[i] !== null || roles[i] !== 'unknown') continue;
    const box = bboxes[i];
    const holes = children[i].filter((j) => resolvedState[j] === 'hole');
    if (!holes.some((j) => holdsSolid[j])) continue;
    if (!isAxisAlignedRectangle(loops[i], box, areas[i])) continue;

    const candidates = holes.filter((j) => children[j].length === 0 && isAxisAlignedRectangle(loops[j], bboxes[j], areas[j]));
    const cells = findTitleBlockCells(box, candidates, bboxes, areas);
    if (cells.length === 0) continue;

    const cellSet = new Set(cells);
    const content = holes.filter((j) => !cellSet.has(j));
    const minSide = Math.min(box.maxX - box.minX, box.maxY - box.minY);
    const borderRing = content.some(
      (j) =>
        holdsSolid[j] &&
        isAxisAlignedRectangle(loops[j], bboxes[j], areas[j]) &&
        bboxes[j].minX - box.minX <= BORDER_RING_MAX_INSET * minSide &&
        box.maxX - bboxes[j].maxX <= BORDER_RING_MAX_INSET * minSide &&
        bboxes[j].minY - box.minY <= BORDER_RING_MAX_INSET * minSide &&
        box.maxY - bboxes[j].maxY <= BORDER_RING_MAX_INSET * minSide,
    );
    if (borderRing) continue;

    // Every other loop in the file, inside the frame or not: setting a layer to Ignore drops them all.
    const otherLayers = new Set<string>();
    for (let k = 0; k < n; k++) {
      if (k !== i && !cellSet.has(k)) for (const name of layersOf(k)) otherLayers.add(name);
    }
    frames.push({ index: i, holdingCount: content.filter((j) => holdsSolid[j]).length, otherLayers });
  }
  return frames;
}

function formatFrameWarning(frame: Loop, box: LoopBbox, { holdingCount, otherLayers }: DrawingFrame): string {
  const names = frame.layers.map((name) => `"${name}"`).join(', ');
  const layerText = `${frame.layers.length === 1 ? 'layer' : 'layers'} ${names}`;
  const ignore = frame.layers.every((name) => !otherLayers.has(name))
    ? `set ${layerText} to Ignore in Layer Mapping`
    : 'put it on a layer of its own in your CAD software and set that layer to Ignore in Layer Mapping';
  return (
    `A ${(box.maxX - box.minX).toFixed(2)}×${(box.maxY - box.minY).toFixed(2)}mm rectangle on ${layerText} has ${holdingCount} cut-out(s) with a part inside ` +
    `and a block of cells in its corner, like a drawing frame. If it is a frame, ${ignore}; if it is a real part, nothing needs doing.`
  );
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
  loopEntries: Loop[],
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

  const frames = findDrawingFrames({ loops, roles, areas, bboxes, directParent, resolvedState }, (i) => loopEntries[i].layers);
  const warnings: string[] = frames.map((f) => formatFrameWarning(loopEntries[f.index], bboxes[f.index], f));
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
  /** How the file's coordinates were scaled to millimetres — whether it states its units, and the units used. */
  units: DxfUnits;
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
  options?: ParseDXFOptions,
): ParsedDXF {
  let polylines: EntityPolyline[];
  let scale: number;
  let entityReport: EntityReadReport;
  let paperSpaceCount: number;
  let unitsUnstated: boolean;
  let imperialMeasurement: boolean;
  let units: DxfUnits;
  try {
    const helper = new Helper(fileContents);
    const read = readEntityPolylines(helper, fileContents);
    polylines = read.polylines;
    entityReport = read.report;
    paperSpaceCount = read.report.paperSpace;
    const insUnits = helper.parsed.header?.insUnits;
    unitsUnstated = insUnits === undefined || insUnits === 0;
    imperialMeasurement = helper.parsed.header?.measurement === 0;
    const chosen = options?.units;
    scale = chosen ? DXF_LENGTH_UNIT_TO_MM[chosen] : mmScaleFromInsUnits(insUnits);
    units = {
      stated: !unitsUnstated,
      unit: chosen ?? (unitsUnstated ? 'mm' : INSUNITS_TO_LENGTH_UNIT[insUnits as number]),
      chosen: chosen !== undefined,
    };
  } catch (err) {
    throw new Error(
      `Failed to parse "${sourceFileName}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const closedLoops: Loop[] = [];
  const hatchLoops: (Loop & { hatch: number })[] = [];
  // Closed outlines left out by layer (annotation, Ignore, Mark, bend zones, this app's ready-to-cut layers): a fill of one of these shapes is left out with it.
  const excludedShapes: Shape[] = [];
  const openSegments: (OpenChain & { isCommonCut: boolean })[] = [];
  const rawBendLines: BendLine[] = [];
  const annotationLayersSkipped = new Set<string>();

  // This app's own lossless round-trip layers (see this file's header
  // comment and writer.ts's SOURCE_OUTER_LAYER_NAME). When present, they're
  // exclusive — every entity on the ready-to-cut layers is skipped below so
  // tabs/common-line-cut damage on those layers can never produce a part,
  // a duplicate, or a stray warning.
  const hasSourceLayers = polylines.some(({ layer, hatchId }) => hatchId === undefined && RESERVED_SOURCE_LAYER_NAMES_LOWER.has((layer?.name ?? '').toLowerCase()));
  const readyToCutLayerNames = new Set(
    [OUTER_LAYER_NAME, INTERIOR_LAYER_NAME, COMMON_CUT_LAYER_NAME, REMNANT_CUT_LAYER_NAME, SHEET_OUTLINE_LAYER_NAME].map((n) => n.toLowerCase()),
  );

  // `RTK_SHEET_BOUNDARY` (writer.ts) — a single rectangle at (0,0)-(width,
  // height), the sheet size this export's placements were actually nested
  // against. Never a part outline, so captured and skipped unconditionally,
  // independent of `hasSourceLayers`/ready-to-cut exclusion below.
  let reimportedSheetSize: { width: number; height: number } | undefined;
  let reimportedPhysicalSheetSize: { width: number; height: number } | undefined;

  for (const { vertices, layer, hatchId } of polylines) {
    if (vertices.length < 2) continue;
    const excludeIfClosed = () => {
      if (hatchId !== undefined) return;
      const pts = vertices.map(([x, y]): Point => ({ x: x * scale, y: y * scale }));
      if (pts.length > 3 && isClosed(pts, JOIN_TOLERANCE_MM)) excludedShapes.push(shapeOf(pts.slice(0, -1)));
    };

    const rawLayerName = layer?.name ?? '0';
    const onSheetLayer = [SHEET_BOUNDARY_LAYER_NAME, SHEET_BOUNDARY_PHYSICAL_LAYER_NAME].some((n) => n.toLowerCase() === rawLayerName.toLowerCase());
    // This app's exports draw the sheet as a rectangle, never a fill: a hatch there says nothing about the sheet size.
    if (hatchId !== undefined && onSheetLayer) continue;
    if (onSheetLayer) excludeIfClosed();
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
    if (hasSourceLayers && readyToCutLayerNames.has(rawLayerName.toLowerCase())) {
      excludeIfClosed();
      continue;
    }

    const rawOverride = layerOverrides
      ? (layerOverrides[rawLayerName.toLowerCase()] ?? layerOverrides[rawLayerName])
      : undefined;
    const override = rawOverride === 'auto' ? undefined : rawOverride;

    // User chose to exclude annotations, title blocks, or mark lines from cut generation
    if (override === 'ignore' || override === 'mark') {
      excludeIfClosed();
      continue;
    }
    if (!override && isAnnotationLayer(layer)) {
      if (hatchId === undefined) annotationLayersSkipped.add(rawLayerName);
      excludeIfClosed();
      continue;
    }

    const points = vertices.map(([x, y]): Point => ({ x: x * scale, y: y * scale }));
    const isBend = override === 'bend' || (!override && isBendLineLayer(layer));

    if (hatchId !== undefined) {
      // A fill is never a fold line: on a bend layer it marks the bend zone.
      if (isBend) continue;
      const role: LayerRole = override === 'outer' ? 'forced-outer' : override === 'interior' ? 'interior' : classifyLayerRole(layer);
      hatchLoops.push({ polygon: points.slice(0, -1), role, layers: [rawLayerName], hatch: hatchId });
    } else if (isBend) {
      // A bend line is open by design — a closed shape on a bend-ish layer
      // is a region annotation (a bend-zone/face outline under some name
      // `ANNOTATION_LAYER_KEYWORDS` doesn't cover), not a fold line, and not
      // cut geometry either. Recording it as start->end would fabricate a
      // bend along one of its own edges.
      if (!override && isClosed(points, JOIN_TOLERANCE_MM) && points.length > 3) {
        excludedShapes.push(shapeOf(points.slice(0, -1)));
        continue;
      }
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
        closedLoops.push({ polygon: points.slice(0, -1), role, layers: [rawLayerName] });
      } else if (isDegenerateSegment(points, JOIN_TOLERANCE_MM)) {
        // A zero-length line holds no geometry: nothing to report.
      } else {
        const isCommonCut = rawLayerName.toLowerCase() === COMMON_CUT_LAYER_NAME.toLowerCase();
        openSegments.push({ points, role, layers: [rawLayerName], isCommonCut });
      }
    }
  }

  const { loops: chainedLoops, openChains } = chainIntoClosedLoops(openSegments, JOIN_TOLERANCE_MM);
  for (const loop of chainedLoops) closedLoops.push(loop);
  const { loops: gapClosedLoops, open: stillOpen, closedGaps } = closeSmallGaps(openChains, GAP_CLOSE_TOLERANCE_MM);
  for (const loop of gapClosedLoops) closedLoops.push(loop);

  const significantLoops = closedLoops.filter((entry) => Math.abs(area(entry.polygon)) >= MIN_LOOP_AREA_MM2);
  const degenerateCount = closedLoops.length - significantLoops.length;
  const { kept: drawnLoops, removed: duplicateLoopCount } = removeDuplicateLoops(significantLoops, JOIN_TOLERANCE_MM);

  // Hatch boundaries count only for a shape drawn only as a fill (#1510): a
  // fill of a drawn shape, kept or left out by its layer, adds nothing, and
  // two hatches of one shape give it once.
  const drawnShapes = closedLoops.map((l) => shapeOf(l.polygon));
  const knownShapes = new ShapeGrid(drawnShapes.concat(excludedShapes));
  const unmatchedFills = removeDuplicateLoops(
    hatchLoops
      .filter((l) => Math.abs(area(l.polygon)) >= MIN_LOOP_AREA_MM2)
      .map((l) => ({ ...l, ...shapeOf(l.polygon) }))
      .filter((l) => {
        const tolerance = hatchTolerance(l.box);
        return !knownShapes.near(l.box, tolerance).some((k) => sameShape(l, k, tolerance));
      }),
    JOIN_TOLERANCE_MM,
  ).kept;
  const drawnGrid = new ShapeGrid(drawnShapes);
  const fillGrid = new ShapeGrid(unmatchedFills);
  const fillOnlyLoops = unmatchedFills.filter((l) => fillIsClear(l, drawnGrid, fillGrid));
  const fillsLeftOut = unmatchedFills.length - fillOnlyLoops.length;
  const uniqueLoops = drawnLoops.concat(fillOnlyLoops);

  const loopPolygons = uniqueLoops.map((l) => l.polygon);
  const loopBoxes = loopPolygons.map(loopBbox);
  const overlappingLines = new Set(stillOpen.filter((c) => liesOnSomeLoop(c.points, loopPolygons, loopBoxes, JOIN_TOLERANCE_MM)));
  const gaps: OpenContourGap[] = stillOpen
    .filter((c) => !overlappingLines.has(c))
    .map((c) => {
      const start = c.points[0];
      const end = c.points[c.points.length - 1];
      return { start, end, gapDistanceMM: Math.hypot(end.x - start.x, end.y - start.y) };
    });

  const { parts: groupedParts, warnings: holeGroupingWarnings } = groupLoopsIntoParts(uniqueLoops);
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

  const largestExtent = Math.max(0, ...parts.map((p) => Math.max(p.bbox.width, p.bbox.height)));
  const crossingCount = countCrossingLoops(loopPolygons, loopBoxes);
  const listedGaps = gaps.slice(0, MAX_LISTED_GAPS);
  const moreGaps = gaps.slice(MAX_LISTED_GAPS);
  const warnings = [
    ...entityReportWarnings(entityReport, parts.length > 0),
    ...listedGaps.map(formatGapWarning),
    ...(moreGaps.length > 0
      ? [
          `…and ${moreGaps.length} more open contour(s), gaps from ${Math.min(...moreGaps.map((g) => g.gapDistanceMM)).toFixed(3)} to ${Math.max(...moreGaps.map((g) => g.gapDistanceMM)).toFixed(3)}mm, ` +
            `were skipped the same way.`,
        ]
      : []),
    ...(closedGaps.length > 0
      ? [`Closed ${closedGaps.length} gap(s) of up to ${Math.max(...closedGaps).toFixed(3)}mm between contour ends to complete part outlines (under ${GAP_CLOSE_TOLERANCE_MM}mm, within a cut's kerf).`]
      : []),
    ...(fillOnlyLoops.length > 0
      ? [
          fillOnlyLoops.length === 1
            ? 'Read 1 outline from a HATCH fill: the file draws this shape only as a fill, with no outline of its own. Check it is a part to cut, not a graphic.'
            : `Read ${fillOnlyLoops.length} outlines from HATCH fills: the file draws these shapes only as fills, with no outline of their own. Check they are parts to cut, not graphics.`,
        ]
      : []),
    ...(fillsLeftOut > 0
      ? [
          fillsLeftOut === 1
            ? 'Left out 1 HATCH fill that overlaps or surrounds a drawn outline or another fill: it may mark an area of a part rather than a cut. If it is a part or a cut-out, draw its outline.'
            : `Left out ${fillsLeftOut} HATCH fills that overlap or surround drawn outlines or other fills: they may mark areas of parts rather than cuts. If one is a part or a cut-out, draw its outline.`,
        ]
      : []),
    ...(duplicateLoopCount > 0 ? [`Ignored ${duplicateLoopCount} duplicate outline(s): the same shape drawn twice in the same place.`] : []),
    ...(overlappingLines.size > 0 ? [`Ignored ${overlappingLines.size} line(s) lying along an outline already found (drawn twice or overlapping).`] : []),
    ...(degenerateCount > 0
      ? [`${degenerateCount} degenerate loop(s) smaller than ${MIN_LOOP_AREA_MM2}mm² were ignored as parsing noise.`]
      : []),
    ...holeGroupingWarnings,
    ...(crossingCount > 0
      ? [`${crossingCount} closed contour(s) cross another contour's outline and were each kept as a part of their own. If they are meant as notches or cut-outs, fix the drawing so contours don't overlap.`]
      : []),
    ...(unitsUnstated && !units.chosen && imperialMeasurement && parts.length > 0
      ? ['The file doesn’t state its units and uses imperial measurement; it was read as millimetres. If the parts look 25.4× too small, it was drawn in inches — choose the file’s units in the Import step’s file list.']
      : []),
    ...(paperSpaceCount > 0
      ? [
          parts.length === 0
            ? `Left out ${paperSpaceCount} entit${paperSpaceCount === 1 ? 'y' : 'ies'} drawn on a paper-space layout: only model space is read as parts. Move the parts to model space in your CAD software and re-export.`
            : `Left out ${paperSpaceCount} entit${paperSpaceCount === 1 ? 'y' : 'ies'} drawn on a paper-space layout (title blocks, layout frames); only model space is read as parts.`,
        ]
      : []),
    ...(parts.length === 0 && annotationLayersSkipped.size > 0
      ? [`Skipped layer(s) ${[...annotationLayersSkipped].slice(0, 5).map((n) => `"${n}"`).join(', ')} as drawing annotation (bend extents, tangent lines, title block, border). If parts are drawn there, set the layer to Outer in Layer Mapping.`]
      : []),
    ...(parts.length > 0 && largestExtent < 1 && !units.chosen
      ? [`Every part is under 1mm across (largest ${largestExtent.toPrecision(2)}mm) — check the file’s units${unitsUnstated ? ' (choose them in the Import step’s file list)' : ''}.`]
      : []),
  ];

  // Only throw for the truly silent case — nothing at all was found to
  // explain. Any warning is strictly more useful than this generic message,
  // so any one of them is enough to skip the throw even with zero real parts.
  if (parts.length === 0 && warnings.length === 0) {
    throw new Error(`No closed part outlines found in "${sourceFileName}"`);
  }

  return { parts, warnings, layers: buildLayerInfo(polylines), isReimportedNestSheet: hasSourceLayers, reimportedSheetSize, reimportedPhysicalSheetSize, units };
}
