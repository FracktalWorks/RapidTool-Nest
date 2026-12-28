/**
 * Reads a DXF's model-space geometry into flat point lists, one entity at a
 * time, and says what it couldn't read.
 *
 * The `dxf` package's own `Helper.toPolylines()` does this for the whole file
 * at once, which costs three things on real files (#1487):
 * - one malformed entity throws and the whole file fails to import (a
 *   polyface mesh with no faces did);
 * - an entity it can't turn into points (HATCH, 3DFACE, SOLID) comes back
 *   empty and vanishes without a word, as do types its parser skips
 *   (3DSOLID, MESH, MLINE, HELIX);
 * - block contents all take the INSERT's layer, where AutoCAD keeps each
 *   entity's own layer and only entities on layer "0" inherit it — a block's
 *   bend lines or hole layer lose their roles — and a nested INSERT inside a
 *   block with a base point lands off by that base point.
 * It also reads paper-space entities (title blocks, layout frames) as if they
 * were model geometry.
 *
 * So INSERTs are expanded here, with AutoCAD's layer rule, and each resulting
 * entity is tessellated on its own through the package's `toPolylines` (its
 * spline, ellipse and bulge handling is kept as is), with the insert
 * transforms applied afterwards in the package's own order.
 */
import { toPolylines } from 'dxf';
import type { DxfBlock, DxfEntity, DxfHatchEdge, DxfHatchLoop, DxfLayer, DxfParsed, DxfPoint, DxfTransform, Helper } from 'dxf';

export interface EntityPolyline {
  vertices: [number, number][];
  /** The layer's table entry (for its linetype), or just its name when the file never declared the layer. */
  layer?: DxfLayer;
  /** Set on a HATCH boundary loop (closed): which hatch it bounds, numbered from 1, so the parser can tell a hatch's islands from another hatch. */
  hatchId?: number;
}

export interface EntityReadReport {
  /** Entities that are drawing geometry but have no flat outline to cut (HATCH, 3DFACE, 3DSOLID, MESH, MLINE…), by type. */
  unsupported: Map<string, number>;
  /** Entities that threw while being read, by type. */
  unreadable: Map<string, number>;
  /** Entities skipped because a coordinate, size or angle in the file isn't a finite number ("NaN", "Infinity", "1e999", text), by type. */
  nonNumeric: Map<string, number>;
  /** Entities skipped because the file leaves out a value they can't be drawn without (a coordinate, radius, angle, spline degree or knots), by type. */
  missingValues: Map<string, number>;
  /** Entities skipped because finite values overflowed to infinity once drawn (a huge insert scale or offset), by type. */
  tooLarge: Map<string, number>;
  /** Block names INSERTs referenced but the file doesn't define. */
  missingBlocks: Set<string>;
  /** INSERTs skipped for nesting deeper than `MAX_BLOCK_DEPTH`. */
  tooDeep: number;
  /** Reading stopped at `MAX_EXPANDED_ENTITIES` or `MAX_OUTLINE_POINTS`; the rest of the drawing was left out. */
  truncated: boolean;
  /** SPLINEs above `MAX_SPLINE_DEGREE`, skipped. */
  highDegreeSplines: number;
  /** Paper-space (layout) entities left out, viewports not counted. */
  paperSpace: number;
}

/** Deeper than any real drawing nests blocks; stops a block that inserts itself from hanging the import. */
const MAX_BLOCK_DEPTH = 16;

/**
 * Entities (skipped ones included) plus block copies visited in one file. The largest of 111 real job
 * files expands to under 500; a few KB of blocks that each insert the next ten
 * times, or one MINSERT with a billion rows, would otherwise expand past what
 * the tab's memory holds and crash it.
 */
export const MAX_EXPANDED_ENTITIES = 100_000;

/** Points tessellated from one file; real job files measured for the security review give under 12,000 (docs/SECURITY.md). Bounds memory where a few entities are huge (a long polyline copied thousands of times) — not time: each entity is drawn before it is counted. */
const MAX_OUTLINE_POINTS = 1_000_000;

