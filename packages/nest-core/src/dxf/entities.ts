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
import type { DxfBlock, DxfEntity, DxfLayer, DxfParsed, DxfTransform, Helper } from 'dxf';

export interface EntityPolyline {
  vertices: [number, number][];
  /** The layer's table entry (for its linetype), or just its name when the file never declared the layer. */
  layer?: DxfLayer;
}

export interface EntityReadReport {
  /** Entities that are drawing geometry but have no flat outline to cut (HATCH, 3DFACE, 3DSOLID, MESH, MLINE…), by type. */
  unsupported: Map<string, number>;
  /** Entities that threw while being read, by type. */
  unreadable: Map<string, number>;
  /** Block names INSERTs referenced but the file doesn't define. */
  missingBlocks: Set<string>;
  /** INSERTs skipped for nesting deeper than `MAX_BLOCK_DEPTH`. */
  tooDeep: number;
  /** Paper-space (layout) entities left out, viewports not counted. */
  paperSpace: number;
}

/** Deeper than any real drawing nests blocks; stops a block that inserts itself from hanging the import. */
const MAX_BLOCK_DEPTH = 16;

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
  }
  return e;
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
): void {
  for (const e of entities) {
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
    if (depth >= MAX_BLOCK_DEPTH) {
      report.tooDeep++;
      continue;
    }
    const rows = e.rowCount ?? 1;
    const columns = e.columnCount ?? 1;
    // A rectangular array (MINSERT) turns with the insert but doesn't scale with it — the package's own reading.
    const angle = ((e.rotation ?? 0) * Math.PI) / 180;
    const rowStep = { x: -Math.sin(angle) * (e.rowSpacing ?? 0), y: Math.cos(angle) * (e.rowSpacing ?? 0) };
    const columnStep = { x: Math.cos(angle) * (e.columnSpacing ?? 0), y: Math.sin(angle) * (e.columnSpacing ?? 0) };
    const contents = block.entities.map((be) => relativeToBase(be, block.x ?? 0, block.y ?? 0));
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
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
        expand(contents, blocks, outerFirst.concat(t), layer, depth + 1, leaves, report);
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
  const report: EntityReadReport = { unsupported: unparsedEntityTypes(contents), unreadable: new Map(), missingBlocks: new Set(), tooDeep: 0, paperSpace: 0 };
  const blocks = new Map((parsed.blocks ?? []).map((b) => [b.name, b]));
  const leaves: Leaf[] = [];
  expand(parsed.entities ?? [], blocks, [], undefined, 0, leaves, report);

  const layerTable = parsed.tables?.layers ?? {};
  const polylines: EntityPolyline[] = [];
  for (const { entity, transforms } of leaves) {
    let vertices: [number, number][];
    try {
      const raw = toPolylines({ entities: [entity], blocks: [], tables: parsed.tables, header: {} }).polylines[0]?.vertices ?? [];
      vertices = applyTransforms(raw, transforms).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    } catch {
      count(report.unreadable, typeLabel(entity));
      continue;
    }
    if (vertices.length < 2) {
      if (!ANNOTATION_TYPES.has(entity.type)) count(report.unsupported, typeLabel(entity));
      continue;
    }
    const name = entity.layer;
    polylines.push({ vertices, layer: name === undefined ? undefined : (layerTable[name] ?? { name }) });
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
        '(3D solids, meshes, fills and multilines have no flat outline to cut). If one of these is a part, export it as a 2D flat pattern.',
    );
  }
  for (const [type, n] of report.unreadable) {
    warnings.push(`${plural(n, `${type} entity`, `${type} entities`)} couldn't be read (malformed in the file) and ${n === 1 ? 'was' : 'were'} skipped.`);
  }
  if (report.missingBlocks.size > 0) {
    warnings.push(`Skipped references to ${plural(report.missingBlocks.size, 'block', 'blocks')} the file doesn't define: ${[...report.missingBlocks].slice(0, 5).join(', ')}.`);
  }
  if (report.tooDeep > 0) {
    warnings.push(`Skipped ${plural(report.tooDeep, 'block reference', 'block references')} nested more than ${MAX_BLOCK_DEPTH} levels deep.`);
  }
  return warnings;
}
