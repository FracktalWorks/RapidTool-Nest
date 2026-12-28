/**
 * Minimal ambient types for the `dxf` npm package (v5), which ships no
 * types of its own. Only the surface parser.ts and entities.ts actually use.
 */
declare module 'dxf' {
  export interface DxfLayer {
    name?: string;
    lineTypeName?: string;
    colorNumber?: number;
  }

  export interface DxfPolyline {
    vertices: [number, number][];
    /** The resolved layer *table* entry (BYLAYER properties) — not present when the source entity's layer is missing from the file's own LAYER table. */
    layer?: DxfLayer;
  }

  export interface DxfHeader {
    insUnits?: number;
    measurement?: number;
  }

  export interface DxfPoint {
    x: number;
    y: number;
    /** Polyline vertices: group 42. */
    bulge?: number;
  }

  /** One parsed entity. Only the fields entities.ts reads are listed; the package's tessellator reads the rest. */
  export interface DxfEntity {
    type: string;
    layer?: string;
    /** Group 67: 1 when the entity is in paper space. */
    paperSpace?: number;
    // INSERT
    block?: string;
    x?: number;
    y?: number;
    scaleX?: number;
    scaleY?: number;
    scaleZ?: number;
    rotation?: number;
    rowCount?: number;
    columnCount?: number;
    rowSpacing?: number;
    columnSpacing?: number;
    extrusionX?: number;
    extrusionY?: number;
    extrusionZ?: number;
    // POLYLINE (group 70 flags 16 and 64), LWPOLYLINE (group 70 flag 1)
    closed?: boolean;
    polygonMesh?: boolean;
    polyfaceMesh?: boolean;
    // LINE, polylines, SPLINE
    start?: DxfPoint;
    end?: DxfPoint;
    vertices?: DxfPoint[];
    controlPoints?: DxfPoint[];
    /** SPLINE degree (group code 71). */
    degree?: number;
    fitPoints?: DxfPoint[];
    knots?: number[];
    weights?: number[];
    // CIRCLE, ARC, ELLIPSE: x and y above are the centre
    r?: number;
    startAngle?: number;
    endAngle?: number;
    majorX?: number;
    majorY?: number;
    axisRatio?: number;
    // HATCH
    boundary?: { loops: DxfHatchLoop[] };
    extrusionDir?: { x?: number; y?: number; z?: number };
  }

  /** One HATCH boundary path. `type` is group 92's flags: 2 = a polyline path, 8 = a box round text. */
  export interface DxfHatchLoop {
    type?: number;
    entities: DxfHatchEdge[];
  }

  /**
   * A boundary path's polyline, or one of its edges in path order. Arc and
   * ellipse angles are degrees; an ellipse edge's `major` is its major axis
   * end relative to the centre and `minor` the axis ratio. A spline edge keeps
   * only its last weight.
   */
  export interface DxfHatchEdge {
    type?: 'POLYLINE' | 'LINE' | 'ARC' | 'ELLIPSE' | 'SPLINE';
    points?: DxfPoint[];
    start?: DxfPoint;
    end?: DxfPoint;
    center?: DxfPoint;
    radius?: number;
    major?: DxfPoint;
    minor?: number;
    startAngle?: number;
    endAngle?: number;
    counterClockWise?: boolean;
    degree?: number;
    rational?: number;
    knots?: { knots: number[] };
    controlPoints?: { points: DxfPoint[] };
  }

  export interface DxfBlock {
    name: string;
    /** Base point. */
    x?: number;
    y?: number;
    entities: DxfEntity[];
  }

  export interface DxfTransform {
    x?: number;
    y?: number;
    scaleX?: number;
    scaleY?: number;
    scaleZ?: number;
    rotation?: number;
    extrusionX?: number;
    extrusionY?: number;
    extrusionZ?: number;
  }

  export interface DxfParsed {
    header?: DxfHeader;
    entities?: DxfEntity[];
    blocks?: DxfBlock[];
    tables?: { layers?: Record<string, DxfLayer> };
  }

  export class Helper {
    constructor(contents: string);
    toPolylines(): { polylines: DxfPolyline[] };
    readonly parsed: DxfParsed;
  }

  /** Tessellates every entity of `parsed` (INSERTs expanded) into point lists, one polyline per entity, in order. */
  export function toPolylines(parsed: DxfParsed): { polylines: DxfPolyline[] };
}