/** Real files use degree 2–3; tessellation cost grows with the square of the degree, so a degree in the hundreds takes minutes. */
const MAX_SPLINE_DEGREE = 11;

/** Annotation and view entities: never part geometry, so leaving them out is not worth a warning. */
const ANNOTATION_TYPES = new Set([
  'TEXT', 'MTEXT', 'ATTDEF', 'ATTRIB', 'DIMENSION', 'ARC_DIMENSION', 'LARGE_RADIAL_DIMENSION', 'LEADER', 'MULTILEADER', 'MLEADER',
  'TOLERANCE', 'POINT', 'VIEWPORT', 'IMAGE', 'WIPEOUT', 'OLE2FRAME', 'OLEFRAME', 'ACAD_TABLE', 'XLINE', 'RAY',
  'PDFUNDERLAY', 'DWFUNDERLAY', 'DGNUNDERLAY', 'LIGHT', 'CAMERA', 'SUN', 'SECTIONOBJECT',
]);

/** Types the `dxf` package's parser keeps; anything else in the file is dropped before we see it. */
const PARSED_TYPES = new Set([
  'POINT', 'LINE', 'LWPOLYLINE', 'POLYLINE', 'VERTEX', 'SEQEND', 'CIRCLE', 'ARC', 'ELLIPSE', 'SPLINE', 'SOLID', 'HATCH',
  'MTEXT', 'ATTDEF', 'ATTRIB', 'TEXT', 'INSERT', 'DIMENSION', '3DFACE', 'VIEWPORT', 'OLE2FRAME',
]);

/** A POLYLINE flagged as a mesh is a 3D surface, not an outline — named so the warning doesn't read as if polylines were unsupported. */
function typeLabel(e: DxfEntity): string {
  if (e.type === 'POLYLINE' && e.polyfaceMesh) return 'polyface mesh';
  if (e.type === 'POLYLINE' && e.polygonMesh) return 'polygon mesh';
  return e.type;
}

function count(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** Judges only values the file gave; absent ones are `missingRequiredValue`'s concern. */
const notFinite = (v: number | undefined): boolean => v !== undefined && !Number.isFinite(v);
const pointNotFinite = (p: DxfPoint | undefined): boolean => p !== undefined && (notFinite(p.x) || notFinite(p.y));

/**
 * Whether a number the entity's outline is drawn from isn't finite. Checked
 * before tessellating, not just filtered after: an infinite ARC or ELLIPSE end
 * angle sends the package's arc loop on forever, and dropping one bad vertex
 * from a polyline would cut a different shape.
 */
function hasNonFiniteGeometry(e: DxfEntity): boolean {
  switch (e.type) {
    case 'LINE':
      return pointNotFinite(e.start) || pointNotFinite(e.end);
    case 'LWPOLYLINE':
    case 'POLYLINE':
      return (e.vertices ?? []).some((v) => pointNotFinite(v) || notFinite(v.bulge));
    case 'CIRCLE':
      return [e.x, e.y, e.r].some(notFinite);
    case 'ARC':
      return [e.x, e.y, e.r, e.startAngle, e.endAngle].some(notFinite);
    case 'ELLIPSE':
      return [e.x, e.y, e.majorX, e.majorY, e.axisRatio, e.startAngle, e.endAngle].some(notFinite);
    case 'SPLINE':
      return notFinite(e.degree) || (e.controlPoints ?? []).some(pointNotFinite) || [...(e.knots ?? []), ...(e.weights ?? [])].some(notFinite);
    default:
      return false;
  }
}

/** Values the package draws with and has no default for: left out of the file, they draw as NaN. */
function missingRequiredValue(e: DxfEntity): boolean {
  const absent = (...values: (number | undefined)[]) => values.some((v) => v === undefined);
  switch (e.type) {
    case 'LINE':
      return absent(e.start?.x, e.start?.y, e.end?.x, e.end?.y);
    case 'LWPOLYLINE':
    case 'POLYLINE':
      return !e.polyfaceMesh && !e.polygonMesh && (e.vertices ?? []).some((v) => absent(v.x, v.y));
    case 'CIRCLE':
      return absent(e.x, e.y, e.r);
    case 'ARC':
      return absent(e.x, e.y, e.r, e.startAngle, e.endAngle);
    case 'ELLIPSE':
      return absent(e.x, e.y, e.majorX, e.majorY, e.axisRatio, e.startAngle, e.endAngle);
    case 'SPLINE':
      // One given by fit points alone has no control points, a form the package can't draw: without knots it draws nothing (unsupported), with them it throws (unreadable).
      return (e.controlPoints ?? []).length > 0 && (absent(e.degree) || (e.knots ?? []).length === 0);
    default:
      return false;
  }
}

const TURN = 2 * Math.PI;

/** Within this the package draws at most 128 turns, 72 points each (about 9,200): left to draw exactly as it always has. */
const DRAWN_AS_IS = 64 * TURN;

/** Radians (about 5.7e11° for an ARC): a limit far past any drawing's angles, set by policy. */
const MAX_ANGLE = 1e10;

function angleTooLarge(e: DxfEntity): boolean {
  return (e.type === 'ARC' || e.type === 'ELLIPSE') && (Math.abs(e.startAngle!) > MAX_ANGLE || Math.abs(e.endAngle!) > MAX_ANGLE);
}

const reduceAngle = (a: number): number => {
  const r = a % TURN;
  return r < 0 ? r + TURN : r;
};

/**
 * Past `DRAWN_AS_IS` the package steps through every turn (1e9° is hundreds of
 * millions of points). Moving the start by whole turns into the first draws
 * the same, so the entity becomes the pair within the bound it equals; only a
 * sweep too long for the bound is read modulo a turn, as DXF means it.
 */
function anglesWithinOneTurn(e: DxfEntity): DxfEntity {
  if (e.type !== 'ARC' && e.type !== 'ELLIPSE') return e;
  const start = e.startAngle!;
  const end = e.endAngle!;
  const magnitude = Math.max(Math.abs(start), Math.abs(end));
  if (magnitude <= DRAWN_AS_IS) return e;
  const from = reduceAngle(start);
  const sweep = end - start;
  if (Math.abs(sweep) <= DRAWN_AS_IS - TURN) return { ...e, startAngle: from, endAngle: from + sweep };
  // Angles this large carry a few ulps of rounding, an ARC's more for its conversion from degrees: a remainder that close to a whole turn is one.
  const rounding = 8 * Number.EPSILON * magnitude;
  const rest = reduceAngle(sweep);
  return { ...e, startAngle: from, endAngle: from + (rest < rounding || rest > TURN - rounding ? TURN : rest) };
}

const isInfinite = (v: number): boolean => v === Infinity || v === -Infinity;

function hasNonFiniteInsert(e: DxfEntity, block: DxfBlock): boolean {
  return [e.x, e.y, e.scaleX, e.scaleY, e.rotation, e.rowCount, e.columnCount, e.rowSpacing, e.columnSpacing, block.x, block.y].some(notFinite);
}

/** A block's contents are drawn relative to its base point: move them so the base point is the origin. */
function relativeToBase(entity: DxfEntity, baseX: number, baseY: number): DxfEntity {
  if (!baseX && !baseY) return entity;
  const e = structuredClone(entity);
  const shift = (p: { x: number; y: number } | undefined) => {
    if (!p) return;
    p.x -= baseX;
    p.y -= baseY;
  };
  switch (e.type) {
    case 'LINE':
      shift(e.start);
      shift(e.end);
      break;
    case 'LWPOLYLINE':
    case 'POLYLINE':
      e.vertices?.forEach(shift);
      break;
    case 'CIRCLE':
    case 'ELLIPSE':
    case 'ARC':
    case 'INSERT':
      shift(e as { x: number; y: number });
      break;
    case 'SPLINE':
      e.controlPoints?.forEach(shift);
      e.fitPoints?.forEach(shift);
      break;
    case 'HATCH':
      for (const edge of (e.boundary?.loops ?? []).flatMap((l) => l.entities)) {
        edge.points?.forEach(shift);
        shift(edge.start);
        shift(edge.end);
        shift(edge.center);
        edge.controlPoints?.points.forEach(shift);
      }
      break;
  }
  return e;
}

/** Group 92 flag: a loop the CAD program drew round text inside the fill, not a shape. */
const HATCH_TEXT_BOX = 8;

const degreesToRadians = (d: number): number => (d * Math.PI) / 180;

/** An ellipse edge's angles are measured on the ellipse from its major axis; the package's ELLIPSE takes the parameter that reaches them. */
const ellipseParameter = (angleDeg: number, ratio: number): number => {
  const a = degreesToRadians(angleDeg);
  return Math.atan2(Math.sin(a) / ratio, Math.cos(a));
};

/**
 * One boundary edge as an entity the package draws, and whether its points
 * then run backwards along the path. A clockwise arc or ellipse edge stores
 * its angles as 360° minus the real ones, start and end swapped (ezdxf's
 * ArcEdge and EllipseEdge load_tags), so it is drawn counter-clockwise
 * between those and reversed. Ellipse edge angles are real angles. Null for an edge it can't draw: an unknown
 * type, or a rational spline, whose weights the package keeps only the last of.
 */
function hatchEdgeEntity(edge: DxfHatchEdge): { entity: DxfEntity; reversed: boolean } | null {
  switch (edge.type) {
    case 'POLYLINE':
      return { entity: { type: 'LWPOLYLINE', vertices: edge.points ?? [], closed: true }, reversed: false };
    case 'LINE':
      return { entity: { type: 'LINE', start: edge.start, end: edge.end }, reversed: false };
    case 'ARC':
    case 'ELLIPSE': {
      const ccw = edge.counterClockWise === true;
      const [from, to] = ccw ? [edge.startAngle!, edge.endAngle!] : [-edge.endAngle!, -edge.startAngle!];
      const centre = { x: edge.center?.x, y: edge.center?.y };
      if (edge.type === 'ARC') {
        return { entity: { type: 'ARC', ...centre, r: edge.radius, startAngle: degreesToRadians(from), endAngle: degreesToRadians(to) }, reversed: !ccw };
      }
      const ratio = edge.minor!;
      if (!(ratio > 0)) return null;
      const start = ellipseParameter(from, ratio);
      // atan2 folds a whole turn to nothing: a full ellipse edge (0° to 360°) keeps its turn.
      const fullTurn = to !== from && (to - from) % 360 === 0;
      const end = fullTurn ? start + TURN : ellipseParameter(to, ratio);
      return { entity: { type: 'ELLIPSE', ...centre, majorX: edge.major?.x, majorY: edge.major?.y, axisRatio: ratio, startAngle: start, endAngle: end }, reversed: !ccw };
    }
    case 'SPLINE':
      if (edge.rational) return null;
      return { entity: { type: 'SPLINE', degree: edge.degree, knots: edge.knots?.knots ?? [], controlPoints: edge.controlPoints?.points ?? [] }, reversed: false };
    default:
      return null;
  }
}

type HatchProblem = 'nonNumeric' | 'missingValues' | 'tooLarge' | 'unreadable' | 'highDegree' | 'truncated';

/**
 * Draws one boundary path: each edge on its own through the package, in path
 * order, joined end to start. Each edge must start where the one before ended
 * and the last end where the first began, to within a millionth of the loop's
 * size: an edge read the wrong way round misses by about its own size, so the
 * loop is refused instead of cutting a different shape.
 */
function drawHatchLoop(loop: DxfHatchLoop, tables: DxfParsed['tables'], budget: { left: number }, points: { left: number }): [number, number][] | HatchProblem {
  budget.left -= loop.entities.length;
  if (budget.left < 0) return 'truncated';
  const pieces: [number, number][][] = [];
  let afterSpline = false;
  for (const edge of loop.entities) {
    // The package's reader takes a spline edge's fit-data count (group 97) for
    // the loop's last group and stops reading edge starts: every LINE after it
    // in the loop starts at exactly (0, 0) (ezdxf's hatches_2.dxf). The parsed
    // spline doesn't say whether it had fit data, so any LINE after a spline
    // that starts at exactly (0, 0) is taken to start where the edge before it
    // ended — where a path's edges start anyway, so only a lost start changes.
    const lostStart = afterSpline && edge.type === 'LINE' && edge.start?.x === 0 && edge.start?.y === 0 && pieces.length > 0;
    if (edge.type === 'SPLINE') afterSpline = true;
    const previousEnd = pieces.length > 0 ? pieces[pieces.length - 1][pieces[pieces.length - 1].length - 1] : undefined;
    const drawable = hatchEdgeEntity(lostStart && previousEnd ? { ...edge, start: { x: previousEnd[0], y: previousEnd[1] } } : edge);
    if (!drawable) return 'unreadable';
    const { entity, reversed } = drawable;
    if (entity.type === 'SPLINE' && entity.degree !== undefined && entity.degree > MAX_SPLINE_DEGREE) return 'highDegree';
    if (hasNonFiniteGeometry(entity)) return 'nonNumeric';
    if (missingRequiredValue(entity)) return 'missingValues';
    if (angleTooLarge(entity)) return 'unreadable';
    let drawnPoints: [number, number][];
    try {
      drawnPoints = toPolylines({ entities: [anglesWithinOneTurn(entity)], blocks: [], tables, header: {} }).polylines[0]?.vertices ?? [];
    } catch {
      return 'unreadable';
    }
    if (drawnPoints.length === 0) return 'unreadable';
    // Counted per edge, so one huge edge stops here rather than after the whole hatch is drawn.
    points.left -= drawnPoints.length;
    if (points.left < 0) return 'truncated';
    pieces.push(reversed ? drawnPoints.slice().reverse() : drawnPoints);
  }
  const all = pieces.flat();
  if (all.length < 3) return 'unreadable';
  let size = 0;
  for (const [x, y] of all) size = Math.max(size, Math.abs(x - all[0][0]), Math.abs(y - all[0][1]));
  const tolerance = Math.max(1e-9, size * 1e-6);
  const meets = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) <= tolerance && Math.abs(a[1] - b[1]) <= tolerance;
  const vertices: [number, number][] = pieces[0].slice();
  for (const piece of pieces.slice(1)) {
    if (!meets(vertices[vertices.length - 1], piece[0])) return 'unreadable';
    // A loop, not push(...piece): an edge of a few hundred thousand points overflows the argument list.
    for (let i = 1; i < piece.length; i++) vertices.push(piece[i]);
  }
  if (!meets(vertices[vertices.length - 1], vertices[0])) return 'unreadable';
  vertices[vertices.length - 1] = vertices[0];
  return vertices;
}

/**
 * A HATCH's boundary paths as closed outlines, before the insert transforms.
 * All or nothing: one path that can't be drawn would leave a hole out of a
 * part, or a part out of its holes. A z = -1 extrusion mirrors X, as the
 * package does for an ARC.
 */
function drawHatch(e: DxfEntity, tables: DxfParsed['tables'], budget: { left: number }, pointsLeft: number): [number, number][][] | HatchProblem {
  const loops: [number, number][][] = [];
  const points = { left: pointsLeft };
  for (const loop of e.boundary?.loops ?? []) {
    if (((loop.type ?? 0) & HATCH_TEXT_BOX) !== 0 || loop.entities.length === 0) continue;
    const drawn = drawHatchLoop(loop, tables, budget, points);
    if (typeof drawn === 'string') return drawn;
    loops.push(e.extrusionDir?.z === -1 ? drawn.map(([x, y]) => [-x, y]) : drawn);
  }
  return loops;
}

interface Leaf {
  entity: DxfEntity;
  /** Innermost insert first — the order they apply in. */
  transforms: DxfTransform[];
}

function expand(
  entities: DxfEntity[],
  blocks: Map<string, DxfBlock>,
  outerFirst: DxfTransform[],
  insertLayer: string | undefined,
  depth: number,
  leaves: Leaf[],
  report: EntityReadReport,
  budget: { left: number },
  blockContents: Map<DxfBlock, DxfEntity[]>,
): void {
  for (const e of entities) {
    // Every entity visited is charged, skipped ones too: a block of thousands
    // of references to a missing block, inserted many times, costs the work
    // even though it draws nothing.
    if (budget.left-- <= 0) {
      report.truncated = true;
      return;
    }
    if (e.paperSpace) {
      if (depth === 0 && e.type !== 'VIEWPORT') report.paperSpace++;
      continue;
    }
    const layer = insertLayer !== undefined && (!e.layer || e.layer === '0') ? insertLayer : e.layer;
    if (e.type !== 'INSERT') {
      leaves.push({ entity: layer === e.layer ? e : { ...e, layer }, transforms: outerFirst.slice().reverse() });
      continue;
    }
    const block = e.block === undefined ? undefined : blocks.get(e.block);
    if (!block) {
      report.missingBlocks.add(e.block ?? '(unnamed)');
      continue;
    }
    if (hasNonFiniteInsert(e, block)) {
      count(report.nonNumeric, 'INSERT');
      continue;
    }
    if (depth >= MAX_BLOCK_DEPTH) {
      report.tooDeep++;
      continue;
    }
    const rows = e.rowCount ?? 1;
    const columns = e.columnCount ?? 1;
    // An empty array draws nothing; looping over a billion rows of zero columns would charge nothing.
    if (!(rows >= 1 && columns >= 1)) continue;
    // A rectangular array (MINSERT) turns with the insert but doesn't scale with it — the package's own reading.
    const angle = ((e.rotation ?? 0) * Math.PI) / 180;
    const rowStep = { x: -Math.sin(angle) * (e.rowSpacing ?? 0), y: Math.cos(angle) * (e.rowSpacing ?? 0) };
    const columnStep = { x: Math.cos(angle) * (e.columnSpacing ?? 0), y: Math.sin(angle) * (e.columnSpacing ?? 0) };
    let contents = blockContents.get(block);
    if (!contents) {
      contents = block.entities.map((be) => relativeToBase(be, block.x ?? 0, block.y ?? 0));
      blockContents.set(block, contents);
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        if (--budget.left < 0) {
          report.truncated = true;
          return;
        }
        const t: DxfTransform = {
          x: (e.x ?? 0) + rowStep.x * r + columnStep.x * c,
          y: (e.y ?? 0) + rowStep.y * r + columnStep.y * c,
          scaleX: e.scaleX,
          scaleY: e.scaleY,
          scaleZ: e.scaleZ,
          extrusionX: e.extrusionX,
          extrusionY: e.extrusionY,
          extrusionZ: e.extrusionZ,
          rotation: e.rotation,
        };
        expand(contents, blocks, outerFirst.concat(t), layer, depth + 1, leaves, report, budget, blockContents);
      }
    }
  }
}

/** The `dxf` package's transform order: scale, rotate, translate, then a -Z extrusion mirrors X. */
function applyTransforms(points: [number, number][], transforms: DxfTransform[]): [number, number][] {
  let out = points;
  for (const t of transforms) {
    out = out.map(([x0, y0]) => {
      let x = t.scaleX ? x0 * t.scaleX : x0;
      let y = t.scaleY ? y0 * t.scaleY : y0;
      if (t.rotation) {
        const a = (t.rotation / 180) * Math.PI;
        [x, y] = [x * Math.cos(a) - y * Math.sin(a), y * Math.cos(a) + x * Math.sin(a)];
      }
      if (t.x) x += t.x;
      if (t.y) y += t.y;
      if (t.extrusionZ === -1) x = -x;
      return [x, y];
    });
  }
  return out;
}

/**
 * Entity type names in the file's model-space ENTITIES section that the
 * `dxf` package's parser doesn't keep. Read from the raw text, since those
 * entities never reach `parsed`.
 */
function unparsedEntityTypes(contents: string): Map<string, number> {
  const found = new Map<string, number>();
  const lines = contents.split(/\r?\n/);
  let inEntities = false;
  let pendingType: string | null = null;
  let paper = false;
  const flush = () => {
    if (pendingType && !paper && !PARSED_TYPES.has(pendingType) && !ANNOTATION_TYPES.has(pendingType)) count(found, pendingType);
    pendingType = null;
  };
  // Group-code / value pairs from the top of the file, the same pairing the package's parser reads.
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const value = lines[i + 1].trim();
    if (code === '0') {
      if (inEntities) flush();
      if (value === 'SECTION') {
        inEntities = lines[i + 2]?.trim() === '2' && lines[i + 3]?.trim() === 'ENTITIES';
      } else if (value === 'ENDSEC') {
        if (inEntities) return found;
      } else if (inEntities) {
        pendingType = value;
        paper = false;
      }
    } else if (inEntities && code === '67' && value === '1') {
      paper = true;
    }
  }
  if (inEntities) flush();
  return found;
}

export function readEntityPolylines(helper: Helper, contents: string): { polylines: EntityPolyline[]; report: EntityReadReport } {
  const parsed: DxfParsed = helper.parsed;
  const report: EntityReadReport = { unsupported: unparsedEntityTypes(contents), unreadable: new Map(), nonNumeric: new Map(), missingValues: new Map(), tooLarge: new Map(), missingBlocks: new Set(), tooDeep: 0, truncated: false, highDegreeSplines: 0, paperSpace: 0 };
  const blocks = new Map((parsed.blocks ?? []).map((b) => [b.name, b]));
  const leaves: Leaf[] = [];
  // Shared with the hatch edges below: a few HATCHes of millions of edges cost as much as that many entities.
  const budget = { left: MAX_EXPANDED_ENTITIES };
  expand(parsed.entities ?? [], blocks, [], undefined, 0, leaves, report, budget, new Map());

  const layerTable = parsed.tables?.layers ?? {};
  const polylines: EntityPolyline[] = [];
  let points = 0;
  let hatchCount = 0;
  const layerOf = (name: string | undefined): DxfLayer | undefined => (name === undefined ? undefined : (layerTable[name] ?? { name }));
  for (const { entity, transforms } of leaves) {
    if (entity.type === 'HATCH') {
      const drawn = drawHatch(entity, parsed.tables, budget, MAX_OUTLINE_POINTS - points);
      // Past the budget this hatch is left out, but the entities already expanded are still drawn.
      if (drawn === 'truncated') {
        report.truncated = true;
        continue;
      }
      if (drawn === 'highDegree') {
        report.highDegreeSplines++;
        continue;
      }
      if (typeof drawn === 'string') {
        count(report[drawn], 'HATCH');
        continue;
      }
      // A hatch with only text-box paths fills nothing of its own.
      if (drawn.length === 0) {
        count(report.unsupported, 'HATCH');
        continue;
      }
      const loops = drawn.map((loop) => applyTransforms(loop, transforms));
      if (loops.some((loop) => loop.some(([x, y]) => isInfinite(x) || isInfinite(y)))) {
        count(report.tooLarge, 'HATCH');
        continue;
      }
      if (loops.some((loop) => loop.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y)))) {
        count(report.unreadable, 'HATCH');
        continue;
      }
      points += loops.reduce((n, loop) => n + loop.length, 0);
      if (points > MAX_OUTLINE_POINTS) {
        report.truncated = true;
        break;
      }
      hatchCount++;
      for (const vertices of loops) polylines.push({ vertices, layer: layerOf(entity.layer), hatchId: hatchCount });
      continue;
    }
    if (entity.type === 'SPLINE' && entity.degree !== undefined && entity.degree > MAX_SPLINE_DEGREE) {
      report.highDegreeSplines++;
      continue;
    }
    if (hasNonFiniteGeometry(entity)) {
      count(report.nonNumeric, typeLabel(entity));
      continue;
    }
    if (missingRequiredValue(entity)) {
      count(report.missingValues, typeLabel(entity));
      continue;
    }
    if (angleTooLarge(entity)) {
      count(report.unreadable, typeLabel(entity));
      continue;
    }
    let drawn: [number, number][];
    try {
      const raw = toPolylines({ entities: [anglesWithinOneTurn(entity)], blocks: [], tables: parsed.tables, header: {} }).polylines[0]?.vertices ?? [];
      drawn = applyTransforms(raw, transforms);
    } catch {
      count(report.unreadable, typeLabel(entity));
      continue;
    }
    // Infinity only comes from finite values overflowing; dropping those points would cut a different shape.
    if (drawn.some(([x, y]) => isInfinite(x) || isInfinite(y))) {
      count(report.tooLarge, typeLabel(entity));
      continue;
    }
    // What's left that isn't finite (NaN, or a value the package left undefined) comes from degenerate geometry, such as a spline control point of weight 0: dropped.
    const vertices = drawn.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    if (vertices.length < 2) {
      if (vertices.length < drawn.length) count(report.unreadable, typeLabel(entity));
      else if (!ANNOTATION_TYPES.has(entity.type)) count(report.unsupported, typeLabel(entity));
      continue;
    }
    points += vertices.length;
    if (points > MAX_OUTLINE_POINTS) {
      report.truncated = true;
      break;
    }
    polylines.push({ vertices, layer: layerOf(entity.layer) });
  }
  return { polylines, report };
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The report as Import-step warnings; empty when everything drawable was
 * read. Once parts were found, a HATCH is section fill inside outlines
 * already read (a profile drawing's cross-section), so it isn't mentioned.
 */
export function entityReportWarnings(report: EntityReadReport, partsFound: boolean): string[] {
  const warnings: string[] = [];
  const unsupported = [...report.unsupported].filter(([type]) => !(partsFound && type === 'HATCH'));
  if (unsupported.length > 0) {
    const list = unsupported.map(([type, n]) => `${n} ${type}`).join(', ');
    const total = unsupported.reduce((a, [, n]) => a + n, 0);
    warnings.push(
      `Skipped ${list} ${total === 1 ? 'entity' : 'entities'}: only lines, arcs, circles, ellipses, splines and polylines are read as part outlines ` +
        '(3D solids, meshes and multilines have no flat outline to cut, nor does a fill with nothing but text in it). If one of these is a part, export it as a 2D flat pattern.',
    );
  }
  for (const [type, n] of report.unreadable) {
    warnings.push(`${plural(n, `${type} entity`, `${type} entities`)} couldn't be read (malformed in the file) and ${n === 1 ? 'was' : 'were'} skipped.`);
  }
  for (const [type, n] of report.nonNumeric) {
    warnings.push(`${plural(n, `${type} entity`, `${type} entities`)} had coordinates that aren't numbers and ${n === 1 ? 'was' : 'were'} skipped.`);
  }
  for (const [type, n] of report.missingValues) {
    warnings.push(`${n === 1 ? `1 ${type} entity was missing a value needed to draw it and was` : `${n} ${type} entities were missing values needed to draw them and were`} skipped.`);
  }
  for (const [type, n] of report.tooLarge) {
    warnings.push(`${plural(n, `${type} entity`, `${type} entities`)} had coordinates too large to draw and ${n === 1 ? 'was' : 'were'} skipped.`);
  }
  if (report.missingBlocks.size > 0) {
    warnings.push(`Skipped references to ${plural(report.missingBlocks.size, 'block', 'blocks')} the file doesn't define: ${[...report.missingBlocks].slice(0, 5).join(', ')}.`);
  }
  if (report.tooDeep > 0) {
    warnings.push(`Skipped ${plural(report.tooDeep, 'block reference', 'block references')} nested more than ${MAX_BLOCK_DEPTH} levels deep.`);
  }
  if (report.highDegreeSplines > 0) {
    warnings.push(`Skipped ${plural(report.highDegreeSplines, 'spline', 'splines')} of degree over ${MAX_SPLINE_DEGREE}: CAD programs don't draw these, so the file is likely damaged.`);
  }
  if (report.truncated) {
    warnings.push(
      `Stopped reading part-way: the drawing goes past ${MAX_EXPANDED_ENTITIES.toLocaleString('en-US')} entities and block copies or ${MAX_OUTLINE_POINTS.toLocaleString('en-US')} outline points. The rest was left out, so parts may be missing. ` +
        'This much usually means blocks inserted inside each other or a huge array; explode or simplify them in your CAD software and re-import.',
    );
  }
  return warnings;
}
